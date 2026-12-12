-- Phase 7: Control room.
--   * Admins are accounts whose app_metadata has lato_role = 'admin'
--     (app_metadata can't be changed by the user). Every admin function
--     also requires a 2-step (aal2) session.
--   * user_limits: per-person quotas (projects, builds per hour).
--   * build_log: one row per build, for build health and unusual volume.
--   * Suspending someone bans the account in Supabase Auth, ends their
--     sessions, and (through private.mfa_satisfied) hides all data from any
--     token they still hold.
--   * Every admin action is written to the activity log.

-- ---------------------------------------------------------------------------
-- Who is an admin
-- ---------------------------------------------------------------------------

create or replace function private.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt()) -> 'app_metadata' ->> 'lato_role', '') = 'admin'
     and coalesce((select auth.jwt()) ->> 'aal', 'aal1') = 'aal2'
     and exists (
       select 1 from auth.users u
       where u.id = (select auth.uid())
         and coalesce(u.raw_app_meta_data ->> 'lato_role', '') = 'admin'
         and (u.banned_until is null or u.banned_until < now())
     );
$$;

revoke all on function private.is_admin() from public, anon;

-- Suspended accounts see nothing, even with a token issued before the ban.
-- Every table already has a restrictive policy that calls this function.
create or replace function private.mfa_satisfied()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (
      coalesce((select auth.jwt() ->> 'aal'), 'aal1') = 'aal2'
      or not exists (
        select 1 from auth.mfa_factors f
        where f.user_id = (select auth.uid()) and f.status = 'verified'
      )
    )
    and not exists (
      select 1 from auth.users u
      where u.id = (select auth.uid()) and u.banned_until > now()
    );
$$;

-- ---------------------------------------------------------------------------
-- Quotas
-- ---------------------------------------------------------------------------

create table public.user_limits (
  user_id uuid primary key references auth.users (id) on delete cascade,
  max_projects integer not null default 200 check (max_projects between 0 and 10000),
  builds_per_hour integer not null default 120 check (builds_per_hour between 0 and 3600),
  note text not null default '' check (char_length(note) <= 200),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

alter table public.user_limits enable row level security;

create policy "limits: read own" on public.user_limits
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy "limits: require 2fa when enrolled" on public.user_limits
  as restrictive for select to authenticated
  using ((select private.mfa_satisfied()));

revoke all on public.user_limits from anon, authenticated;
grant select on public.user_limits to authenticated;

-- The caller's own limits (defaults when no row exists).
create or replace function public.my_limits()
returns table (max_projects integer, builds_per_hour integer)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(l.max_projects, 200), coalesce(l.builds_per_hour, 120)
  from (select (select auth.uid()) as uid) me
  left join public.user_limits l on l.user_id = me.uid
  where me.uid is not null;
$$;

revoke all on function public.my_limits() from public, anon;
grant execute on function public.my_limits() to authenticated;

-- The project cap is enforced by the database, whatever path creates the
-- project (new, import, copy, template).
create or replace function private.enforce_project_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_max integer;
  v_have integer;
begin
  select coalesce((select l.max_projects from public.user_limits l where l.user_id = new.owner_id), 200)
    into v_max;
  select count(*) into v_have
    from public.projects p
    where p.owner_id = new.owner_id and p.deleted_at is null;
  if v_have >= v_max then
    raise exception 'project limit reached (%)', v_max using errcode = '54000';
  end if;
  return new;
end;
$$;

create trigger projects_enforce_limit
  before insert on public.projects
  for each row execute function private.enforce_project_limit();

-- ---------------------------------------------------------------------------
-- Build log
-- ---------------------------------------------------------------------------

create table public.build_log (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_id uuid references public.projects (id) on delete set null,
  engine text not null check (engine in ('pdflatex', 'xelatex', 'lualatex')),
  ms integer not null check (ms between 0 and 600000),
  outcome text not null check (outcome in ('ok', 'error', 'timeout', 'busy', 'failed')),
  created_at timestamptz not null default now()
);

create index build_log_time_idx on public.build_log (created_at desc);
create index build_log_user_idx on public.build_log (user_id, created_at desc);

alter table public.build_log enable row level security;

create policy "builds: read own" on public.build_log
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy "builds: require 2fa when enrolled" on public.build_log
  as restrictive for select to authenticated
  using ((select private.mfa_satisfied()));

revoke all on public.build_log from anon, authenticated;
grant select on public.build_log to authenticated;

-- Records a build by the caller, for a project they can read.
create or replace function public.record_build(p_project uuid, p_engine text, p_ms integer, p_outcome text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null or not (select private.mfa_satisfied()) then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if private.project_role(p_project) is null then
    raise exception 'not a member' using errcode = '42501';
  end if;
  insert into public.build_log (user_id, project_id, engine, ms, outcome)
  values (v_uid, p_project, p_engine, greatest(0, least(p_ms, 600000)), p_outcome);
end;
$$;

revoke all on function public.record_build(uuid, text, integer, text) from public, anon;
grant execute on function public.record_build(uuid, text, integer, text) to authenticated;

-- Old build rows aren't needed: keep 90 days.
select cron.schedule('lato-build-log-trim', '17 3 * * *',
  $$delete from public.build_log where created_at < now() - interval '90 days'$$);

-- ---------------------------------------------------------------------------
-- Admin functions (all check private.is_admin() first)
-- ---------------------------------------------------------------------------

create or replace function private.require_admin()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (select private.is_admin()) then
    raise exception 'admins only (with 2-step sign-in)' using errcode = '42501';
  end if;
  return (select auth.uid());
end;
$$;

revoke all on function private.require_admin() from public, anon;

create or replace function public.admin_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_admin();
  return jsonb_build_object(
    'people', (select count(*) from auth.users),
    'new_7d', (select count(*) from auth.users where created_at > now() - interval '7 days'),
    'active_24h', (select count(*) from auth.users where last_sign_in_at > now() - interval '24 hours'),
    'suspended', (select count(*) from auth.users where banned_until > now()),
    'projects', (select count(*) from public.projects where deleted_at is null),
    'binned', (select count(*) from public.projects where deleted_at is not null),
    'text_bytes', (select coalesce(sum(size_bytes), 0) from public.project_files),
    'blob_bytes', (select coalesce(sum(size_bytes), 0) from public.project_blobs),
    'builds_24h', (select count(*) from public.build_log where created_at > now() - interval '24 hours'),
    'failed_24h', (select count(*) from public.build_log where created_at > now() - interval '24 hours' and outcome <> 'ok'),
    'busy_24h', (select count(*) from public.build_log where created_at > now() - interval '24 hours' and outcome = 'busy'),
    'median_ms_24h', (select coalesce(percentile_cont(0.5) within group (order by ms), 0)::integer
                        from public.build_log where created_at > now() - interval '24 hours' and outcome in ('ok', 'error')),
    'p95_ms_24h', (select coalesce(percentile_cont(0.95) within group (order by ms), 0)::integer
                     from public.build_log where created_at > now() - interval '24 hours' and outcome in ('ok', 'error')),
    'builds_by_hour', (
      select coalesce(jsonb_agg(jsonb_build_object('hour', h, 'builds', n, 'failed', f) order by h), '[]'::jsonb)
      from (
        select date_trunc('hour', created_at) as h, count(*) as n, count(*) filter (where outcome <> 'ok') as f
        from public.build_log where created_at > now() - interval '24 hours'
        group by 1
      ) x
    ),
    -- People building far more than usual in the last hour.
    'heavy_builders', (
      select coalesce(jsonb_agg(jsonb_build_object('user_id', b.user_id, 'email', u.email, 'builds', b.n) order by b.n desc), '[]'::jsonb)
      from (
        select user_id, count(*) as n from public.build_log
        where created_at > now() - interval '1 hour'
        group by user_id having count(*) >= 40
        order by count(*) desc limit 10
      ) b join auth.users u on u.id = b.user_id
    )
  );
end;
$$;

create or replace function public.admin_people(p_search text default '', p_limit integer default 50, p_offset integer default 0)
returns table (
  id uuid,
  email text,
  display_name text,
  created_at timestamptz,
  last_sign_in_at timestamptz,
  suspended_until timestamptz,
  is_admin boolean,
  has_2fa boolean,
  projects integer,
  storage_bytes bigint,
  builds_24h integer,
  max_projects integer,
  builds_per_hour integer,
  note text,
  total bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_q text := lower(btrim(coalesce(p_search, '')));
begin
  perform private.require_admin();
  return query
  with matched as (
    select u.* from auth.users u
    left join public.profiles pr on pr.id = u.id
    where v_q = ''
       or position(v_q in lower(coalesce(u.email, ''))) > 0
       or position(v_q in lower(coalesce(pr.display_name, ''))) > 0
  )
  select
    u.id,
    u.email::text,
    coalesce(pr.display_name, ''),
    u.created_at,
    u.last_sign_in_at,
    case when u.banned_until > now() then u.banned_until end,
    coalesce(u.raw_app_meta_data ->> 'lato_role', '') = 'admin',
    exists (select 1 from auth.mfa_factors f where f.user_id = u.id and f.status = 'verified'),
    (select count(*)::integer from public.projects p where p.owner_id = u.id and p.deleted_at is null),
    (select coalesce(sum(f.size_bytes), 0) from public.project_files f join public.projects p on p.id = f.project_id where p.owner_id = u.id)
      + (select coalesce(sum(b.size_bytes), 0) from public.project_blobs b join public.projects p on p.id = b.project_id where p.owner_id = u.id),
    (select count(*)::integer from public.build_log bl where bl.user_id = u.id and bl.created_at > now() - interval '24 hours'),
    coalesce(l.max_projects, 200),
    coalesce(l.builds_per_hour, 120),
    coalesce(l.note, ''),
    (select count(*) from matched)
  from matched u
  left join public.profiles pr on pr.id = u.id
  left join public.user_limits l on l.user_id = u.id
  order by u.created_at desc
  limit least(greatest(coalesce(p_limit, 50), 1), 200)
  offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

create or replace function public.admin_set_limits(p_user uuid, p_max_projects integer, p_builds_per_hour integer, p_note text default '')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := private.require_admin();
begin
  if not exists (select 1 from auth.users where id = p_user) then
    raise exception 'no such person' using errcode = '22023';
  end if;
  insert into public.user_limits (user_id, max_projects, builds_per_hour, note, updated_at, updated_by)
  values (p_user, p_max_projects, p_builds_per_hour, left(btrim(coalesce(p_note, '')), 200), now(), v_admin)
  on conflict (user_id) do update
    set max_projects = excluded.max_projects,
        builds_per_hour = excluded.builds_per_hour,
        note = excluded.note,
        updated_at = now(),
        updated_by = v_admin;
  insert into public.activity_log (user_id, action, detail)
  values (v_admin, 'admin_limits_changed', jsonb_build_object(
    'target', p_user, 'max_projects', p_max_projects, 'builds_per_hour', p_builds_per_hour));
end;
$$;

-- p_days null lifts a suspension.
create or replace function public.admin_suspend(p_user uuid, p_days integer, p_reason text default '')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := private.require_admin();
begin
  if p_user = v_admin then
    raise exception 'you cannot suspend yourself' using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users where id = p_user) then
    raise exception 'no such person' using errcode = '22023';
  end if;
  if exists (select 1 from auth.users where id = p_user and coalesce(raw_app_meta_data ->> 'lato_role', '') = 'admin') then
    raise exception 'admins cannot suspend other admins' using errcode = '42501';
  end if;
  if p_days is null then
    update auth.users set banned_until = null where id = p_user;
    insert into public.activity_log (user_id, action, detail)
    values (v_admin, 'admin_unsuspended', jsonb_build_object('target', p_user));
  else
    if p_days not between 1 and 3650 then
      raise exception 'between 1 and 3650 days' using errcode = '22023';
    end if;
    update auth.users set banned_until = now() + make_interval(days => p_days) where id = p_user;
    delete from auth.sessions where user_id = p_user;
    insert into public.activity_log (user_id, action, detail)
    values (v_admin, 'admin_suspended', jsonb_build_object(
      'target', p_user, 'days', p_days, 'reason', left(btrim(coalesce(p_reason, '')), 200)));
  end if;
end;
$$;

create or replace function public.admin_audit(p_user uuid default null, p_action text default null, p_before bigint default null, p_limit integer default 100)
returns table (id bigint, created_at timestamptz, user_id uuid, email text, action text, detail jsonb, ip text, target_email text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_admin();
  return query
  select a.id, a.created_at, a.user_id, u.email::text, a.action, a.detail, a.ip, t.email::text
  from public.activity_log a
  left join auth.users u on u.id = a.user_id
  left join auth.users t on (a.detail ->> 'target') ~ '^[0-9a-f-]{36}$' and t.id = (a.detail ->> 'target')::uuid
  where (p_user is null or a.user_id = p_user or a.detail ->> 'target' = p_user::text)
    and (p_action is null or p_action = '' or a.action = p_action)
    and (p_before is null or a.id < p_before)
  order by a.id desc
  limit least(greatest(coalesce(p_limit, 100), 1), 500);
end;
$$;

revoke all on function public.admin_overview() from public, anon;
revoke all on function public.admin_people(text, integer, integer) from public, anon;
revoke all on function public.admin_set_limits(uuid, integer, integer, text) from public, anon;
revoke all on function public.admin_suspend(uuid, integer, text) from public, anon;
revoke all on function public.admin_audit(uuid, text, bigint, integer) from public, anon;
grant execute on function public.admin_overview() to authenticated;
grant execute on function public.admin_people(text, integer, integer) to authenticated;
grant execute on function public.admin_set_limits(uuid, integer, integer, text) to authenticated;
grant execute on function public.admin_suspend(uuid, integer, text) to authenticated;
grant execute on function public.admin_audit(uuid, text, bigint, integer) to authenticated;

-- For the app: may this session open the Control room?
create or replace function public.control_access()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$ select private.is_admin(); $$;

revoke all on function public.control_access() from public, anon;
grant execute on function public.control_access() to authenticated;

-- ---------------------------------------------------------------------------
-- Wider audit trail: sharing changes, downloads and Git syncs
-- ---------------------------------------------------------------------------

create or replace function public.log_activity(
  p_action text,
  p_detail jsonb default '{}'::jsonb,
  p_ip text default null,
  p_user_agent text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_action not in (
    'signed_up', 'signed_in', 'signed_out', 'signed_out_everywhere',
    'password_changed', 'password_reset', 'mfa_enabled', 'mfa_removed',
    'mfa_verified', 'profile_updated', 'data_exported',
    'project_downloaded', 'project_imported', 'git_pushed', 'git_pulled'
  ) then
    raise exception 'unknown action' using errcode = '22023';
  end if;
  if octet_length(coalesce(p_detail, '{}'::jsonb)::text) > 2000 then
    raise exception 'detail too large' using errcode = '22023';
  end if;
  insert into public.activity_log (user_id, action, detail, ip, user_agent)
  values (v_uid, p_action, coalesce(p_detail, '{}'::jsonb), left(p_ip, 64), left(p_user_agent, 300));
end;
$$;

-- Who was given or lost access to a project, logged by the database.
create or replace function private.log_member_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
begin
  if tg_op = 'INSERT' then
    if new.role = 'owner' then return new; end if;  -- the creator's own row
    insert into public.activity_log (user_id, action, detail)
    values (coalesce(v_actor, new.user_id), 'member_added',
            jsonb_build_object('project_id', new.project_id, 'target', new.user_id, 'role', new.role));
    return new;
  elsif tg_op = 'UPDATE' then
    if new.role is distinct from old.role then
      insert into public.activity_log (user_id, action, detail)
      values (coalesce(v_actor, new.user_id), 'member_role_changed',
              jsonb_build_object('project_id', new.project_id, 'target', new.user_id, 'from', old.role, 'to', new.role));
    end if;
    return new;
  else
    -- Rows removed because the whole project was purged aren't news.
    if not exists (select 1 from public.projects where id = old.project_id) then return old; end if;
    if not exists (select 1 from auth.users where id = coalesce(v_actor, old.user_id)) then return old; end if;
    insert into public.activity_log (user_id, action, detail)
    values (coalesce(v_actor, old.user_id), 'member_removed',
            jsonb_build_object('project_id', old.project_id, 'target', old.user_id, 'role', old.role));
    return old;
  end if;
end;
$$;

create trigger project_members_log_change
  after insert or update or delete on public.project_members
  for each row execute function private.log_member_change();
