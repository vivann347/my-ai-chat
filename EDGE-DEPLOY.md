# V4.1 — instant public interface on Cloudflare

The existing Render app and its database remain intact. Cloudflare serves the public
interface independently and proxies an explicit list of same-origin API requests to
the canonical Render service. The app's private content remains server-side and is
never cached at Cloudflare or by the service worker. The free Render backend may
still take about a minute to wake; the visitor sees My AI's own loading interface,
not Render's interstitial, during this time.

## Cloudflare deployment (Free plan)

1. In the existing Cloudflare account open Workers & Pages, Create application,
   connect GitHub, and select only the `vivann347/my-ai-chat` repository.
2. Select `v2-development` for production builds, repository root, and Worker
   name `my-ai-workspace`. Use these commands:
   - Build: `npm ci && npm run build:edge`
   - Deploy: `npx --yes wrangler@4.177.0 deploy`
3. Keep the Workers Free plan; do not add a paid plan or a custom domain purchase.
   The public workers.dev domain is sufficient. Confirm the Worker name matches
   `wrangler.jsonc` (if choosing a different name, update the config first).
4. Confirm the build and open the exact workers.dev URL shown in the dashboard.
   Check the frontend without an existing session and verify /health returns
   version 4.1.0 once Render is awake. Sign in one time on the new origin and test
   a disposable chat, reload, Stop, file upload, voice permissions, and sign-out.

The same-origin bridge forwards only the exact API routes in edge-worker.mjs.
It verifies browser Origin and Fetch Metadata before mapping write requests to
the known Render origin. No change to Render APP_URL, Supabase credentials or
database policies is needed. Supabase confirmation and recovery links continue to
open the original Render URL, where account confirmation and password reset work
as before; return to the new URL and sign in afterwards. Host-only secure cookies
are independent between the domains. Do not attempt to copy cookies or tokens
between domains. Device-local templates/settings do not migrate automatically.

The bridge strips untrusted forwarded IP headers; existing backend IP throttles
may count several users under shared Cloudflare egress addresses. Existing
account-based throttles are retained; this is a conservative demo limitation,
not a guarantee of high-volume availability. Do not remove existing rate limits.
The proxy does not follow redirects, forward arbitrary destinations or retry
writes. Upstream HTML or connection failure is a safe 503 JSON response.
No always-on pings and no paid services are configured. Cloudflare and Render
free-tier quotas and provider limits still apply.

## Local build / tests

```sh
npm ci
npm run build:edge
npm test
npm audit --audit-level=moderate
npx --yes wrangler@4.177.0 deploy --dry-run
```

Only dist-edge is the asset directory; never upload the repository itself as
static assets. The explicit build manifest copies only the browser interface,
pinned browser modules and license notices. No keys, passwords, backend source,
SQL or node_modules directory are published as assets. Server code remains
public only as already authorized in GitHub, not as downloadable app assets.

## Rollback and acceptance

Keep the original Render URL operational until the new hosting and login are
verified. Visit the original URL directly if the edge is unavailable. Review
ACCEPTANCE-TEST.md for full feature/security tests. Verify the initial visit after
Render is idle; the user-facing page must load without waiting for the backend,
then show a truthful connection status. Do not label actual Cloudflare rollout,
live voice or account verification successful without observed evidence.


## First production deployment

If the creation wizard starts a build of the default `main` branch, cancel
that build and set the production branch to `v2-development` in Worker
Settings → Builds. Disable preview builds, select the Worker-specific
build token, and save. A subsequent commit on the production branch will
trigger a fresh build. Verify the actual deployed version and public URL
before publishing the link.
