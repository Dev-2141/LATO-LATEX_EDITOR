#!/usr/bin/env bash
# Rebuilds a LOCAL test database from the stub plus every migration.
# Uses the standard PGHOST/PGPORT/PGUSER variables. Never point it at Supabase.
# Usage: PGHOST=... PGPORT=... PGUSER=postgres supabase/local/reset.sh [dbname]
set -euo pipefail
cd "$(dirname "$0")/.."
DB="${1:-lato}"
case "${PGHOST:-}" in *supabase*) echo "Refusing: PGHOST looks like Supabase." >&2; exit 1;; esac
psql -d postgres -v ON_ERROR_STOP=1 -q -c "drop database if exists $DB" -c "create database $DB"
psql -d "$DB" -v ON_ERROR_STOP=1 -q -f local/stub.sql
for f in migrations/*.sql; do
  sed 's/^create extension if not exists pg_cron;//' "$f" | psql -d "$DB" -v ON_ERROR_STOP=1 -q >/dev/null
done
echo "Local database $DB ready."
