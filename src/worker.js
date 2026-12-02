/**
 * In-process sequential worker. Scores a package's rows one at a time with:
 *  - idempotent resume (skip rows already done; retry only pending + errored)
 *  - provider fallback (primary -> fallbacks) on rate-limit or hard error
 *  - per-provider throttle (requests + tokens/min)
 *  - daily token budget -> auto-pause
 *  - per-minute 429 -> backoff + continue; per-day cap -> pause with a reset time
 * No queue — one loop per package.
 */
const LeadEnrichmentAgent = require('./agent-enrichment');
const store = require('./store');
const logger = require('./logger');
const { getLimiter } = require('./rate-limit');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const running = new Set();
const MINUTE_BACKOFF_CAP_MS = 60000;

function parseRetryAfter(v) {
    if (!v) return null;
    const n = Number(v);
    if (Number.isFinite(n)) return n;
    const when = Date.parse(v);
    return Number.isFinite(when) ? Math.max(0, Math.round((when - Date.now()) / 1000)) : null;
}

/** Classifies a 429. Returns { retryAfterSec, daily } or null. */
function rateLimitInfo(err) {
    const res = err && err.response;
    if (!res || res.status !== 429) return null;
    const retryAfterSec = parseRetryAfter(res.headers && res.headers['retry-after']);
    const body = JSON.stringify(res.data || '').toLowerCase();
    const daily = (retryAfterSec !== null && retryAfterSec > 120) || /per day|per-day|\brpd\b|\btpd\b|daily|requests per day|tokens per day/.test(body);
    return { retryAfterSec, daily };
}

/** Build the provider chain: LLM_PROVIDER first, then FALLBACK_PROVIDERS, skipping any without a key. */
function buildPool() {
    const primary = (process.env.LLM_PROVIDER || 'openai').toLowerCase();
    const fallbacks = (process.env.FALLBACK_PROVIDERS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    const providers = [primary, ...fallbacks].filter((p, i, a) => a.indexOf(p) === i);
    const pool = [];
    for (const provider of providers) {
        const agent = new LeadEnrichmentAgent({ env: { ...process.env, LLM_PROVIDER: provider } });
        if (!agent.hasLlmKey()) continue;
        pool.push({ provider, agent, limiter: getLimiter(provider) });
    }
    return pool;
}

const nextMidnightMs = () => { const d = new Date(); d.setHours(24, 0, 0, 0); return d.getTime(); };

/**
 * Scores one row against the provider pool. Returns one of:
 *   { res, provider }  | { paused, resumeAt } | { error }
 */
async function scoreRow(pool, row, ctx, { log, row: idx, state, budget }) {
    const maxRounds = 4;
    let lastErr;
    for (let round = 0; round <= maxRounds; round++) {
        let anyMinuteLimited = false;
        let maxBackoffMs = 0;
        for (const p of pool) {
            if (state.cappedUntil[p.provider] && state.cappedUntil[p.provider] > Date.now()) continue; // out this run
            if (budget && store.getUsageToday(p.provider) >= budget) {
                state.cappedUntil[p.provider] = nextMidnightMs();
                log.warn('provider_budget_exhausted', { provider: p.provider, budget });
                continue;
            }
            await p.limiter.acquire();
            try {
                const res = await p.agent.analyzeRow(row, ctx);
                p.limiter.recordTokens(res.totalTokens || 0);
                store.addUsage(p.provider, res.totalTokens || 0);
                return { res, provider: p.provider };
            } catch (err) {
                lastErr = err;
                const rl = rateLimitInfo(err);
                if (rl && rl.daily) {
                    state.cappedUntil[p.provider] = Date.now() + (rl.retryAfterSec || 86400) * 1000;
                    log.warn('provider_daily_capped', { provider: p.provider, resumeInSec: rl.retryAfterSec });
                    continue; // try the next provider
                }
                if (rl) { // per-minute limit: fall back now, back off only if everyone is limited
                    anyMinuteLimited = true;
                    maxBackoffMs = Math.max(maxBackoffMs, (rl.retryAfterSec || 5) * 1000);
                    continue;
                }
                log.warn('provider_error', { provider: p.provider, error: err.message }); // hard error: try next
            }
        }
        const live = pool.filter((p) => !(state.cappedUntil[p.provider] && state.cappedUntil[p.provider] > Date.now()));
        if (live.length === 0) {
            const resumeAt = Math.min(...pool.map((p) => state.cappedUntil[p.provider]).filter(Boolean));
            return { paused: true, resumeAt };
        }
        if (anyMinuteLimited && round < maxRounds) {
            const waitMs = Math.min(maxBackoffMs || 5000, MINUTE_BACKOFF_CAP_MS);
            log.warn('all_live_providers_minute_limited', { row: idx, round, waitMs });
            await sleep(waitMs);
            continue;
        }
        return { error: lastErr || new Error('all providers failed') };
    }
    return { error: lastErr || new Error('all providers failed') };
}

async function runJob(id, { agents: agentsOverride, agent: agentOverride } = {}) {
    if (running.has(id)) return;
    running.add(id);
    const log = logger.child({ jobId: id });
    try {
        const meta = store.getPackage(id);
        if (!meta) return;
        const rows = store.getRows(id);
        const ctx = { icpDescription: meta.icpDescription, whatWeSell: meta.whatWeSell, extraContext: meta.extraContext };
        const delay = Number(process.env.ROW_DELAY_MS || 1200);
        const budget = Number(process.env.DAILY_TOKEN_BUDGET || 0);

        let pool;
        if (agentsOverride) pool = agentsOverride.map((a) => ({ ...a, limiter: a.limiter || getLimiter(a.provider) }));
        else if (agentOverride) pool = [{ provider: agentOverride.provider, agent: agentOverride, limiter: getLimiter(agentOverride.provider) }];
        else pool = buildPool();

        if (pool.length === 0) {
            store.updatePackage(id, { status: 'error', pauseReason: 'No LLM provider key configured.' });
            log.error('no_provider', {});
            return;
        }

        const doneIds = store.getDoneIds(id);
        const summary = meta.summary || { rowsDone: 0, failures: 0, retries: 0, totalTokens: 0, totalLatencyMs: 0, avgLatencyMs: 0 };
        let errors = 0;
        const state = { cappedUntil: {} };
        store.updatePackage(id, { status: 'running', resumeAt: null, pauseReason: null, done: doneIds.size });
        log.info('job_start', { total: rows.length, alreadyDone: doneIds.size, providers: pool.map((p) => p.provider), budget });

        for (let i = 0; i < rows.length; i++) {
            const rid = rows[i].__rowId;
            if (doneIds.has(rid)) continue;

            const out = await scoreRow(pool, rows[i], ctx, { log, row: i, state, budget });

            if (out.paused) {
                const resumeAt = new Date(out.resumeAt).toISOString();
                const pauseReason = `All providers hit their daily limit or budget. ${doneIds.size}/${rows.length} done. Resume after reset.`;
                store.updatePackage(id, { status: 'paused', resumeAt, pauseReason, done: doneIds.size, errors, summary });
                log.warn('job_paused', { resumeAt, done: doneIds.size, total: rows.length });
                return;
            }
            if (out.error) {
                errors += 1;
                const status = out.error.response && out.error.response.status;
                log.error('row_failed', { row: i, status, error: out.error.message });
                store.appendResult(id, {
                    enrichedAt: new Date().toISOString(), rowId: rid, status: 'error',
                    companyName: null, domain: null, icpScore: 0, fitTier: 'Error',
                    recommendedAction: 'Skip', confidence: 'Low',
                    reasoning: `Failed: ${out.error.message}`, simulated: true,
                });
            } else {
                const res = out.res;
                store.appendResult(id, { ...res, rowId: rid, status: 'done', provider: out.provider });
                doneIds.add(rid);
                summary.retries += 0;
                summary.totalTokens += res.totalTokens || 0;
                summary.totalLatencyMs += res.latencyMs || 0;
                summary.rowsDone = doneIds.size;
                summary.avgLatencyMs = summary.rowsDone ? Math.round(summary.totalLatencyMs / summary.rowsDone) : 0;
                log.info('row_done', { row: i, provider: out.provider, company: res.companyName, score: res.icpScore, tier: res.fitTier, totalTokens: res.totalTokens, latencyMs: res.latencyMs });
            }
            store.updatePackage(id, { done: doneIds.size, errors, summary });
            if (i < rows.length - 1) await sleep(delay);
        }
        store.updatePackage(id, { status: 'done', done: doneIds.size, errors, summary });
        log.info('job_done', { ...summary, errors });
    } catch (err) {
        log.error('job_crashed', { error: err.message });
    } finally {
        running.delete(id);
    }
}

function resumePending() {
    for (const p of store.listPackages()) {
        if (p.status === 'running') runJob(p.id);
    }
}

module.exports = { runJob, resumePending, rateLimitInfo, parseRetryAfter, buildPool };
