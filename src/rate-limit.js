/**
 * Per-provider sliding-window throttle (requests/min + tokens/min). Keeps us
 * under free-tier limits proactively, before the provider returns a 429.
 *
 * One limiter per provider, shared across jobs (the limit is per account, not
 * per job). rpm/tpm of 0 = unlimited. Defaults are conservative — tune via env
 * (GROQ_RPM, GROQ_TPM, GEMINI_RPM, GEMINI_TPM) to your plan.
 *
 * ponytail: in-memory sliding window, no Redis. Resets on restart (fine — the
 * provider's own 429 + the daily budget are the real backstops).
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Free-tier per-minute limits (verified Dec 2026). Daily caps (Groq ~100 req/day,
// Gemini ~1,500 req/day) are handled by the 429-pause, not this per-minute limiter.
const DEFAULTS = {
    groq: { rpm: 10, tpm: 8000 },
    gemini: { rpm: 15, tpm: 1000000 },
    openai: { rpm: 50, tpm: 200000 },
};

class Limiter {
    constructor({ rpm = 0, tpm = 0, windowMs = 60000 } = {}) {
        this.rpm = rpm;
        this.tpm = tpm;
        this.windowMs = windowMs;
        this.reqs = [];        // request timestamps
        this.toks = [];        // { t, n } token records
    }

    prune(now) {
        const cut = now - this.windowMs;
        this.reqs = this.reqs.filter((t) => t > cut);
        this.toks = this.toks.filter((x) => x.t > cut);
    }

    tokenSum() {
        return this.toks.reduce((s, x) => s + x.n, 0);
    }

    /** Waits until a request slot is free under both windows, then claims it. */
    async acquire() {
        if (!this.rpm && !this.tpm) return;
        for (;;) {
            const now = Date.now();
            this.prune(now);
            const reqOver = this.rpm && this.reqs.length >= this.rpm;
            const tokOver = this.tpm && this.tokenSum() >= this.tpm;
            if (!reqOver && !tokOver) {
                this.reqs.push(now);
                return;
            }
            const waits = [];
            if (reqOver) waits.push(this.reqs[0] + this.windowMs - now);
            if (tokOver && this.toks.length) waits.push(this.toks[0].t + this.windowMs - now);
            await sleep(Math.max(100, Math.min(...waits)));
        }
    }

    /** Record tokens actually consumed (known only after the call). */
    recordTokens(n) {
        if (n) this.toks.push({ t: Date.now(), n });
    }
}

const limiters = new Map();

/** The rpm/tpm a provider resolves to (env override -> default -> 0 = unlimited). */
function limitsFor(provider) {
    const up = String(provider).toUpperCase();
    const d = DEFAULTS[provider] || {};
    return {
        rpm: Number(process.env[`${up}_RPM`] ?? d.rpm ?? 0),
        tpm: Number(process.env[`${up}_TPM`] ?? d.tpm ?? 0),
    };
}

function getLimiter(provider) {
    if (!limiters.has(provider)) {
        limiters.set(provider, new Limiter(limitsFor(provider)));
    }
    return limiters.get(provider);
}

module.exports = { Limiter, getLimiter, limitsFor };
