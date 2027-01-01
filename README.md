# My AI — an independent, multimodal AI workspace

**V4.3.1 · Node.js / Express · Supabase · Groq · Cloudflare**

My AI combines an AI assistant, private conversations, web research, creative tools, document exports and an isolated browser coding workspace in a single interface. Built as a portfolio project, it focuses on practical productivity, safe account boundaries and resilient failure handling.

[Live demo](https://my-ai-workspace.vivan-sce22.workers.dev/) · [Setup](SETUP.md) · [Launch readiness](LAUNCH-READINESS.md) · [Changelog](CHANGELOG.md)

![My AI public sign-in interface, dark theme](my-ai-sign-in.jpg)

*Screenshot of the live public sign-in page; no personal account details shown.*

## Capabilities

| Feature | Implementation |
| --- | --- |
| Chat | Streamed Markdown, adaptive answer length, Stop and regenerate, file analysis |
| Accounts | Supabase Auth, remembered sessions, private conversation history, export and deletion requests |
| Research | Tavily web search and multi-query Deep research with linked sources |
| Creation | Cloudflare Workers AI image generation; downloadable PDF, Word, Excel and PowerPoint drafts |
| Coding | HTML/CSS/JavaScript workspace, isolated browser preview, reviewable edits and ZIP export |
| Voice | Browser speech recognition and synthesis, turn-taking, optional guided IELTS speaking practice |
| Organization | Projects, searchable chats, library, work shelf and optional explicit memories |

## Architecture

```mermaid
flowchart LR
    Browser["Browser · vanilla JS"] --> Edge["Cloudflare Worker · public shell"]
    Edge -->|"Allowlisted same-origin API bridge"| API["Express · Render"]
    API --> Auth["Supabase · Auth + database"]
    API --> Text["Groq · text and vision"]
    API --> Search["Tavily · search"]
    API --> Image["Cloudflare Workers AI · images"]
    Browser --> Local["Isolated code preview / document export"]
```

The public interface is hosted by Cloudflare; the authenticated API remains on Render. The service worker caches only validated public assets, never private API responses. Authenticated requests use secure HttpOnly cookies, account-scoped data access and bounded request handling.

## Try it

1. Open the [live demo](https://my-ai-workspace.vivan-sce22.workers.dev/), create an account or sign in.
2. Ask a concise question, then ask for a detailed explanation. Try Stop, regenerate or edit a prompt.
3. Upload a PDF, run a research query, or generate an image or document.
4. Ask for a small website, open the coding workspace, run the isolated preview and export a ZIP.
5. Use Settings to manage memory or download your account data. Use temporary chat for conversations that should not enter app history.

## Development

```sh
git clone -b v2-development https://github.com/vivann347/my-ai-chat.git
cd my-ai-chat
npm ci
npm test
npm run build:edge
npm audit --audit-level=moderate
```

Follow [SETUP.md](SETUP.md) to configure private environment variables and start locally with `npm start`. See [EDGE-DEPLOY.md](EDGE-DEPLOY.md) for the public frontend. Never commit real keys or passwords.

## Reliability and limitations

V4.3 introduced bounded API and provider concurrency, controlled overload responses, save recovery and public-shell revalidation. The V4.3.0 local 1,000-request synthetic burst completed 65 requests, safely throttled 935 and produced zero unexpected responses. This is not a live-provider capacity benchmark or an independent security audit.

The app is intended for a portfolio demonstration or controlled beta. Free hosting and provider quotas can delay or limit requests, external email registration depends on working SMTP, and AI output may be inaccurate. Current account history is capped at 10 MB per account. Review and export important data; exports are not automatic restores. See [launch readiness](LAUNCH-READINESS.md) for evidence, outstanding public-launch gates and reproducible tests.

## License

[MIT](LICENSE).

See [CHANGELOG.md](CHANGELOG.md) for the full version history.
