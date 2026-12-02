# Signal + Quality Scoring

## 1. Task

- **Name:** signal-quality-scoring
- **Status:** shipped
- **Started:** 2026-12-02
- **Last updated:** 2026-12-02

Add a "signal + quality" slice to the lead-scoring tool. The **score is computed
in code** from derived features. The **LLM writes narrative only** and never sets
or changes the number. Additive, no new runtime deps, no Python.

## 2. What you asked for

- **Derived features** (new `src/features.js`, pure functions over `mapApolloRow`
  facts + the raw row):
  - `usesSalesforce`, `salesforceProducts[]` (Sales/Service/Marketing Cloud, Pardot,
    Platform, CPQ)
  - `dualCrm` (Salesforce **and** Dynamics/HubSpot both present)
  - `marketingStack`, `integrationSurface[]`
  - `authorityGeo` (country from the phone dial code), `authorityOffshore`
    (phone country ≠ company country)
  - `employeeCountLocal` vs global reconciliation
  - `accountStage`, `accountOwner` from the export columns
- **Rule-based score** (new `src/score.js`): deterministic features →
  `{ icpScore 0-100, reasons[] }`. Tier/action/confidence derived from the score
  as today. Thin data (<3 real fields) caps score + confidence. Weights live in a
  config object so they're tunable. **This replaces the LLM score entirely — the
  code ignores any `icpScore` the model returns.**
- **LLM narrative only:** proper system message; given the normalized record +
  features + score + reasons, the model writes `strengths`, `redFlags`,
  `keySignals`, `personalizationHook`, and a new `sampleEmail`. Hard prompt rules:
  cite the source field for every strength/flag; never flag the mere absence of a
  product as a red flag; never restate or change the score; be honest about low
  fit, no softening. Strict JSON, validate, one repair retry.
- **`sampleEmail`:** subject + 4-6 line body, per-company, grounded in features.
  Rubric: one specific non-obvious observation (e.g. dual-CRM), one proof point
  (Astrea PDO/MSP, 500+ clients), a soft CTA (no-cost org health review). Seed 2-3
  few-shot examples. Add as a collapsible column + include in CSV export.
- **CRM dedup + decision-maker task:** surface `accountStage`/`accountOwner`; flag
  already-owned leads instead of re-cold-pitching; when `authorityOffshore`, output
  a task like "find group CRM owner in <country>."
- Keep tier/action/confidence code-derived; keep existing columns; don't break the
  upload/run flow or the tests.
- Tests for feature extraction, score determinism (same input → same score), and
  the honesty/thin-data caps.

## 3. Open questions (answered)

1. **`employeeCountLocal`** — the export has only one `# Employees` column (no
   "local" count). → **Answer: drop it for now.** No backing column; don't invent a
   number. Keep the single `headcount`. (May revisit using suborg/retail-location
   data later.)
2. **Email proof points** — hardcode the seller identity? → **Answer: yes**, in a
   config object (`SELLER` constant). Account owners are `@astreait.com`, so the
   seller is Astrea. Changeable later.
3. **Thin-data cap** — → **Answer: yes.** <3 real fields → hard-cap `icpScore` ≤ 40
   (Tier 3 ceiling) **and** `confidence` = Low.
4. **Dual-CRM / product detection source** — → **Answer: both.** Match on the
   `Technologies` **and** `Keywords` columns (not Technologies only).

## 4. Plan

### The one real change

Today `analyzeRow` → `validateInsightOutput(raw, facts)` reads `raw.icpScore`
**straight from the LLM** ([agent-enrichment.js:264-280](../../src/agent-enrichment.js#L264-L280)).
Tier/action/confidence are *already* code-derived. So the only flip is **who fills
`icpScore`**: move it from the LLM to `score.js`. The field name stays, so the
worker, store, CSV export and frontend keep reading `icpScore` unchanged.

### New flow (text diagram)

```
mapApolloRow(row)  ──►  facts            (existing, unchanged)
        │
        ▼
extractFeatures(facts, row)  ──►  features   (NEW src/features.js, pure)
        │
        ▼
scoreLead(features, facts)  ──►  { icpScore, reasons[] }   (NEW src/score.js)
        │                         + thin-data cap (<3 fields → ≤40, conf Low)
        ▼
tier = tierFromScore   action = actionFromScore   confidence = confidenceFromFacts  (existing)
        │
        ▼
LLM narrative call  (facts + features + score + reasons in the prompt)
    returns: strengths, redFlags, keySignals, personalizationHook, sampleEmail
    (NO score — any icpScore the model returns is ignored)
        │
        ▼
assemble result  ──►  worker/store/CSV/frontend   (field names unchanged + new ones)
```

### Files to touch

| File | Change |
|------|--------|
| `src/features.js` | **NEW.** Pure `extractFeatures(facts, row)`. Dial-code→country map (only codes our lists use; `+1` stays ambiguous). CRM/product detection scans Technologies **and** Keywords. |
| `src/score.js` | **NEW.** `WEIGHTS` config object + `scoreLead(features, facts) → { icpScore, reasons }`. Thin-data cap. Deterministic (no randomness, no clock). |
| `src/agent-enrichment.js` | Rewire `analyzeRow`: compute score in code, ignore LLM score. New narrative system prompt + 2-3 few-shot examples + `SELLER` config. Add `sampleEmail` to the validated narrative. Export new fns. |
| `src/parse-export.js` | Add new keys to `COLUMNS` (surfaced features + `sampleEmail`). Drives CSV header everywhere. |
| `frontend/src/App.jsx` | Mirror new `COLUMNS`; add cells; `sampleEmail` as a collapsible/expandable cell. |
| `tests/` | NEW `tests/score.test.js` (features + determinism + thin-data/honesty caps). |

### Deliberately NOT changing

- `analyzeDomain` (the single-domain live-Apollo demo path) — spec is about the
  export/row flow only. Left as-is.
- `worker.js`, `store.js`, `app-server.js` export — they read `icpScore` and
  iterate `COLUMNS`; both keep working, no edits needed.
- `rate-limit.js`, the provider/fallback/throttle logic — untouched.

### Alternatives rejected

- **One file instead of two** (`features` + `score` merged): rejected — they test
  separately and read cleaner apart. Still only pure functions, no abstraction tax.
- **Technologies-only CRM detection**: rejected per Q4 — using Keywords too.
- **LLM keeps scoring, code just overrides**: rejected — the point is the model
  never anchors on a number. Code computes it; the model never sees its own score.

## 5. Tasks

- [x] 1. `src/features.js` — `extractFeatures` + dial-code map + CRM/product detect. Unit-tested against the real sample row.
- [x] 2. `src/score.js` — `WEIGHTS` + `scoreLead` + thin-data cap. Determinism test.
- [x] 3. Rewire `analyzeRow` to use `scoreLead`; strip score from LLM output path.
- [x] 4. Narrative system prompt + few-shot + `SELLER` config + `sampleEmail`.
- [x] 5. CRM-dedup / decision-maker task fields (`accountStage`, `accountOwner`, offshore task).
- [x] 6. Add new columns to `parse-export.js` `COLUMNS` and `frontend/src/App.jsx`.
- [x] 7. Tests green (`npm test`), existing tests still pass.
- [x] 8. Section 7 walkthrough written into this file.

## 6. Updates

- 2026-12-02 — Spec drafted. Repo + real exports mapped. 4 open questions answered.
  Awaiting approval before any code.
- 2026-12-02 — Approved and shipped in 6 commits. All 96 tests pass; frontend
  builds; end-to-end smoke run on `samples/dubai8.xlsx` produced code-computed
  scores (54/60/89) with cited reasons and the CRM-dedup task, even with no LLM
  key. One discovery during build: scoring no longer needs an LLM key at all, so
  the old "Unscored" state is gone — a keyless run now returns a real code score.

## 7. Explanation

### What changed
- **The ICP score moved from the LLM into code.** A new `src/score.js` computes
  `icpScore` from derived features. The model is now told the score as a fixed
  fact and only writes narrative — it can no longer inflate or invent the number.
- **Two new pure modules:** `src/features.js` (reads signals off an export row)
  and `src/score.js` (turns signals into a 0-100 score).
- **A new `sampleEmail`** per company, plus surfaced signal columns in the CSV and
  the web table.

### Why it was needed
The old flow let the LLM pick the score. LLMs drift and flatter — the same row
could score differently run to run, and a weak lead could get talked up. Sales
can't trust a number the model made up. Moving the score to code makes it
**deterministic** (same input → same score, every time) and **auditable** (every
point has a cited reason).

### How it works, step by step
1. `mapApolloRow(row)` turns a raw export row into `facts` (unchanged).
2. `extractFeatures(facts)` derives signals:
   - **CRM/product detection** — scans the `Technologies` **and** `Keywords`
     columns for Salesforce, its product families (Sales/Service/Marketing Cloud,
     Pardot, CPQ, Platform…), and other CRMs. `dualCrm` = Salesforce **and**
     another CRM both present (a messy estate = a services opportunity).
   - **Authority geo** — reads the country from the phone's dial code (`+971` →
     UAE) and compares it to the company country. `authorityOffshore` = they
     differ (the decision-maker may sit in another country).
   - **CRM dedup** — if the row already has an `accountOwner`, it's in the CRM; the
     tool says "coordinate, don't re-cold-pitch." If offshore, it adds "find the
     group CRM owner in <country>."
3. `scoreLead(features, facts)` adds up weighted points (weights live in a
   `WEIGHTS` config object, so they're tunable) and returns
   `{ icpScore, reasons }`. **Thin data** (fewer than 3 real fields) caps the score
   at 40 and confidence at Low, so a near-empty row can't look like a hot lead.
4. Tier, action and confidence are derived from the score in code (as before).
5. The LLM is called with the facts, features, **and the computed score** as
   read-only context. Its system prompt forbids re-scoring, forbids flagging the
   mere absence of a product, and demands a source field cited for every strength
   and red flag. It returns `strengths`, `redFlags`, `keySignals`,
   `personalizationHook`, and `sampleEmail` — never a score.
6. `validateNarrative` cleans those text fields and **ignores any number** the
   model returns. The result row = code score + code-derived tier/action/confidence
   + surfaced signals + the LLM narrative.

### Files / functions changed
- **`src/features.js` (new)** — `extractFeatures`, `phoneCountry`,
  `phoneMatchesCountry`. Pure, deterministic, no network.
- **`src/score.js` (new)** — `scoreLead`, `revToNumber`, `realFieldCount`,
  `WEIGHTS`. The single source of the score.
- **`src/agent-enrichment.js`** — `mapApolloRow` now also reads Company Phone,
  Account Stage, Account Owner. New `SELLER` config, `NARRATIVE_SYSTEM` prompt
  (with a few-shot example), `buildNarrativeMessages`, `validateNarrative`,
  `cleanMultiline`. `analyzeRow` rewired to score in code and demote the LLM.
  Removed the old `validateInsightOutput`/`buildInsightMessages` (LLM-scored path).
- **`src/parse-export.js`** — added the new columns to `COLUMNS` (drives every CSV).
- **`frontend/src/App.jsx` + `styles.css`** — added a Signals column and a native
  collapsible `<details>` Email column; CSV export carries the new fields.
- **Tests** — `tests/signal-quality.test.js` (new, 20 tests: features, determinism,
  thin-data/honesty caps); `tests/export.test.js` updated to the new contract
  (score is code-computed; the LLM's number is ignored).

### Important decisions
- **Score in code, not a code override of the LLM.** The model never sees its own
  number, so it can't anchor on it. Cleaner than letting it guess and overriding.
- **`employeeCountLocal` dropped** — the export has only one employee count; no
  backing column, so no invented figure (Q1).
- **Dial-code table is hand-rolled**, not a dependency — ~70 codes covering the
  lists plus common regions. `+1` is US/Canada-ambiguous and handled explicitly.
- **`sampleEmail` is one string** (`Subject: …` + blank line + body), not a nested
  object — keeps the CSV flat and the frontend simple. Shown via native
  `<details>` (no JS).
- **Scoring made LLM-optional** — a nice side effect: you can score a list with no
  API key and still get real numbers; only the narrative needs a key.

### Tests / verification
- `npm test` → **96/96 pass** (6 suites), including the new 20-test
  signal-quality suite.
- `npm run build` in `frontend/` → builds clean (32 modules).
- End-to-end: `node scripts/enrich-export.js samples/dubai8.xlsx` (no key) →
  scores 54 / 60 / 89, correct tiers/actions, cited reasons, CRM-dedup task
  surfaced, all new columns in the CSV header.

### Edge cases and limitations
- **Phone without a `+`** (e.g. `02222…`) → country unknown, so `authorityOffshore`
  stays false (we don't guess). A missing phone or company country → not flagged
  offshore.
- **`+1`** can't distinguish US from Canada; treated as matching either, so a
  genuine US↔Canada offshore split won't be flagged.
- **CRM detection is substring-based** on Apollo's tool strings. A CRM Apollo
  doesn't list, or spells unusually, is missed. New vendors need a line in the
  catalog in `features.js`.
- **`WEIGHTS` are a first draft.** The numbers are reasonable for a Salesforce
  services seller but should be tuned against real win/loss data over time.
- **The `analyzeDomain` single-domain demo path is unchanged** — it still uses the
  old LLM-scored flow. Only the export/row flow got the new scoring.
