# Sharpen

Sharpen is a general-purpose chat interface with one additional gesture: select any sentence or bullet in a reply, leave a note, and choose **Sharpen** to revise only what that note requires.

The interface is a single clean chat column. It does not expose the underlying data model or require any special vocabulary. Ordinary messages, explanations, prose, bullets, and follow-up questions all use the same composer.

## What the app does

- Handles ordinary back-and-forth chat without forcing a list or any other response shape
- Splits prose into selectable sentences and keeps bullets selectable as whole units
- Supports click and drag selection across sentences and bullets
- Keeps notes next to the text they concern
- Applies keep/remove choices locally and revises other text only after **Sharpen**
- Shows changes inline, grouped by the note that caused them
- Attaches follow-up answers to the selected text without rewriting it
- Surfaces clarifying questions inline and accepts answers in place
- Saves chats and settings in browser local storage
- Exports a chat as Markdown

## Project structure

```text
public/
  index.html              Chat shell and plain-language settings
  styles.css              Responsive light/dark chat UI
  app.js                  Chat controller, selection, and local persistence
  core.js                 Generic messages, notes, scoped revision, and export
  mistral.js              Same-origin browser client
functions/
  api/mistral.js          Cloudflare Pages Function and credential boundary
tests/                    Node built-in test suites
.github/workflows/ci.yml  Syntax and regression checks
package.json              Test commands; no runtime dependencies
```

## Deploy to Cloudflare Pages

1. Create a Cloudflare Pages project connected to this GitHub repository.
2. Use no framework preset and leave the build command empty.
3. Set the build output directory to `public`.
4. Keep `functions/` at the repository root. Cloudflare publishes `functions/api/mistral.js` as `/api/mistral`.
5. In **Settings → Environment variables**, add `MISTRAL_API_KEY` as a secret for the relevant production and preview environments.
6. Optionally set:
   - `MISTRAL_API_URL`: upstream chat-completions URL. The default is `https://api.mistral.ai/v1/chat/completions`.
   - `MISTRAL_TIMEOUT_MS`: upstream timeout from 1000 to 25000 ms. The default is 25000 ms.
7. Deploy and review the app’s plain-language **Settings** before sending a message.

### If Pages says the project has only static assets

Dashboard drag-and-drop does not compile a `functions/` folder. An existing Direct Upload project can still be redeployed with Functions through Wrangler; it does not need to be recreated. Direct Upload projects cannot switch to Git integration later, but they can switch between dashboard and Wrangler deployments.

From the **repository root**, on the branch you want to deploy, run:

```bash
npx wrangler login
npx wrangler pages project list
npx wrangler pages deploy public --project-name YOUR_PROJECT --branch YOUR_BRANCH
```

Replace `YOUR_PROJECT` with the existing Pages project name and `YOUR_BRANCH` with the branch containing the code you want live, often `main`. Running from the repository root is essential: Wrangler uploads the root `functions/` directory alongside `public/`.

After that deployment:

1. Open **Settings → Variables and Secrets** and add `MISTRAL_API_KEY` as a secret for the same production or preview environment. Do not put the key in `wrangler.toml` or source control.
2. Redeploy so the new variable takes effect.
3. Verify the Function route without using a key:

```bash
curl -i https://YOUR_DEPLOYMENT_URL/api/mistral
```

The expected response is HTTP 405 with `{"error":"Use POST for Mistral requests."}`. An HTML page or a static 404 means the Function was not included in that deployment.

The browser never receives or stores the API key. Chat state is never written to the Pages Function or a database.

**Quota warning:** the same-origin proxy is not user authentication and has no rate limiting. Before sharing a deployment, restrict the project and `/api/mistral` with Cloudflare Access or equivalent authentication and quota controls; otherwise any visitor can consume the configured Mistral quota.

## Local preview

Serve `public/` with a loopback-only static server:

```bash
python3 -m http.server 8080 --bind 127.0.0.1 --directory public
```

The interface loads without installation, but replies require the Pages Function and `MISTRAL_API_KEY`. If Wrangler is installed, `wrangler pages dev public` provides the local Functions runtime.

## Settings and uncertainty

The UI uses plain language and labels every default as a starting point rather than a guarantee.

| UI setting | Developer meaning | What remains uncertain |
| --- | --- | --- |
| Model name | `mistral-large-latest` | Account availability, context size, cost, and task fit |
| Creativity | Sampling temperature | The right value for the selected model and task |
| Response length | Maximum output tokens | Model and account limits |
| Instructions for replies | Editable natural-language prefix | Structured-response behavior varies by model |
| Instructions for Sharpen | Editable natural-language prefix | Revision quality varies by model and prompt |
| Instructions for follow-up questions | Editable natural-language prefix | Conflict detection varies by model and prompt |

The connection defaults are not exposed as user-facing technical controls. The native endpoint and `json_object` mode are documented by Mistral; account and model support still need verification.

Documentation checked on 2026-12-24:

- [Cloudflare Pages Functions: get started](https://developers.cloudflare.com/pages/functions/get-started/) — `/functions` belongs at the Pages project root, not the static root; direct dashboard upload does not support Functions.
- [Mistral chat completions](https://docs.mistral.ai/inference/conversations/chat-completion) — native endpoint and `mistral-large-latest` examples.
- [Mistral JSON mode](https://docs.mistral.ai/inference/conversations/structured-output/json-mode) — `response_format: {"type": "json_object"}` and stringified JSON content.

## Local persistence and privacy

- `sharpen.chat.v2` stores chats, ordinary messages, replies, selectable text, notes, follow-ups, questions, changes, and convergence metadata.
- `sharpen.settings.v2` stores the model name, sampling choices, response length, connection defaults, and editable instructions.
- Clearing site data removes these records. Export is the portable backup format.
- There is no cross-chat preference learning and no server-side chat database.
- Normal replies use recent chat history. A follow-up attached to selected text receives only the current reply, applied notes, and that question—not the chat transcript, pending notes, or other follow-up threads.

## Revision correctness

1. Notes remain pending until **Sharpen** is chosen for that reply.
2. Declared relationships determine which passages may change. Unclear targeting becomes a question.
3. Only editable passages are sent for revision. Removed passages and unrelated chat history are excluded.
4. Keep/remove choices are applied by the system, not delegated to the model. Kept text requires explicit permission before revision.
5. Every proposed edit needs a valid note and reason. Out-of-scope or unjustified responses fail without committing a partial revision.
6. Every passage outside the requested scope is compared byte-for-byte. Kept and removed passages have additional protection.
7. With no new notes, Sharpen returns the same reply object and byte-identical serialization. Convergence metadata is stored separately.

## Verification

```bash
npm run check
npm test
```

The suites cover generic prose and bullets, normal chat context, selection routing, inline notes, idempotence, conservation, atomic scope failures, kept-text escalation, removed-text restoration, follow-up isolation, exports, proxy validation, credential non-disclosure, and checks that the user-facing shell avoids implementation jargon and forced response shapes. CI runs both commands on pushes and pull requests.

Proxy tests mock the upstream fetch. Real-browser interaction and live Mistral behavior still require a deployed smoke test with the chosen model and instructions.

## Current limits

- Automated web research is not included. Questions that need checking can be answered manually or left unresolved.
- Tables, timelines, and other specialized renderers are not included; ordinary prose, sentences, headings, and bullets are supported.
- There is no telemetry, cross-chat resurfacing, or automated preference learning.

## License

MIT
