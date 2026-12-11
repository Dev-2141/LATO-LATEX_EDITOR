# LATO backups (Phase 0)

| Layer | What | Status |
| --- | --- | --- |
| Soft delete | Projects go to a bin for 30 days before a nightly job purges them | On |
| User export | Settings > Download my data gives a JSON copy of everything stored about the user | On |
| Database dump | `scripts/backup.sh`: `pg_dump` of the `auth`, `public` and `private` schemas, gzip, encrypted with `age`, 30 kept | Ready to schedule |
| Supabase platform | Daily backups on paid plans; point-in-time recovery as an add-on | Depends on plan |
| Edit journal, snapshots, file vault | Arrive with the editor in Phases 1 to 3 | Planned |

## Schedule the dump

```bash
age-keygen -o lato-backup.key          # keep this file OFF the server (password manager, USB)
export LATO_AGE_RECIPIENT=age1...      # the public key printed above
export LATO_DB_URL='postgresql://...'  # Supabase > Connect > Session pooler
./scripts/backup.sh
```

Copy the `backups/` folder to a second provider (3-2-1 rule: 3 copies, 2 kinds
of storage, 1 off-site).

## Restore drill (do it monthly)

```bash
age -d -i lato-backup.key backups/lato-<stamp>.sql.gz.age | gunzip > restore.sql
createdb lato_restore_test && psql lato_restore_test < restore.sql
psql lato_restore_test -c 'select count(*) from public.projects'
```

A backup that has never been restored doesn't count.
