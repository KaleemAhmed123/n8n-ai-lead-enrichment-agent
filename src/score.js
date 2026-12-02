/**
 * Rule-based ICP score. Deterministic: features + facts in -> the same
 * { icpScore, reasons } out, every time. No LLM, no network, no randomness.
 * This is the ONLY place the score is decided — the model never sets it.
 *
 * Seller context: a Salesforce implementation/managed-services partner. So fit
 * rises with Salesforce footprint, a messy/dual CRM estate (consolidation work),
 * marketing-automation tooling, company size and buying intent.
 *
 * WEIGHTS is a plain config object so the scoring is tunable without touching
 * the logic. Tweak numbers here; the reasons[] explain each contribution.
 */

const WEIGHTS = {
    usesSalesforce: 30, // core: they already run Salesforce
    salesforceProductEach: 6, // depth of the Salesforce estate
    salesforceProductCap: 18,
    dualCrm: 15, // Salesforce + another CRM => consolidation/integration opportunity
    marketingStack: 8, // marketing automation => Pardot/Marketing Cloud services
    integrationEach: 2, // per tool beyond 3 in the estate
    integrationCap: 10,
    headcountMid: 8, // >= 50 employees
    headcountLarge: 4, // >= 200 (added on top of mid)
    revenue: 6, // >= $5M annual revenue
    intent: 8, // active buying-intent signal in the export
    thinCap: 40, // <3 real data fields -> score cannot exceed this
};

const REVENUE_FLOOR = 5e6;

/** "45M" / "2.1B" / "900K" -> a number, or null. */
function revToNumber(s) {
    if (s === null || s === undefined) return null;
    const m = String(s).match(/([\d.]+)\s*([kmb]?)/i);
    if (!m) return null;
    let n = parseFloat(m[1]);
    if (!Number.isFinite(n)) return null;
    const unit = m[2].toUpperCase();
    if (unit === 'K') n *= 1e3;
    else if (unit === 'M') n *= 1e6;
    else if (unit === 'B') n *= 1e9;
    return n;
}

/** Count of real data fields present (drives the thin-data cap). */
function realFieldCount(facts = {}) {
    return [
        facts.name, facts.industry, facts.headcount, facts.revenueRange,
        facts.description,
        Array.isArray(facts.keywords) && facts.keywords.length,
        Array.isArray(facts.technologies) && facts.technologies.length,
    ].filter(Boolean).length;
}

/**
 * @param {object} features  from extractFeatures()
 * @param {object} facts     from mapApolloRow()
 * @returns {{icpScore:number, reasons:string[], thin:boolean}}
 */
function scoreLead(features = {}, facts = {}) {
    let score = 0;
    const reasons = [];
    const add = (pts, why) => { score += pts; reasons.push(`${why} (+${pts})`); };

    if (features.usesSalesforce) {
        add(WEIGHTS.usesSalesforce, 'Runs Salesforce [Technologies] — core fit');

        const n = Array.isArray(features.salesforceProducts) ? features.salesforceProducts.length : 0;
        if (n > 0) {
            const pts = Math.min(WEIGHTS.salesforceProductCap, n * WEIGHTS.salesforceProductEach);
            add(pts, `${n} Salesforce product(s): ${features.salesforceProducts.join(', ')} [Technologies]`);
        }
    }

    if (features.dualCrm) {
        add(WEIGHTS.dualCrm, `Dual CRM — Salesforce + ${features.otherCrm.join('/')} — consolidation opportunity`);
    }

    if (Array.isArray(features.marketingStack) && features.marketingStack.length) {
        add(WEIGHTS.marketingStack, `Marketing automation: ${features.marketingStack.join(', ')}`);
    }

    const surface = Array.isArray(features.integrationSurface) ? features.integrationSurface.length : 0;
    if (surface > 3) {
        const pts = Math.min(WEIGHTS.integrationCap, (surface - 3) * WEIGHTS.integrationEach);
        add(pts, `Broad tech estate (${surface} tools) — integration surface`);
    }

    if (Number.isFinite(facts.headcount)) {
        if (facts.headcount >= 50) add(WEIGHTS.headcountMid, `${facts.headcount} employees [# Employees]`);
        if (facts.headcount >= 200) add(WEIGHTS.headcountLarge, 'Enterprise-scale headcount (200+)');
    }

    const rev = revToNumber(facts.revenueRange);
    if (rev !== null && rev >= REVENUE_FLOOR) {
        add(WEIGHTS.revenue, `Revenue ${facts.revenueRange} [Annual Revenue]`);
    }

    if (facts.intentTopic) {
        add(WEIGHTS.intent, `Active intent: ${facts.intentTopic} [Primary Intent Topic]`);
    }

    // Thin data -> cannot look like a hot lead. Cap and say so.
    const thin = realFieldCount(facts) < 3;
    if (thin && score > WEIGHTS.thinCap) {
        reasons.push(`Thin data (<3 real fields) — score capped at ${WEIGHTS.thinCap}`);
        score = WEIGHTS.thinCap;
    }

    const icpScore = Math.min(100, Math.max(0, Math.round(score)));
    return { icpScore, reasons, thin };
}

module.exports = { scoreLead, revToNumber, realFieldCount, WEIGHTS };
