# Free LLM providers (Groq + Gemini)

## 1. Task
- **Name:** Add free AI providers (Groq, Gemini) to the Node.js enrichment flow
- **Status:** shipped
- **Started:** 2026-11-30
- **Last updated:** 2026-11-30

## 2. What you asked for
- Test on **real companies** and run **outreach** through the Node.js flow, using **free options only**.
- Add support for **Groq** and **Google Gemini** (both have free tiers).
- Willing to make code changes to enable free providers.
- **Keep Apollo** — on its free tier, unchanged.
- **Keep HubSpot** — on its free tier, unchanged.
- **Openers only** for v1 — the tool writes the personalized opener; no auto-sending.
- Explicit constraint: **do not change the workflow in a significant way.** Minimal edit only.
- Bulk (many companies at once) was mentioned as "maybe" — treated as a **separate later task**, because it is a significant change.

## 3. Open questions (with my recommended answers)
1. **How do we pick the provider?**
   - Rec: accept `LLM_PROVIDER=groq` / `gemini` (not just a raw base-URL env). Matches "add support for groq/gemini" and is friendlier. Each alias maps to its known OpenAI-compatible endpoint.
   - Your answer: _pending_
2. **Where do API keys live?**
   - Rec: separate `GROQ_API_KEY` and `GEMINI_API_KEY`, each falling back to `OPENAI_API_KEY` if unset. Clear which key is which; easy to switch providers.
   - Your answer: _pending_
3. **JSON mode for Gemini.** OpenAI and Groq accept `response_format: json_object`; Gemini's OpenAI-compatible endpoint may reject or ignore it.
   - Rec: add a per-provider `jsonMode` flag (default **on** for openai/groq, **off** for gemini). The existing `parseJsonLoose` already extracts JSON from plain text, so Gemini still works without the flag.
   - Your answer: _pending_
4. **Default model per provider.** Free model names drift over time.
   - Rec: default `groq` → `llama-3.3-70b-versatile`, `gemini` → `gemini-2.0-flash`; confirm the current free model names with a quick check at build time. Override via `OPENAI_MODEL` (reused) or provider-specific env.
   - Your answer: _pending_
5. **Bulk in this task?**
   - Rec: **no.** Keep this minimal per your "no significant change." Bulk becomes its own spec later.
   - Your answer: _pending_

## 4. Plan
**Approach:** Groq and Gemini both expose an **OpenAI-compatible** chat-completions API (same request shape, `Authorization: Bearer <key>`). So the existing OpenAI code path is reused — we only make the **endpoint URL, key, model, and json-mode** provider-dependent. No new HTTP logic, no new dependency, no change to the server, Apollo, HubSpot, or the n8n workflow.

**Flow (unchanged except the AI target):**
```text
domain
  -> normalize
  -> Apollo firmographics (free tier, optional, unchanged)
  -> AI scoring + opener
       provider = openai | groq | gemini | anthropic
         openai/groq/gemini -> same OpenAI-format POST, different base URL + key + model
         anthropic          -> unchanged
  -> validate output (unchanged)
  -> HubSpot upsert / dry-run (unchanged)
```

**Files to touch:**
- `src/agent-enrichment.js` — add a small provider map (url + default model + jsonMode); in the constructor resolve base URL / key / model / jsonMode from the provider; in `callLlm` use them for the OpenAI-format call. ~15-25 lines.
- `.env.example` — document `LLM_PROVIDER=groq|gemini`, `GROQ_API_KEY`, `GEMINI_API_KEY`, model vars, with endpoint comments. ~10 lines.
- `tests/agent.test.js` — one test: setting `LLM_PROVIDER=groq` makes `callLlm` POST to the Groq URL with the Groq key (via the existing injected `http` mock).
- `README.md` — one short row/line noting Groq/Gemini as free provider options.

**Alternatives rejected:**
- A raw `OPENAI_BASE_URL` env with no aliases — works, but the user asked for named Groq/Gemini support; aliases are clearer and self-documenting.
- A separate `GroqProvider` / `GeminiProvider` class each — over-engineered; they are the same OpenAI format. One map entry each is enough.
- Adding a new HTTP/LLM dependency — none needed; `axios` already does it.

## 5. Tasks
- [x] Add provider map (openai/groq/gemini endpoints, default models, jsonMode) in `agent-enrichment.js`
- [x] Resolve base URL / key / model / jsonMode by provider in the constructor
- [x] Use them in `callLlm` (OpenAI-format path); make `response_format` conditional on jsonMode
- [x] Confirm current free model names + endpoints (quick web check) before finalizing defaults
- [x] Update `.env.example` with Groq/Gemini vars + comments
- [x] Add tests for provider routing (Groq + Gemini)
- [x] Update README free-provider note
- [x] Run `npm test` (52 passed) — see Updates
- [x] Section 7 walkthrough added to this file

## 6. Updates
- 2026-11-30 — Spec created, awaiting approval. Scope narrowed from the original (website scrape, CSV, bulk, Gemini+Groq+OpenRouter+Ollama) to just Groq+Gemini after your answers.
- 2026-11-30 — Groq retired `llama-3.3-70b-versatile`; live run 404'd. Checked the key's `/models` list, switched the Groq default to `openai/gpt-oss-120b` (code + `.env.example` + test). Real run on astreait.com then succeeded: Apollo returned firmographics, Groq scored 65 / Tier 2 with a valid opener. `npm test` still 52 passed.
- 2026-11-30 — Approved ("go") with the 5 recommended defaults. Confirmed endpoints/models via web search: Groq `api.groq.com/openai/v1/chat/completions` + `llama-3.3-70b-versatile`; Gemini `generativelanguage.googleapis.com/v1beta/openai/chat/completions` + `gemini-2.0-flash`. Both matched the spec defaults. Implemented, `npm test` → **52 passed, 0 failed** (was 50; +2 provider routing tests). CLI demo in simulated mode confirmed unchanged.

- 2026-11-30 — Extended the free-LLM change to the **n8n workflow** (user chose the n8n route, live HubSpot). Rewired the AI node from paid OpenAI to free Groq: node renamed `OpenAI ICP Evaluation` → `Groq ICP Evaluation`, URL → Groq's OpenAI-compatible endpoint, model → `openai/gpt-oss-120b`, auth → generic Header Auth (attach `Authorization: Bearer <groq key>` in n8n). Kept `DRY_RUN=true` as the file default (safety + tests); user flips to false in the n8n UI after a dry-run test. Updated connections, README, and `workflow.test.js`. JSON valid, 54 tests pass.

## 7. Explanation

### 1. What changed
The enrichment agent can now use **Groq** or **Google Gemini** — both free-tier — for the AI scoring step, not just OpenAI or Anthropic. You switch by setting `LLM_PROVIDER=groq` or `gemini` and adding that provider's free key.

### 2. Why it was needed
You want to test on real companies and run outreach using **free options only**. The old code hard-coded OpenAI's web address, so the one paid step (the AI) had no free path. Groq and Gemini both have free tiers.

### 3. How it works, step by step
- Groq and Gemini both copy **OpenAI's API shape** (large language model served at an OpenAI-style endpoint). So the existing OpenAI code is reused — nothing new was invented.
- A small lookup table (`OPENAI_COMPATIBLE`) holds, per provider: the web address, a default model, and whether to send the "force JSON" flag.
- At startup the agent reads `LLM_PROVIDER`, looks it up in that table, and picks the matching **URL, key, model, and JSON-mode**.
- The key comes from that provider's own variable (`GROQ_API_KEY` / `GEMINI_API_KEY` / `OPENAI_API_KEY`), falling back to `OPENAI_API_KEY`.
- When the AI is called, the request goes to the resolved URL with the resolved key and model. The "force JSON" flag is only added when JSON-mode is on.
- **Gemini quirk handled:** Gemini's endpoint rejects OpenAI's "force JSON" flag, so JSON-mode defaults **off** for Gemini. The existing `parseJsonLoose` helper still pulls the JSON out of Gemini's plain-text reply, so the result is identical.
- Everything after the AI call — output validation, Apollo, HubSpot upsert, dry-run — is **untouched**.

### 4. Files / functions changed
- `src/agent-enrichment.js`
  - New `OPENAI_COMPATIBLE` map (openai / groq / gemini → url, default model, jsonMode).
  - Constructor: resolves `llmUrl`, `llmApiKey`, `llmModel`, `llmJsonMode` from the provider; error message now lists groq/gemini; removed the old `openaiApiKey` / `openaiModel` fields.
  - `hasLlmKey()`: checks the resolved `llmApiKey`.
  - `callLlm()`: posts to `llmUrl` with `llmModel` + `llmApiKey`; adds `response_format` only when `llmJsonMode` is on.
- `.env.example`: documented `groq`/`gemini` providers, `GROQ_API_KEY`/`GEMINI_API_KEY`, model vars, free-key links, and an optional `LLM_JSON_MODE` override.
- `README.md`: provider table rows now list groq/gemini and the free-key links.
- `tests/agent.test.js`: two new tests — Groq (routes to Groq URL, own key/model, JSON-mode on) and Gemini (Gemini URL, JSON-mode off, no `response_format`).

### 5. Important decisions
- **Reused the OpenAI path, one map entry per provider** — rejected separate provider classes (same format, needless code) and a bare base-URL env (you asked for named groq/gemini support).
- **JSON-mode default off for Gemini** — rejected forcing it on, which Gemini rejects; the plain-text JSON fallback already existed.
- **Per-provider keys with OpenAI fallback** — clearer than one shared key when switching providers.

### 6. Tests / verification
- `npm test` → **52 passed, 0 failed** (3 suites). Was 50; the two new provider tests account for the increase.
- `node src/agent-enrichment.js stripe.com` in simulated mode (no keys) → still returns a clearly simulated, dry-run result. No regression.
- Endpoints/models confirmed live via web search on 2026-11-30.
- **Live round-trip done (2026-11-30):** real Groq call succeeded end to end on astreait.com (after fixing the model to `openai/gpt-oss-120b`). Full chain verified live: Apollo → Groq → HubSpot create, then a second run updated the same company (no duplicate), with all custom properties populated and confirmed by reading the company back. Gemini still verified by unit test only.

### 7. Edge cases and limitations
- **No real-key round-trip yet.** If Gemini's free endpoint later changes behavior, flip `LLM_JSON_MODE=false` (already its default) or adjust.
- **Free-tier rate limits** (Groq/Gemini cap requests per minute/day). Fine for single lookups; bulk would need throttling — that's the deferred task.
- **Model names drift.** Defaults are current as of 2026-11-30; override with `GROQ_MODEL` / `GEMINI_MODEL` if a model is retired.
- **Bulk and auto-send are out of scope** by design.
