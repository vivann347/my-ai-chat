# My AI V4.3.0 — release acceptance

## Scope

This release is intended for a portfolio demonstration or controlled beta, not a certified high-availability service. No additional provider, paid plan, framework or database migration is required. Existing provider quotas, policies, schema and account data are unchanged.

## Repeatable local evidence

From the repository root:

- `npm ci`
- `npm test` — automated regression, security boundary, API, persistence, voice, preview and UI logic tests.
- `npm audit --audit-level=moderate` — dependency advisory check at release time, not a security audit.
- `npm run build:edge` — validates the public asset allowlist.
- `node launch-load.mjs` — a local HTTP server with synthetic work, never sends load to deployed services or real AI providers.

Representative 1,000-request local burst: 65 completed, 935 controlled busy responses, zero unexpected responses; health probe 469 ms, response p95 1,554 ms, RSS increase 51 MiB, and normal requests accepted again afterward. Peak concurrent synthetic work: chat 3, history 3, account 24. Results vary by machine and are **not** proof that 1,000 users can simultaneously receive live AI answers.

## Deployment acceptance (verify in actual environment)

- Cloudflare deployment points at the current branch commit, public shell displays the updated release, and `/health` responds after the upstream wakes.
- New disposable account: sign-up, email confirmation, sign-in, show/hide password, recovery, sign-out, remembered session and expiry. Use a second independently owned test account to verify that account A cannot see account B's chats, documents, project files or memory. Check Supabase RLS on the deployed tables.
- Save a chat, memory and code workspace; reload, sign out/in, and verify persistence. Use two tabs to trigger a stale revision; verify conflict warning and download a backup before reloading. Test offline save and retry without discarding local edits. Export account data and inspect it locally. Test deletion only with a disposable account.
- Exercise normal chat, stop/regenerate, concise vs research responses, actual linked sources, PDF upload/removal, image creation, PDF/DOCX/XLSX/PPTX downloads, code preview/ZIP, and voice conversation including cancel/interrupt. Check mobile layout, keyboard navigation, both themes and microphone permissions on real devices. Automated logic tests are not a substitute for these checks.
- Confirm custom SMTP and test actual external recipient confirmation/recovery before opening unrestricted registration. Default Supabase SMTP is intended for limited development use: https://supabase.com/docs/guides/auth/auth-smtp
- Verify provider quotas and monitoring, database backups and a restore exercise against a separate test database before opening unrestricted traffic. Exports are not automatic restores. Keep secrets out of logs, public assets, screenshots and Git; rotate any previously disclosed key/password.

## Operational boundaries

- Render free services can sleep after 15 minutes idle and take roughly a minute to wake: https://render.com/docs/free
- Cloudflare can serve a warm public interface; authenticated API calls still depend on the upstream. The free hosting plan and LLM/search/image quotas do not guarantee availability or low latency.
- Admission controls deliberately return 503 with retry guidance when work exceeds bounded capacity. No uncontrolled or automatic retry of AI jobs or account writes.
- Public launch at 1,000 simultaneous active users requires staging load tests, adequate provider quotas, horizontally scalable hosting, centralized limits and measured uptime/latency objectives. Do not run disruptive load against production or shared providers.
- Keep the existing branch separation and inspect build/deploy logs. If a regression appears, restore the last known-good release via the hosting deployment history and verify the API and shell version match. No schema change is introduced here.
