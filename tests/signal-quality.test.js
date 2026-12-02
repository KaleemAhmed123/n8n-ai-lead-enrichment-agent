const { mapApolloRow } = require('../src/agent-enrichment');
const { extractFeatures, phoneCountry, phoneMatchesCountry } = require('../src/features');

// A row shaped like a real Apollo "Salesforce users" export.
const REAL_ROW = {
    'Company Name': 'Astrea Example',
    Website: 'example.ae',
    '# Employees': '220',
    Industry: 'information technology',
    'Annual Revenue': '45000000',
    Technologies: 'Azure Front Door, Salesforce, Salesforce Sales Cloud, Salesforce Service Cloud, Pardot, Microsoft 365',
    Keywords: 'crm, cloud',
    'Company Phone': '+971 4 883 7477',
    'Company Country': 'United Arab Emirates',
    'Account Stage': 'Cold',
    'Account Owner': 'nabeel@astreait.com',
    'Short Description': 'A systems integrator.',
};

describe('phoneCountry', () => {
    test('reads the dial code (longest prefix wins)', () => {
        expect(phoneCountry('+971 4 883 7477')).toBe('United Arab Emirates');
        expect(phoneCountry('+1 650 555 0100')).toBe('United States');
        expect(phoneCountry('+44 20 7946 0000')).toBe('United Kingdom');
        expect(phoneCountry('+358 4 123')).toBe('Finland'); // 3 vs 2-digit: 358 not 35
    });
    test('local or missing numbers give null', () => {
        expect(phoneCountry('02222 334455')).toBeNull(); // no +
        expect(phoneCountry('')).toBeNull();
        expect(phoneCountry(null)).toBeNull();
    });
});

describe('phoneMatchesCountry', () => {
    test('+1 matches both US and Canada', () => {
        expect(phoneMatchesCountry('United States', 'Canada')).toBe(true);
        expect(phoneMatchesCountry('United States', 'United States')).toBe(true);
    });
    test('unknown side -> null (cannot decide offshore)', () => {
        expect(phoneMatchesCountry(null, 'United Arab Emirates')).toBeNull();
        expect(phoneMatchesCountry('Finland', null)).toBeNull();
    });
});

describe('extractFeatures', () => {
    const f = extractFeatures(mapApolloRow(REAL_ROW));

    test('detects Salesforce and its products from Technologies', () => {
        expect(f.usesSalesforce).toBe(true);
        expect(f.salesforceProducts).toEqual(expect.arrayContaining(['Sales Cloud', 'Service Cloud', 'Pardot']));
    });

    test('dualCrm is false with only Salesforce present', () => {
        expect(f.otherCrm).toEqual([]);
        expect(f.dualCrm).toBe(false);
    });

    test('dualCrm true when Salesforce AND another CRM appear', () => {
        const g = extractFeatures(mapApolloRow({
            ...REAL_ROW,
            Technologies: 'Salesforce, Microsoft Dynamics 365, HubSpot',
        }));
        expect(g.dualCrm).toBe(true);
        expect(g.otherCrm).toEqual(expect.arrayContaining(['Dynamics', 'HubSpot']));
    });

    test('dualCrm can be found via the Keywords column too', () => {
        const g = extractFeatures(mapApolloRow({
            ...REAL_ROW,
            Technologies: 'Salesforce',
            Keywords: 'uses hubspot for marketing',
        }));
        expect(g.dualCrm).toBe(true);
    });

    test('authorityGeo + not offshore when phone country matches company country', () => {
        expect(f.authorityGeo).toBe('United Arab Emirates');
        expect(f.authorityOffshore).toBe(false);
    });

    test('authorityOffshore true when phone country differs from company country', () => {
        const g = extractFeatures(mapApolloRow({
            ...REAL_ROW,
            'Company Phone': '+1 212 555 0100',
            'Company Country': 'United Arab Emirates',
        }));
        expect(g.authorityOffshore).toBe(true);
        expect(g.recommendedTask).toMatch(/group CRM owner in United States/);
    });

    test('already-owned lead is flagged for coordination, not cold-pitch', () => {
        expect(f.alreadyOwned).toBe(true);
        expect(f.recommendedTask).toMatch(/Already in CRM, owned by nabeel@astreait.com/);
    });

    test('is deterministic: same facts -> identical features', () => {
        const a = extractFeatures(mapApolloRow(REAL_ROW));
        const b = extractFeatures(mapApolloRow(REAL_ROW));
        expect(a).toEqual(b);
    });

    test('empty row does not throw and yields safe defaults', () => {
        const g = extractFeatures(mapApolloRow({}));
        expect(g.usesSalesforce).toBe(false);
        expect(g.authorityGeo).toBeNull();
        expect(g.authorityOffshore).toBe(false);
        expect(g.recommendedTask).toBeNull();
    });
});
