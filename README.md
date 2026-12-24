# Sharpen

Sharpen is an LLM interface that turns answers into structured, persistent artifacts refined through inline feedback. The chat is the commentary track; the artifact is the product.

This repository contains a dependency-free MVP for Cloudflare Pages. It uses vanilla HTML, CSS, and JavaScript in the browser, a Cloudflare Pages Function for Mistral API calls, and browser local storage for all application state.

## Included in the MVP

- Recommendation-list artifact generation with a thesis, status, confidence triage, and declared dependencies per item
- Click and drag selection across whole item blocks
- Evaluation, correction, direction, and structure annotations in one heuristic-routed composer
- Explicit-gesture-only Sharpen with scoped model edits and cause-grouped diffs
- System-enforced conservation outside the computed entailment closure
- Frozen kept items with an explicit escalation path
- Visible rejected items, rejection reasons, and a resurrection gate
- Open questions sorted by derived affected-item count, hover linking, and inline answers
- Side-question cards with isolated context, conflict display, and drag-to-correct routing
- Derived summary and ranking projections
- Per-item history, artifact versions, a local artifact index, and Markdown export
- A no-annotation Sharpen fixpoint test in CI
- Editable, visibly uncertain Mistral model, sampling, JSON-mode, endpoint, and prompt settings

## Project structure

```text
public/
  index.html              Static application shell
  styles.css              Responsive light/dark UI
  app.js                  Browser controller and local persistence
  core.js                 Pure artifact, closure, conservation, and export logic
  mistral.js              Same-origin browser API client
functions/
  api/mistral.js          Cloudflare Pages Function and credential boundary
tests/                    Node built-in test suites
.github/workflows/ci.yml  Syntax and regression checks
package.json              Test commands; no runtime dependencies
```

## Deploy to Cloudflare Pages

1. Push this repository to GitHub and create a Cloudflare Pages project connected to it.
2. Use no framework preset and leave the build command empty.
3. Set the build output directory to `public`.
4. Keep `functions/` at the repository root. Cloudflare Pages publishes `functions/api/mistral.js` as `/api/mistral`.
5. In **Settings → Environment variables**, add `MISTRAL_API_KEY` as a secret for the relevant production and preview environments.
6. Optionally set:
   - `MISTRAL_API_URL`: upstream chat-completions URL. The coded default is `https://api.mistral.ai/v1/chat/completions`; verify it against current Mistral documentation.
   - `MISTRAL_TIMEOUT_MS`: upstream timeout from 1000 to 25000 ms. The default is 25000 ms.
7. Deploy, open the app, and review **Settings** before making a real request.

The browser never receives or stores the API key. Artifact state is never written to the Pages Function or a database.

**Quota warning:** the same-origin proxy is not user authentication and has no rate limiting. Before sharing a deployment, restrict the project and `/api/mistral` with Cloudflare Access or equivalent authentication and quota controls; otherwise any visitor can consume the configured Mistral quota.

## Local preview

The static UI and local demo need no install or build step. Serve `public/` with any loopback-only static server. For example:

```bash
python3 -m http.server 8080 --bind 127.0.0.1 --directory public
```

The demo works without Mistral. Real generation, Sharpen, and side questions need the Pages Function and `MISTRAL_API_KEY`; a plain static server does not provide that route. If Wrangler is installed, `wrangler pages dev public` can provide the local Functions runtime.

## Configuration uncertainty

The defaults are starting points, not verified claims about a Mistral account or current model catalog. They are intentionally editable and labeled as uncertain in the UI.

| Setting | Default | Uncertainty |
| --- | --- | --- |
| Model | `mistral-large-latest` | Used in Mistral's current examples; confirm account availability, context size, and task fit |
| Temperature | `0.2` | A refinement heuristic; tune for the selected model |
| Max output tokens | `2400` | Confirm the model and account limits |
| JSON mode | Enabled | `json_object` is documented; confirm support for the chosen model and disable it if rejected |
| Browser timeout | `45000` ms | Tune for network and Pages Function limits |
| Upstream URL | Native `/v1/chat/completions` endpoint | Documented by Mistral; confirm the endpoint and API version for your account |
| Generation, Sharpen, and side-question prompts | Editable heuristics | Validate structured-output behavior with the selected model |
| Intent router | Local keyword heuristic | No model classifier or telemetry yet; misroutes need manual correction |

Documentation checked on 2026-12-24:

- [Cloudflare Pages Functions: get started](https://developers.cloudflare.com/pages/functions/get-started/) — `/functions` belongs at the Pages project root, not the static root; direct dashboard upload does not support Functions.
- [Mistral chat completions](https://docs.mistral.ai/inference/conversations/chat-completion) — native endpoint and `mistral-large-latest` examples.
- [Mistral JSON mode](https://docs.mistral.ai/inference/conversations/structured-output/json-mode) — `response_format: {"type": "json_object"}` and stringified JSON content.

## Local persistence and privacy

- `sharpen.state.v1` stores artifacts, items, annotations, rejection registers, open questions, side questions, versions, convergence metadata, and the active artifact index.
- `sharpen.settings.v1` stores the model alias, route, sampling values, timeout, JSON-mode choice, and prompts.
- Clearing site data removes these records. Markdown export is the portable backup format in this MVP.
- There is no cross-session preference learning and no server-side artifact database.
- Task content and the scoped context described below are sent to Mistral for generation, Sharpen, and side questions. Rejected items, pending annotations, chat transcripts, and other side-question threads are excluded from side-question context.

## Refinement correctness model

1. Annotations remain pending until the explicit **Sharpen** gesture.
2. `computeClosure` uses declared dependencies to determine the writable item set. Undecidable targeting becomes an open question.
3. `createSharpenContext` sends only editable closure items and protected kept items. It does not ask the model to regenerate the artifact.
4. The system, not the model, applies explicit keep/reject verdicts. Kept items require an escalation approval before revision.
5. `applySharpenResponse` accepts only justified edits inside the closure. Additions are separately gated by the annotations and rejection register.
6. `assertConservation` compares every item outside the closure and rejects deletion, drift, or silent kept-item changes. A failed response commits no partial diff.
7. Summary and ranking elements are recomputed from item state rather than reread through the model.
8. With no pending annotations, Sharpen returns the same artifact object and a byte-identical JSON serialization. Convergence streaks live in separate metadata so the settled badge does not violate that fixpoint.

## Verification

```bash
npm run check
npm test
```

The Node suites cover idempotence, dependency closure, conservation, atomic scope failures, justification chains, kept-item escalation, explicit re-acceptance, resurrection gating, question resolution, side-question isolation, intent classification, Markdown export, proxy validation, credential non-disclosure, and static HTML/JS integration. CI runs both commands on pushes and pull requests.

The proxy tests mock the upstream fetch. Real Mistral behavior and real-browser interaction still require a deployed smoke test with the chosen model and prompts.

## Deliberate MVP limits

- Only recommendation lists are rendered. **Wrong shape?** preserves structure feedback, but hierarchy, table, timeline, and prose rendering are P1.
- Needs-research questions can be answered manually or marked unresolved. The batched web-search/page-fetch loop is P1.
- Plain-chat crystallization, dissolve-to-chat, cross-artifact resurfacing, telemetry, and multiple active artifacts are not included.
- The intent router is a visible heuristic, not the PRD's target production classifier.
- Confidence is used for question triage and linked weak-spot display only; it is not presented as a correctness guarantee.

## License

MIT
