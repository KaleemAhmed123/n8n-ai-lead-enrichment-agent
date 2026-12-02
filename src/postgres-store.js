const { randomUUID } = require('crypto');
const { Client, Pool } = require('pg');
const { rowIdFor } = require('./agent-enrichment');

const { connectionOptions } = require('./db-connection');
const config = connectionOptions(process.env.DATABASE_URL);
const pool = new Pool(config);
pool.on('error', err => console.error('Idle database connection failed', err.code));

const fields = `id, name, icp_description AS "icpDescription", what_we_sell AS "whatWeSell",
    extra_context AS "extraContext", status, total, done, errors, resume_at AS "resumeAt",
    pause_reason AS "pauseReason", summary, created_at AS "createdAt"`;

async function createPackage({ name, icpDescription, whatWeSell, extraContext } = {}) {
    const { rows } = await pool.query(
        `INSERT INTO public.packages (id, name, icp_description, what_we_sell, extra_context)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${fields}`,
        [randomUUID(), String(name || '').trim() || 'Untitled package', icpDescription || '', whatWeSell || '', extraContext || '']
    );
    return rows[0];
}

async function getPackage(id) {
    const { rows } = await pool.query(`SELECT ${fields} FROM public.packages WHERE id = $1`, [id]);
    return rows[0];
}

async function listPackages() {
    return (await pool.query(`SELECT ${fields} FROM public.packages ORDER BY created_at DESC`)).rows;
}

async function transaction(fn) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const value = await fn(client);
        await client.query('COMMIT');
        return value;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

// A session lock is released automatically if the worker process disconnects.
// Use a separate connection so running workers never exhaust the query pool.
async function withJobLock(id, work) {
    const client = new Client(config);
    await client.connect();
    try {
        const { rows } = await client.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired', [id]);
        if (rows[0].acquired) await work();
    } finally {
        await client.end();
    }
}

async function setRows(id, rows) {
    const data = rows.map(row => ({ ...row, __rowId: rowIdFor(row) }));
    return transaction(async client => {
        const lock = await client.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired', [id]);
        if (!lock.rows[0].acquired) throw Object.assign(new Error('Job is running'), { status: 409 });
        await client.query('DELETE FROM public.results WHERE package_id = $1', [id]);
        await client.query('DELETE FROM public.package_rows WHERE package_id = $1', [id]);
        await client.query(`INSERT INTO public.package_rows (package_id, row_index, row_id, data)
            SELECT $1, ord - 1, item->>'__rowId', item
            FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS input(item, ord)`, [id, JSON.stringify(data)]);
        await client.query(`UPDATE public.packages SET status='uploaded', total=$2, done=0, errors=0,
            resume_at=NULL, pause_reason=NULL, summary='{}' WHERE id=$1`, [id, data.length]);
        return data.length;
    });
}

async function getRows(id) {
    const { rows } = await pool.query('SELECT data FROM public.package_rows WHERE package_id=$1 ORDER BY row_index', [id]);
    return rows.map(row => row.data);
}

async function getResults(id) {
    const { rows } = await pool.query(`SELECT DISTINCT ON (r.row_id) r.data, r.row_id, r.id
        FROM public.results r WHERE r.package_id=$1 ORDER BY r.row_id, r.id DESC`, [id]);
    return rows.sort((a, b) => Number(a.id) - Number(b.id)).map(row => row.data);
}

async function getDoneIds(id) {
    const results = await getResults(id);
    return new Set(results.filter(row => row.status === 'done').map(row => row.rowId));
}

async function updatePackage(id, patch, client = pool) {
    const columns = { status: 'status', done: 'done', errors: 'errors', pauseReason: 'pause_reason', resumeAt: 'resume_at', summary: 'summary' };
    const keys = Object.keys(patch);
    const assignments = keys.map((key, i) => {
        if (!Object.hasOwn(columns, key)) throw new Error('Unknown package field');
        return columns[key] + '=$' + (i + 2);
    });
    await client.query('UPDATE public.packages SET ' + assignments.join(', ') + ' WHERE id=$1',
        [id, ...keys.map(key => key === 'resumeAt' && patch[key] ? new Date(patch[key]) : patch[key])]);
}

async function saveProgress(id, result, patch) {
    await transaction(async client => {
        await client.query('INSERT INTO public.results (package_id,row_id,status,data) VALUES ($1,$2,$3,$4)',
            [id, result.rowId, result.status, result]);
        if (result.provider) {
            await client.query(`INSERT INTO public.usage (provider,day,tokens) VALUES ($1,(now() AT TIME ZONE 'UTC')::date,$2)
                ON CONFLICT (provider,day) DO UPDATE SET tokens=usage.tokens + EXCLUDED.tokens`, [result.provider, result.totalTokens || 0]);
        }
        await updatePackage(id, patch, client);
    });
}

async function getUsageToday(provider) {
    const { rows } = await pool.query("SELECT tokens FROM public.usage WHERE provider=$1 AND day=(now() AT TIME ZONE 'UTC')::date", [provider]);
    return Number(rows[0]?.tokens || 0);
}

module.exports = { createPackage, getPackage, listPackages, setRows, getRows, getResults, getDoneIds,
    updatePackage, saveProgress, withJobLock, getUsageToday };
