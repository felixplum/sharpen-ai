# Sharpen

Sharpen is a single-artifact writing interface. Ask for a reply, use the thin rails on the left to select a sentence or element, and either ask a question or suggest a change. Questions open small, toggleable note threads; feedback revises the one current reply in place.

There is no annotate mode, no ask/edit/remove mode selector, and no inline stack of superseded replies. Earlier versions are available only in the read-only history viewer.

## What the app does

- Creates one living reply for each chat from the initial request
- Provides thin, keyboard-accessible rail buttons on the left of sentences, paragraphs, bullets, tables, code, quotes, and headings; selection is a direct click or tap, never a scroll gesture
- Keeps the floating comment field open through focus and scrolling until explicit dismissal
- Leaves the native browser context menu, including copy, unchanged
- Uses `mistral-5-nano` to classify each subsequent message as a question or feedback
- Answers questions without changing the reply and keeps the conversation in a toggleable note thread
- Includes up to ten high-impact clarifying questions in the same response as each reply or revision; the three highest-impact open questions stay visible and the rest are collapsible
- Saves answers to proactive questions as soft preferences and keeps Regenerate response visible with or without pending answers
- Manages response length automatically, retrying truncated main-model responses with a larger budget instead of asking the user to tune a setting
- Places selection notes near the relevant passage and general notes at the top of the reply
- Revises the complete reply in place when feedback is given, asking the model to stay as close as possible otherwise
- Keeps previous versions in an on-demand, read-only history viewer
- Supports follow-up questions and feedback inside an existing note thread
- Renders natural Markdown prose, headings, lists, tables, code, quotes, links, and inline formatting
- Saves chats and settings in browser local storage and exports the current reply as Markdown

## Interaction model

1. The first message in a new chat uses one combined main-model response flow returning both `reply` and `questions`; there is no separate question-generation phase. A truncated response is retried automatically with a larger budget.
2. The combined response is validated before rendering. It can retain up to ten non-duplicate, impact-ranked clarifying questions. The three highest-impact open questions stay visible as `?` markers; additional open questions sit in a collapsible “Show more” disclosure. The first new question opens automatically.
3. Answering a proactive question saves a soft preference. Regenerate response stays visible in the thread and reply actions, including after earlier answers were applied, and the reply does not change until that button is selected.
4. Every later composer, selection, or note-thread message is classified by Mistral 5 Nano. The classifier returns only `{"intent":"question"}` or `{"intent":"feedback"}` using structured JSON output, the API-compatible temperature of 1, low reasoning effort, and a bounded 256-token output budget.
5. A question is answered by the configured main model using the original request, current reply, exact selection, complete surrounding element, and existing note conversation. The reply and its version number do not change.
6. Feedback and Regenerate response use the combined main-model flow returning the complete revised `reply` and any new `questions` together. The prompt explicitly requires structural and semantic closeness except where the feedback requires a change. Answered proactive questions are included as soft preferences, and regeneration bypasses intent classification because the button is an explicit revision request.
7. A successful revision replaces the current reply and moves the previous version into history. General feedback creates no inline note; selection feedback leaves a small note marker.
8. If Nano returns invalid output or is unavailable, the app shows the error and preserves the user’s message. It never falls back to question-mark or keyword heuristics. A combined response missing its reply or questions list is rejected rather than silently dropping either part.

Each selectable unit has a thin vertical rail button on its left. Clicking, tapping, or keyboard-activating the rail selects that unit and opens the comment field; ordinary scrolling never selects anything. Formatted paragraphs select as a whole so inline Markdown remains intact. The comment field dismisses only on outside pointer-down, Escape, the native context menu, or successful submit—not on focus, selection collapse, or scrolling.

Change requests phrased as questions, such as “Could you shorten this?”, are explicitly covered by the classifier prompt. Follow-up messages inside a note are classified again, so a thread can contain both discussion and feedback.

## Project structure

```text
AGENTS.md                 Codebase map and conventions for AI agents
public/
  index.html              Single-reply shell, floating selection field, and settings
  styles.css              Responsive light/dark reply, note, and composer UI
  app.js                  Entry point: event wiring only
  store.js                Shared state, persistence, and settings sanitizing
  core/                   Pure domain logic
    constants.js          Schema version, intent model, default settings
    utils.js              Text, ID, and conversation helpers
    model.js              Chat, reply, version, and note-thread operations
    context.js            Clarifying-question context for model calls
    prompts.js            Message builders for every model call
    parsing.js            Model response parsing and validation
    validation.js         Persisted-chat validation
    export.js             Markdown export
  ui/                     Rendering and DOM interaction
    dom.js                Element lookup, toast, notices, busy state
    render.js             Request, reply, and chat-index rendering
    threads.js            Note threads and clarifying-question placement
    selection.js          Left-rail selection and the floating comment field
    history.js            Read-only version history dialog
  flows/                  AI request flows
    classify.js           Nano intent classification
    reply.js              Initial reply generation
    revise.js             Revisions and Regenerate response
    annotate.js           Question-vs-feedback routing
  events/                 Event handlers
    actions.js            Click dispatch for data-action attributes
    forms.js              Composer, selection, settings, and thread forms
  markdown.js             Safe Markdown parsing and rendering without runtime dependencies
  mistral.js              Same-origin browser client with per-call model overrides
worker/
  index.js                Worker entry point: API route plus static-asset fallback
functions/
  api/mistral.js          Shared proxy handlers and credential boundary
scripts/
  check.js                Syntax check for every JS file
wrangler.jsonc            Workers Builds configuration; no secrets
tests/                    Node built-in test suites
.github/workflows/ci.yml  Syntax and regression checks
package.json              Test commands; no runtime dependencies
```

See [AGENTS.md](AGENTS.md) for the dependency rules between these modules and pointers from common tasks to the files they touch.

## Settings and uncertainty

| UI setting | Developer meaning | What remains uncertain |
| --- | --- | --- |
| Model name | Main model for replies, revisions, question answers, and proactive questions; defaults to `mistral-large-latest` | Account availability, context size, cost, and task fit |
| Creativity | Sampling temperature for the main model | The right value for the selected model and task |
| Instructions for replies | Editable natural-language prefix for initial replies | Response behavior varies by model and prompt |
| Instructions for revisions | Editable natural-language prefix for full-reply revisions | Revision quality and semantic drift vary by model and prompt |
| Instructions for question answers | Editable natural-language prefix for note-thread answers | Answer quality and conflict handling vary by model and prompt |
| Instructions for clarifying questions | Editable natural-language prefix for proactive question generation | Question relevance and frequency vary by model and prompt |

Intent classification always uses `mistral-5-nano`, separately from the editable main model. Initial replies and revisions use one structured JSON response containing a Markdown `reply` and a `questions` array; question answers remain plain Markdown. JSON mode is also used for Nano classification. Mistral 5 Nano and Flash reject lower sampling temperatures, so the Worker omits any temperature other than 1 for those model IDs rather than sending an invalid request. For Mistral Large 4 model IDs, the Worker explicitly sends `reasoning_effort: "low"`; prompts also ask for brief reasoning and reserve enough output tokens for the complete answer. Browser timeouts and connection failures are reported explicitly instead of exposing the raw `Failed to fetch` error. Main-model responses start with 4000 tokens and automatically retry truncation with doubled budgets up to 16384; saved response-length overrides are ignored. Saved timeouts below 60 seconds are raised when settings load.

Mistral documentation:

- [Mistral 5 Nano](https://docs.mistral.ai/models/mistral-5-nano) — official API IDs `mistral-5-nano` and `mistral-5-0-nano`, structured outputs, pricing, and limits
- [Mistral chat completions](https://docs.mistral.ai/inference/conversations/chat-completion)
- [Mistral structured outputs](https://docs.mistral.ai/inference/conversations/structured-output)
- [Mistral reasoning](https://docs.mistral.ai/inference/conversations/reasoning)

## Local persistence and privacy

- `sharpen.chat.v3` stores each chat’s original request, current reply, version history, and note threads
- `sharpen.settings.v3` stores the main model, sampling choices, and editable instructions
- The previous v2 records are not migrated to the new interaction model
- Clearing site data removes these records. Export is the portable backup format
- There is no server-side chat database, cross-chat preference learning, or telemetry in the app
- The browser never receives or stores the API key

## Revision model and limits

The old block-edit schema, scope closure, protected-block registers, and byte-for-byte conservation checks are intentionally removed. Revision is now a complete regeneration with a strong closeness instruction and version snapshots.

This is simpler and more flexible, but it is not a guarantee: the model can still drift beyond the requested change. Use History to inspect earlier versions. Notes anchored to text that no longer exists are collected below the reply under “Notes from earlier versions”; repeated identical passages may require manual inspection because anchoring is quote-based.

The dependency-free renderer supports common Markdown elements, but not every extension such as footnotes, Mermaid diagrams, or embedded HTML. Raw HTML is escaped rather than executed.

## Deploy with Workers Builds

The repository is configured for the existing **Worker with static assets**, not for a Pages Functions project. No manual upload or dashboard build edits are required.

1. Keep the `name` in `wrangler.jsonc` exactly equal to the dashboard project name. The included value is `sharpen-ai`. Workers Builds rejects a mismatch, so update this one field if the project is renamed.
2. Push to the connected branch. The automatic deployment runs Wrangler, bundles `worker/index.js`, and serves `public/` through the `ASSETS` binding. The top-level `"previews": {}` block is required by `npx wrangler preview`; assets and compatibility settings remain at the top level.
3. After the Worker exists, open **Settings → Variables and Secrets** and add `MISTRAL_API_KEY` as a **Worker runtime secret**. For previews, configure the preview’s runtime settings separately. Do not put the key in `wrangler.jsonc` or source control.
4. Push or redeploy so the runtime secret takes effect.
5. Verify the API route without using a key:

```bash
curl -i https://YOUR_WORKERS_DEV_URL/api/mistral
```

The expected response is HTTP 405 with `{"error":"Use POST for Mistral requests."}`. A static 404 means the Worker entry point was not deployed.

**Build variables and runtime variables are different.** Adding a build variable alone does not make `env.MISTRAL_API_KEY` available to the Worker. The key must be configured as a runtime secret for the deployed Worker or preview.

Optional runtime settings:

- `MISTRAL_API_URL`: upstream chat-completions URL. The default is `https://api.mistral.ai/v1/chat/completions`.
- `MISTRAL_TIMEOUT_MS`: upstream timeout from 1000 to 120000 ms. The default is 60000 ms.

**Quota warning:** the same-origin proxy is not user authentication and has no rate limiting. Before sharing a deployment, restrict the project and `/api/mistral` with Cloudflare Access or equivalent authentication and quota controls; otherwise any visitor can consume the configured Mistral quota. Every classified message makes a Nano call followed by a main-model call. Initial replies and revisions use one combined response flow for the reply and its questions; if that response is truncated, automatic budget expansion retries it and can consume additional main-model tokens.

Cloudflare documentation:

- [Cloudflare Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/)
- [Cloudflare Workers static assets](https://developers.cloudflare.com/workers/static-assets/)

## Local preview

From the repository root:

```bash
npx wrangler dev --ip 127.0.0.1 --port 8788
```

This serves the Worker and static assets on loopback only. Real Mistral requests additionally require a locally configured runtime key; never commit that key or place it in `wrangler.jsonc`.

## Verification

```bash
npm run check
npm test
npx wrangler deploy --dry-run
```

The suites cover the living-reply model, version history, rail selection and general feedback, surrounding-element context, combined reply-and-question validation, automatic response-budget expansion, proactive question answers and explicit regeneration, question threads and follow-ups, bounded low-effort Nano request overrides, structured intent parsing without heuristic fallback, safe user and assistant Markdown rendering, compact composer sizing, exports, storage validation, Worker routing, proxy validation, credential non-disclosure, popover persistence, and the absence of the old annotate-mode controls.

Proxy and classifier tests mock upstream fetch. Real-browser rail layout, touch interaction, composer layout, note anchoring, and live Mistral behavior still require a deployed smoke test with the chosen main model and instructions.

## License

MIT
