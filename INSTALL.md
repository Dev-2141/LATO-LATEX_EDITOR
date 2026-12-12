# Install LATO

LATO runs anywhere Docker runs. A Windows or Mac laptop works for yourself, and a
Linux server works for a class or a department. Your data lives in Supabase.

## What you need

- **Docker**:
  - **Windows or Mac:** [Docker Desktop](https://www.docker.com/products/docker-desktop/), started.
  - **Linux:** Docker Engine with the Compose plugin.
- **A Supabase project.** The free tier is fine to start with. From **Project Settings → API Keys**, you need:
  - the project URL;
  - the **publishable** key (`sb_publishable_…`).
  Never use the secret key: LATO doesn't need it and will refuse it.
- **About 8 GB of free disk** for TeX Live.

## Install (about 15 minutes, mostly downloading TeX Live)

**Windows (PowerShell, in the LATO folder):**

```powershell
.\lato.ps1 setup
.\lato.ps1 up
```

If Windows says running scripts is disabled, use:
`powershell -ExecutionPolicy Bypass -File .\lato.ps1 setup` (and the same for `up`).

**Linux or Mac:**

```bash
./lato setup
./lato up
```

### What `setup` does

1. It asks three questions:
   - your Supabase URL;
   - your publishable key;
   - the address people will open. For your own computer this is `http://localhost:3000`. For a server it is `https://lato.your-school.edu`.
2. It generates every secret and writes them to `.env`, which only your user can read.
3. It writes `lato-database.sql`.

Then do these steps by hand:

1. In **Supabase → SQL Editor**, paste `lato-database.sql` and press **Run**. Do this once.
   - The file holds every table and security rule. It also holds the *hashes* of your secrets, never the secrets themselves.
   - It runs as one transaction, so either everything is applied or nothing is.
   - **Upgrading an older LATO database?** Make a smaller file that starts at the first migration you don't have yet:
     - Linux or Mac: `./lato sql --from phase3`
     - Windows: `.\lato.ps1 sql --from phase3`
2. In **Supabase → Authentication → URL Configuration**, set **Site URL** to the same address.
3. Run `up`. The first run builds TeX Live and takes several minutes. Later runs take seconds.

Open the address, sign up, and you're writing.

## HTTPS on a server

If the address you give `setup` starts with `https://`, `up` also starts **Caddy**:

- Caddy gets and renews a free certificate automatically.
- It redirects http to https.
- It carries live co-editing over a secure WebSocket at `/collab`.

What you need for this:

- Point the domain's DNS at the server.
- Open ports 80 and 443.

The web app and the other services only listen on `127.0.0.1`, so the only door from outside is Caddy.

## Everyday commands

| Command | What it does |
|---|---|
| `status` | What's running and whether it's healthy |
| `logs` / `logs web` | Follow the logs (of one service) |
| `down` | Stop LATO. Your data stays safe in Supabase |
| `upgrade` | Back up (if Vault is set up), fetch the new version, rebuild, restart. It lists any new SQL to paste |
| `backup` | Take an encrypted Vault backup now |
| `sql` | Write the database SQL again |

## The admin account (Control room)

Admins are marked in Supabase, where users can't change it themselves. To make an account an admin:

1. Sign up with it.
2. In the SQL Editor, run:

```sql
update auth.users
set raw_app_meta_data = raw_app_meta_data || '{"lato_role":"admin"}'
where email = 'you@example.edu';
```

3. Sign out and back in.

The **Control room** link only appears once 2-step sign-in is turned on for that account (Settings). This is deliberate: an admin can suspend people, so a stolen password alone must not be enough.

## Extra protection on Linux: gVisor

If [gVisor](https://gvisor.dev/docs/user_guide/install/) is installed and registered with Docker as `runsc`, `up` runs Forge (the LaTeX builder) inside it automatically. This adds one more wall between a hostile `.tex` file and your server. Docker Desktop on Windows and Mac doesn't support it.

## Keep these safe

- **`.env`**: your secrets. If you lose `LATO_SECRET_KEY`, saved Git tokens can't be read, and people have to enter them again.
- **The Vault key**: if you set up backups. Without it, a backup can't be restored. See README → *Vault backups*.
