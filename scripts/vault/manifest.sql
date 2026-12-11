-- LATO Vault manifest: one line per table with its row count and a
-- fingerprint of every row. backup.sh records it inside the same database
-- snapshot as the dump; drill.sh recomputes it on the restored copy, and the
-- two must match exactly. Tables that don't exist yet are skipped.
set timezone = 'UTC';
set extra_float_digits = 3;
select format(
  'select %L as tbl, count(*) as n, md5(coalesce(string_agg(%s, '''' order by %s), '''')) as fingerprint from %s t',
  name, fp, pk, name)
from (values
  ('auth.users', 'md5(t::text)', 't.id'),
  ('public.profiles', 'md5(t::text)', 't.id'),
  ('public.projects', 'md5(t::text)', 't.id'),
  ('public.project_members', 'md5(t::text)', 't.project_id, t.user_id'),
  ('public.activity_log', 'md5(t::text)', 't.id'),
  ('public.project_files', 'md5(t::text)', 't.id'),
  ('public.project_blobs', 'md5(t.project_id::text || t.sha256 || md5(t.bytes) || t.created_at::text)', 't.project_id, t.sha256'),
  ('public.file_revisions', 'md5(t::text)', 't.id'),
  ('public.project_labels', 'md5(t::text)', 't.id'),
  ('private.app_secrets', 'md5(t::text)', 't.name')
) v(name, fp, pk)
where to_regclass(name) is not null
order by name
\gexec
