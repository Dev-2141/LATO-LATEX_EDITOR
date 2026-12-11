# LATO security notes (Phase 0)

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

## Known limits, planned for later phases
- Supabase's own per-IP limits see the app server's IP, not the visitor's;
  LATO's own limiter covers this.
- No CAPTCHA yet; add one before opening sign-up to the public.
- An external penetration test is planned before public launch (Phase 7).
