#!/usr/bin/env bash
# LATO Vault backup.
#
# Dumps every schema that holds user data (accounts, projects, files, images,
# history) from ONE consistent database snapshot, records a manifest of row
# counts and fingerprints from that same snapshot, packs both, encrypts the
# pack with age, and keeps the newest $LATO_BACKUP_KEEP backups.
#
# Images and other uploads are stored inside Postgres (project_blobs), so this
# one file is a complete backup of everything users have entered.
#
# Needs: psql and pg_dump of the server's major version (Supabase: 17), gzip,
#        tar, sha256sum, age.
# Env:   LATO_DB_URL        Postgres URL (Supabase > Connect > Session pooler)
#        LATO_AGE_RECIPIENT age public key (age1...). Keep the private key
#                           somewhere else: it is only needed to restore.
#        LATO_BACKUP_DIR    where to write (default ./backups)
#        LATO_BACKUP_KEEP   how many to keep (default 30)
set -euo pipefail

: "${LATO_DB_URL:?Set LATO_DB_URL}"
: "${LATO_AGE_RECIPIENT:?Set LATO_AGE_RECIPIENT (an age1... public key)}"
HERE="$(cd "$(dirname "$0")" && pwd)"
DIR="${LATO_BACKUP_DIR:-./backups}"
KEEP="${LATO_BACKUP_KEEP:-30}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$DIR/lato-$STAMP.tar.age"

umask 077
mkdir -p "$DIR"
WORK="$(mktemp -d)"
trap 'rm -rf -- "$WORK"' EXIT

# One session: open a read-only snapshot, dump from it, and write the
# manifest from it, so the two describe exactly the same data.
export LATO_WORK="$WORK" LATO_DB_URL
psql "$LATO_DB_URL" -X -q -v ON_ERROR_STOP=1 <<SQL
begin isolation level repeatable read read only;
select pg_export_snapshot() as snap \gset
\setenv LATO_SNAPSHOT :snap
\! pg_dump "\$LATO_DB_URL" --snapshot="\$LATO_SNAPSHOT" --no-owner --no-privileges --schema=public --schema=private --schema=auth | gzip -6 > "\$LATO_WORK/dump.sql.gz" && echo ok > "\$LATO_WORK/dump.ok"
\pset format unaligned
\pset tuples_only on
\pset fieldsep '\t'
\o $WORK/manifest.tsv
\i $HERE/manifest.sql
\o
commit;
SQL

[ -f "$WORK/dump.ok" ] || { echo "pg_dump failed; no backup written." >&2; exit 1; }
rm -f "$WORK/dump.ok"
[ -s "$WORK/manifest.tsv" ] || { echo "Manifest is empty; no backup written." >&2; exit 1; }
{
  echo "created=$STAMP"
  echo "server=$(psql "$LATO_DB_URL" -X -At -c 'show server_version')"
  echo "dump_sha256=$(sha256sum "$WORK/dump.sql.gz" | cut -d' ' -f1)"
} > "$WORK/info.txt"

tar -C "$WORK" -cf - dump.sql.gz manifest.tsv info.txt | age -r "$LATO_AGE_RECIPIENT" -o "$OUT.part"
mv "$OUT.part" "$OUT"
( cd "$DIR" && sha256sum "$(basename "$OUT")" > "$(basename "$OUT").sha256" )

rows=$(awk -F'\t' '{s += $2} END {print s}' "$WORK/manifest.tsv")
echo "Vault: wrote $OUT ($(du -h "$OUT" | cut -f1), $(wc -l < "$WORK/manifest.tsv") tables, $rows rows)"

# Keep the newest $KEEP backups.
ls -1t "$DIR"/lato-*.tar.age 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r old; do
  rm -f -- "$old" "$old.sha256"
done
