# LATO

A self-hostable LaTeX studio. This is **Phase 0 (Foundation)**: accounts,
secure sign-in and an empty project dashboard, on Next.js 16 and Supabase.

```
LATO/
├─ apps/web/                 Next.js app (App Router, TypeScript, Tailwind)
│  ├─ proxy.ts               runs before every request: CSP nonce + session refresh
│  ├─ lib/supabase/
│  │  ├─ middleware.ts       updateSession(): refreshes the session, guards private pages
│  │  ├─ server.ts           Supabase client for server code (runs as the user, RLS applies)
│  │  └─ cookie-options.ts   HttpOnly, SameSite=Lax, Secure session cookies
│  ├─ lib/security/          rate limits, breached-password check, safe redirects
│  ├─ app/(auth)/            sign in, sign up, 2-step code, reset password
│  ├─ app/(studio)/          projects dashboard, settings, data export
│  └─ tests/unit/            Vitest unit tests
├─ supabase/migrations/      database schema and Row Level Security
├─ supabase/tests/           RLS test (two users, proves isolation)
└─ scripts/backup.sh         encrypted nightly database backup
```

> Next.js 16 renamed `middleware.ts` to `proxy.ts`. The old root
> `middleware.ts` is replaced by `apps/web/proxy.ts`; the helper it needed,
> `lib/supabase/middleware.ts`, is now filled in. Delete the old root
> `middleware.ts` if it is still there: Next.js refuses to start with both.

## What Phase 0 includes

| Area | What works |
| --- | --- |
| Accounts | Sign up with email confirmation, sign in, sign out, forgot and reset password |
| 2-step sign-in | Optional authenticator-app codes (TOTP); enforced in the app **and** in the database |
| Projects | Create, list, move to bin, restore; the bin empties itself after 30 days |
| Settings | Change name and password, sign out other devices, recent activity, download my data |
| Security | See [SECURITY.md](SECURITY.md) |
| Backups | See [BACKUP.md](BACKUP.md) |

## Run it locally

Requires Node.js 22 or newer.

```bash
cd apps/web
cp .env.example .env.local      # then fill in the values
npm install
npm run dev                     # http://localhost:3000
```

Environment variables (server-only, never sent to the browser):

| Name | Value |
| --- | --- |
| `SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_...` (Supabase > Project Settings > API Keys) |
| `SITE_URL` | Public address of the app, used in email links |
| `RATE_LIMIT_SECRET` | `openssl rand -hex 32`; store its SHA-256 in the database (below) |

## Set up a new Supabase project

1. Apply `supabase/migrations/*.sql` in order (SQL editor or `supabase db push`).
2. Register the rate-limit secret's hash:
   ```sql
   insert into private.app_secrets (name, sha256)
   values ('rate_limit', encode(extensions.digest('<RATE_LIMIT_SECRET>', 'sha256'), 'hex'))
   on conflict (name) do update set sha256 = excluded.sha256;
   ```
3. Authentication > URL Configuration: set **Site URL** to your `SITE_URL` and add
   `<SITE_URL>/auth/confirm` to **Redirect URLs**.
4. Authentication > Providers > Email: keep **Confirm email** on. Set a minimum
   password length of 10.
5. For real users, add your own SMTP server (Authentication > Emails). The
   built-in sender only delivers to your Supabase team's addresses and a few
   emails an hour.

## Checks

```bash
npm run typecheck && npm run lint && npm test && npm run build
```

Run `supabase/tests/rls_test.sql` in the SQL editor: it creates two throwaway
users, proves neither can read or change the other's rows, and rolls
everything back. It ends with `ROLLBACK_OK` when all checks pass.

## Host it

`apps/web/Dockerfile` builds a small standalone image that runs as a non-root
user (`docker build -t lato-web apps/web`). Put it behind a TLS proxy such as
Caddy, which must overwrite `X-Forwarded-For` and `X-Real-IP` with the real
client address (rate limits rely on it). The full Docker Compose stack,
including self-hosted Supabase, arrives in Phase 7.
