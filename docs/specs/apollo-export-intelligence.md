# Apollo export intelligence tool

## 1. Task
- **Name:** Web tool — upload an Apollo export, AI-score every company with action-items, shortlist + export. Work grouped into separate "packages" (outreach plans).
- **Status:** in progress
- **Started:** 2026-12-01
- **Last updated:** 2026-12-01

## 2. What you asked for
- Input: a CSV or XLSX **Apollo export** (the real sample has ~50 columns, many rows).
- Apply **AI intelligence** on each row: a fit score plus **new insight fields with action items** so sales knows whether to go for a company.
- **Intent/ICP comes from the user** via a **frontend form** (ICP description, what we sell, one free-text extra-context box).
- A **UI** for salespeople to watch results come in one-by-one, filter, shortlist the best, edit openers, and export.
- **Packages:** each upload = one outreach plan (e.g. "Dentals"), fully separated from others, listed in the UI, each with its own ICP/context.
- **Free** throughout. **Keep it simple, don't over-engineer** (ponytail), but complete.
- Host later: **frontend on Vercel, backend on Render, DB on Supabase**. Local first.

## 3. Open questions (answered)
1. HubSpot in/out? → **Optional, Phase 3.**
2. Where it runs? → **Local first; team hosting later (Vercel + Render).**
3. DB? → **Supabase** (hosted Postgres), used local and hosted.
4. "Other optional fields" from sales? → **One free-text extra-context box** (not a fixed schema).
5. Access control when hosted? → **Simple shared password, no signup, seed data.**
6. Queue? → **No.** In-process sequential worker + Supabase for durable resume + frontend polling.
7. New deps ok? → **Yes** (csv-parse, xlsx, pg/supabase, multer).
8. Rows per run? → **A few hundred**, with progress + resume.

## 4. Plan
**Architecture**
- Frontend: Vite + React SPA on Vercel. Minimalist, dense, themeable (CSS variables).
- Backend: Express on Render (always-on). Reuses the existing Groq scoring code.
- Storage: Supabase (Postgres) — packages, rows, results; survives restarts.
- Worker: in-process sequential row processor; frontend polls progress. No queue.

**New insight fields per company**
- `icpScore` 0–100 (LLM) · `fitTier` (derived) · `recommendedAction` Pursue/Nurture/Skip (derived from score) · `confidence` High/Med/Low (derived from how much row data was present) · `strengths` (LLM) · `redFlags` (LLM) · `keySignals` (LLM) · `personalizationHook` opener (LLM) · `reasoning` (LLM).
- Deterministic where possible (tier, action, confidence) so they never contradict the score; LLM only for the qualitative text.

**Flow**
```
create/name package (+ ICP, what we sell, extra context)
  -> upload CSV/XLSX Apollo export -> parse + map key columns
  -> for each row (sequential, small delay, free Groq):
        build prompt from row facts -> LLM -> validate -> save result (durable)
  -> live progress X/N; results fill in one-by-one
  -> table: sort / filter (tier, score, industry, intent) / summary counts
  -> "shortlist best"; inline-edit openers
  -> export (shortlist or all) to CSV + Excel = our fields + company name + website
```

**Column map (Apollo export -> facts):** Website→domain, Company Name→name, # Employees→headcount, Industry→industry, Annual Revenue→revenue, Short Description→description, Keywords→keywords, Technologies→technologies, Founded Year→founded, Primary/Secondary Intent Topic+Score→intent, Total/Latest Funding→funding.

**Alternatives rejected:** Redis/BullMQ queue (overkill for a few hundred sequential rows); local-disk state (Render free tier wipes it); re-dumping all 50 columns on export (they already have the Apollo sheet — we add our fields + keys to merge back).

## 5. Tasks
- [x] Engine: map Apollo row → facts; insight prompt + validator; `analyzeRow` on the agent (reuses existing `callLlm`)
- [x] CLI: process a CSV/XLSX file → results CSV (sequential + progress); verify on the real sample vs `baseline-oldflow.csv`
- [x] Storage layer (file-based for local; Supabase at deploy — swap isolated to `store.js`)
- [x] Express API: create package, upload+parse, start job, poll progress, get results, export
- [x] In-process worker with durable resume (resumes from results count on restart)
- [x] Shared-password gate (optional, `APP_PASSWORD`)
- [x] React UI: packages list, upload+form, live progress, results table (filter/sort/summary/shortlist/inline-edit), export
- [ ] Deploy: frontend→Vercel, backend→Render, DB→Supabase (swap `store.js` file→Supabase)
- [ ] Phase 3 (later): HubSpot push; website-scrape context

## 6. Updates
- 2026-12-01 — Spec created and approved. Branch `feature/export-based-scoring`. Baseline from the old live-Apollo flow captured (`baseline-oldflow.csv`): fischer.ae 25/Disqualified, absatellite.com 50/Tier 3.
- 2026-12-01 — **Engine slice shipped.** Added export-flow functions to `src/agent-enrichment.js` (`mapApolloRow`, `buildInsightPrompt`, `validateInsightOutput`, `actionFromScore`, `confidenceFromFacts`, `analyzeRow`) — additive, live flow untouched. New CLI `scripts/enrich-export.js` reads CSV/XLSX, scores one row at a time with progress, writes each result to a CSV. Verified live on the real sample (`samples/apollo-sample.csv`): fischer 35/Disqualified/Skip, ABS 50/Tier 3/Nurture — same tiers as the old live-Apollo baseline, now with strengths/red-flags/key-signals/action/confidence. Tests: `tests/export.test.js` added; suite **62 passed** (was 54). Deps added: csv-parse, xlsx.
- 2026-12-01 — **Real file verified.** `samples/Kaleem - Dubai Salesforce Users Data.xlsx` (99 rows, 50 cols) parsed cleanly; all rows have names, 20 have no website (empty in export — matters for HubSpot match later, not for scoring). Live scored first 3 rows OK. Added `ROW_LIMIT` to the CLI for sampling.
- 2026-12-01 — **Backend slice shipped (decision: file storage now, Supabase at deploy).** Rationale: works with zero credentials, fully testable now, and storage is isolated to `store.js` so the Supabase swap stays local. New files: `src/parse-export.js` (shared CSV/XLSX reader + COLUMNS), `src/store.js` (file-based packages/rows/results, append-only), `src/worker.js` (sequential, resumes from results count), `src/app-server.js` (Express API: create/list/get package, upload, run, results, export; optional `APP_PASSWORD` gate). CLI refactored to reuse the shared parser. Dep added: multer. Verified end-to-end via curl on `apollo-sample.csv`: create → upload → background run → poll (done 2/2) → results → export CSV → list. Tests still **62 passed**.
- 2026-12-01 — **UI slice shipped.** New `frontend/` (Vite + React, hand-written, no scaffolder): sidebar packages list + new-package form; main panel with upload, run, live progress bar (polls while running), tier summary chips, search + tier filter + "Shortlist (Pursue)" toggle, dense sortable results table, inline-editable openers, client-side CSV export (uses edits + current filter). Minimalist themeable CSS (all colours are `:root` variables). `src/api.js` client with optional `x-app-password`. Vite proxy `/api`→backend for dev; `VITE_API_URL` for prod. **Ran live** (backend :4000 + frontend :5173), seeded an 8-company package from the real file, screenshotted the working table (`ui-results.png`). Build compiles (32 modules).
- 2026-12-02 — **Observability (logging) added.** New `src/logger.js` — tiny zero-dep structured JSON logger to stdout (silent in tests, `LOG_LEVEL` control). Instrumented: `callLlmTimed` in the agent logs every `llm_call` (provider, model, latencyMs, prompt/completion/total tokens) and carries tokens+latency onto each result row; `worker.js` logs `job_start`, `row_done`, `llm_retry` (status/attempt/wait), `row_failed`, `job_done`, and stores a per-job **summary** (rowsDone, failures, retries, totalTokens, avgLatencyMs) in package meta; `app-server.js` logs each request (`http`: method/path/status/ms) and `server_start`. Metadata only — no keys/prompts/PII. Verified live: a 2-row job emitted job_start → llm_call(tokens+latency) → row_done → job_done summary. Tests **62 passed**. Upgrade path noted: pino, then ship to Grafana Cloud/Better Stack when hosted.
- 2026-12-02 — **Logging follow-ups.** Documented the app's env vars in `.env.example` (new sections: APP_PORT/APP_PASSWORD/DATA_DIR/ROW_DELAY_MS and `LOG_LEVEL`). Surfaced the per-job **summary in the UI** — a stat line under the progress bar (tokens · avg latency · retries · failed), polled live. Verified on screen (`ui-stats.png`): a 2-row run showed "2,356 tokens · 1761ms avg · 0 retries · 0 failed". Frontend builds; backend must be restarted to load the logging code.
- 2026-12-01 — **Rate-limit hardening.** The 8-row demo hit Groq `429` on 2 rows (free-tier cap, aggressive 300ms delay). Added `analyzeWithRetry` in `src/worker.js`: retries 429/5xx with exponential backoff (5s,10s,20s,40s for 429) before recording an error — so a throttled row is not lost. Tests **62 passed**. Next: deploy (swap `store.js`→Supabase, backend→Render, frontend→Vercel).
- 2026-12-02 — **Deploy-readiness fixes (review).** Reviewed the branch before deploy. Fixed a blocker: Render's health check hit `/api/packages`, which the `APP_PASSWORD` gate 401s → service marked unhealthy. Added a public `GET /health` (before the gate) and pointed `render.yaml` at it; verified live with a password set (`/health`=200, `/api/packages`=401). Also ignored `*.env.local`. Confirmed `CORS_ORIGIN` wiring. All tests pass.
- 2026-12-02 — **Engine-limits visibility panel.** Salesperson asked to see *why* a job is limited, not just "limited". Added `GET /api/providers` (`src/app-server.js`) returning, per active provider (has an API key), its `rpm`/`tpm` caps (`limitsFor` now exported from `src/rate-limit.js`), `tokensToday` (from the durable usage store), and the daily token budget. Frontend: a **"Engine limits" toggle** in the package view opens a panel listing each engine with its per-minute caps and a today-vs-budget bar; it refetches as the job advances (`api.providers()`). Minimal themed CSS (reuses `.bar`/`.fill`/`.dot`). The in-memory per-minute window and `cappedUntil` are process-local and ephemeral, so they are deliberately **not** exposed — the panel shows the durable caps + usage; the existing paused banner still explains a hit. Added `limitsFor` unit test. Suite **98 passed** (was 96). Verified live in a browser against a seeded demo (Groq 10rpm/8k tpm, 4,800/50k budget; Gemini 15rpm/1M tpm, 1,200/50k) and confirmed the drafted-email column + paused banner render (old seed rows showed no email only because they were scored before the sample-email feature). Frontend builds (32 modules). **Not changed:** the vestigial `summary.retries` stat (always 0 in `worker.js`) — flagged for a separate fix.

## 7. Explanation
_Filled in as each slice ships._
