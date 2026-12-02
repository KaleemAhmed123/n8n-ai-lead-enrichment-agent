# Signal + Quality Scoring

## 1. Task

- **Name:** signal-quality-scoring
- **Status:** planned (awaiting approval)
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

- [ ] 1. `src/features.js` — `extractFeatures` + dial-code map + CRM/product detect. Unit-tested against the real sample row.
- [ ] 2. `src/score.js` — `WEIGHTS` + `scoreLead` + thin-data cap. Determinism test.
- [ ] 3. Rewire `analyzeRow` to use `scoreLead`; strip score from LLM output path.
- [ ] 4. Narrative system prompt + few-shot + `SELLER` config + `sampleEmail`.
- [ ] 5. CRM-dedup / decision-maker task fields (`accountStage`, `accountOwner`, offshore task).
- [ ] 6. Add new columns to `parse-export.js` `COLUMNS` and `frontend/src/App.jsx`.
- [ ] 7. Tests green (`npm test`), existing tests still pass.
- [ ] 8. Section 7 walkthrough written into this file.

## 6. Updates

- 2026-12-02 — Spec drafted. Repo + real exports mapped. 4 open questions answered.
  Awaiting approval before any code.

## 7. Explanation

_(Filled in when the work ships.)_
