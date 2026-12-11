#!/usr/bin/env bash
# LATO Vault restore drill: proves a backup can actually be restored.
#
# Decrypts a backup (the newest one by default), checks its checksum,
# restores it into a brand-new scratch database, recomputes the manifest
# there and compares it, table by table, with the manifest taken at backup
# time. Then deletes the scratch database. Exits 0 only if every table matches.
#
# Env:   LATO_AGE_IDENTITY  file with the age private key (age-keygen output)
#        LATO_DRILL_PGURL   admin URL of a THROWAWAY Postgres (same major
#                           version as production) where scratch DBs are made
#        LATO_BACKUP_DIR    where backups are (default ./backups)
# Usage: drill.sh [backup-file]
set -euo pipefail

: "${LATO_AGE_IDENTITY:?Set LATO_AGE_IDENTITY to the age key file}"
: "${LATO_DRILL_PGURL:?Set LATO_DRILL_PGURL to a throwaway Postgres admin URL}"
case "$LATO_DRILL_PGURL" in *supabase*) echo "Refusing: the drill must not run against Supabase." >&2; exit 2;; esac
HERE="$(cd "$(dirname "$0")" && pwd)"
DIR="${LATO_BACKUP_DIR:-./backups}"
FILE="${1:-$(ls -1t "$DIR"/lato-*.tar.age 2>/dev/null | head -1)}"
[ -n "$FILE" ] && [ -f "$FILE" ] || { echo "No backup found in $DIR." >&2; exit 2; }
LOG="$DIR/drill-log.txt"
START=$(date +%s)

umask 077
WORK="$(mktemp -d)"
DB="lato_drill_$(date -u +%Y%m%d%H%M%S)_$$"
cleanup() {
  psql "$LATO_DRILL_PGURL" -X -q -c "drop database if exists $DB" >/dev/null 2>&1 || true
  rm -rf -- "$WORK"
}
trap cleanup EXIT

fail() {
  echo "DRILL FAIL $(basename "$FILE"): $*" | tee -a "$LOG" >&2
  exit 1
}

# 1. The file is the one we wrote.
if [ -f "$FILE.sha256" ]; then
  ( cd "$(dirname "$FILE")" && sha256sum -c --quiet "$(basename "$FILE").sha256" ) || fail "checksum mismatch"
fi

# 2. It decrypts, and the dump inside is intact.
age -d -i "$LATO_AGE_IDENTITY" "$FILE" | tar -C "$WORK" -xf - || fail "could not decrypt or unpack"
want=$(grep '^dump_sha256=' "$WORK/info.txt" | cut -d= -f2)
have=$(sha256sum "$WORK/dump.sql.gz" | cut -d' ' -f1)
[ "$want" = "$have" ] || fail "dump checksum mismatch"

# 3. It restores into an empty database.
psql "$LATO_DRILL_PGURL" -X -q -v ON_ERROR_STOP=1 -c "create database $DB" >/dev/null
DBURL="$(printf '%s' "$LATO_DRILL_PGURL" | sed -E "s#/[^/?]*(\?|$)#/$DB\1#")"
psql "$DBURL" -X -q -v ON_ERROR_STOP=1 -f "$HERE/prep.sql" >/dev/null
errors=$(gunzip -c "$WORK/dump.sql.gz" | psql "$DBURL" -X -q 2>&1 >/dev/null | grep -c '^psql:.*ERROR' || true)

# 4. Every table matches the manifest taken at backup time.
psql "$DBURL" -X -q -At -F $'\t' -f "$HERE/manifest.sql" > "$WORK/restored.tsv"
if ! diff -u "$WORK/manifest.tsv" "$WORK/restored.tsv" > "$WORK/diff.txt"; then
  cat "$WORK/diff.txt" >&2
  fail "restored data differs from the backup manifest ($errors restore errors)"
fi

tables=$(wc -l < "$WORK/manifest.tsv")
rows=$(awk -F'\t' '{s += $2} END {print s}' "$WORK/manifest.tsv")
secs=$(( $(date +%s) - START ))
echo "DRILL PASS $(basename "$FILE"): $tables tables, $rows rows restored and verified in ${secs}s ($errors restore warnings)" | tee -a "$LOG"
