-- Projects stay in the bin for 30 days, then a nightly job deletes them.
create extension if not exists pg_cron;

create or replace function private.purge_binned_projects()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from public.projects
  where deleted_at is not null and deleted_at < now() - interval '30 days';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function private.purge_binned_projects() from public, anon, authenticated;

select cron.schedule(
  'lato-purge-bin',
  '15 3 * * *',
  $$select private.purge_binned_projects()$$
);
