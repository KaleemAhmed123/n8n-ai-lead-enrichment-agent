/**
 * Backend API for the Apollo-export intelligence tool.
 * Packages -> upload -> run (background worker) -> poll progress -> results -> export.
 *
 * Uses Postgres when DATABASE_URL is configured.
 */
const express = require('express');
const multer = require('multer');
const cors = require('cors');
const platformPort = process.env.PORT;
require('dotenv').config();
const store = require('./store');
const { runJob, resumePending, buildPool } = require('./worker');
const { limitsFor } = require('./rate-limit');
const { readRows, COLUMNS } = require('./parse-export');
const { csvCell } = require('./agent-enrichment');
const logger = require('./logger');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

// Express 4 does not forward rejected promises to its error middleware.
const route = handler => (req, res, next) => handler(req, res).catch(next);

function createApp() {
    const app = express();
    // Allow the deployed frontend (set CORS_ORIGIN to your Vercel URL); open in dev.
    app.use(cors({ origin: process.env.CORS_ORIGIN || true }));
    app.use(express.json());

    // Request log: method, path, status, duration. No bodies/query (avoid logging PII).
    app.use((req, res, next) => {
        const start = Date.now();
        res.on('finish', () => logger.info('http', { method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - start }));
        next();
    });

    // Public health check (no auth) — the host's probe can't send the password.
    app.get('/health', (req, res) => res.json({ ok: true }));

    // Optional shared-password gate (set APP_PASSWORD to enable). Header: x-app-password.
    const PASSWORD = process.env.APP_PASSWORD;
    app.use('/api', (req, res, next) => {
        if (!PASSWORD) return next();
        if (req.get('x-app-password') === PASSWORD) return next();
        return res.status(401).json({ error: 'Unauthorized' });
    });

    app.post('/api/packages', route(async (req, res) => {
        const { name, icpDescription, whatWeSell, extraContext } = req.body || {};
        res.json(await store.createPackage({ name, icpDescription, whatWeSell, extraContext }));
    }));

    app.get('/api/packages', route(async (req, res) => res.json(await store.listPackages())));

    // Live engine limits — which providers are active and how close each is to its caps.
    app.get('/api/providers', route(async (req, res) => {
        const budget = Number(process.env.DAILY_TOKEN_BUDGET || 0);
        const providers = await Promise.all(buildPool().map(async (p) => ({
            provider: p.provider,
            ...limitsFor(p.provider),              // rpm, tpm (0 = unlimited)
            tokensToday: await store.getUsageToday(p.provider),
            dailyBudget: budget,                   // 0 = no daily cap
        })));
        res.json({ providers, rowDelayMs: Number(process.env.ROW_DELAY_MS || 1200) });
    }));

    app.get('/api/packages/:id', route(async (req, res) => {
        const m = await store.getPackage(req.params.id);
        return m ? res.json(m) : res.status(404).json({ error: 'Not found' });
    }));

    app.post('/api/packages/:id/upload', upload.single('file'), route(async (req, res) => {
        if (!(await store.getPackage(req.params.id))) return res.status(404).json({ error: 'Not found' });
        if (!req.file) return res.status(400).json({ error: 'A file is required.' });
        let rows;
        try {
            rows = readRows(req.file.buffer, req.file.originalname);
        } catch (err) {
            return res.status(400).json({ error: `Could not parse file: ${err.message}` });
        }
        if (!rows.length) return res.status(400).json({ error: 'File has no rows.' });
        const total = await store.setRows(req.params.id, rows);
        res.json({ total });
    }));

    app.post('/api/packages/:id/run', route(async (req, res) => {
        const m = await store.getPackage(req.params.id);
        if (!m) return res.status(404).json({ error: 'Not found' });
        if (!m.total) return res.status(400).json({ error: 'Upload a file first.' });
        runJob(req.params.id); // fire-and-forget; poll /:id for progress
        res.json({ status: 'running' });
    }));

    app.get('/api/packages/:id/results', route(async (req, res) => res.json(await store.getResults(req.params.id))));

    app.get('/api/packages/:id/export', route(async (req, res) => {
        const m = await store.getPackage(req.params.id);
        if (!m) return res.status(404).json({ error: 'Not found' });
        const results = await store.getResults(req.params.id);
        const header = COLUMNS.join(',');
        const body = results.map((r) => COLUMNS.map((c) => csvCell(r[c])).join(',')).join('\n');
        const safe = m.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', `attachment; filename="${safe}-results.csv"`);
        res.send(`${header}\n${body}\n`);
    }));

    app.use((err, req, res, next) => {
        if (res.headersSent) return next(err);
        logger.error('api_error', { code: err.code, path: req.path });
        res.status(err.status || 500).json({ error: err.status === 409 ? err.message : 'Request failed' });
    });
    return app;
}

module.exports = { createApp };

if (require.main === module) {
    const PORT = platformPort || process.env.APP_PORT || process.env.PORT || 4000;
    createApp().listen(PORT, () => {
        resumePending().catch(err => logger.error('resume_failed', { code: err.code }));
        logger.info('server_start', { port: PORT, auth: !!process.env.APP_PASSWORD });
    });
}
