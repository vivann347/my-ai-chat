# My AI — setup and deployment

The public application is [My AI](https://my-ai-workspace.vivan-sce22.workers.dev/). Existing Cloudflare and Render services build from `v2-development`. The public frontend proxies allowed API calls to the existing V4 Render backend. Keep authentication redirects on the existing Render origin until a tested migration. For a new local checkout:

```sh
git clone -b v2-development https://github.com/vivann347/my-ai-chat.git
cd my-ai-chat
```

Never commit real environment keys or credentials.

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

Before merging to main, inspect both Render service branch settings and confirm the existing public Cloudflare deployment points to the intended branch. Do not change the running Render APP_URL or Supabase confirmation/recovery URLs without a separate tested migration. Preserve legacy service data and use the existing V4 deployment as the canonical backend.

## Cloudflare public frontend

See [EDGE-DEPLOY.md](EDGE-DEPLOY.md) for the edge build and rollout. See [LAUNCH-READINESS.md](LAUNCH-READINESS.md) and [ACCEPTANCE-TEST.md](ACCEPTANCE-TEST.md) for acceptance and safety checks.
