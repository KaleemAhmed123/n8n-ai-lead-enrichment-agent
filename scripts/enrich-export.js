/**
 * Processes an Apollo export (CSV or XLSX) one row at a time through the AI
 * insight scorer and appends each result to a CSV as it finishes.
 *
 * Usage:  node scripts/enrich-export.js <file.csv|.xlsx>
 * Env:    ICP_DESCRIPTION, WHAT_WE_SELL, EXTRA_CONTEXT  (the package's inputs)
 *         OUTPUT_CSV (default export-results.csv), ROW_DELAY_MS (default 1200)
 *
 * Sequential with a small delay keeps us inside Groq's free rate limits.
 * Results are written per row, so a crash leaves finished rows on disk.
 */
const fs = require('fs');
require('dotenv').config();
const LeadEnrichmentAgent = require('../src/agent-enrichment');
const { csvCell } = require('../src/agent-enrichment');
const { readRows, COLUMNS } = require('../src/parse-export');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
    const file = process.argv[2];
    if (!file) {
        console.error('Usage: node scripts/enrich-export.js <file.csv|.xlsx>');
        process.exit(1);
    }
    let rows = readRows(file, file);
    const limit = Number(process.env.ROW_LIMIT || 0);
    if (limit > 0) rows = rows.slice(0, limit);
    const agent = new LeadEnrichmentAgent();
    const context = {
        icpDescription: process.env.ICP_DESCRIPTION,
        whatWeSell: process.env.WHAT_WE_SELL,
        extraContext: process.env.EXTRA_CONTEXT,
    };
    const out = process.env.OUTPUT_CSV || 'export-results.csv';
    const delayMs = Number(process.env.ROW_DELAY_MS || 1200);

    fs.writeFileSync(out, COLUMNS.join(',') + '\n');
    console.log(`Processing ${rows.length} row(s) -> ${out}  (provider: ${agent.provider}, key: ${agent.hasLlmKey() ? 'yes' : 'no/simulated'})`);

    for (let i = 0; i < rows.length; i++) {
        try {
            const res = await agent.analyzeRow(rows[i], context);
            fs.appendFileSync(out, COLUMNS.map((c) => csvCell(res[c])).join(',') + '\n');
            console.log(`[${i + 1}/${rows.length}] ${res.companyName || res.domain || '?'} -> ${res.icpScore} ${res.fitTier} / ${res.recommendedAction} (${res.confidence})`);
        } catch (err) {
            console.warn(`[${i + 1}/${rows.length}] failed: ${err.message}`);
        }
        if (i < rows.length - 1) await sleep(delayMs);
    }
    console.log('Done.');
}

main().catch((err) => {
    console.error('[enrich-export]', err.message);
    process.exitCode = 1;
});
