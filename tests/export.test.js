const LeadEnrichmentAgent = require('../src/agent-enrichment');
const {
    mapApolloRow,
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

describe('agent.analyzeRow', () => {
    test('simulated when no LLM key', async () => {
        const agent = new LeadEnrichmentAgent({
            env: { LLM_PROVIDER: 'groq', GROQ_API_KEY: 'your_key_here' },
            logger: quietLogger,
        });
        const res = await agent.analyzeRow({ Website: 'acme.com', 'Company Name': 'Acme', Industry: 'software' });
        expect(res.simulated).toBe(true); // no narrative written
        expect(res.companyName).toBe('Acme');
        // Score is still computed in code without any LLM key (no Salesforce here -> 0).
        expect(res.icpScore).toBe(0);
        expect(res.fitTier).toBe('Disqualified');
        expect(res.sampleEmail).toBe('');
    });

    test('score is code-computed; the LLM score is ignored', async () => {
        // The model returns a wild icpScore (999). Code must ignore it entirely.
        const http = {
            post: jest.fn(async () => ({
                data: { choices: [{ message: { content: JSON.stringify({ icpScore: 999, strengths: ['x'], redFlags: [], keySignals: ['y'], personalizationHook: 'Hello there. Nice.', sampleEmail: 'Subject: Hi\n\nHello.\n\nBest' }) } }] },
            })),
        };
        const agent = new LeadEnrichmentAgent({
            env: { LLM_PROVIDER: 'groq', GROQ_API_KEY: 'gk-real' },
            http,
            logger: quietLogger,
        });
        const res = await agent.analyzeRow(
            // Salesforce +30, Sales Cloud +6, 120 employees +8, $15M revenue +6 = 50
            { Website: 'acme.com', 'Company Name': 'Acme', '# Employees': '120', Industry: 'software', Technologies: 'Salesforce, Salesforce Sales Cloud', 'Annual Revenue': '15000000' },
            { icpDescription: 'software firms', whatWeSell: 'an AI tool' },
        );
        expect(res.simulated).toBe(false);
        expect(res.icpScore).toBe(50); // code score, NOT 999
        expect(res.fitTier).toBe('Tier 3');
        expect(res.recommendedAction).toBe('Nurture');
        expect(res.sampleEmail).toContain('Subject:');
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
                    : JSON.stringify({ strengths: ['a'], redFlags: [], keySignals: ['b'], personalizationHook: 'Hi. There.', sampleEmail: 'Subject: Hi\n\nHello.' });
                return { data: { choices: [{ message: { content } }] } };
            }),
        };
        const agent = new LeadEnrichmentAgent({ env: { LLM_PROVIDER: 'groq', GROQ_API_KEY: 'k' }, http, logger: quietLogger });
        // Salesforce +30, Sales Cloud +6, 120 employees +8 = 44
        const res = await agent.analyzeRow({ Website: 'acme.com', 'Company Name': 'Acme', Industry: 'software', '# Employees': '120', Technologies: 'Salesforce, Salesforce Sales Cloud' });
        expect(res.icpScore).toBe(44); // code-computed, survives the repair round
        expect(res.personalizationHook).toBe('Hi. There.');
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
