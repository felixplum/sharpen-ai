# AGENTS.md

Guide for AI agents working on Sharpen. This map lets you load only the files a task needs instead of reading the whole app.

## What Sharpen is

A dependency-free single-page writing app served as a Cloudflare Worker with static assets. Each chat holds one living reply. The user selects a passage via its left-rail button, then either asks a question (answered inside a note thread, reply unchanged) or gives feedback (the reply is revised in place, previous versions kept in a read-only history). Mistral 5 Nano classifies every follow-up as `question` or `feedback`; the configured main model writes replies, revisions, and answers. Chats and settings persist in browser localStorage; the API key stays server-side.

## Codebase map

| Path | Responsibility |
| --- | --- |
| `public/app.js` | Entry point: wires DOM event listeners and starts rendering. Keep it thin. |
| `public/store.js` | All shared mutable state (`store`), localStorage persistence, settings sanitizing, `activeChat()`. |
| `public/core/constants.js` | Schema version, intent model ID, default settings and editable prompt prefixes. |
| `public/core/utils.js` | Pure helpers: text cleaning, IDs, cloning, conversation truncation. |
| `public/core/model.js` | Chat/reply/thread data model. Pure functions; mutations return a new artifact. |
| `public/core/context.js` | Clarifying-question context included in model calls. |
| `public/core/prompts.js` | Message builders for reply, revision, question-answer, and intent calls. |
| `public/core/parsing.js` | Parsing and validation of model JSON responses. |
| `public/core/validation.js` | Validation of persisted chats loaded from localStorage. |
| `public/core/export.js` | Markdown export of a chat. |
| `public/markdown.js` | Safe Markdown parser/renderer; emits the `data-selection-unit` attributes selection relies on. |
| `public/mistral.js` | Same-origin API client: timeouts, error normalization, automatic token-budget retries. |
| `public/ui/dom.js` | `byId`, toast, notices, busy state, composer sizing. |
| `public/ui/render.js` | Top-level render: request, reply, chat index. |
| `public/ui/threads.js` | Note-thread cards, markers, placement, open-question splitting. |
| `public/ui/selection.js` | Selection units, left-rail buttons, floating comment field. |
| `public/ui/history.js` | Read-only version-history dialog. |
| `public/flows/classify.js` | Nano intent classification (question vs feedback). |
| `public/flows/reply.js` | Initial reply generation. |
| `public/flows/revise.js` | Revision requests and Regenerate response. |
| `public/flows/annotate.js` | Routes a message through classify, then answer or revise. |
| `public/events/actions.js` | Click dispatch for every `data-action` attribute. |
| `public/events/forms.js` | Composer, selection, settings, and thread submit handlers plus keydown. |
| `functions/api/mistral.js` | Server-side proxy: request validation, credentials, upstream call. Never imported by browser code. |
| `worker/index.js` | Worker entry: `/api/mistral` route plus static-asset fallback. |
| `tests/` | Node built-in test runner suites, one per area. |
| `scripts/check.js` | Syntax-checks every JS file (`npm run check`). |

## Find the right file fast

- Change a prompt or default model → `public/core/constants.js` (editable prefixes) and `public/core/prompts.js` (message structure).
- Change how feedback revises the reply → `public/flows/revise.js` and `applyRevision` in `public/core/model.js`.
- Change question answering → `public/flows/annotate.js` and `createQuestionMessages` in `public/core/prompts.js`.
- Change intent classification → `public/flows/classify.js`, `createIntentMessages` in `public/core/prompts.js`, `parseIntent` in `public/core/parsing.js`.
- Change selection or the floating comment field → `public/ui/selection.js`.
- Change note threads or clarifying-question UI → `public/ui/threads.js`.
- Add a settings field → `sanitizeSettings` in `public/store.js`, `public/index.html`, `public/events/forms.js`.
- Change the API proxy or credential handling → `functions/api/mistral.js` only.

## Rules

- No runtime dependencies and no bundler: plain ES modules loaded directly by the browser.
- Dependencies flow one way: `core/` → `store.js` → `ui/` → `flows/` → `events/` → `app.js`. Never import from a later layer into an earlier one.
- Keep `public/app.js` and everything it imports safe to import in Node: no top-level DOM or localStorage access without a `typeof … === 'undefined'` guard. Tests import it directly.
- Browser code must never contain API keys or Authorization headers; the only credential boundary is `functions/api/mistral.js`. Enforced by `tests/static.test.js`.
- Shared state lives in `public/store.js` only. Do not create module-local copies of chats, settings, or UI flags.
- Run `npm run check && npm test` before committing.
