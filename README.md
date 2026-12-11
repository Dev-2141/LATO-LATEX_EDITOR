# LATO

A self-hostable LaTeX studio on Next.js 16 and Supabase. This is **Phase 1
(Write and build)**: on top of Phase 0's accounts and secure sign-in, every
project now opens in an editor with a live PDF preview.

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
│  ├─ app/(editor)/          the editor page and its save actions
│  ├─ app/api/projects/[id]/compile/   asks Forge for a PDF
│  ├─ components/editor/     Inkwell (editor), Lens (PDF viewer), Workspace
│  ├─ lib/tex/log-parser.ts  turns TeX logs into clear messages
│  └─ tests/unit/            Vitest unit tests
├─ apps/forge/               Forge: TeX Live compile service in a locked-down container
├─ docker-compose.yml        Forge + web together
├─ supabase/migrations/      database schema and Row Level Security
├─ supabase/tests/           RLS test (two users, proves isolation)
└─ scripts/backup.sh         encrypted nightly database backup
```

> Next.js 16 renamed `middleware.ts` to `proxy.ts`. The old root
> `middleware.ts` is replaced by `apps/web/proxy.ts`; the helper it needed,
> `lib/supabase/middleware.ts`, is now filled in. Delete the old root
> `middleware.ts` if it is still there: Next.js refuses to start with both.

## What Phase 2 adds

| Area | What works |
| --- | --- |
| Binder (files) | Folders, new files, rename, drag to move, a main-file picker, a "Deleted files" bin with restore (purged after 30 days) |
| Uploads | Drag files in or use the upload button: images (PNG, JPG, PDF), fonts, `.bib`, `.sty`, `.cls`, `.bst` and other TeX text files. Each file is checked by its contents, not just its name |
| Starter shelf | 8 built-in starters (blank, article, IEEE conference, thesis, CV, Beamer slides, A1 poster, letter), plus any of your own projects marked "As template"; projects can be copied |
| Bib desk | BibTeX and biber; `\cite` suggests keys from every `.bib` in the project, and `\input`, `\include`, `\includegraphics` and `\bibliography` suggest file names |
| Big documents | A 180-page thesis with 40 figures builds in about 22 s |

Limits: 2 MB per text file, 25 MB per binary file, 2,000 files and 500 MB per project, 4 minutes per build, PDFs up to 100 MB.

## What Phase 1 adds

| Area | What works |
| --- | --- |
| Inkwell editor | LaTeX highlighting, line numbers, fold `\begin…\end` blocks, bracket matching and auto-close, find and replace, multiple cursors, undo history |
| Saving | Autosave about a second after you stop typing, with a safety check so two tabs can never silently overwrite each other |
| Forge builds | pdfLaTeX, XeLaTeX or LuaLaTeX with latexmk (BibTeX and biber run when needed); Ctrl/Cmd+Enter builds, Ctrl/Cmd+S saves |
| Lens PDF preview | Sharp at any zoom, fit to width, page jump, download |
| Clear errors | Errors and warnings in plain words with hints; click one to jump to the line; full log on demand |
| Phones | Source and PDF tabs on small screens |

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

Builds need Forge. With Docker installed, from the repository root:

```bash
export FORGE_SECRET=$(openssl rand -hex 32)   # same value in apps/web/.env.local
docker compose up -d forge                    # first build downloads TeX Live (~4 GB)
```

For `npm run dev` outside Docker, publish Forge on localhost only, e.g.
`docker run -d -p 127.0.0.1:8080:8080 -e FORGE_SECRET=$FORGE_SECRET --read-only --tmpfs /tmp --tmpfs /home/forge:uid=10001,gid=10001 --cap-drop ALL --security-opt no-new-privileges --memory 2g --pids-limit 256 lato-forge`
and set `FORGE_URL=http://127.0.0.1:8080`. `docker compose up -d` runs both
services with Forge on an internal network that has no internet access.

Environment variables (server-only, never sent to the browser):

| Name | Value |
| --- | --- |
| `SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_...` (Supabase > Project Settings > API Keys) |
| `SITE_URL` | Public address of the app, used in email links |
| `RATE_LIMIT_SECRET` | `openssl rand -hex 32`; store its SHA-256 in the database (below) |
| `FORGE_URL` | Address of Forge, e.g. `http://127.0.0.1:8080` |
| `FORGE_SECRET` | `openssl rand -hex 32`; the same value is given to Forge |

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

Forge has its own checks. `node --test apps/forge/test/` covers path
handling; with Forge running, `FORGE_SECRET=… node apps/forge/test/attack.mjs`
builds real documents with all three engines and tries 15 hostile ones
(shell escape, reading `/etc/passwd`, writing outside the folder, endless
loops, path tricks, forged or replayed requests). All must pass.

Run `supabase/tests/rls_test.sql` in the SQL editor: it creates two throwaway
users, proves neither can read or change the other's rows, and rolls
everything back. It ends with `ROLLBACK_OK` when all checks pass.

## Host it

`docker compose up -d` builds and starts Forge and the web app (web on
`127.0.0.1:3000`). `apps/web/Dockerfile` builds a small standalone image that runs as a non-root
user (`docker build -t lato-web apps/web`). Put it behind a TLS proxy such as
Caddy, which must overwrite `X-Forwarded-For` and `X-Real-IP` with the real
client address (rate limits rely on it). The full Docker Compose stack,
including self-hosted Supabase, arrives in Phase 7.
