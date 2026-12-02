/**
 * File-based store for packages (outreach plans) and their results.
 * One folder per package under DATA_DIR. Append-only results (resumable).
 *
 * ponytail: files, not a DB. Swapped for Supabase at the deploy step — the
 * API/worker only touch this module, so the swap stays local to here.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { rowIdFor } = require('./agent-enrichment');

const ROOT = process.env.DATA_DIR || path.join(process.cwd(), 'data', 'packages');

const dir = (id) => path.join(ROOT, id);
const metaPath = (id) => path.join(dir(id), 'meta.json');
const rowsPath = (id) => path.join(dir(id), 'rows.json');
const resultsPath = (id) => path.join(dir(id), 'results.jsonl');

function writeMeta(meta) {
    fs.mkdirSync(dir(meta.id), { recursive: true });
    fs.writeFileSync(metaPath(meta.id), JSON.stringify(meta, null, 2));
    return meta;
}

function createPackage({ name, icpDescription, whatWeSell, extraContext } = {}) {
    const id = crypto.randomUUID();
    return writeMeta({
        id,
        name: (name && String(name).trim()) || 'Untitled package',
        icpDescription: icpDescription || '',
        whatWeSell: whatWeSell || '',
        extraContext: extraContext || '',
        status: 'new', // new -> uploaded -> running -> done
        total: 0,
        done: 0,
        createdAt: new Date().toISOString(),
    });
}

function getPackage(id) {
    try {
        return JSON.parse(fs.readFileSync(metaPath(id), 'utf8'));
    } catch (_) {
        return null;
    }
}

function updatePackage(id, patch) {
    const m = getPackage(id);
    if (!m) return null;
    return writeMeta({ ...m, ...patch });
}

function listPackages() {
    if (!fs.existsSync(ROOT)) return [];
    return fs.readdirSync(ROOT)
        .map(getPackage)
        .filter(Boolean)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function setRows(id, rows) {
    // Attach a stable id to each row so resume/re-run is idempotent.
    const withIds = rows.map((r) => ({ ...r, __rowId: rowIdFor(r) }));
    fs.writeFileSync(rowsPath(id), JSON.stringify(withIds));
    updatePackage(id, { total: withIds.length, done: 0, errors: 0, status: 'uploaded', resumeAt: null, pauseReason: null });
    // Clear any previous results on a fresh upload.
    if (fs.existsSync(resultsPath(id))) fs.unlinkSync(resultsPath(id));
    return withIds.length;
}

function getRows(id) {
    try {
        return JSON.parse(fs.readFileSync(rowsPath(id), 'utf8'));
    } catch (_) {
        return [];
    }
}

function appendResult(id, result) {
    fs.appendFileSync(resultsPath(id), JSON.stringify(result) + '\n');
}

function readResultLines(id) {
    try {
        return fs.readFileSync(resultsPath(id), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    } catch (_) {
        return [];
    }
}

/** Latest result per row (deduped by rowId; last write wins). Partial/paused-safe. */
function getResults(id) {
    const byId = new Map();
    readResultLines(id).forEach((r, i) => byId.set(r.rowId || `__${i}`, r));
    return [...byId.values()];
}

/** Set of rowIds whose latest result is a success — these are never re-scored. */
function getDoneIds(id) {
    const last = new Map();
    readResultLines(id).forEach((r) => { if (r.rowId) last.set(r.rowId, r.status); });
    const done = new Set();
    for (const [rid, status] of last) if (status === 'done') done.add(rid);
    return done;
}

// ---- Daily token usage per provider (for the daily-budget auto-pause) ----
const USAGE_PATH = path.join(path.dirname(ROOT), 'usage.json');
const todayKey = () => new Date().toISOString().slice(0, 10);

function readUsage() {
    try {
        return JSON.parse(fs.readFileSync(USAGE_PATH, 'utf8'));
    } catch (_) {
        return {};
    }
}

/** Adds tokens to today's running total for a provider; returns the new total. */
function addUsage(provider, tokens) {
    const u = readUsage();
    const k = `${provider}:${todayKey()}`;
    u[k] = (u[k] || 0) + (tokens || 0);
    fs.mkdirSync(path.dirname(USAGE_PATH), { recursive: true });
    fs.writeFileSync(USAGE_PATH, JSON.stringify(u));
    return u[k];
}

function getUsageToday(provider) {
    return readUsage()[`${provider}:${todayKey()}`] || 0;
}

function saveProgress(id, result, patch) {
    appendResult(id, result);
    if (result.provider) addUsage(result.provider, result.totalTokens);
    updatePackage(id, patch);
}

module.exports = {
    saveProgress, withJobLock: (_id, work) => work(),
    createPackage, getPackage, updatePackage, listPackages,
    setRows, getRows, appendResult, getResults, getDoneIds,
    addUsage, getUsageToday,
};
