#!/usr/bin/env bash
# LATO database backup: dumps Postgres, compresses it, encrypts it with age,
# and keeps the newest 30 files. Run nightly (cron, systemd timer or CI).
#
# Needs: pg_dump (same major version as the server, 17), gzip, age.
# Env:   LATO_DB_URL        postgres connection string (Supabase > Connect > Session pooler)
#        LATO_BACKUP_DIR    where to write backups (default ./backups)
#        LATO_AGE_RECIPIENT age public key (age1...). The private key must NOT live on this machine.
set -euo pipefail

: "${LATO_DB_URL:?Set LATO_DB_URL}"
: "${LATO_AGE_RECIPIENT:?Set LATO_AGE_RECIPIENT}"
DIR="${LATO_BACKUP_DIR:-./backups}"
KEEP="${LATO_BACKUP_KEEP:-30}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$DIR/lato-$STAMP.sql.gz.age"

mkdir -p "$DIR"
umask 077

# Schemas that hold user data. auth holds accounts; public holds projects.
pg_dump "$LATO_DB_URL" \
  --no-owner --no-privileges \
  --schema=public --schema=private --schema=auth \
  | gzip -9 \
  | age -r "$LATO_AGE_RECIPIENT" -o "$OUT"

sha256sum "$OUT" > "$OUT.sha256"
echo "Wrote $OUT ($(du -h "$OUT" | cut -f1))"

# Retention: keep the newest $KEEP backups.
ls -1t "$DIR"/lato-*.sql.gz.age 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r old; do
  rm -f -- "$old" "$old.sha256"
done
