#!/usr/bin/env bash
# LATO Vault scheduler (runs inside the vault container).
#
# Once a day at LATO_BACKUP_AT (24-hour HH:MM in the container's TZ), and once
# at start-up, it:
#   1. makes an encrypted backup of the database (backup.sh), then
#   2. restores that backup into a private, throwaway Postgres inside this
#      container and checks every table against the backup's manifest
#      (drill.sh).
# Results go to the container log and to $LATO_BACKUP_DIR/drill-log.txt.
set -uo pipefail

: "${LATO_DB_URL:?Set LATO_DB_URL}"
: "${LATO_AGE_RECIPIENT:?Set LATO_AGE_RECIPIENT}"
export LATO_BACKUP_DIR="${LATO_BACKUP_DIR:-/backups}"
AT="${LATO_BACKUP_AT:-02:30}"
HERE=/opt/lato-vault

# A private scratch Postgres for drills: unix socket only, no network.
SCRATCH=/tmp/drill-pg
if [ -n "${LATO_AGE_IDENTITY:-}" ]; then
  initdb -D "$SCRATCH" -U postgres --auth=trust >/dev/null
  pg_ctl -D "$SCRATCH" -o "-c listen_addresses='' -k /tmp" -l /tmp/drill-pg.log -w start >/dev/null
  export LATO_DRILL_PGURL="postgresql://postgres@/postgres?host=/tmp"
else
  echo "Vault: LATO_AGE_IDENTITY not set, so backups are made but not drilled."
fi

run_once() {
  echo "Vault: backup starting $(date '+%Y-%m-%d %H:%M %Z')"
  if ! "$HERE/backup.sh"; then
    echo "Vault: BACKUP FAILED $(date '+%Y-%m-%d %H:%M %Z')" | tee -a "$LATO_BACKUP_DIR/drill-log.txt"
    return
  fi
  if [ -n "${LATO_AGE_IDENTITY:-}" ]; then
    "$HERE/drill.sh" || true
  fi
}

seconds_until() {
  local now target
  now=$(date +%s)
  target=$(date -d "today $1" +%s)
  [ "$target" -le "$now" ] && target=$(date -d "tomorrow $1" +%s)
  echo $(( target - now ))
}

[ "${LATO_BACKUP_ON_START:-1}" = "1" ] && run_once
while true; do
  wait_s=$(seconds_until "$AT")
  echo "Vault: next backup at $AT ($(( wait_s / 60 )) minutes)"
  sleep "$wait_s"
  run_once
done
