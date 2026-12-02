/**
 * Backend API for the Apollo-export intelligence tool.
 * Packages -> upload -> run (background worker) -> poll progress -> results -> export.
 *
 * Storage is the file-based `store` for now (swap to Supabase at deploy).
 */
const express = require('express');
const multer = require('multer');
const cors = require('cors');
require('dotenv').config();
const store = require('./store');
const { runJob, resumePending } = require('./worker');
const { readRows, COLUMNS } = require('./parse-export');
const { csvCell } = require('./agent-enrichment');
const logger = require('./logger');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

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

    // Optional shared-password gate (set APP_PASSWORD to enable). Header: x-app-password.
    const PASSWORD = process.env.APP_PASSWORD;
    app.use('/api', (req, res, next) => {
        if (!PASSWORD) return next();
        if (req.get('x-app-password') === PASSWORD) return next();
        return res.status(401).json({ error: 'Unauthorized' });
    });

    app.post('/api/packages', (req, res) => {
        const { name, icpDescription, whatWeSell, extraContext } = req.body || {};
        res.json(store.createPackage({ name, icpDescription, whatWeSell, extraContext }));
    });

    app.get('/api/packages', (req, res) => res.json(store.listPackages()));

    app.get('/api/packages/:id', (req, res) => {
        const m = store.getPackage(req.params.id);
        return m ? res.json(m) : res.status(404).json({ error: 'Not found' });
    });

    app.post('/api/packages/:id/upload', upload.single('file'), (req, res) => {
        if (!store.getPackage(req.params.id)) return res.status(404).json({ error: 'Not found' });
        if (!req.file) return res.status(400).json({ error: 'A file is required.' });
        let rows;
        try {
            rows = readRows(req.file.buffer, req.file.originalname);
        } catch (err) {
            return res.status(400).json({ error: `Could not parse file: ${err.message}` });
        }
        if (!rows.length) return res.status(400).json({ error: 'File has no rows.' });
        const total = store.setRows(req.params.id, rows);
        res.json({ total });
    });

    app.post('/api/packages/:id/run', (req, res) => {
        const m = store.getPackage(req.params.id);
        if (!m) return res.status(404).json({ error: 'Not found' });
        if (!m.total) return res.status(400).json({ error: 'Upload a file first.' });
        runJob(req.params.id); // fire-and-forget; poll /:id for progress
        res.json({ status: 'running' });
    });

    app.get('/api/packages/:id/results', (req, res) => res.json(store.getResults(req.params.id)));

    app.get('/api/packages/:id/export', (req, res) => {
        const m = store.getPackage(req.params.id);
        if (!m) return res.status(404).json({ error: 'Not found' });
        const results = store.getResults(req.params.id);
        const header = COLUMNS.join(',');
        const body = results.map((r) => COLUMNS.map((c) => csvCell(r[c])).join(',')).join('\n');
        const safe = m.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', `attachment; filename="${safe}-results.csv"`);
        res.send(`${header}\n${body}\n`);
    });

    return app;
}

module.exports = { createApp };

if (require.main === module) {
    const PORT = process.env.PORT || process.env.APP_PORT || 4000;
    createApp().listen(PORT, () => {
        resumePending();
        logger.info('server_start', { port: PORT, auth: !!process.env.APP_PASSWORD });
    });
}
