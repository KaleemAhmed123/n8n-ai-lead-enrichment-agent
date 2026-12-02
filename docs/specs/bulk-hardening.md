# Bulk hardening (free-tier limits + large files)

## 1. Task
- **Name:** Make the bulk scorer safe for free-tier limits and large (up to ~5,000-row) Apollo exports
- **Status:** shipped
- **Started:** 2026-12-02
- **Last updated:** 2026-12-02

## 2. What you asked for
- **Idempotency:** stable per-row id; store results by it; resume/re-run processes only **pending + errored** rows, never re-scores successes.
- **Rate-limit = pause, not fail:** per-minute 429 → backoff + continue; **per-day cap → pause** the job with a reset time + reason; no wasted retries on daily caps.
- **UI:** show paused status + reset time + a **Resume** button (manual for now; backend auto-resume later). Export must work on partial/paused jobs. Show "processed X of Y" so a rep knows how many of 5,000 are done.
- **Fallback:** Groq → Gemini (configurable), same prompt. Optional 3rd free provider later.
- **Throttle** per provider (requests + tokens/min), honor Retry-After.
- **Quality:** proper system message for AI rules; keep code-derived tier/action/confidence; one JSON-repair retry; configurable daily token budget (off by default) with auto-pause.
- **Constraint:** ponytail-simple — no queue/Redis; extend the in-process worker + file store.
- **Reality accepted:** free tier processes a few hundred rows/day → multi-day via resume; same-day 5,000 = paid flip later. A rep typically actions 50–100 at a time.

## 3. Open questions (answered)
1. Row id when domain missing → **use company name** (domain || name || row json).
2. Minute vs day → **minute: backoff+continue; day (requests-per-day): pause, resume next day.**
3. Auto-resume → **manual from UI for now**; backend auto later.
4. Fallback → Gemini key set; **optional 3rd free provider later**.
5. Daily token budget → **off by default; cap = max free** when set.
6. Partial visibility → **show processed/total + paused + resume** in UI.

## 4. Plan (3 slices)
- **Slice 1 (this one): idempotency + pause/resume + minimal UI.**
  - Stable `rowId = sha1(domain || name || rowJson)`; distinct names on the same domain stay distinct (e.g. two hotels → marriott.com).
  - Store: rows carry `__rowId`; each result carries `rowId` + `status` (`done`/`error`); `getResults` dedupes by rowId (last wins); `getDoneIds` = rowIds whose last status is `done`.
  - Worker: loop all rows, **skip done ids**, process pending + errored. On a **daily** 429, set job `paused` + `resumeAt` + `pauseReason` and stop (keep finished rows). Minute 429 → short backoff (honor Retry-After, capped) and continue.
  - UI: `paused` badge + reset time + **Resume** button (calls /run, which skips done). Export works on partial.
- **Slice 2:** Groq→Gemini fallback, per-provider throttle (req + tokens/min), daily token budget auto-pause.
- **Slice 3:** system message for AI rules, JSON-repair retry, UI polish.

**Files (Slice 1):** `agent-enrichment.js` (rowId), `store.js` (ids/status/dedupe), `worker.js` (idempotent loop + pause), `App.jsx` (paused + Resume), `tests/hardening.test.js`.

## 5. Tasks
- [x] rowId helper + export
- [x] store: rowId on rows, status on results, dedupe, getDoneIds
- [x] worker: skip-done loop, daily-cap detection (Retry-After), pause/resume
- [x] UI: paused badge + reset time + Resume button
- [x] tests: rowId, store idempotency, worker pause-on-daily-cap + resume-skips-done
- [x] Slice 2: provider fallback (Groq→Gemini), per-provider throttle, daily token budget auto-pause
- [x] Slice 3: system message for AI rules + one JSON-repair retry

## 6. Updates
- 2026-12-02 — Spec created and approved; building Slice 1.
- 2026-12-02 — **Slice 1 shipped.** `rowIdFor` in agent (sha1 of domain|name, name-only when no domain, distinct for two companies on one domain). `store.js`: rows carry `__rowId`; results carry `rowId`+`status`; `getResults` dedupes by rowId (last wins, partial-safe); new `getDoneIds`. `worker.js`: loop skips done ids (idempotent resume/re-run); `rateLimitInfo`/`parseRetryAfter` classify 429s; **minute 429 → backoff (honours Retry-After, capped 60s) + continue; daily cap → pause** (status `paused`, `resumeAt`, `pauseReason`), keeping finished rows. `App.jsx`: paused banner + reset time + Resume button (Run button becomes "Resume"). Logger now silent under NODE_ENV=test. Tests: `tests/hardening.test.js` (+7); suite **69 passed**. Verified in-test: daily cap at row 3 → paused at 2/4; resume scored only the remaining 2, never re-scored successes.

## 7. Explanation
### Slice 1
- **Idempotency:** every row gets a stable `rowId`. Results are stored with that id and a `status`. Resume/re-run loops all rows but **skips any id already `done`**, so successes are never re-scored and only pending/errored rows run. `getResults` keeps the latest result per id (an errored row that later succeeds shows the success).
- **Pause vs fail:** a 429 is classified. A short, per-minute limit backs off (using the server's `Retry-After`, capped at 60s) and continues. A **per-day cap pauses the whole job** — status `paused` with a `resumeAt` and a human reason — instead of wasting retries and failing every remaining row.
- **Resume:** the UI shows the paused banner + reset time and a **Resume** button; pressing it re-runs, which skips the done rows and continues. Export works on a partial/paused job.
- **Not yet:** provider fallback, throttle, token budget (Slice 2); system message + JSON-repair (Slice 3).

### Slice 2
- **Provider fallback:** the worker builds a **pool** — `LLM_PROVIDER` first, then `FALLBACK_PROVIDERS` (e.g. `gemini`), skipping any without a key. Each row is tried down the chain with the **same prompt** (consistent quality). A provider that hits its **daily cap** is dropped for the rest of the run; a **per-minute** limit falls back immediately and only backs off if every live provider is minute-limited. If **all** providers are daily-capped/over-budget → the job **pauses** (resumeAt = earliest reset). The provider that scored each row is recorded on the result.
- **Per-provider throttle** (`src/rate-limit.js`): a sliding-window limiter (requests/min + tokens/min) per provider, shared across jobs. Conservative built-in defaults (groq 25rpm/180k tpm, gemini 12rpm/900k tpm), overridable via `GROQ_RPM/TPM`, `GEMINI_RPM/TPM`. Waits proactively so we stay under the limit instead of eating 429s.
- **Daily token budget** (`DAILY_TOKEN_BUDGET`, per provider, 0 = off): token usage is tracked per provider per day in `data/usage.json` (`store.addUsage`/`getUsageToday`). When a provider reaches the budget it's treated like a daily cap (fall back, then pause). Resets at midnight.
- Tests: fallback-to-second-provider, pause-when-all-capped, budget auto-pause, limiter window, usage accumulation. Suite **75 passed**.
- **Note:** fallback/throttle/budget apply to the **app worker**, not the standalone CLI (`enrich-export.js`), which stays single-provider.

### Slice 3
- **System message:** the stable rules + JSON output contract moved into a proper **system message** (`INSIGHT_SYSTEM`); the per-request ICP/context/company data go in the **user message**. `callLlmTimed` accepts `{system, user}` and sends it correctly per provider (OpenAI-compat: `system`+`user` messages; Anthropic: top-level `system`). The live single-domain flow still passes a plain string (user-only) — unchanged.
- **JSON-repair retry:** if the model returns unparseable JSON or output missing `icpScore`, `analyzeRow` retries **once** with a stern "reply with ONLY the JSON object" nudge. It does **not** retry on network/rate-limit errors (`err.response` present) — those bubble so the worker can fall back or pause.
- tier/action/confidence remain **code-derived** (unchanged).
- Tests: system+user message shape, bad-JSON→repair→success (2 calls), rate-limit does not retry (1 call). Suite **78 passed**. Live 1-row run confirmed no regression.
