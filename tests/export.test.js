const LeadEnrichmentAgent = require('../src/agent-enrichment');
const {
    mapApolloRow,
    validateInsightOutput,
    actionFromScore,
    confidenceFromFacts,
} = require('../src/agent-enrichment');

const quietLogger = { log: () => {}, warn: () => {}, error: () => {} };

describe('mapApolloRow', () => {
    test('maps varied Apollo headers to facts', () => {
        const f = mapApolloRow({
            Website: 'http://www.acme.com/pricing',
            'Company Name': 'Acme',
            '# Employees': '120',
            'Annual Revenue': '15000000',
            Industry: 'software',
            Keywords: 'a, b, c',
            Technologies: 'HubSpot, Salesforce',
            'Short Description': 'Builds things.',
            'Primary Intent Topic': 'CRM',
        });
        expect(f.domain).toBe('acme.com');
        expect(f.name).toBe('Acme');
        expect(f.headcount).toBe(120);
        expect(f.revenueRange).toBe('15M');
        expect(f.keywords).toEqual(['a', 'b', 'c']);
        expect(f.intentTopic).toBe('CRM');
    });

    test('missing columns become null/empty, not errors', () => {
        const f = mapApolloRow({ Website: 'x.io' });
        expect(f.domain).toBe('x.io');
        expect(f.name).toBeNull();
        expect(f.headcount).toBeNull();
        expect(f.revenueRange).toBeNull();
        expect(f.keywords).toEqual([]);
    });
});

describe('derived fields', () => {
    test('actionFromScore thresholds', () => {
        expect(actionFromScore(60)).toBe('Pursue');
        expect(actionFromScore(59)).toBe('Nurture');
        expect(actionFromScore(40)).toBe('Nurture');
        expect(actionFromScore(39)).toBe('Skip');
    });

    test('confidence rises with data richness', () => {
        expect(confidenceFromFacts({ name: 'A' })).toBe('Low');
        expect(confidenceFromFacts({ name: 'A', industry: 'x', headcount: 10 })).toBe('Medium');
        expect(confidenceFromFacts({
            name: 'A', industry: 'x', headcount: 10, revenueRange: '5M',
            description: 'd', keywords: ['k'],
        })).toBe('High');
    });
});

describe('validateInsightOutput', () => {
    test('clamps score, derives tier/action, joins list fields', () => {
        const out = validateInsightOutput(
            { icpScore: 87.6, strengths: ['fast', 'cheap'], redFlags: 'small', keySignals: ['uses HubSpot'], personalizationHook: 'Hi.  There.', reasoning: 'Good.' },
            { name: 'A', industry: 'x', headcount: 10, revenueRange: '5M', description: 'd', keywords: ['k'] },
        );
        expect(out.icpScore).toBe(88);
        expect(out.fitTier).toBe('Tier 1');
        expect(out.recommendedAction).toBe('Pursue');
        expect(out.confidence).toBe('High');
        expect(out.strengths).toBe('fast; cheap');
        expect(out.redFlags).toBe('small');
        expect(out.personalizationHook).toBe('Hi. There.');
    });

    test('throws on non-numeric score', () => {
        expect(() => validateInsightOutput({ icpScore: 'nope' }, {})).toThrow(/icpScore/);
    });
});

describe('agent.analyzeRow', () => {
    test('simulated when no LLM key', async () => {
        const agent = new LeadEnrichmentAgent({
            env: { LLM_PROVIDER: 'groq', GROQ_API_KEY: 'your_key_here' },
            logger: quietLogger,
        });
        const res = await agent.analyzeRow({ Website: 'acme.com', 'Company Name': 'Acme', Industry: 'software' });
        expect(res.simulated).toBe(true);
        expect(res.fitTier).toBe('Unscored');
        expect(res.companyName).toBe('Acme');
    });

    test('scores a row via the LLM when a key is set', async () => {
        const http = {
            post: jest.fn(async () => ({
                data: { choices: [{ message: { content: JSON.stringify({ icpScore: 72, strengths: ['x'], redFlags: [], keySignals: ['y'], personalizationHook: 'Hello.', reasoning: 'Fits.' }) } }] },
            })),
        };
        const agent = new LeadEnrichmentAgent({
            env: { LLM_PROVIDER: 'groq', GROQ_API_KEY: 'gk-real' },
            http,
            logger: quietLogger,
        });
        const res = await agent.analyzeRow(
            { Website: 'acme.com', 'Company Name': 'Acme', '# Employees': '120', Industry: 'software' },
            { icpDescription: 'software firms', whatWeSell: 'an AI tool' },
        );
        expect(res.simulated).toBe(false);
        expect(res.icpScore).toBe(72);
        expect(res.fitTier).toBe('Tier 2');
        expect(res.recommendedAction).toBe('Pursue');
        expect(http.post).toHaveBeenCalledWith(
            'https://api.groq.com/openai/v1/chat/completions',
            expect.objectContaining({ model: expect.any(String) }),
            expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer gk-real' }) }),
        );
    });

    test('sends a system message and the data as a user message', async () => {
        const http = {
            post: jest.fn(async () => ({ data: { choices: [{ message: { content: JSON.stringify({ icpScore: 50, strengths: [], redFlags: [], keySignals: [], personalizationHook: 'Hi.', reasoning: 'ok' }) } }] } })),
        };
        const agent = new LeadEnrichmentAgent({ env: { LLM_PROVIDER: 'groq', GROQ_API_KEY: 'k' }, http, logger: quietLogger });
        await agent.analyzeRow({ Website: 'acme.com', 'Company Name': 'Acme' });
        const body = http.post.mock.calls[0][1];
        expect(body.messages[0].role).toBe('system');
        expect(body.messages[1].role).toBe('user');
        expect(body.messages[1].content).toContain('Acme'); // data in the user turn
    });

    test('repairs one bad-JSON reply then succeeds (one retry)', async () => {
        let n = 0;
        const http = {
            post: jest.fn(async () => {
                n += 1;
                const content = n === 1
                    ? 'Sure, here is the analysis without any JSON.'
                    : JSON.stringify({ icpScore: 70, strengths: ['a'], redFlags: [], keySignals: ['b'], personalizationHook: 'Hi.', reasoning: 'Fits.' });
                return { data: { choices: [{ message: { content } }] } };
            }),
        };
        const agent = new LeadEnrichmentAgent({ env: { LLM_PROVIDER: 'groq', GROQ_API_KEY: 'k' }, http, logger: quietLogger });
        const res = await agent.analyzeRow({ Website: 'acme.com', 'Company Name': 'Acme', Industry: 'software' });
        expect(res.icpScore).toBe(70);
        expect(http.post).toHaveBeenCalledTimes(2);
    });

    test('does NOT retry on a rate-limit error (bubbles for the worker)', async () => {
        const http = {
            post: jest.fn(async () => { const e = new Error('rate'); e.response = { status: 429, headers: {}, data: {} }; throw e; }),
        };
        const agent = new LeadEnrichmentAgent({ env: { LLM_PROVIDER: 'groq', GROQ_API_KEY: 'k' }, http, logger: quietLogger });
        await expect(agent.analyzeRow({ Website: 'acme.com', 'Company Name': 'Acme' })).rejects.toThrow();
        expect(http.post).toHaveBeenCalledTimes(1);
    });
});
