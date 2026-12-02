/**
 * Shared Apollo-export reader. Accepts a file path (CLI) or a Buffer (upload).
 * Returns an array of row objects keyed by the export's header names.
 */
const fs = require('fs');
const path = require('path');
const { parse } = require('csv-parse/sync');
const XLSX = require('xlsx');

// Column order for the results CSV/export.
const COLUMNS = [
    'enrichedAt', 'domain', 'companyName', 'industry', 'headcount', 'estimatedRevenue',
    'intentTopic', 'icpScore', 'fitTier', 'recommendedAction', 'confidence',
    'salesforceProducts', 'dualCrm', 'authorityGeo', 'authorityOffshore',
    'accountStage', 'accountOwner', 'recommendedTask',
    'strengths', 'redFlags', 'keySignals', 'personalizationHook', 'sampleEmail', 'reasoning', 'simulated',
];

/** @param {string|Buffer} input  @param {string} nameOrExt  file name or extension (picks CSV vs XLSX) */
function readRows(input, nameOrExt = '') {
    const ext = (path.extname(nameOrExt) || nameOrExt).toLowerCase();
    if (ext.includes('xls')) {
        const wb = Buffer.isBuffer(input) ? XLSX.read(input, { type: 'buffer' }) : XLSX.readFile(input);
        return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
    }
    const text = Buffer.isBuffer(input) ? input.toString('utf8') : fs.readFileSync(input, 'utf8');
    return parse(text, { columns: true, skip_empty_lines: true, bom: true, relax_quotes: true, trim: true });
}

module.exports = { readRows, COLUMNS };
