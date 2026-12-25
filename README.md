# Sharpen

Sharpen is a general-purpose chat interface with one additional gesture: choose **Annotate** on a reply, select a sentence or a complete Markdown element, leave a note, and choose **Sharpen reply** to revise only what that note requires.

The interface is a single clean chat column. It does not expose the underlying data model or require any special vocabulary. Ordinary messages, explanations, prose, bullets, and follow-up questions all use the same composer.

## What the app does

- Handles ordinary back-and-forth chat without forcing a list or any other response shape
- Renders natural Markdown prose, headings, lists, tables, code, quotes, links, and inline formatting
- Splits prose into selectable sentences and keeps each complete Markdown element selectable as one unit
- Uses an explicit Annotate mode, with touch scrolling protected from accidental selection and mouse drag selection available on desktop
- Keeps notes next to the text they concern
- Applies keep/remove choices locally and revises other text only after **Sharpen reply**
- Shows only the current reply in the conversation; earlier versions are available in an on-demand, read-only history viewer
- Attaches follow-up answers to the selected text without rewriting it
- Generates up to 10 impact-ranked clarifying questions, with preset or custom answers and a Skip choice
- Keeps only the top three open questions visible in a collapsible inline panel
- Applies answered questions as soft preferences through **Improve reply** and later chat context
- Saves chats and settings in browser local storage
- Exports a chat as Markdown

## Project structure

```text
public/
  index.html              Chat shell and plain-language settings
  styles.css              Responsive light/dark chat UI
  app.js                  Chat controller, annotation mode, history, and local persistence
  core.js                 Generic messages, notes, scoped revision, and export
  markdown.js             Safe Markdown parsing and rendering without runtime dependencies
  mistral.js              Same-origin browser client
worker/
  index.js                Worker entry point: API route plus static-asset fallback
functions/
  api/mistral.js          Shared proxy handlers and credential boundary
wrangler.jsonc            Workers Builds configuration; no secrets
tests/                    Node built-in test suites
.github/workflows/ci.yml  Syntax and regression checks
package.json              Test commands; no runtime dependencies
```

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

The browser never receives or stores the API key. Chat state is never written to the Worker or a database.

**Quota warning:** the same-origin proxy is not user authentication and has no rate limiting. Before sharing a deployment, restrict the project and `/api/mistral` with Cloudflare Access or equivalent authentication and quota controls; otherwise any visitor can consume the configured Mistral quota.

## Local preview

From the repository root:

```bash
npx wrangler dev --ip 127.0.0.1 --port 8788
```

This serves the Worker and static assets on loopback only. Real Mistral requests additionally require a locally configured runtime key; never commit that key or place it in `wrangler.jsonc`.

## Settings and uncertainty

The UI uses plain language and labels every default as a starting point rather than a guarantee.

| UI setting | Developer meaning | What remains uncertain |
| --- | --- | --- |
| Model name | `mistral-large-latest` | Account availability, context size, cost, and task fit |
| Creativity | Sampling temperature | The right value for the selected model and task |
| Response length | Maximum output tokens; defaults to 4000 | Reasoning and the visible answer share this budget, so larger replies may need more room |
| Instructions for replies | Editable natural-language prefix for replies and clarifying-question generation | Structured-response behavior and question selection vary by model |
| Instructions for Sharpen | Editable natural-language prefix | Revision quality varies by model and prompt |
| Instructions for selected-text answers | Editable natural-language prefix | Conflict detection varies by model and prompt |

The connection defaults are not exposed as user-facing technical controls. The native endpoint and `json_object` mode are documented by Mistral; account and model support still need verification. For Mistral Large 4 model IDs, the Worker explicitly sends `reasoning_effort: "low"`; without it, Large 4 defaults to high reasoning and can consume the entire output budget before producing a visible answer. Other model IDs do not receive that parameter. Saved response budgets below 4000 and timeouts below 60 seconds are raised when settings load so existing browsers receive the fix too.

Documentation checked on 2026-12-24:

- [Cloudflare Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) — automatic Git builds, project-name matching, and preview behavior.
- [Cloudflare Workers static assets](https://developers.cloudflare.com/workers/static-assets/) — asset bindings and Worker routing.
- [Mistral chat completions](https://docs.mistral.ai/inference/conversations/chat-completion) — native endpoint and `mistral-large-latest` examples.
- [Mistral JSON mode](https://docs.mistral.ai/inference/conversations/structured-output/json-mode) — `response_format: {"type": "json_object"}` and stringified JSON content.
- [Mistral reasoning](https://docs.mistral.ai/inference/conversations/reasoning) — Large 4 supports `low`, `medium`, and `high`; omitting the setting uses `high`, and thinking chunks share the completion budget with final text.

## Clarifying questions

- Each model response can add 0 to 10 questions. The app keeps the highest-impact 10 from that response even if they are unsorted, and shows the top three open clarifying questions first.
- Questions can concern the whole reply or specific passages. Preset answers take one tap; every question also accepts a custom answer and can be skipped.
- The question panel and previous answers are collapsible so they do not compete with the reply or annotation controls.
- Answering saves a soft preference; it does not rewrite the reply immediately. **Improve reply** considers all unapplied answers together, alongside any pending notes, only when chosen.
- Skipped questions are excluded from model context. Answered questions remain soft context for later revisions and normal replies; they never override newer instructions, explicit notes, kept text, or removed text.

## Local persistence and privacy

- `sharpen.chat.v2` stores chats, ordinary messages, replies, selectable text, notes, follow-ups, questions, preset options, impact rankings, answer/application status, changes, and convergence metadata.
- `sharpen.settings.v2` stores the model name, sampling choices, response length, connection defaults, and editable instructions.
- Clearing site data removes these records. Export is the portable backup format.
- There is no cross-chat preference learning and no server-side chat database.
- Normal replies use recent chat history and answered clarifications as soft context. A follow-up attached to selected text receives only the current reply, applied notes, and that question—not the chat transcript, pending notes, or other follow-up threads.

## Revision correctness

1. Notes remain pending until **Sharpen** is chosen for that reply.
2. Declared relationships determine which passages may change. Unclear targeting becomes a question.
3. Only editable passages are sent for revision. Removed passages and unrelated chat history are excluded.
4. Keep/remove choices are applied by the system, not delegated to the model. Kept text requires explicit permission before revision.
5. Every proposed edit needs a valid note or answered question and a reason. Out-of-scope or unjustified responses fail without committing a partial revision.
6. Every passage outside the requested scope is compared byte-for-byte. Kept and removed passages have additional protection.
7. With no new notes or unapplied answers, Sharpen returns the same reply object and byte-identical serialization. Convergence metadata is stored separately.
8. Clarification answers are revision causes, not annotation notes. They cannot unlock kept text, restore removed text, or create kept-text escalation questions, and they are marked applied only after a successful revision.

## Verification

```bash
npm run check
npm test
npx wrangler deploy --dry-run
```

The suites cover generic prose, bullets, Markdown elements and tables, safe rendering, raw Markdown replies, normal chat context, selection routing, inline notes, idempotence, conservation, atomic scope failures, kept-text escalation, removed-text restoration, follow-up isolation, ranked clarifications, soft-constraint revision, skipped-question exclusion, exports, Worker routing, static-asset fallback, proxy validation, credential non-disclosure, opt-in touch-safe annotation, on-demand history, and checks that the user-facing shell avoids implementation jargon and forced response shapes. CI runs the Node checks on pushes and pull requests.

Proxy tests mock the upstream fetch. Real-browser interaction and live Mistral behavior still require a deployed smoke test with the chosen model and instructions.

## Current limits

- Automated web research is not included. Questions that need checking can be answered manually or left unresolved.
- The dependency-free renderer supports common Markdown elements, but not every extension such as footnotes, Mermaid diagrams, or embedded HTML. Raw HTML is escaped rather than executed.
- There is no telemetry, cross-chat resurfacing, or automated preference learning.

## License

MIT
