# My AI — an independent, multimodal AI workspace

**V4.3.0 · Node.js, Express, vanilla JavaScript, Supabase, Groq**

My AI is a personal portfolio project combining an AI assistant, private conversations, research, media generation, document exports and a browser coding workspace. The goal is a useful, approachable product with no mandatory paid subscription for a small demo.

[Open the deployed demo](https://my-ai-workspace.vivan-sce22.workers.dev/) · [Launch readiness and limitations](./LAUNCH-READINESS.md) · [Development branch](https://github.com/vivann347/my-ai-chat/tree/v2-development)

## V4.3: launch resilience

- Reject unsupported, compressed or oversized API submissions before large body allocation; keep authentication, history, AI and tool request lanes bounded. Return controlled busy responses with retry guidance instead of building an unbounded queue.
- Limit upstream authentication/data requests and streamed output. Keep cancellation, account isolation and existing security checks.
- Report failed chat saves clearly, with a retry or private backup download. Preserve stale-write checks and warn about unsaved work before navigation/sign-out. Export chats even if memory is temporarily unavailable.
- Revalidate the public shell on navigation; fall back only to a validated cached release. Close/reopen old tabs once to activate the new worker. Private data is never included in this cache.
- Run `npm test`, `npm audit --audit-level=moderate`, `npm run build:edge` and `node launch-load.mjs`. The last command is a local synthetic overload test, not live provider benchmarking. See [launch readiness](./LAUNCH-READINESS.md) before wider rollout.

## Product capabilities

| Capability | Implementation |
| --- | --- |
| Private workspace | Supabase Auth, password recovery, Remember Me, account-scoped chat history and temporary chats |
| Conversation | Streamed Markdown, adaptive response length, cancellation, model fallback and file understanding |
| Research | Explicit search and multi-query research through Tavily, linked sources and coverage notes |
| Creation | Cloudflare image generation when configured, PDF / Word / Excel / PowerPoint exports with validated drafts |
| Development | HTML/CSS/JavaScript editor, isolated browser preview, reviewable AI edits, ZIP export |
| Organization | Projects, searchable history, library, work shelf, optional explicit memories |
| Interface | Responsive evergreen and light themes, keyboard controls, accessible status and compact tables |

## Architecture

```mermaid
flowchart LR
    Browser["Browser · vanilla JS"] -->|HTTPS / HttpOnly cookies| Server["Express · Render"]
    Server -->|Auth and own-row access| Supabase["Supabase Auth + Postgres"]
    Server -->|Explicit chat / document / code request| Groq["Groq text or vision"]
    Server -->|Explicit research query| Tavily["Tavily Search"]
    Server -->|Explicit image prompt| Image["Cloudflare Workers AI"]
    Browser -->|Local export / preview| Artifacts["Documents and restricted iframe"]
```

Provider credentials remain in the server environment. The browser sends the signed-in account identifier alongside authenticated workspace requests; the server verifies actual account identity and database access uses the user's token. Search and image requests share only the explicit query or prompt. Generated document files are built locally from validated drafts.

## V4.1: independent public frontend

- Cloudflare serves the public browser assets without waiting for Render. The same-origin edge bridge accepts only fixed API routes, verifies origin, preserves the existing secure cookies and streamed responses, and disables private response caching. No database change, new paid provider or keep-alive pings.
- Follow [EDGE-DEPLOY.md](EDGE-DEPLOY.md) for the free Workers setup and release acceptance. Until that deployment is verified the existing Render link remains the live route. An idle backend still needs to wake; confirmation and password reset links continue to use the original Render origin.

## V4.0: voice conversations, workspace tools and release hardening

- **Voice conversation:** use the waveform control beside the composer. Select a language and start listening. Browser speech recognition transcribes one turn; the existing Groq model replies; speech synthesis reads the answer and optionally opens the microphone for the next turn. Interrupt stops listening, speaking or the active request. The dedicated IELTS practice button starts a one-question-at-a-time practice interview, offering transcript-based feedback, not genuine pronunciation analysis. Download the transcript before ending. This is sequential, half-duplex voice, not a real-time streaming audio model. Voice quality and availability depend on the browser and its speech services; audio may be processed by the browser vendor. My AI sends only recognized text to Groq, never raw audio, and doesn't save the voice transcript or use memories. Temporary chats and regular text chat are unchanged.
- **Extra tools:** attach reusable images/PDFs/text extracts from the signed-in account's Library; draw a bounded PNG sketch; save prompt templates and editable Markdown pages on this browser for the active account, and insert or attach them without auto-sending. Pages are local notes, not a collaborative cloud editor. Build a website opens the existing browser code workspace with isolated preview and ZIP export. Publish externally using your own GitHub/hosting account; no GitHub OAuth or autonomous site deployment is implemented.
- **Data controls:** Settings → Privacy and data provides a server-verified account export (profile, chats including files/documents/code, and memory) plus device drafts and a local snapshot; no passwords or session tokens are included. Exported files are sensitive. Export is not an automatic restore tool.
- **Self-service account deletion:** install [account-privacy.sql](./account-privacy.sql) in the existing Supabase SQL Editor. This optional migration defines a no-argument, self-only database function requiring recent password authentication in a Supabase-verified JWT. The server also reauthenticates the current password and checks account identity before calling it. It uses no service-role key. Existing account data is untouched by installation itself. Deletion is irreversible and cascades through the original chat/memory foreign keys; it does not remove independent backups, exported files or provider records. If the migration is absent, deletion fails safely with a setup message. **Do not test deletion using your real account.** Use a disposable confirmed test account after exporting.
- **Security:** duplicate authentication cookie names fail closed, login attempts are bounded by IP and normalized email, private requests also have a verified-account budget, recovery checks fresh email-based authentication claims after Supabase verifies the token, binary content signatures are checked before parsing/AI forwarding, cross-origin resource/opener controls are added, and the microphone is restricted to the app origin (never the code preview). Existing origin checks, private no-store, explicit RLS and sandbox protections remain. The legacy inline scripting policy and preview isolation are still not a substitute for independent penetration testing. Rate counters reset per server process; this is a small demo and not a professionally audited security product.
- **Registration:** resend verification is now available. Confirm-email must remain enabled for a public release and the default Supabase mail service must be replaced by a configured mail sender if external addresses are restricted. Verify actual email delivery, recovery and account isolation before inviting university reviewers. Never turn off verification just to allow signup.
- No new dependencies, paid provider or mandatory secret key. Use [ACCEPTANCE-TEST.md](./ACCEPTANCE-TEST.md) for manual and automated release criteria.

## V3.2: persistent sign-in and faster opening

- The opt-in **Keep me signed in on this device** option now uses a renewed 400-day browser cookie lifetime rather than 30 days, while preserving HttpOnly, Secure and SameSite settings, session-only cookies when unchecked and sign-out/revocation. No password is stored. Browser policies, cookie deletion and Supabase security/session policies can still require sign-in again.
- The new private `GET /auth/workspace` endpoint verifies the current account and returns its saved chat snapshot in one round trip. The browser begins that request while interface modules load. Only this read-only connection request retries transient wake-up failures; AI jobs and writes never automatically repeat. Heavy PDF parser initialization is deferred until a PDF is actually uploaded. Ordinary chat keeps the existing streamed replies and adaptive low-reasoning path for simple questions.
- A versioned service worker precaches only explicitly marked public interface and vendor assets. After one successful installation, subsequent navigations can show the saved interface immediately, even while Render wakes. Private API responses, account details, chats, files, tokens and inference outputs are not cached. A new worker waits for old tabs to close before replacing the cached release; there is no forced reload.
- The very first visit (or after clearing site data) and AI inference still depend on Render's free-tier availability and provider latency. No artificial keep-alive service, paid host or additional model is introduced.

## V3.1.1: release acceptance follow-up

- Inline research citations with model-emitted line ranges normalize to the matching retrieved source ID, without implying that line ranges were checked. Unknown IDs remain unlinked.
- All generated document cards identify AI-generated drafts. Quality reports without supplied test results are instructed to use expected outcomes and pending verification, never fabricated log review or completed checks. This is guidance, not independent fact verification.
- Live verification of V3.1 confirmed sign-in, persistence, Copy / Share / Edit, stale-write protection in two tabs, text inference, image generation, PDF export, Excel calculations, and three-query research. Capability and accuracy still depend on provider behavior.

## V3.1: private message actions and security hardening

- Every user prompt has Copy, Share and Edit controls. Share previews and shares only the prompt text (or copies it), never attachments, profile, or a public conversation link. Review text before sharing.
- Editing a saved prompt creates a separate revised conversation and preserves the original. Earlier turns, the tool mode and attached files are retained. Editing a temporary chat replaces subsequent turns without storing that chat. For workspace edits, the currently saved workspace files are used.
- History writes use the existing `updated_at` field as an optimistic revision; simultaneous saves cannot silently overwrite a newer snapshot through this app. If another tab wins, download a private local backup before reloading. The 10 MB account limit is unchanged. No migration is required for the existing schema.
- Sensitive responses are not cached. Unauthenticated requests cannot trigger the large history/chat JSON parsers. Compressed JSON requests are rejected. Bounded request, login, and generation limits reduce abuse; counters are per server process and reset on restart.
- Rotate any API keys and database passwords previously shared in screenshots. Keep all credentials in private environment variables. Run the release tests and verify the live Supabase row-level policies with two test accounts before calling this production-ready.

## V3.0: reliability and release readiness

- Conversation requests now retain up to 32 recent messages and 64,000 message characters; only the most recent relevant attachment turn is included, with earlier images excluded. Full saved history remains intact. The composer reports when context is limited; reattach older files when needed.
- Maximum three files per turn, each binary attachment up to 5 MB; text extraction is bounded. PDFs are parsed sequentially, first 40 pages and up to 12,000 text characters per PDF, and the parser is destroyed even on failure. Image understanding accepts PNG, JPEG and WebP. These are resource limits, not a guarantee that every file can be decoded.
- Shared generation limit: one concurrent text, image or document job per signed-in account and three per server process. The slot is released when work settles. Server-side validation and early origin checks reduce malformed or unnecessary requests.
- HTML and module responses use revalidation; document prompts distinguish drafts, illustrative figures and proposed milestones, and explicitly avoid invented attachments or evidence.
- No new provider, dependency, paid service or database migration.

## Try the demo

1. Create a private account, check Remember Me, and sign in again after reloading.
2. Ask “What does LLM stand for?”; then ask for a detailed explanation to see adaptive response length.
3. Upload a short PDF and ask for a summary. Open a new chat and generate an image.
4. Use Deep research for a factual comparison and inspect the actual links.
5. Ask for an HTML/CSS/JS portfolio, open the response in the coding workspace, run its preview and export the ZIP.
6. Generate an example workbook with numeric revenue, costs, and calculated profit; download it and check the formulas in Excel.
7. Turn on memory explicitly in Settings, save a preference, then verify a temporary chat does not use it.

## Engineering and limitations

- Run `npm ci`, `npm test` and `npm audit --audit-level=moderate` before deployment. Regression tests include request validation, generation limits, authentication, memory, citations, document formats and workspace isolation.
- This is a portfolio-scale application, not a frontier model or an audited production service. Free-provider quotas and cold starts affect availability. Model outputs can be incorrect. Browser previews run trusted client-side code only, not arbitrary server-side programs.
- Account history remains subject to the existing 10 MB per-account limit ; V3.1 blocks stale writes instead of overwriting them. Very long histories are not all sent to the model; export important chats.
- See the detailed setup, migration, feature notes and environment variables below.

---

## Development history

This is an upgrade of the original Node.js + Groq chatbot, not a replacement AI model. It retains chat, uploads, basic Markdown and browser voice controls. It moves registration and login to Supabase Auth and saved conversations to Supabase PostgreSQL with row-level security. The visible Remember Me option keeps a renewable HttpOnly, secure cookie for 400 rolling days on browsers supporting that lifetime (renewed as the session refreshes); unchecked means browser-session cookies. No password is saved in the browser.

**Do not merge or deploy to your original service until the staging checks pass.** The code intentionally fails to start if Supabase configuration is missing rather than silently reverting to temporary storage.

## V2.7.1: Preview compatibility and debugging

- Browser previews now expose separate, temporary, bounded Storage-like objects for common localStorage/sessionStorage reads and writes. Values stay in the preview frame and reset on every new run. This improves existing generated theme switches without rewriting their source or accessing real app storage. If a browser cannot install the temporary objects, the console reports a warning. They are not fully persistent Web Storage implementations.
- Preview errors (including rejected promises, resource errors and CSP violations) are flagged in the console. A bounded error budget prevents frequent logs from hiding the first 30 errors. **Debug with AI** prepares a request with current diagnostic errors/warnings for the user to review and send; files must be saved first. No automatic provider request, no silent source changes. Console output is untrusted data, and may contain sensitive information; redact before sending.
- **Full screen** expands the existing preview without re-running it. Use Exit full screen or Escape when the app has keyboard focus. Toggle the console to give the preview more room. The sandbox and network policy are unchanged; run trusted code only.
- Both the ordinary answer and explicit coding-edit prompts explain preview constraints and safe storage fallbacks. Existing accounts, files, history, dependencies, providers, and free-tier limitations are unchanged. Re-test the portfolio project's theme, hamburger navigation, animations and diagnostics after updating. Actual browser compatibility and generated code still require signed-in testing.

## V2.7: Coding workspace

- Open **Coding workspace** in the sidebar of any conversation. Start with an HTML/CSS/JavaScript example, edit individual source files, add/rename/delete files, and download the current project as a ZIP or individual files. Select **Save files** to persist the draft with the authenticated conversation. Unsaved edits remain only in the current browser tab.
- Select **Preview**, choose the HTML entry file, and click **Run preview**. Local linked CSS and classic JavaScript are inlined; the preview runs in a sandboxed iframe without same-origin access, top navigation, forms, popups or downloads. A restrictive CSP blocks remote assets and network requests initiated by supported preview resources. Console logs and errors are shown as plain text. This is best-effort browser isolation, not a hardened code execution service; run trusted code only, because arbitrary scripts may freeze the tab or attempt navigation within the iframe.
- Ask ordinary chat to generate separate complete fenced code files (e.g. `html filename="index.html"`), then select **Open code** on the response. Inspect each proposed file, select **Apply to draft**, run the preview, and save. **Ask AI to edit** explicitly shares the saved source files and the current request with the existing AI provider; it does not share earlier conversation history or attachments. Changes are never applied automatically. Truncated and failed replies cannot be imported.
- Workspaces are conversation-specific. Supports up to 8 flat source filenames, 60,000 characters/file and 120,000 characters total. Python, TypeScript and other supported source formats can be edited and downloaded but not executed. Preview is limited to self-contained HTML, CSS, and classic JavaScript; no server-side runtime, package installation, JS module imports or external libraries.
- No additional framework, dependency, provider subscription, schema migration or API key. Existing provider quotas, text context limits and free hosting limits still apply; large edit requests may exceed model context or output limits. Test actual browser storage and provider responses while signed in before relying on the feature.

## V2.6.1: Adaptive answers, response speed and research quality

- Ordinary chat defaults to direct, sufficiently complete responses. No automatic headings, tables or repeated TL;DRs for simple questions. Explicit length/detail requests override the default. Settings includes Adaptive, Concise, Balanced and Detailed preferences, saved **for the current account on this device**, not synced across devices.
- Simple greetings, acronym expansions and straightforward calculations use Groq's documented low reasoning effort on the supported GPT-OSS 20B/120B text models only. Existing model choice and fallback are preserved, and complex tasks, vision, attachments and Detailed preference retain default reasoning. No extra model request for ordinary chat. Save status is visible while account history is persisted; server logs include first-visible and total response timing, without prompts or user IDs. Actual latency depends on network, model quotas, and free-host cold starts.
- Deep Research uses at most one additional short planning request on the existing model, with a 12-second timeout, no planner model fallback, and up to three validated search queries. Malformed/unavailable non-quota planning falls back to deterministic query variants. Quota/permission errors or cancellation stop the workflow. This can add latency to deep research, not to normal chat.
- Research evidence now includes real source hostnames; prompts prioritize primary documentation and comparable benchmarks, demand evidence for feature/pricing assertions, distinguish opinions from measurements, state uncertainty and avoid redundant synthesis. This improves grounding but does not independently validate every claim or retrieve full pages.
- Standard bracket, grouped and CJK-style citations are linked only to returned source IDs. Unsupported model-generated Markdown links in research answers are rendered as text rather than accepted as evidence. Existing safe source lists, export and history remain.
- No new dependencies, credentials, paid service, or database changes. Verify the same acronym question, an arithmetic prompt, a detailed coding prompt, Settings persistence after reload, and a deep research query with actual source links. Provider behavior must be tested with a signed-in account.
- Reasoning parameter documentation: https://console.groq.com/docs/reasoning

## V2.6: Deep research

- Open the composer tools and choose **Deep research**, or type `/research your question`. It runs up to three basic Tavily searches on the explicit question: the original, a primary-evidence focus, and an independent-analysis focus. These are deterministic query variations, not an autonomous multi-step agent.
- A live status displays actual search stages; Stop cancels remaining searches and synthesis where supported. Existing text and image modes, sign-in and history remain unchanged.
- Deduplicated results (up to ten sources) are supplied to the existing Groq model as untrusted evidence. Reports link numbered citations to actual search results; expand the research summary to see queries, returned-result counts, coverage and limitations. Source links and coverage persist with chats and exports.
- Only the current question and its derived variations go to Tavily, never attachments or previous chats. One deep research request can use up to three basic search requests; shared job limits, per-account cooldown, and quota error handling apply. No paid search fallback, new provider, dependency or database migration. Provider free limits still apply and canceled requests may count.
- If some searches fail or return no evidence, the report labels partial coverage; if all searches fail there is no fabricated web-grounded report. Evidence is based on snippets, not full-page retrieval or independently verified facts.
- Staging acceptance: try a factual question, expand the coverage and click citation links, test Stop and regenerate, refresh to check history, and confirm ordinary chat and one-query web search still work.

## V2.5.1: Interface polish

- Original evergreen-graphite dark theme (default for new devices), with a contrast-tested neutral light theme and persistent existing theme choices. One self-contained icon family, semantic design tokens and reduced-motion support.
- Full-height grid separates the header, transcript and composer. Compact keyboard-scrollable Markdown tables, code blocks with Copy, accessible copy feedback, and example prompts that never submit automatically.
- Deterministic conversation titles skip greetings and use substantive user requests or attachment names, preserve custom titles, and do not make additional model calls. Greeting-only chats are identified as introductory chats.
- Stop cancels the browser request and lets the existing server disconnect handling cancel provider streaming where supported. An interrupted reply is saved and excluded from future model context; provider quotas may still count a canceled request.
- Mobile sidebar and Work Shelf preserve their existing functionality with inert background controls, focus restoration and viewport-aware input sizing. Auth, API payloads, providers, persistence and dependencies remain unchanged. The /health release identifier is updated.

## V2.5.0: Project workspace and Work Shelf

- Create projects, move existing conversations into them, rename projects or ungroup their chats without deleting conversations. Projects use a field on existing saved chats; creating one starts an empty conversation, and a project disappears if its last chat is moved/deleted. No schema migration or new credentials.
- The Library indexes files and successful AI responses from the authenticated account's saved history; it does not duplicate attachment data or send it to another provider. Search by filename/output title or conversation and filter by content type.
- Open responses and attachments in the contextual Work Shelf. Read rendered Markdown, select individual code blocks, copy or download Markdown/source code, download original PDFs and supported images, or save displayed output as a PDF via the browser print dialog. Text attachments retain the existing 20,000-character text extraction cap; original bytes are not stored for those attachments. PDF originals can be downloaded; no embedded page viewer. Code is shown as text, not executed.
- A fixed desktop shelf and narrow-screen overlay keep the main conversation layout intact. Account changes clear the preview. Project writes are persisted before applying the change in the UI; chat writes are serialized for this tab. The existing 10 MB account history cap and free-provider quotas still apply.
- No new AI provider, dependency, or billing change. Deep research, executable coding workspace and separate persistent memory are not part of this release.

## V2.4.2: Minimal workspace design system

- Consolidated six overlapping style sections into one responsive, original warm-paper/teal design system and a charcoal dark option. Light is the default for this redesign; appearance changes persist.
- Single-row expanding composer with an attachment/search/image tool disclosure, explicit active-mode indicator and a way to return to text chat without losing your draft.
- Flat sidebar navigation, readable answer typography, compact account controls, quick conversation search via Ctrl/Cmd+K, and functional conversation export.
- Account data, model providers, capabilities and credentials are unchanged.

## V2.4.1: Workspace refinement

- Original graphite/iris and neutral light palettes; centered new-chat composer, compact task shortcuts and quieter message typography.
- Persistent collapsible desktop history and responsive mobile drawer; compact conversation actions and accessible account menu.
- Existing account, document, image, research and streaming behavior is preserved. No new dependencies or credentials.

## V2.4.0: Research and image understanding

- Click **Web search** or use `/search your question`. Tavily's documented free plan offers 1,000 credits per month; create a free account at https://app.tavily.com/ and set `TAVILY_API_KEY` privately in the staging Render environment. Basic search uses one credit per query; the app makes one search, with cooldowns, and never upgrades or performs a paid fallback. Keep the account on its free plan.
- Only the current query (up to 400 characters) is sent to Tavily, not chat history or files. Search requires no attachments. Retrieved snippets are supplied to Groq as untrusted evidence; numbered source links originate from actual returned URLs, not the model. Citations are retained with chats and exports. If search is unconfigured or returns no usable sources, report that clearly rather than masquerading as a web-grounded answer.
- Upload JPEG, PNG or WebP images (up to three, 5 MB each; total account history storage cap still applies). The default multimodal model is `qwen/qwen3.8-27b` (documented on Groq's free plan). The existing `GROQ_VISION_MODEL` override still works. New image-bearing messages route to vision; previous visual payloads are not resent. Reattach an older image for a detailed follow-up. Groq's model/rate limits still apply.
- Text replies and research remain streamed, image generation stays on the configured Cloudflare provider. Research links are rendered safely and the research request can be regenerated. Live provider access must be verified with an authenticated staging account.
- Provider docs: https://docs.tavily.com/sdk/javascript/quick-start and https://console.groq.com/docs/vision

## V2.3.1: Text reliability

- Prefer the configured Groq text model; default to GPT-OSS 120B if no model is configured. A transient provider failure or an unavailable model triggers at most one fallback to a documented Groq free-plan model (GPT-OSS 20B, or 120B when 20B is already selected).
- No fallback for rate limits, credentials, unsupported input, vision failures, or a provider Retry-After instruction. No additional provider or paid tier is used. Model availability and account quotas still apply.
- Surface safe HTTP diagnostics and retry timing, mark failed assistant replies so they do not enter later model context, and omit assistant attachment payloads from text requests while retaining images in saved chat history.
- All provider responses are tested using simulated responses; live inference requires an authenticated user test.

## V2.3.0: Workspace polish

- Restrained dark and light palettes with a persistent, device-local appearance setting.
- Sixteen rotating welcome prompts, avoiding immediate repeats across new chats and reloads. The greeting stays stable while the same chat is rendered.
- Functional welcome shortcuts for explanation, document upload, code and image mode; existing drafts are preserved.
- Streamlined navigation with a fixed profile area and independently scrolling history and transcript.
- Added UI regression tests. No new dependencies or provider credentials required.

## V2.2.2: Cloudflare request compatibility

- FLUX.1 Schnell receives only the currently documented `prompt` and `steps` input parameters; no unsupported seed field. The Cloudflare local cooldown is 10 seconds rather than 45 (one in-flight request), and its free daily allowance and provider rate limits still apply. Errors report only HTTP status and numeric provider code, never the prompt or token.

## V2.2.1: Cloudflare image provider option

- Use Cloudflare Workers AI on the **Free** plan: https://developers.cloudflare.com/workers-ai/get-started/rest-api/. Make an account, choose Workers AI > Use REST API, create a scoped Workers AI token and copy the account ID. Set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` privately in the staging Render environment; never commit the token or use a paid plan. With both configured, the image endpoint uses FLUX.1 Schnell at four steps with a shared 10-second cooldown. It sends only the explicit prompt and generation parameters, never chat history, attachments or Supabase credentials. If either setting is supplied but setup is incomplete, image generation reports the problem rather than silently switching providers.
- Cloudflare currently offers 10,000 neurons daily on its free plan: https://developers.cloudflare.com/workers-ai/platform/pricing/. When the allocation is exhausted, requests fail on the Free plan. No automatic paid fallback or upgrade is implemented.
- If neither setting is supplied, the existing Pollinations Classic provider is used. No automatic cross-provider retry. Logs record the selected provider, HTTP status and numeric error code only, not prompts, tokens or URLs. The /health endpoint indicates the selected provider, not credentials or a live inference check.

## V2.2: Image generation and workspace layout

- Create image in the composer, use /image followed by a description, or start a message with an explicit request to create an image. Without Cloudflare configuration, the image prompt alone is sent to the external Pollinations Classic API. Do not include private information or credentials. No key or paid plan is needed; the current free route is up to 768 × 768, has a provider watermark, and is limited to one image per 45 seconds per egress IP. This app enforces a shared cooldown; the provider may impose additional limits. No paid fallback is enabled.
- Generated images can be downloaded or retained in the user's saved chat. A 2 MB image response cap and existing 10 MB total chat storage cap apply. If saving fails, download the image before closing the tab. Generated images are not sent to Groq automatically.
- The attachment remove button is now drawn with CSS and is keyboard accessible. The desktop chat sidebar and composer stay in place; the conversation and history scroll independently. On narrow screens there is a Chats drawer.

## 1. Save the branch files (Windows)

Download this ZIP and extract it. In a terminal with Git installed:

    git clone -b v2-development https://github.com/vivann347/my-ai-chat.git
    cd my-ai-chat

Copy all extracted files and folders **into this cloned folder** (the folder containing `.git`), replacing matching files. Include the provided hidden files `.gitignore` and `.env.example`. Do not copy any old database or private `.env`.

    git status
    git add .
    git commit -m "V2: persistent authentication and remember me"
    git push origin v2-development

If Git asks you to sign in, complete the GitHub credential manager prompt on your own device. Do not share credentials. Alternatively extract and upload these files via GitHub's Add file → Upload files on the v2-development branch, preserving the directory structure. Check the branch selector before committing. Never upload a real .env, database, recovery token or SMTP credentials.

## 2. Create the free Supabase database

1. Open https://supabase.com/dashboard, create a project on the Free plan.
2. Open SQL Editor → New query. Paste the entire contents of `supabase/schema.sql` and click Run.
3. In project Connect / API Keys settings, copy **Project URL** and the **publishable** key (or legacy anon key). Do not use the service-role or secret key. The database has a user-specific RLS policy.
4. In Authentication → URL Configuration, set Site URL to your test app URL and add it as an allowed redirect URL. Include `http://localhost:3000/` if testing locally.
5. Keep email confirmation enabled. For a single-owner demo use your authorized project team email; default Supabase SMTP will not send to arbitrary outside addresses. To support general users, configure an email provider's free SMTP allowance separately, before registering public users. Set allowed redirect URLs exactly, not broad wildcards. Default email template confirmation and recovery links should be retained.

## 3. Local test

Use Node.js 22.3+ (22 LTS recommended). Copy `.env.example` to `.env` in the project directory. In the private .env, set SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY and your existing free-tier GROQ_API_KEY. Leave APP_URL=http://localhost:3000/ for local testing.

    npm ci
    npm test
    npm start

Open http://localhost:3000/ directly. Test mode does not require a Groq request for login or storage. The supplied tests exercise the authentication integration against mock provider responses; they are not a live Supabase test.

## 4. Staging Render deployment

Create a separate **Free** Web Service on Render, connect this GitHub repository, select the `v2-development` branch.
Build command: `npm ci`
Start command: `npm start`

In the service's Environment page, add:

| Key | Value |
| --- | --- |
| SUPABASE_URL | Supabase project URL |
| SUPABASE_PUBLISHABLE_KEY | Supabase publishable or anon key |
| APP_URL | Your new Render service URL, including https:// and trailing / |
| GROQ_API_KEY | Your existing Groq API key (free tier) |
| GROQ_MODEL | Existing configured Groq model |
| GROQ_VISION_MODEL | Optional existing compatible vision model |

Set the same APP_URL in Supabase Auth allowed redirects. Ensure no paid instance, disk or paid service is selected. Render free capacity is shared and cold starts may delay page loading. Open the new Render URL directly (not the original GitHub Pages link).

## 5. Release checklist

- [ ] Register with a confirmed email and sign in; repeat login without creating another account.
- [ ] With Remember me checked, close/reopen browser; session returns. With unchecked, closing the browser session should require login (browser session restoration settings may affect this).
- [ ] Create a chat, restart staging server, then verify account and chat remain.
- [ ] Test incorrect passwords, refresh session, password change and logout.
- [ ] Test email recovery link. Confirm an email + name alone cannot change a password.
- [ ] Confirm separate accounts cannot access one another's chats; test two tabs switching accounts.
- [ ] Test AI replies, PDF uploads and optional vision against actual configured model.
- [ ] Export and back up any still-accessible conversations from the original application before deployment; older SQLite users are not automatically migratable to managed Supabase Auth. New registration with verified email is required for this version unless an administrator performs a vetted migration. Data already erased by Render cannot be recreated from this repository.

After tests and backups, manually review and merge via a pull request. Configure the original Render service's same environment variables and set APP_URL to https://my-ai-chat-2-5f2c.onrender.com/ (verify this is still your service URL). Update Supabase authorized redirects accordingly. Deploy the backend before enabling the updated GitHub Pages frontend. The existing GitHub Pages URL redirects to the original Render app so cookies are first-party; this is a deliberate architecture change. Do not activate this redirect against an unconfigured backend.

## Limitations

- No paid subscription required for a small demo; quotas, inactivity pauses and rate limits still apply. Render bandwidth/build limits may incur charges when a payment method is attached; set an appropriate spend limit and avoid paid services. Hosting is not unlimited.
- Email delivery for general users requires a separately configured SMTP provider; its free allowance and restrictions vary.
- Existing conversation storage format (one JSON document per user, 10 MB limit) is retained. V3.1 detects stale concurrent writes and provides a local backup option. Export important conversations; backups are not automatically merged or restored.
- Previous API tokens may stay valid until their own expiry after password changes or sign-out. The new browser sessions store tokens in HttpOnly cookies, and refresh tokens are revoked when the provider accepts logout. This is not an audited or load-tested production release.
- Groq remains the text provider; V2.1 added streamed, formatted replies and V2.2 adds free image generation via Pollinations and V2.2.1 adds a configurable Cloudflare provider. Search, deep research, memory and coding tools are now available; broader provider routing and autonomous agents remain future milestones.

Reference docs:
- https://render.com/docs/free
- https://supabase.com/docs/guides/auth/auth-smtp
- https://supabase.com/docs/guides/database/postgres/row-level-security

## V2.8 — Memory and personalization

- **One-time setup:** In the existing Supabase project, open SQL Editor → New query,
  paste and run `memory-migration.sql`. This creates only `public.user_memory`
  with authenticated own-row RLS; it does not change chat history or authentication.
  No new API key or paid service is required. Until the migration is run,
  ordinary chat continues without memory and the personalization panel reports storage unavailable.
- Sign in, open Settings → Manage memories, and turn on **Use saved memories**.
  Add a short note or send `Remember that I prefer Python examples` (or
  `/remember I prefer Python examples`) as a regular text message.
  Both actions store explicit notes, not inferred facts from arbitrary messages.
- Start a new regular chat and ask what language/examples you prefer.
  Memory is account-scoped, stored separately from chat history and re-read by
  the authenticated server; existing free plan usage limits remain.
- In Personalization, add, edit, delete, clear or turn memory off. A disabled
  memory is retained but not used; a delete removes the saved note, not any
  earlier conversation messages, existing provider records or backups.
  Up to 24 single-line notes (240 characters each) are supported.
- **Temporary chat** is tab-only and never written to app history or used to
  read or save memories. It still sends your questions and selected attachments
  to your chosen AI/tool provider; provider retention rules apply. Leaving,
  refreshing or signing out discards it. Saved coding workspaces and project
  mutations are available from regular chats only.
- Saved memory notes are treated as untrusted personalization context in regular
  AI completions. They are not sent to web search, Deep Research, image generation
  or workspace-edit requests. Do not store secrets or sensitive information.
- Smoke test: enable memory, save a harmless note, open another chat, recall it,
  reload the site, verify recall, disable memory and confirm no recall in a new
  chat, re-enable and delete the note, and test isolation with a second account.
  In temporary chat, try a remember command and confirm it is refused, then
  leave the chat and confirm its messages are absent from history.

## V2.9 — Document Studio

Use the composer **+** menu to create a PDF report, editable Word document,
Excel workbook, or PowerPoint presentation. You can also enter `/pdf`,
`/docx`, `/xlsx`, or `/pptx` followed by your instructions (or a clear
request such as “Generate a PDF report about renewable energy”).

- The existing Groq text provider drafts a bounded, validated JSON document.
  PDF and Office binaries are generated locally without a new service,
  dependency, environment variable or database migration.
- Preview the document contents directly in the conversation, then download
  the real file. Normal chats retain the structured draft in the existing
  account-scoped history; saved documents appear in **Library → Generated
  documents**. Temporary chats do not save the draft. Download before leaving.
- Document tool requests use only the latest explicit prompt. Attachments,
  prior chat messages, saved memories and web results are not sent by this
  endpoint; paste any data you want included. The regular chat, upload and
  research tools remain unchanged.
- PDF output embeds licensed DejaVu Sans Regular and Bold font subsets, with selectable Unicode text, measured line wrapping, and support for common Latin, Greek, Cyrillic, mathematical, currency and punctuation characters. Other scripts, complex shaping and some emoji are not fully supported: the PDF visibly marks missing glyphs as Unicode codes and the document card offers a Word download of the unmodified content. The font license is included in `pdf-font-data.mjs`.
- Word documents use A4 pages, real bullet and numbered lists, and repeating table headers. PDF uses A4, paragraph-aware pagination and repeated table headers. Excel supports up to four worksheets, 100 rows per sheet, 12 columns, numerical data and explicitly structured, bounded arithmetic and SUM/AVERAGE/MIN/MAX/COUNT/COUNTA formulas, including references to other worksheets. The validator rejects external references and circular dependencies, and invalid workbook drafts receive one bounded retry. V2.9.3 caches calculated formula results in the exported file and displays them in previews, repairs only unambiguous plain numeric strings in quantitative fields, preserves leading-zero IDs, adds banded rows and filters, and recalculates on open. PowerPoint supports up to 12 editable text slides, with native cards or stacked layouts and dark opening/closing slides. Preview shows content, not a pixel-accurate Office rendering.
- Document prompts explicitly prohibit fabricated claims, certifications, benchmarks and completed milestones. The document endpoint does not browse or verify business claims. Treat generated facts and formulas as drafts to review, especially when
  accuracy matters. No macros, external document relationships or arbitrary
  workbook formulas are generated. Generation remains subject to existing
  free provider quotas. Formula support is limited to the documented operations; complex formulas, charts and automatic source verification are not implemented. Existing saved drafts can be downloaded again with the new rendering; regenerate to get updated content or formulas.

Test with `npm test` (includes document validation, XML/file structure,
formula restrictions and chat/auth integration checks).

### V4.2 — responsive generation and website workspace

Stop is available as soon as a valid prompt begins generating. Prompt persistence overlaps inference while revision-checked writes stay serialized. Use **+ → Build a website** or ask directly to build a website. Complete files open in a fresh coding draft; saved projects require review. Save files and explicitly run the isolated preview. Network/provider latency and free backend wake-up time still apply.

### V4.2.1 — website import consistency

Website prompts accept punctuation in descriptive adjectives. Markdown filename headings are recognized. Opening the coding workspace can recover the latest complete website response into an untouched starter draft. New website imports replace the entire draft after explicit review where existing files are present; ordinary workspace edits still merge only changed files. The isolated preview still requires Run preview.

### V4.2.2 — reliable sign-out

Sign-out sends an explicit JSON mutation through the edge, prevents overlapping logout requests, and requires a confirmed server response. Authenticated data is hidden and the page reloaded if browser cleanup fails after cookie clearing. A failed network request is never presented as successful logout.

### V4.2.3 — password visibility

All password fields include keyboard-accessible show/hide controls, including login, registration, password recovery/change and account deletion. Passwords start masked and are re-masked on form submission, mode switches or form closure. Visibility is local to the field; authentication requests and storage are unchanged.
