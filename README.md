<p align="center"><img src="docs/images/banner.svg" alt="LATO: your papers, typeset on your own terms" width="100%"></p>

<p align="center">
  <a href="INSTALL.md"><b>Install</b></a> ·
  <a href="docs/TOUR.md"><b>Picture tour</b></a> ·
  <a href="docs/HOW-IT-WORKS.md"><b>How it works (flowcharts)</b></a> ·
  <a href="SECURITY.md"><b>Security</b></a>
</p>

# LATO

A self-hostable LaTeX studio on Next.js 16 and Supabase. All phases (0 to 7)
are built: accounts and secure sign-in, an editor with a live PDF preview,
files and templates, full history and backups, sharing and live co-editing,
smart editing, Git and zip bridges, and the Control room for admins.

**To install it, read [INSTALL.md](INSTALL.md)** (`./lato setup` then `./lato up`;
on Windows `.\lato.ps1 setup` then `.\lato.ps1 up`).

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

<p align="center"><img src="docs/images/editor-ieee.jpg" alt="The LATO editor with an IEEE paper and its PDF side by side" width="100%"></p>

## See it

| | |
|---|---|
| <img src="docs/images/home.jpg" alt="Projects page"> **Projects**: every paper in one place, import a zip or start from a template | <img src="docs/images/starter-shelf.jpg" alt="Starter shelf of templates"> **Starter shelf**: IEEE journal and conference, thesis, letter, slides |
| <img src="docs/images/pair-write-suggestion.jpg" alt="Live co-editing with a suggestion"> **Pair-write**: edit together live, suggest changes for the owner to accept | <img src="docs/images/time-rewind-diff.jpg" alt="Time Rewind showing a diff"> **Time Rewind**: every save kept, compare any two, restore in one click |
| <img src="docs/images/jump-link.jpg" alt="Jump-link between source and PDF"> **Jump-link**: click the PDF to land on the source line, and back | <img src="docs/images/git-pull.jpg" alt="Git pull merge result"> **Git bridge**: push and pull to GitHub, GitLab, Bitbucket, Codeberg |
| <img src="docs/images/control-room.jpg" alt="Control room overview"> **Control room**: health, builds per hour, quotas (admins with 2-step only) | <img src="docs/images/audit-log.jpg" alt="Audit log"> **Audit log**: sign-ins, sharing, downloads, Git syncs, admin actions |

More pictures, one per feature, are in the [picture tour](docs/TOUR.md).

## How it fits together

<p align="center"><img src="docs/images/architecture.svg" alt="Architecture: browser, Caddy, web app, Pair-write, Forge, Vault, Supabase, Git hosts" width="100%"></p>

What happens when you press **Forge**:

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant W as Web app
    participant DB as Supabase (RLS)
    participant F as Forge sandbox
    You->>W: Forge (build)
    W->>W: same-origin check, rate limit, hourly quota
    W->>DB: read project files as you
    DB-->>W: only files you may see
    W->>F: signed build job (HMAC, 60 s)
    F->>F: fresh folder, no network, no shell escape, capped
    F-->>W: PDF + SyncTeX + log
    W->>DB: record build
    W-->>You: PDF, clear error list, Jump-link data
```

Step-by-step flowcharts for sign-in, saving, sharing, Git sync, backups and install are in [How it works](docs/HOW-IT-WORKS.md).

## What Phase 7 adds

| Feature | What it does |
|---|---|
| Control room | Admins only, and only with 2-step sign-in. **Overview**: people, projects, storage, whether Forge is up, builds per hour (failures in crimson), typical and slow build times, and an alert for anyone building more than 40 times an hour. **People**: search, quotas (projects, builds per hour; the database enforces them), suspend for a time (signs them out everywhere and hides their data at once) or lift it. **Audit log**: sign-ins, sharing changes, downloads, imports, Git syncs and every admin action, filterable by person and kind |
| One-command install | `./lato` (Linux/Mac) and `lato.ps1` (Windows): `setup` makes every secret and the database SQL, `up` builds and starts everything, plus `status`, `logs`, `down`, `upgrade` (backs up first), `backup`, `sql --from` |
| HTTPS | Set an `https://` address and Caddy serves LATO with automatic certificates, live co-editing on `/collab` |
| Hardening | Forge caps each build (300 MB per file, 1.5 GB memory, CPU time); optional gVisor on Linux; file downloads are never cached by the browser |
| Attack suite | `apps/web/tests/security/pentest.mjs` tries 46 attacks against a running LATO; OWASP ZAP full scan results are in the Phase 7 package |

## What Phase 6 adds

| Feature | What it does |
|---|---|
| Zip import | **Import a .zip** on the projects page makes a new project from another editor's download: a wrapping folder is dropped, build leftovers (`.aux`, `.log`, `.synctex.gz`…) and junk (`__MACOSX`, `.git`) are skipped, the main file and engine are guessed, and anything refused is listed with the reason. A `.zip` dropped into the file tree unpacks into that folder, keeping its own folders |
| Zip export | (from Phase 3) downloads the whole project; a downloaded zip imports back with every file identical |
| Library import | **Add reference → Import a library** reads BibTeX, RIS (Zotero, Mendeley, EndNote, most publishers) and CSL-JSON, shows each entry as IEEE prints it, skips keys already in use and appends the rest to a `.bib` file |
| Git | The owner links a project to a branch on github.com, gitlab.com, bitbucket.org or codeberg.org (add others with `LATO_GIT_HOSTS`). Each person adds their own access token, stored encrypted. **Push** commits every project file on top of the branch and leaves files LATO doesn't hold (scripts, `.gitignore`, workflows) alone. **Pull** merges line by line: when both sides changed the same lines, your text stays and Git's copy is saved beside it as `name.from-git.tex`; files deleted in Git go to the bin, so nothing is lost. Push refuses if the branch moved since the last sync |

## What Phase 5 adds

| Area | What works |
| --- | --- |
| Jump-link | Double-click the PDF to go to the line that made it, in whichever file it is. **Locate** (or Ctrl + Alt + J) shows the cursor's line in the PDF. Uses the SyncTeX data from each build |
| Smart assist | Suggestions as you type: 228 commands (with fields you fill in and Tab through), 36 environments with full templates (a figure with caption and label, a table, align, lists, slides…), `\ref`/`\eqref`/`\cref` labels from every file, the project's own `\newcommand`s, and `\end{` closing the open environment. Citations and file names as before |
| Outline | The document's headings in reading order across `\input`/`\include`d files; click to jump; the current section is highlighted |
| Word count | Running text, headings, captions and footnotes counted separately, maths counted, and words per section |
| Spelling | English (US and UK), Spanish and Dutch. Only prose is checked, not commands, maths, labels or code. Right-click for suggestions or to add a word to your own dictionary (kept in your account, listed in Settings). The owner sets the project's language; anyone can turn it off for themselves |
| Visual mode (beta) | Headings, bold and italic, numbered and bulleted lists look like the page, the preamble folds away, and labels, references and maths become small chips. The text stays LaTeX: whatever the cursor touches shows its source |

### IEEE papers and Quick text (added after Phase 5)

| Area | What works |
| --- | --- |
| IEEE templates | Two on the Starter shelf: **IEEE conference paper** and the new **IEEE journal article** (Transactions layout: running heads, author footnotes with membership grades, drop-cap opening, Index Terms, algorithm, appendix, biographies). The journal template's `references.bib` has one example of every kind of reference IEEE uses |
| Add reference | A form for journal articles, conference papers, books, chapters, theses, websites, standards and patents. It shows the reference exactly as IEEEtran prints it while you type, makes a citation key, refuses keys already in use, appends the BibTeX to a `.bib` file (or creates `references.bib`) and can put `\cite{key}` at the cursor |
| Quick text | A separate box for plain writing. It shows the LaTeX as you type (special characters escaped; `#` headings, `-` and `1.` lists, `**bold**`, `*italic*`, `` `code` ``, links, quotes, dashes) and inserts it at the cursor as typing, so Redline and live editing treat it like any other edit |

French and Portuguese dictionaries were tried and left out: they take 4 to over 60 seconds and hundreds of MB to load in a browser.

## What Phase 4 adds

| Area | What works |
| --- | --- |
| Sharing | Four roles: owner, editor, commenter, viewer. Invite one person by email (only that account can use the link) or make a link for up to 500 people. Links expire (1 to 90 days); a link can also give access that ends on its own after a set number of days. Change roles, remove people, leave a project, cancel a link (people who joined through an expiring link lose access at once) |
| Pair-write | Everyone edits the same file at the same time, with named coloured cursors and avatars of who is here. Edits made offline are kept on the device and merge when the connection is back. Changes made outside the live session (restore, upload) merge into what people are typing instead of overwriting it |
| Margin notes | Select text, add a note, reply, edit, resolve. `@name` mentions a project member and puts it in their inbox (the bell). Notes stay attached to their text as it moves |
| Redline | Turn on **Suggest** (commenters are always in this mode) and type: the change becomes a suggestion instead of an edit. Editors accept or reject it; the person who made it can withdraw it |

The live service is `apps/collab`. It never holds a Supabase service key: it
reaches the database only through three functions that check a shared secret
(see "Set up a new Supabase project", step 3).

## What Phase 3 adds

| Area | What works |
| --- | --- |
| Time Rewind | Every file keeps its full history: one entry per 5 minutes of editing, plus every rename, delete and restore, with who did it. Open **History** in the editor to see what changed in each step, compare any version with the text now, and restore it in one click. A restore is itself kept in history, so it can be undone |
| Labelled versions | Name the project as it is now ("Sent to supervisor"). Later, download exactly that version as a .zip, or bring every file back to it: files added since go to the bin, deleted ones come back, the main file is reset |
| Zip download | Any project, or any labelled version, as a .zip |
| Project bin | Deleted projects stay restorable for 30 days (since Phase 0) |
| Vault | Encrypted nightly backups of the whole database (accounts, projects, files, images, history), each followed by an automatic restore drill that proves the backup can be restored |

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
| `COLLAB_TICKET_SECRET` | `openssl rand -hex 32`; the same value is given to the collab service. Leave unset to turn live editing off |
| `COLLAB_PUBLIC_URL` | Address browsers use for live editing, e.g. `ws://localhost:1234` or `wss://live.example.com` |

The collab service (`docker compose up -d collab`, or `cd apps/collab && npm ci && node server.mjs`) also needs
`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `COLLAB_TICKET_SECRET`,
`COLLAB_DB_SECRET` (`openssl rand -hex 32`, only the collab service has it) and
`COLLAB_ALLOWED_ORIGINS` (your `SITE_URL`).

## Set up a new Supabase project

1. Apply `supabase/migrations/*.sql` in order (SQL editor or `supabase db push`).
2. Register the rate-limit secret's hash:
   ```sql
   insert into private.app_secrets (name, sha256)
   values ('rate_limit', encode(extensions.digest('<RATE_LIMIT_SECRET>', 'sha256'), 'hex'))
   on conflict (name) do update set sha256 = excluded.sha256;
   ```
3. Register the collab service's database secret the same way:
   ```sql
   insert into private.app_secrets (name, sha256)
   values ('collab', encode(extensions.digest('<COLLAB_DB_SECRET>', 'sha256'), 'hex'))
   on conflict (name) do update set sha256 = excluded.sha256;
   ```
4. Authentication > URL Configuration: set **Site URL** to your `SITE_URL` and add
   `<SITE_URL>/auth/confirm` to **Redirect URLs**.
5. Authentication > Providers > Email: keep **Confirm email** on. Set a minimum
   password length of 10.
6. For real users, add your own SMTP server (Authentication > Emails). The
   built-in sender only delivers to your Supabase team's addresses and a few
   emails an hour.

## Vault backups

Uploads live inside Postgres, so one database backup holds everything users
have entered. The `vault` service makes one every night, encrypts it with
[age](https://age-encryption.org), and straight away restores it into a
throwaway database inside the container and checks every table's row count
and fingerprint against the manifest taken when the backup was made. The
result of each drill is appended to `backups/drill-log.txt`.

One-time setup:

```bash
cp vault.env.example vault.env                  # fill in LATO_DB_URL
mkdir -p vault-keys
docker compose --profile vault build vault
docker compose --profile vault run --rm --entrypoint age-keygen vault > vault-keys/lato.key
grep 'public key' vault-keys/lato.key           # put the age1... value in vault.env
docker compose --profile vault up -d vault      # backs up now, then nightly
docker compose logs vault                       # "DRILL PASS ..." means it worked
```

Keep a second copy of `vault-keys/lato.key` offline (a USB stick or a
password manager). Without it the backups can't be decrypted. Point
`LATO_BACKUP_HOST_DIR` at a folder that syncs off this machine (for example
OneDrive) to get the off-site copy.

The same scripts work without Docker: `scripts/vault/backup.sh` and
`scripts/vault/drill.sh` (see the comments at the top of each). To restore for
real, decrypt with `age -d -i lato.key lato-….tar.age | tar -x`, then load
`dump.sql.gz` into a fresh Postgres 17 that has been prepared with
`scripts/vault/prep.sql`.

## Checks

```bash
npm run typecheck && npm run lint && npm test && npm run build
```

Forge has its own checks. `node --test apps/forge/test/paths.test.mjs` covers path
handling; with Forge running, `FORGE_SECRET=… node apps/forge/test/attack.mjs`
builds real documents with all three engines and tries 15 hostile ones
(shell escape, reading `/etc/passwd`, writing outside the folder, endless
loops, path tricks, forged or replayed requests). All must pass.

The collab service: `cd apps/collab && npm test` (tickets, merging). With
the database, web app and collab service running, `LATO_LIVE=1 npm test`
also runs five live clients against it: they converge, offline edits sync,
outside changes merge, forged or stale tickets are refused, and removed
people are disconnected.

Jump-link accuracy: with Forge running,
`FORGE_SECRET=… node --experimental-strip-types apps/web/tests/jumplink-proof.mts pdflatex`
builds a three-chapter document and checks every word of the PDF against the
line it came from, both ways (needs `pdftotext`).

IEEE reference accuracy: with Forge running,
`FORGE_SECRET=… node --experimental-strip-types apps/web/tests/ieee-ref-proof.mts`
builds 15 references of all eight kinds with the real IEEEtran style and
compares the printed list with the builder's preview, word for word.

Git sync: `npm test` in `apps/web` includes `tests/unit/git-sync.test.ts`, which
runs a real Git server (`git http-backend`, needs `git`) and pushes, pulls,
merges and conflicts against it.

Security: with LATO running and two signed-in test accounts,
`node apps/web/tests/security/pentest.mjs` (settings at the top of the file)
tries 46 attacks: sign-in bypass, open redirects, cross-site requests, other
people's projects, hostile uploads and zip bombs, script injection, direct
database access with the public key, committed secrets, exposed ports and
known-vulnerable packages.

Run `supabase/tests/rls_test.sql`, `supabase/tests/files_test.sql`,
`supabase/tests/collab_test.sql`, `supabase/tests/spelling_test.sql`,
`supabase/tests/git_test.sql` and `supabase/tests/control_test.sql` in the
SQL editor: they create throwaway users, prove nobody can read or change
another person's projects, files, images or history, exercise the bin,
labels and restores, and roll everything back. Each ends with `ROLLBACK_OK`
when all checks pass.

The same tests run on a plain local Postgres with no Supabase account:
`supabase/local/reset.sh` builds a test database from `supabase/local/stub.sql`
(stand-ins for Supabase's roles and auth functions) plus every migration.

## Host it

See [INSTALL.md](INSTALL.md). In short: `./lato setup`, paste the SQL into
Supabase, `./lato up`. With an `https://` address, Caddy terminates TLS and
overwrites `X-Real-IP` with the real visitor address (rate limits and the
audit log rely on it); every other service listens on `127.0.0.1` only.
