const os = require('os');
const path = require('path');

// Point the file store at a throwaway dir BEFORE requiring it (ROOT is read at load).
process.env.DATABASE_URL = '';
process.env.DATA_DIR = path.join(os.tmpdir(), `hardening-${Date.now()}`);
process.env.ROW_DELAY_MS = '0';
// Make per-provider throttles unlimited in tests (no real waiting).
process.env.GROQ_RPM = '0'; process.env.GROQ_TPM = '0';
process.env.GEMINI_RPM = '0'; process.env.GEMINI_TPM = '0';

const store = require('../src/store');
const { runJob, rateLimitInfo, parseRetryAfter } = require('../src/worker');
const { rowIdFor } = require('../src/agent-enrichment');
const { Limiter, limitsFor } = require('../src/rate-limit');

describe('rowIdFor', () => {
    test('stable and domain-driven', () => {
        const a = { Website: 'http://www.acme.com', 'Company Name': 'Acme' };
        expect(rowIdFor(a)).toBe(rowIdFor({ ...a }));
    });
    test('same domain + different name → different id (e.g. two hotels on one brand site)', () => {
        const h1 = { Website: 'marriott.com', 'Company Name': 'La Ville' };
        const h2 = { Website: 'marriott.com', 'Company Name': 'Aloft' };
        expect(rowIdFor(h1)).not.toBe(rowIdFor(h2));
    });
    test('missing domain falls back to name', () => {
        const n1 = { 'Company Name': 'OnlyName' };
        const n2 = { 'Company Name': 'OnlyName' };
        expect(rowIdFor(n1)).toBe(rowIdFor(n2));
        expect(rowIdFor(n1)).not.toBe(rowIdFor({ 'Company Name': 'Different' }));
    });
});

describe('rate-limit classification', () => {
    test('parseRetryAfter: seconds and dates', () => {
        expect(parseRetryAfter('30')).toBe(30);
        expect(parseRetryAfter(undefined)).toBeNull();
        expect(parseRetryAfter('not-a-date')).toBeNull();
    });
    test('short 429 is not daily, long/again-per-day is', () => {
        const mk = (headers, data) => ({ response: { status: 429, headers, data } });
        expect(rateLimitInfo(mk({ 'retry-after': '5' }, {})).daily).toBe(false);
        expect(rateLimitInfo(mk({ 'retry-after': '3600' }, {})).daily).toBe(true);
        expect(rateLimitInfo(mk({}, { error: 'requests per day exceeded' })).daily).toBe(true);
        expect(rateLimitInfo({ response: { status: 500 } })).toBeNull();
    });
});

describe('limitsFor (powers the engine-limits panel)', () => {
    test('uses the provider default when no env override is set', () => {
        expect(limitsFor('openai')).toEqual({ rpm: 50, tpm: 200000 });
    });
    test('env override wins; unknown provider is unlimited (0/0)', () => {
        process.env.TESTPROV_RPM = '7'; process.env.TESTPROV_TPM = '99';
        expect(limitsFor('testprov')).toEqual({ rpm: 7, tpm: 99 });
        delete process.env.TESTPROV_RPM; delete process.env.TESTPROV_TPM;
        expect(limitsFor('testprov')).toEqual({ rpm: 0, tpm: 0 });
    });
});

describe('store idempotency', () => {
    test('getDoneIds tracks only successes; getResults dedupes by rowId (last wins)', () => {
        const pkg = store.createPackage({ name: 'idem' });
        store.setRows(pkg.id, [{ Website: 'a.com', 'Company Name': 'A' }, { Website: 'b.com', 'Company Name': 'B' }]);
        const rows = store.getRows(pkg.id);
        store.appendResult(pkg.id, { rowId: rows[0].__rowId, status: 'error', icpScore: 0 });
        store.appendResult(pkg.id, { rowId: rows[0].__rowId, status: 'done', icpScore: 55 }); // retried → success
        store.appendResult(pkg.id, { rowId: rows[1].__rowId, status: 'error', icpScore: 0 });
        expect(store.getDoneIds(pkg.id).has(rows[0].__rowId)).toBe(true);
        expect(store.getDoneIds(pkg.id).has(rows[1].__rowId)).toBe(false);
        const results = store.getResults(pkg.id);
        expect(results.length).toBe(2); // deduped
        expect(results.find((r) => r.rowId === rows[0].__rowId).icpScore).toBe(55); // last wins
    });
});

describe('worker pause + resume', () => {
    const okResult = () => ({
        domain: 'x', companyName: 'Co', icpScore: 50, fitTier: 'Tier 3', recommendedAction: 'Nurture',
        confidence: 'High', strengths: '', redFlags: '', keySignals: '', personalizationHook: '', reasoning: '',
        totalTokens: 10, latencyMs: 5,
    });
    const dailyErr = () => {
        const e = new Error('rate limited');
        e.response = { status: 429, headers: { 'retry-after': '3600' }, data: { error: 'requests per day' } };
        return e;
    };

    test('pauses on daily cap, keeps finished rows, resume processes only the rest', async () => {
        const pkg = store.createPackage({ name: 'pause', icpDescription: 'x' });
        store.setRows(pkg.id, [
            { Website: 'a.com', 'Company Name': 'A' },
            { Website: 'b.com', 'Company Name': 'B' },
            { Website: 'c.com', 'Company Name': 'C' },
            { Website: 'd.com', 'Company Name': 'D' },
        ]);

        let calls = 0;
        const agentPaused = { provider: 'groq', hasLlmKey: () => true, analyzeRow: async () => { calls += 1; if (calls === 3) throw dailyErr(); return okResult(); } };
        await runJob(pkg.id, { agent: agentPaused });

        let m = store.getPackage(pkg.id);
        expect(m.status).toBe('paused');
        expect(m.done).toBe(2);
        expect(m.resumeAt).toBeTruthy();
        expect(store.getDoneIds(pkg.id).size).toBe(2);

        // Resume: a healthy agent. Must skip the 2 done and finish the other 2.
        let resumeCalls = 0;
        const agentOk = { provider: 'groq', hasLlmKey: () => true, analyzeRow: async () => { resumeCalls += 1; return okResult(); } };
        await runJob(pkg.id, { agent: agentOk });

        m = store.getPackage(pkg.id);
        expect(m.status).toBe('done');
        expect(store.getDoneIds(pkg.id).size).toBe(4);
        expect(resumeCalls).toBe(2); // only the 2 unfinished rows, never re-scored the successes
    });
});

describe('Limiter', () => {
    const okResult = () => ({ icpScore: 50, fitTier: 'Tier 3', totalTokens: 10, latencyMs: 5 });
    test('blocks the (rpm+1)-th request until the window rolls', async () => {
        const lim = new Limiter({ rpm: 2, windowMs: 150 });
        await lim.acquire();
        await lim.acquire();
        const start = Date.now();
        await lim.acquire(); // 3rd must wait ~150ms
        expect(Date.now() - start).toBeGreaterThanOrEqual(90);
    });
    test('unlimited when rpm/tpm are 0', async () => {
        const lim = new Limiter({ rpm: 0, tpm: 0 });
        const start = Date.now();
        for (let i = 0; i < 20; i++) await lim.acquire();
        expect(Date.now() - start).toBeLessThan(50);
    });
});

describe('daily usage', () => {
    test('addUsage accumulates per provider per day', () => {
        const before = store.getUsageToday('groq');
        store.addUsage('groq', 100);
        store.addUsage('groq', 50);
        expect(store.getUsageToday('groq')).toBe(before + 150);
    });
});

describe('provider fallback + budget', () => {
    const okResult = () => ({ companyName: 'Co', icpScore: 50, fitTier: 'Tier 3', recommendedAction: 'Nurture', confidence: 'High', strengths: '', redFlags: '', keySignals: '', personalizationHook: '', reasoning: '', totalTokens: 10, latencyMs: 5 });
    const dailyErr = () => { const e = new Error('rl'); e.response = { status: 429, headers: { 'retry-after': '3600' }, data: { error: 'requests per day' } }; return e; };
    const twoRows = (pkgName) => {
        const pkg = store.createPackage({ name: pkgName, icpDescription: 'x' });
        store.setRows(pkg.id, [{ Website: 'a.com', 'Company Name': 'A' }, { Website: 'b.com', 'Company Name': 'B' }]);
        return pkg;
    };

    test('falls back to the second provider when the first is daily-capped', async () => {
        const pkg = twoRows('fallback');
        const groq = { provider: 'groq', agent: { provider: 'groq', hasLlmKey: () => true, analyzeRow: async () => { throw dailyErr(); } } };
        const gemini = { provider: 'gemini', agent: { provider: 'gemini', hasLlmKey: () => true, analyzeRow: async () => okResult() } };
        await runJob(pkg.id, { agents: [groq, gemini] });
        const m = store.getPackage(pkg.id);
        expect(m.status).toBe('done');
        const results = store.getResults(pkg.id);
        expect(results.every((r) => r.provider === 'gemini' && r.status === 'done')).toBe(true);
    });

    test('pauses when every provider is daily-capped', async () => {
        const pkg = twoRows('allcapped');
        const fail = (p) => ({ provider: p, agent: { provider: p, hasLlmKey: () => true, analyzeRow: async () => { throw dailyErr(); } } });
        await runJob(pkg.id, { agents: [fail('groq'), fail('gemini')] });
        const m = store.getPackage(pkg.id);
        expect(m.status).toBe('paused');
        expect(m.done).toBe(0);
        expect(m.resumeAt).toBeTruthy();
    });

    test('daily token budget pauses the only provider', async () => {
        process.env.DAILY_TOKEN_BUDGET = '10';
        try {
            store.addUsage('groq', 999); // already over budget today
            const pkg = twoRows('budget');
            const groq = { provider: 'groq', agent: { provider: 'groq', hasLlmKey: () => true, analyzeRow: async () => okResult() } };
            await runJob(pkg.id, { agents: [groq] });
            const m = store.getPackage(pkg.id);
            expect(m.status).toBe('paused');
            expect(m.done).toBe(0);
        } finally {
            delete process.env.DAILY_TOKEN_BUDGET;
        }
    });
});
