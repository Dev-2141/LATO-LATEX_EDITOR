# LATO security notes (Phase 7)

No software can promise zero vulnerabilities. LATO uses defence in depth:
each layer assumes the one in front of it has failed.

## Sessions
- The browser never talks to Supabase. All auth calls run on the server, so the
  session cookies are **HttpOnly** (page scripts can't read them), **SameSite=Lax**
  and **Secure** in production.
- `proxy.ts` refreshes the session on every request with `getClaims()`, which
  verifies the token. Private pages call `getUser()`, which also asks Supabase
  whether the session was revoked.
- Sign-out revokes the session at Supabase. Changing or resetting a password
  signs out every other device.

## Sign-in protection
- Rate limits per IP and per account on sign-in (30 / 8 per 15 min), sign-up,
  password reset, 2-step codes, password change and data export. Stored in
  Postgres; the limiter only accepts calls carrying the app's secret, and
  **fails closed** in production.
- The same error for "no such account" and "wrong password"; sign-up and reset
  always answer "check your email", so the forms can't reveal who has an account.
- New passwords: at least 10 characters, a common-password list, no email name,
  and a Have I Been Pwned check by k-anonymity (only 5 characters of the SHA-1
  hash leave the server).
- Optional 2-step sign-in (TOTP). Accounts with it on can't read any data with a
  password-only session: restrictive RLS policies require `aal2`.

## Data access
- Row Level Security on every table. Users read only their own profile and
  activity, and only projects they are a member of. Only owners change projects.
- Column-level grants: the API can't set `owner_id`, `created_at` or the bin
  date (the server clock sets it). Hard deletes aren't possible through the API;
  a nightly job purges the bin after 30 days.
- Helper functions live in a `private` schema the API doesn't expose, with
  `search_path = ''`.

## Web
- Strict Content Security Policy with a fresh nonce per request and
  `strict-dynamic`; no inline scripts; `frame-ancestors 'none'`.
- HSTS (2 years), `X-Content-Type-Options`, `Referrer-Policy`,
  `Cross-Origin-Opener-Policy`, `Permissions-Policy`, no `X-Powered-By`.
- Server Actions reject cross-site posts (Origin check) and every input is
  validated with Zod on the server.
- Redirect targets (`?next=`) are checked so they can't leave the site.
- Email links use `SITE_URL`, never the request's Host header.

## Builds (Forge)
Compiling LaTeX runs untrusted code, so Forge is fenced in several layers:
- **TeX itself:** shell escape off (`\write18` does nothing), and TeX may
  only read and write inside the build folder (`openin_any=p`,
  `openout_any=p`): no absolute paths, no `..`.
- **The process:** a fresh folder per build, deleted afterwards; a time limit
  (240 s) that kills the whole process group; one build at a time with at
  most 3 waiting (more get a "busy" reply); 2,000 files, 25 MB per file,
  400 MB per request and 100 MB per PDF (a bigger PDF is reported in plain
  words, not silently dropped); a minimal environment with no secrets.
- **The container:** non-root user, read-only filesystem, all Linux
  capabilities dropped, `no-new-privileges`, 2 GB memory, 1 CPU, 256
  processes, and an internal Docker network with **no internet access**.
- **The service:** only accepts requests signed with `FORGE_SECRET`
  (HMAC-SHA256 over a timestamp and the body, valid for 60 s), compared in
  constant time. It refuses to start with a weak secret.
- **The web app:** the compile route checks the session, 2-step status, a
  same-origin request and a rate limit (30 builds per 5 minutes), and reads
  the files with the user's own session, so Row Level Security decides what
  can be built. Forge never sees the database or any user credentials.
- `apps/forge/test/attack.mjs` tests these defences against a running Forge.

## Editing
- Saves use an optimistic version check in the database (`save_file`), so a
  stale tab can't overwrite newer work; the user chooses what to keep.
- Files are limited to 2 MB and a safe set of path characters; only owners
  and editors can write (RLS), viewers can read.

## Uploads and files
- The upload route checks the session, 2-step status, same origin, the
  user's role (owner or editor) and a rate limit (300 files per 10 minutes,
  50 per request). The request body is read with a hard 60 MB cap.
- Names are cleaned and paths checked (no `..`, no absolute paths, a safe
  character set). Only known extensions are accepted, and binary files must
  start with the right magic bytes, so a renamed script is refused.
- Binary files are stored as content-addressed blobs in Postgres
  (`project_blobs`). The database recomputes the SHA-256 itself, enforces
  25 MB per blob and 500 MB per project, and RLS limits reads to members.
- Downloads are served with `nosniff`, `Content-Security-Policy:
  default-src 'none'; sandbox` and same-origin resource policy; only images
  display inline, everything else is a download.
- The main file can't be binned and must stay a `.tex` file. Binned files are
  purged after 30 days by a scheduled job.

## History and backups
- File history (`file_revisions`) is written only by a database trigger.
  Users have no insert, update or delete rights on it, so history can't be
  forged or erased through the app; members can read it, outsiders can't.
- Labels pin the newest revision id and seal open revisions, so later edits
  can never change what a label points to. Only owners can remove a label;
  removing one never deletes history.
- Restoring a file or a whole project writes new revisions; nothing is
  overwritten. Whole-project restore checks the caller is an owner or editor
  (and has passed 2-step sign-in when it is on) before it does anything.
- Blobs that history still refers to are kept when binned files are purged.
- Backups are encrypted with age before they touch the disk; the private key
  is only needed to restore. The drill restores into a throwaway database
  that only listens on a local socket inside the container, and refuses to
  run against a Supabase address.

## Sharing and live editing
- Roles are checked in the database, not only in the app: `private.project_role()`
  ignores memberships whose access has expired, and every notes, suggestions
  and sharing function checks the caller's role (and 2-step sign-in when it
  is on) itself.
- Invite links carry a random 32-byte token; only its SHA-256 is stored, and
  the column can't be read through the API. An email invite works only for
  the account with that email. Invites can't make owners, and accepting one
  never lowers a role someone already has.
- Browsers join the live service with a ticket signed by the web app
  (HMAC-SHA256, 90 seconds) that names the person, project, file and role.
  The service checks the signature, the expiry and the page's Origin, takes
  names and colours from the ticket (so nobody can pose as someone else), and
  rechecks everyone's role every 30 seconds: a removed person is disconnected,
  a demoted editor reconnects read-only. Commenters and viewers get
  read-only connections; their typing is refused by the server, not only the
  screen.
- The live service has no Supabase service key. It calls three database
  functions that check a secret whose SHA-256 is stored in
  `private.app_secrets`; they only load and store live file state, and every
  store is checked against the file's current generation and the writer's
  role.
- Offline copies are kept in the browser's IndexedDB, keyed by person and
  file. They are wiped whenever someone reaches the sign-in pages.
- Notes and suggestions are rate limited (30 a minute per person) and capped
  per file; mentions only reach project members.

## Smart editing
- Personal dictionaries are rows in `user_words`, readable and removable only
  by their owner (Row Level Security, 2-step sign-in when enrolled), capped at
  5,000 words, limited to letters, apostrophes and hyphens, and included in
  the data export. Adding words is rate limited.
- Spell checking runs in a Web Worker loaded from the app's own origin
  (`worker-src 'self'`); dictionaries are static files served by the app, so
  no text ever leaves for a third-party service.
- Only the project owner can change the project's spelling language (the
  database enforces it; editors' attempts change nothing).
- Jump-link data comes back from Forge with the PDF, gzipped and capped at
  30 MB, and is unpacked in the browser only when used.
- Everything shown from the source (outline titles, labels, suggestions,
  visual mode) is inserted as text, never as HTML.

## References and Quick text
- Everything typed into the reference form and the Quick text box is escaped
  before it reaches LaTeX (`& % $ # _ { } ~ ^ \` and friends), so neither
  can be used to slip commands into a document or break out of a BibTeX entry.
  Web addresses drop braces and backslashes. Unit tests cover these cases.
- Adding a reference goes through a server action that accepts only `.bib`
  paths, checks the path like every other file name, caps the size, is rate
  limited, and writes with the user's own session: Row Level Security decides,
  so viewers and commenters are refused by the database, not just the UI.
  It uses the same version check as typing, so it never overwrites an edit
  someone else just saved; live documents merge the new entry in.
- Quick text inserts through the editor as typing, so Redline turns it into
  a suggestion when suggestion mode is on.

## Bridges (Git and imports)
- Git can only reach hosts on an allowlist (github.com, gitlab.com,
  bitbucket.org, codeberg.org, plus `LATO_GIT_HOSTS`), over HTTPS only.
  Addresses with passwords, query strings, `..` or SSH are refused. Every
  redirect is checked against the same list (at most 3), downloads are capped
  at 200 MB and every request times out after 120 s, so the server can't be
  pointed at internal addresses such as the cloud metadata service.
- Access tokens are encrypted with AES-256-GCM under `LATO_SECRET_KEY`, which
  lives only in the web server's environment. The ciphertext is bound to the
  person and host, so a row copied to another account won't decrypt. Tokens
  are readable only by their owner (Row Level Security plus 2FA policy), only
  the last 4 characters are ever shown, and the data export leaves them out.
  Without `LATO_SECRET_KEY`, LATO refuses to store tokens.
- Only the owner links, repoints or removes a link (the database enforces it
  with a trigger, not just the UI); editors push and pull with their own
  token; commenters and viewers can't. Repointing a link resets the sync
  point. Git work is rate limited per person and per project.
- Pull never overwrites silently: conflicting lines keep LATO's text and save
  Git's copy beside it; deletions go to the bin and can be restored. Pulled
  files go through the same name and content checks as uploads.
- Zip files: at most 100 MB, 2,000 entries, 300 MB unpacked and a 200:1
  compression ratio, checked before and during unpacking (sizes come from the
  real data, not the headers). Paths with `..`, drive letters or odd names
  are refused, images must really be images and text must be UTF-8.
- Library imports are parsed as text and written through the same checked
  `.bib` append as the reference form.

## Admins and the Control room
- Admin is a flag in Supabase's app_metadata, which users can't change. The
  database checks it on every admin call together with a 2-step (aal2)
  session, and re-reads the account, so a forged token claim is refused.
- Non-admins get a plain 404 for the Control room. Every admin action is
  written to the audit log by the database; nobody can write that log
  directly or delete from it.
- Suspending someone bans the account in Supabase Auth, deletes their
  sessions, and (through the restrictive policy on every table) hides all data
  from any token they still hold. Admins can't suspend themselves or other
  admins.
- Quotas (projects, builds per hour) are enforced by the database and the
  build route, not just the UI.

## Deployment
- `./lato setup` generates every secret from the OS random source and writes
  `.env` readable by its owner only. Only SHA-256 hashes of the shared secrets
  go into the database. The secret Supabase key is refused.
- Only Caddy (ports 80/443) faces the network; web, collab and Forge listen on
  `127.0.0.1` or an internal network. Forge has no route to the internet.
- Caddy overwrites `X-Real-IP` with the real visitor address.

## Testing done (Phase 7)
- Web attack suite: 46/46 attacks blocked (`apps/web/tests/security/pentest.mjs`).
- Forge attack suite: 27/27, including disk-fill and memory-exhaustion builds.
- OWASP ZAP full scan (spider + active scan, signed in): 113 rules passed,
  0 failed, 1 warning ("no anti-CSRF token" on forms). That warning doesn't
  apply: Next.js Server Actions only accept same-origin posts (Origin is
  checked), the cookies are SameSite, and the attack suite confirms a
  cross-site post is refused.
- Database tests: 62 checks across 6 files.

## Known limits
- In live editing, each save (about every 1.5 s) is credited in History to
  the last person who typed in that window, so when several people type at
  once History can name fewer people than took part. The text itself is
  exact.
- Builds from different users share one Forge container, one at a time, each
  in a fresh folder that is deleted afterwards. On Linux, add gVisor (see
  INSTALL.md) before opening LATO to the public.
- Supabase's own per-IP limits see the app server's IP, not the visitor's;
  LATO's own limiter covers this.
- No CAPTCHA yet; add one before opening sign-up to the public.
- These tests were run by the builder. Before opening LATO to the public,
  have an independent tester try it too.
