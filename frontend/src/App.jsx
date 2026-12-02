import React, { useEffect, useMemo, useState } from 'react';
import { api } from './api.js';

const COLUMNS = [
    'companyName', 'domain', 'industry', 'headcount', 'estimatedRevenue', 'intentTopic',
    'icpScore', 'fitTier', 'recommendedAction', 'confidence',
    'salesforceProducts', 'dualCrm', 'authorityGeo', 'authorityOffshore',
    'accountStage', 'accountOwner', 'recommendedTask',
    'strengths', 'redFlags', 'keySignals', 'personalizationHook', 'sampleEmail', 'reasoning',
];
const TIERS = ['Tier 1', 'Tier 2', 'Tier 3', 'Disqualified'];

function csvCell(v) {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export default function App() {
    const [packages, setPackages] = useState(null);
    const [selectedId, setSelectedId] = useState(null);
    const [pkg, setPkg] = useState(null);
    const [results, setResults] = useState([]);
    const [edits, setEdits] = useState({}); // domain -> edited opener
    const [error, setError] = useState('');

    const [locked, setLocked] = useState(false);
    const [password, setPassword] = useState('');
    const [attemptedLogin, setAttemptedLogin] = useState(false);
    const [revision, setRevision] = useState(0);
    const refresh = () => setRevision(n => n + 1);
    const handleError = err => {
        if (err.status === 401) {
            setLocked(true);
            setPackages(null);
            setPkg(null);
            setResults([]);
        }
        setError(err.message);
    };

    useEffect(() => {
        if (locked) return;
        let active = true;
        let timer;
        let previousProgress;
        async function load() {
            try {
                const list = await api.listPackages();
                if (!active) return;
                setPackages(list);
                const current = list.find(p => p.id === selectedId) || list[0];
                if (current && current.id !== selectedId) { setSelectedId(current.id); return; }
                const progress = JSON.stringify([current?.id, current?.status, current?.done, current?.errors, current?.total]);
                const rows = progress !== previousProgress && current ? await api.results(current.id) : null;
                if (!active) return;
                setPkg(current || null);
                if (rows) setResults(rows);
                previousProgress = progress;
                timer = setTimeout(load, list.some(p => p.status === 'running') ? 1500 : 10000);
            } catch (err) {
                if (active) handleError(err);
            }
        }
        load();
        return () => { active = false; clearTimeout(timer); };
    }, [selectedId, locked, revision]);

    if (locked) return (
        <main className="main"><form className="form" onSubmit={e => {
            e.preventDefault();
            localStorage.setItem('appPassword', password);
            setAttemptedLogin(true);
            setPassword('');
            setError('');
            setLocked(false);
        }}>
            <h1>Sign in to scoring jobs</h1>
            {attemptedLogin && <p role="alert">Sign-in failed. Check the team password and try again.</p>}
            <label>Team password <input type="password" required autoComplete="current-password"
                value={password} onChange={e => setPassword(e.target.value)} /></label>
            <button className="btn primary">Sign in</button>
        </form></main>
    );

    return (
        <div className="layout">
            <Sidebar
                packages={packages}
                selectedId={selectedId}
                onSelect={setSelectedId}
                onCreated={(id) => { refresh(); setSelectedId(id); }}
                onError={handleError}
            />
            <main className="main">
                {error && <div className="banner error" role="alert">{error} <button onClick={() => { setError(''); refresh(); }}>Retry</button></div>}
                {!packages || (packages.length > 0 && (!pkg || pkg.id !== selectedId)) ? (
                    <p className="muted">{error ? 'Jobs unavailable.' : 'Loading jobs...'}</p>
                ) : !pkg ? (
                    <Empty />
                ) : (
                    <Package
                        pkg={pkg}
                        results={results}
                        edits={edits}
                        setEdits={setEdits}
                        onChanged={refresh}
                        onError={handleError}
                    />
                )}
            </main>
        </div>
    );
}

function Sidebar({ packages, selectedId, onSelect, onCreated, onError }) {
    const [open, setOpen] = useState(false);
    const [form, setForm] = useState({ name: '', icpDescription: '', whatWeSell: '', extraContext: '' });
    const create = async () => {
        try {
            const p = await api.createPackage(form);
            setForm({ name: '', icpDescription: '', whatWeSell: '', extraContext: '' });
            setOpen(false);
            onCreated(p.id);
        } catch (e) { onError(e); }
    };
    return (
        <aside className="sidebar">
            <div className="brand">Lead Intelligence</div>
            <button className="btn primary block" onClick={() => setOpen(!open)}>
                {open ? 'Cancel' : '+ New job'}
            </button>
            {open && (
                <div className="form">
                    <input placeholder="Job name (e.g. Dubai Real Estate)" value={form.name}
                        onChange={(e) => setForm({ ...form, name: e.target.value })} />

                    <label className="field">ICP — ideal customer
                        <Hint title="Describe your ideal customer. Include:" items={[
                            'Industry / sector (e.g. real estate, construction)',
                            'Company size — employees and/or revenue',
                            'Location or region',
                            'Business model (B2B / B2C) and who they sell to',
                            'Tech they use (CRM, cloud, marketing tools)',
                            'Buying signals — growth, hiring, intent topics',
                            'What makes a LOW fit, too',
                            'Be specific; avoid vague words like "good" or "innovative"',
                        ]} />
                    </label>
                    <textarea placeholder="e.g. Real estate & construction firms in the UAE, 20–500 staff, running a sales team on Salesforce/HubSpot…"
                        rows={4} value={form.icpDescription}
                        onChange={(e) => setForm({ ...form, icpDescription: e.target.value })} />

                    <label className="field">What we sell <span className="opt">(optional)</span>
                        <Hint title="Helps write sharper openers. Include:" items={[
                            'Your product in one line',
                            'The main outcome / value you deliver',
                            'Who normally buys it',
                        ]} />
                    </label>
                    <input placeholder="e.g. an AI lead-scoring & outreach tool" value={form.whatWeSell}
                        onChange={(e) => setForm({ ...form, whatWeSell: e.target.value })} />

                    <label className="field">Extra context <span className="opt">(optional)</span>
                        <Hint title="Anything the Apollo data won't show. For example:" items={[
                            'Deal-breakers or must-haves',
                            'Traits to penalise (red flags)',
                            'An ideal existing customer to mimic',
                            'Special campaign angle for this list',
                        ]} />
                    </label>
                    <textarea placeholder="e.g. must have a CRM; penalise pure B2C; prioritise firms expanding their sales team"
                        rows={2} value={form.extraContext}
                        onChange={(e) => setForm({ ...form, extraContext: e.target.value })} />

                    <button className="btn primary block" onClick={create} disabled={!form.name.trim()}>Create</button>
                </div>
            )}
            <h2>Scoring jobs</h2>
            <div className="list">
                {packages?.map((p) => (
                    <button key={p.id} className={`pkg ${p.id === selectedId ? 'active' : ''}`} onClick={() => onSelect(p.id)}>
                        <div className="pkg-name">{p.name}</div>
                        <div className="pkg-meta">
                            <span className={`dot ${p.status}`} /> {p.status} · {p.done}/{p.total}
                        </div>
                    </button>
                ))}
                {packages?.length === 0 && <div className="muted pad">No jobs yet.</div>}
            </div>
        </aside>
    );
}

function Hint({ title, items }) {
    return (
        <span className="hint" tabIndex={0} role="button" aria-label="help">?
            <span className="tip">
                <b>{title}</b>
                <ul>{items.map((t, i) => <li key={i}>{t}</li>)}</ul>
            </span>
        </span>
    );
}

function Empty() {
    return <div className="empty"><h2>Create your first scoring job</h2><p className="muted">Select + New job, upload an Apollo export, and run the AI scoring.</p></div>;
}

function Package({ pkg, results, edits, setEdits, onChanged, onError }) {
    const [sortDesc, setSortDesc] = useState(true);
    const [tier, setTier] = useState('All');
    const [search, setSearch] = useState('');
    const [shortlist, setShortlist] = useState(false);
    const [showLimits, setShowLimits] = useState(false);
    const [limits, setLimits] = useState(null);
    const fileRef = React.useRef();

    // Pull engine limits only while the panel is open; refresh as the job advances.
    useEffect(() => {
        if (!showLimits) return;
        let active = true;
        api.providers().then((d) => active && setLimits(d)).catch(() => {});
        return () => { active = false; };
    }, [showLimits, pkg.done, pkg.status]);

    const upload = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try { await api.upload(pkg.id, file); onChanged(); } catch (err) { onError(err); }
        e.target.value = '';
    };
    const run = async () => { try { await api.run(pkg.id); onChanged(); } catch (e) { onError(e); } };

    const counts = useMemo(() => {
        const c = { 'Tier 1': 0, 'Tier 2': 0, 'Tier 3': 0, Disqualified: 0 };
        results.forEach((r) => { if (c[r.fitTier] !== undefined) c[r.fitTier]++; });
        return c;
    }, [results]);

    const view = useMemo(() => {
        let v = results.filter((r) => {
            if (tier !== 'All' && r.fitTier !== tier) return false;
            if (shortlist && r.recommendedAction !== 'Pursue') return false;
            if (search) {
                const hay = `${r.companyName} ${r.domain} ${r.industry}`.toLowerCase();
                if (!hay.includes(search.toLowerCase())) return false;
            }
            return true;
        });
        v = [...v].sort((a, b) => (sortDesc ? b.icpScore - a.icpScore : a.icpScore - b.icpScore));
        return v;
    }, [results, tier, search, shortlist, sortDesc]);

    const exportCsv = () => {
        const header = COLUMNS.join(',');
        const body = view.map((r) =>
            COLUMNS.map((c) => csvCell(c === 'personalizationHook' ? (edits[[pkg.id, r.rowId || r.domain || r.companyName]] ?? r[c]) : r[c])).join(',')
        ).join('\n');
        const blob = new Blob([`${header}\n${body}\n`], { type: 'text/csv' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${pkg.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-results.csv`;
        a.click();
    };

    const pct = pkg.total ? Math.round((pkg.done / pkg.total) * 100) : 0;

    return (
        <div className="pkg-view">
            <header className="pkg-header">
                <div>
                    <h1>{pkg.name}</h1>
                    <p className="muted small">{pkg.icpDescription || 'No ICP set'}</p>
                </div>
                <div className="actions">
                    <input ref={fileRef} type="file" accept=".csv,.xlsx,.xls" hidden onChange={upload} />
                    <button className="btn" disabled={pkg.status === 'running'} onClick={() => fileRef.current.click()}>Upload export</button>
                    <button className="btn primary" onClick={run} disabled={!pkg.total || pkg.status === 'running'}>
                        {pkg.status === 'running' ? 'Running…' : pkg.status === 'paused' ? 'Resume' : 'Run scoring'}
                    </button>
                    <button className="btn" onClick={exportCsv} disabled={!results.length}>Export CSV</button>
                </div>
            </header>

            {pkg.total > 0 && (
                <div className="progress">
                    <div className="bar"><div className="fill" style={{ width: `${pct}%` }} /></div>
                    <span className="muted small">{pkg.done} of {pkg.total} scored ({pkg.status})</span>
                </div>
            )}

            {pkg.summary && pkg.summary.rowsDone > 0 && (
                <div className="stats">
                    <span><b>{(pkg.summary.totalTokens || 0).toLocaleString()}</b> tokens</span>
                    <span><b>{pkg.summary.avgLatencyMs || 0}ms</b> avg latency</span>
                    <span><b>{pkg.summary.retries || 0}</b> retries</span>
                    <span className={pkg.errors ? 'bad' : ''}><b>{pkg.errors || 0}</b> failed</span>
                </div>
            )}

            <button className="btn limits-toggle" onClick={() => setShowLimits((s) => !s)}>
                {showLimits ? '▾' : '▸'} Engine limits
            </button>
            {showLimits && (
                <div className="limits-panel">
                    {!limits ? <div className="muted tiny">Loading…</div>
                        : limits.providers.length === 0 ? <div className="muted tiny">No active engine — set a provider API key.</div>
                        : limits.providers.map((p) => {
                            const pct = p.dailyBudget ? Math.min(100, Math.round((p.tokensToday / p.dailyBudget) * 100)) : 0;
                            return (
                                <div key={p.provider} className="limit-row">
                                    <div className="limit-name"><span className="dot running" /> {p.provider}</div>
                                    <div className="limit-caps">
                                        <span>{p.rpm || '∞'} req/min</span>
                                        <span>{p.tpm ? p.tpm.toLocaleString() : '∞'} tok/min</span>
                                        <span><b>{p.tokensToday.toLocaleString()}</b> tok today{p.dailyBudget ? ` / ${p.dailyBudget.toLocaleString()} budget (${pct}%)` : ''}</span>
                                    </div>
                                    {p.dailyBudget > 0 && <div className="bar small"><div className="fill" style={{ width: `${pct}%` }} /></div>}
                                </div>
                            );
                        })}
                    {limits && <div className="muted tiny pad-top">Caps are per provider account, shared across all jobs. Row delay {limits.rowDelayMs}ms.</div>}
                </div>
            )}

            {pkg.status === 'error' && <p role="alert">{pkg.pauseReason || 'Job failed.'}</p>}
            {pkg.status === 'paused' && (
                <div className="paused-banner">
                    <b>⏸ Paused.</b> {pkg.pauseReason}{' '}
                    {pkg.resumeAt && <>Resets ~<b>{new Date(pkg.resumeAt).toLocaleString()}</b>.</>}{' '}
                    Press <b>Resume</b> when it reopens — only unfinished rows will run.
                </div>
            )}

            <div className="summary">
                {TIERS.map((t) => (
                    <button key={t} className={`chip ${tier === t ? 'on' : ''}`} onClick={() => setTier(tier === t ? 'All' : t)}>
                        <span className={`tier-dot ${t.replace(/\s/g, '')}`} />{t}: <b>{counts[t]}</b>
                    </button>
                ))}
                <div className="spacer" />
                <input className="search" placeholder="Search company…" value={search} onChange={(e) => setSearch(e.target.value)} />
                <label className="toggle"><input type="checkbox" checked={shortlist} onChange={(e) => setShortlist(e.target.checked)} /> Shortlist (Pursue)</label>
            </div>

            {!results.length ? (
                <div className="empty small"><p className="muted">{pkg.status === 'running' ? 'Waiting for the first result...' : pkg.status === 'paused' ? 'No results yet.' : pkg.total ? 'Press “Run scoring”.' : 'Upload an Apollo export to begin.'}</p></div>
            ) : (
                <div className="table-wrap">
                    <table className="dense">
                        <thead>
                            <tr>
                                <th>Company</th><th>Industry</th>
                                <th className="sortable" onClick={() => setSortDesc(!sortDesc)}>Score {sortDesc ? '↓' : '↑'}</th>
                                <th>Tier</th><th>Action</th><th>Conf.</th>
                                <th>Signals</th>
                                <th>Strengths</th><th>Red flags</th><th>Opener (editable)</th><th>Email</th>
                            </tr>
                        </thead>
                        <tbody>
                            {view.map((r, i) => (
                                <tr key={r.rowId || r.domain || i}>
                                    <td><b>{r.companyName}</b><div className="muted tiny">{r.domain}</div></td>
                                    <td className="muted">{r.industry}</td>
                                    <td className="score">{r.icpScore}</td>
                                    <td><span className={`tier ${String(r.fitTier).replace(/\s/g, '')}`}>{r.fitTier}</span></td>
                                    <td><span className={`action ${r.recommendedAction}`}>{r.recommendedAction}</span></td>
                                    <td className="muted">{r.confidence}</td>
                                    <td className="wrap muted tiny">
                                        {r.salesforceProducts && <div>{r.salesforceProducts}</div>}
                                        {r.dualCrm && <div><b>Dual-CRM</b></div>}
                                        {r.authorityOffshore && <div>Offshore DM: {r.authorityGeo}</div>}
                                        {r.accountOwner && <div>Owned: {r.accountOwner}</div>}
                                        {r.recommendedTask && <div className="muted tiny">⚑ {r.recommendedTask}</div>}
                                    </td>
                                    <td className="wrap muted tiny">{r.strengths}</td>
                                    <td className="wrap muted tiny">{r.redFlags}</td>
                                    <td className="opener">
                                        <textarea value={edits[[pkg.id, r.rowId || r.domain || r.companyName]] ?? r.personalizationHook ?? ''}
                                            onChange={(e) => setEdits({ ...edits, [[pkg.id, r.rowId || r.domain || r.companyName]]: e.target.value })} rows={3} />
                                    </td>
                                    <td className="email">
                                        {r.sampleEmail
                                            ? <details><summary>View</summary><pre className="email-body">{r.sampleEmail}</pre></details>
                                            : <span className="muted tiny">—</span>}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
