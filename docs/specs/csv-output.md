# CSV output

## 1. Task
- **Name:** Append every enrichment result to a CSV (dry-run included)
- **Status:** shipped
- **Started:** 2026-11-30
- **Last updated:** 2026-11-30

## 2. What you asked for
- Even in local dry-run, append each enrichment result to a CSV file.

## 3. Open questions (with my recommended answers — all taken as defaults)
1. On by default? → **Yes**, file `enrichment-results.csv` in project root. Override path with `OUTPUT_CSV`; disable with `OUTPUT_CSV=` (empty).
2. New dependency for CSV? → **No**, plain `fs` + a small RFC-4180 escape helper.
3. When does it write relative to HubSpot? → **Before** the sync, so a failed/dry-run sync still captures the row.

## 4. Plan
- Add `appendResultToCsv(enriched, path)` (header once, then append; quote cells containing comma/quote/newline).
- Add `agent.outputCsv` from env and an `agent.logResult(enriched)` method so the CLI and server share one path.
- Call `logResult` in the CLI demo and in the server handler (server wraps it in try/catch so a disk error never fails the HTTP response).
- Ignore `enrichment-results.csv` in git; document `OUTPUT_CSV` in `.env.example`.
- Rejected: a CSV library (overkill), and coupling the write inside `analyzeDomain` (mixes analysis with persistence).

## 5. Tasks
- [x] `appendResultToCsv` + `csvCell` escape helper in `agent-enrichment.js`
- [x] `outputCsv` config + `logResult` method
- [x] Wire into CLI demo and server handler
- [x] `.gitignore` + `.env.example` updates
- [x] Tests (header-once, append, escaping, enable/disable)
- [x] `npm test` (54 passed) and a live run appending a real row

## 6. Updates
- 2026-11-30 — Shipped. Live run on astreait.com appended a correctly-quoted row. (Separately noticed the user had set `AGENT_DRY_RUN=false` without running `npm run setup:hubspot`, so the HubSpot step 400'd on missing custom properties — unrelated to the CSV, which wrote fine because it runs before the sync.)

## 7. Explanation
- **What changed:** every enrichment now writes one row to a CSV, in dry-run and live alike.
- **How it works:** the agent reads `OUTPUT_CSV` (defaults to `enrichment-results.csv`). After a domain is analyzed, the caller calls `agent.logResult(result)`, which appends a row via `appendResultToCsv`. The first write creates the file and writes the header; later writes append. Cells with commas, quotes or newlines (e.g. the opener text) are wrapped in quotes and inner quotes are doubled, per the CSV standard. The write happens before the HubSpot sync, so results are captured even if the sync is skipped or fails.
- **Files/functions:** `src/agent-enrichment.js` (`DEFAULT_CSV`, `CSV_COLUMNS`, `csvCell`, `appendResultToCsv`, `this.outputCsv`, `logResult`, CLI demo call + export); `src/server.js` (try/catch call in the webhook handler); `.gitignore`; `.env.example`; `tests/agent.test.js` (CSV describe block).
- **Decisions:** default-on; no new dependency; write before sync.
- **Verification:** `npm test` → 54 passed (was 52). Live CLI run appended a real astreait.com row with the opener correctly quoted.
- **Edge cases/limits:** `existsSync`-then-write can race under concurrent writers (fine for single-process, low volume — noted in a `ponytail:` comment); the CSV is append-only and never de-duplicated, so re-running the same domain adds another row.
