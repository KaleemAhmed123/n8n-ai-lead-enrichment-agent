/**
 * Derived features over mapApolloRow facts. Pure, deterministic: no LLM, no
 * network, no clock, no randomness. Same facts in -> same features out.
 *
 * These feed src/score.js (the code-computed ICP score) and the LLM narrative
 * context. The LLM never computes any of this; it only reads it.
 */

// Salesforce product families we can read off the Technologies column.
// label = what we call it; match = substrings (lowercased) that identify it.
const SF_PRODUCTS = [
    { label: 'Sales Cloud', match: ['sales cloud'] },
    { label: 'Service Cloud', match: ['service cloud', 'salesforce desk'] },
    { label: 'Marketing Cloud', match: ['marketing cloud', 'journey builder', 'email studio', 'audience studio'] },
    { label: 'Pardot', match: ['pardot', 'account engagement'] },
    { label: 'Commerce Cloud', match: ['commerce cloud'] },
    { label: 'Experience Cloud', match: ['experience cloud', 'community cloud'] },
    { label: 'CPQ', match: ['cpq'] },
    { label: 'Platform', match: ['salesforce platform', 'lightning', 'web-to-lead'] },
    { label: 'CDP', match: ['customer data platform', 'salesforce dmp'] },
];

// Other CRMs (for dualCrm). Salesforce is handled separately.
const OTHER_CRM = [
    { label: 'Dynamics', match: ['dynamics'] },
    { label: 'HubSpot', match: ['hubspot'] },
    { label: 'Zoho', match: ['zoho'] },
];

// Marketing-automation tools (marketingStack), beyond Salesforce's own.
const MARKETING_TOOLS = [
    { label: 'Marketo', match: ['marketo'] },
    { label: 'HubSpot Marketing', match: ['hubspot marketing', 'marketing hub'] },
    { label: 'Pardot', match: ['pardot', 'account engagement'] },
    { label: 'Mailchimp', match: ['mailchimp'] },
    { label: 'Eloqua', match: ['eloqua'] },
    { label: 'Dynamics Marketing', match: ['dynamics 365 marketing'] },
];

// Phone dial code -> company-country name (Apollo's spelling). Longest prefix wins.
// ponytail: hand-rolled table of the codes our lists actually carry + common ones;
// add rows as new regions appear. '1' is US/Canada-ambiguous, handled in phoneCountry().
const DIAL_CODES = {
    1: 'United States', 7: 'Russia', 20: 'Egypt', 27: 'South Africa', 30: 'Greece',
    31: 'Netherlands', 32: 'Belgium', 33: 'France', 34: 'Spain', 36: 'Hungary',
    39: 'Italy', 40: 'Romania', 41: 'Switzerland', 43: 'Austria', 44: 'United Kingdom',
    45: 'Denmark', 46: 'Sweden', 47: 'Norway', 48: 'Poland', 49: 'Germany',
    52: 'Mexico', 54: 'Argentina', 55: 'Brazil', 56: 'Chile', 57: 'Colombia',
    58: 'Venezuela', 60: 'Malaysia', 61: 'Australia', 62: 'Indonesia', 63: 'Philippines',
    64: 'New Zealand', 65: 'Singapore', 66: 'Thailand', 81: 'Japan', 82: 'South Korea',
    84: 'Vietnam', 86: 'China', 90: 'Turkey', 91: 'India', 92: 'Pakistan', 94: 'Sri Lanka',
    212: 'Morocco', 213: 'Algeria', 216: 'Tunisia', 233: 'Ghana', 234: 'Nigeria',
    251: 'Ethiopia', 254: 'Kenya', 351: 'Portugal', 352: 'Luxembourg', 353: 'Ireland',
    356: 'Malta', 357: 'Cyprus', 358: 'Finland', 359: 'Bulgaria', 370: 'Lithuania',
    371: 'Latvia', 372: 'Estonia', 380: 'Ukraine', 385: 'Croatia', 386: 'Slovenia',
    420: 'Czechia', 421: 'Slovakia', 852: 'Hong Kong', 855: 'Cambodia', 856: 'Laos',
    880: 'Bangladesh', 886: 'Taiwan', 961: 'Lebanon', 962: 'Jordan', 964: 'Iraq',
    965: 'Kuwait', 966: 'Saudi Arabia', 968: 'Oman', 971: 'United Arab Emirates',
    972: 'Israel', 973: 'Bahrain', 974: 'Qatar', 977: 'Nepal', 994: 'Azerbaijan',
    995: 'Georgia', 998: 'Uzbekistan',
};

/** Country name from a phone number's dial code, or null if unknown/local. */
function phoneCountry(phone) {
    if (typeof phone !== 'string') return null;
    const s = phone.trim();
    if (!s.startsWith('+')) return null; // local/ambiguous number, no reliable code
    const digits = s.slice(1).replace(/\D/g, '');
    if (!digits) return null;
    for (const len of [3, 2, 1]) {
        const code = Number(digits.slice(0, len));
        if (DIAL_CODES[code]) return DIAL_CODES[code];
    }
    return null;
}

/** US and Canada share +1; treat either company country as a match for code 1. */
function phoneMatchesCountry(phoneCtry, companyCtry) {
    if (!phoneCtry || !companyCtry) return null; // unknown -> can't decide offshore
    const a = phoneCtry.toLowerCase();
    const b = companyCtry.toLowerCase();
    if (a === b) return true;
    if (a === 'united states' && (b === 'canada' || b === 'united states')) return true;
    return false;
}

/** Lowercased haystack of all tech + keyword strings, for substring matching. */
function haystack(facts) {
    const tech = Array.isArray(facts.technologies) ? facts.technologies : [];
    const kw = Array.isArray(facts.keywords) ? facts.keywords : [];
    return [...tech, ...kw].join(' | ').toLowerCase();
}

/** Labels from a catalog whose any match substring appears in the haystack. */
function detect(catalog, hay) {
    return catalog.filter((c) => c.match.some((m) => hay.includes(m))).map((c) => c.label);
}

/**
 * @param {object} facts  Output of mapApolloRow (includes technologies, keywords,
 *                        country, companyPhone, accountStage, accountOwner).
 * @returns {object} derived features (all deterministic).
 */
function extractFeatures(facts = {}) {
    const hay = haystack(facts);
    const usesSalesforce = hay.includes('salesforce');
    const salesforceProducts = detect(SF_PRODUCTS, hay);
    const otherCrm = detect(OTHER_CRM, hay);
    const marketingStack = detect(MARKETING_TOOLS, hay);
    const dualCrm = usesSalesforce && otherCrm.length > 0;

    const integrationSurface = Array.isArray(facts.technologies)
        ? facts.technologies.slice(0, 25) : [];

    const authorityGeo = phoneCountry(facts.companyPhone);
    const companyCountry = facts.country || null;
    const match = phoneMatchesCountry(authorityGeo, companyCountry);
    const authorityOffshore = match === false; // true only when both known AND differ

    const accountStage = facts.accountStage || null;
    const accountOwner = facts.accountOwner || null;
    const alreadyOwned = Boolean(accountOwner); // in CRM and assigned -> don't cold-pitch

    // CRM-dedup / decision-maker task(s). Both can apply to one lead, so collect
    // every relevant line rather than picking one.
    const tasks = [];
    if (alreadyOwned) {
        tasks.push(`Already in CRM, owned by ${accountOwner}${accountStage ? ` (stage: ${accountStage})` : ''}. Coordinate with the owner; do not re-cold-pitch.`);
    }
    if (authorityOffshore && authorityGeo) {
        tasks.push(`Decision-maker likely offshore (phone in ${authorityGeo}, company in ${companyCountry}). Find the group CRM owner in ${authorityGeo}.`);
    }
    const recommendedTask = tasks.length ? tasks.join(' ') : null;

    return {
        usesSalesforce,
        salesforceProducts,
        otherCrm,
        dualCrm,
        marketingStack,
        integrationSurface,
        authorityGeo,
        companyCountry,
        authorityOffshore,
        accountStage,
        accountOwner,
        alreadyOwned,
        recommendedTask,
    };
}

module.exports = { extractFeatures, phoneCountry, phoneMatchesCountry };
