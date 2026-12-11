-- LATO Phase 0: profiles, projects, memberships, activity log, rate limits.
-- Every table has Row Level Security on. Helper functions live in the
-- `private` schema, which the API never exposes.

create extension if not exists pgcrypto with schema extensions;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- True when the caller has passed 2-factor in this session, or has no
-- verified 2-factor method at all. Used by restrictive RLS policies so a
-- password-only session cannot read data of an account that has 2FA on.
create or replace function private.mfa_satisfied()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt() ->> 'aal'), 'aal1') = 'aal2'
      or not exists (
        select 1 from auth.mfa_factors f
        where f.user_id = (select auth.uid()) and f.status = 'verified'
      );
$$;

-- ---------------------------------------------------------------------------
-- Profiles
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default ''
    check (char_length(display_name) <= 80),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

create policy "profiles: read own" on public.profiles
  for select to authenticated
  using ((select auth.uid()) = id);

create policy "profiles: update own" on public.profiles
  for update to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

create policy "profiles: require 2fa when enrolled" on public.profiles
  as restrictive for all to authenticated
  using ((select private.mfa_satisfied()))
  with check ((select private.mfa_satisfied()));

revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (display_name) on public.profiles to authenticated;

create trigger profiles_updated_at
  before update on public.profiles
  for each row execute function private.set_updated_at();

create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    left(btrim(coalesce(new.raw_user_meta_data ->> 'display_name', '')), 80)
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

-- ---------------------------------------------------------------------------
-- Projects and memberships
-- ---------------------------------------------------------------------------

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid()
    references auth.users (id) on delete cascade,
  name text not null
    check (char_length(btrim(name)) between 1 and 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index projects_owner_idx on public.projects (owner_id);

create table public.project_members (
  project_id uuid not null references public.projects (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'editor', 'commenter', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (project_id, user_id)
);

create index project_members_user_idx on public.project_members (user_id);

create or replace function private.project_role(p_project uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select m.role from public.project_members m
  where m.project_id = p_project and m.user_id = (select auth.uid());
$$;

alter table public.projects enable row level security;
alter table public.project_members enable row level security;

-- owner_id check lets INSERT ... RETURNING see the row before the
-- membership trigger has run.
create policy "projects: members read" on public.projects
  for select to authenticated
  using (owner_id = (select auth.uid()) or (select private.project_role(id)) is not null);

create policy "projects: create own" on public.projects
  for insert to authenticated
  with check (owner_id = (select auth.uid()));

create policy "projects: owner updates" on public.projects
  for update to authenticated
  using ((select private.project_role(id)) = 'owner')
  with check ((select private.project_role(id)) = 'owner');

create policy "projects: require 2fa when enrolled" on public.projects
  as restrictive for all to authenticated
  using ((select private.mfa_satisfied()))
  with check ((select private.mfa_satisfied()));

create policy "members: read own projects" on public.project_members
  for select to authenticated
  using ((select private.project_role(project_id)) is not null);

create policy "members: require 2fa when enrolled" on public.project_members
  as restrictive for all to authenticated
  using ((select private.mfa_satisfied()))
  with check ((select private.mfa_satisfied()));

revoke all on public.projects, public.project_members from anon, authenticated;
grant select on public.projects to authenticated;
grant insert (name) on public.projects to authenticated;
grant update (name, deleted_at) on public.projects to authenticated;
grant select on public.project_members to authenticated;

create trigger projects_updated_at
  before update on public.projects
  for each row execute function private.set_updated_at();

-- The creator becomes the owner member, inside the same transaction.
create or replace function private.add_owner_membership()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.project_members (project_id, user_id, role)
  values (new.id, new.owner_id, 'owner');
  return new;
end;
$$;

create trigger projects_add_owner
  after insert on public.projects
  for each row execute function private.add_owner_membership();

-- New rows always start live, and the server clock decides deleted_at.
create or replace function private.guard_project_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.deleted_at := null;
    new.created_at := now();
  elsif new.deleted_at is distinct from old.deleted_at and new.deleted_at is not null then
    new.deleted_at := now();
  end if;
  new.name := btrim(new.name);
  return new;
end;
$$;

create trigger projects_guard
  before insert or update on public.projects
  for each row execute function private.guard_project_write();

-- ---------------------------------------------------------------------------
-- Activity log (append-only; users read their own)
-- ---------------------------------------------------------------------------

create table public.activity_log (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  action text not null check (action ~ '^[a-z_]{2,40}$'),
  detail jsonb not null default '{}'::jsonb,
  ip text check (char_length(ip) <= 64),
  user_agent text check (char_length(user_agent) <= 300),
  created_at timestamptz not null default now()
);

create index activity_log_user_idx on public.activity_log (user_id, created_at desc);

alter table public.activity_log enable row level security;

create policy "activity: read own" on public.activity_log
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy "activity: require 2fa when enrolled" on public.activity_log
  as restrictive for select to authenticated
  using ((select private.mfa_satisfied()));

revoke all on public.activity_log from anon, authenticated;
grant select on public.activity_log to authenticated;

-- Callers can only write rows about themselves, from a fixed list of actions.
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
    'mfa_verified', 'profile_updated', 'data_exported'
  ) then
    raise exception 'unknown action' using errcode = '22023';
  end if;
  insert into public.activity_log (user_id, action, detail, ip, user_agent)
  values (
    v_uid,
    p_action,
    coalesce(p_detail, '{}'::jsonb),
    left(p_ip, 64),
    left(p_user_agent, 300)
  );
end;
$$;

revoke all on function public.log_activity(text, jsonb, text, text) from public, anon;
grant execute on function public.log_activity(text, jsonb, text, text) to authenticated;

-- Project changes are logged by the database itself.
create or replace function private.log_project_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action text;
begin
  if tg_op = 'INSERT' then
    v_action := 'project_created';
  elsif new.deleted_at is not null and old.deleted_at is null then
    v_action := 'project_binned';
  elsif new.deleted_at is null and old.deleted_at is not null then
    v_action := 'project_restored';
  elsif new.name is distinct from old.name then
    v_action := 'project_renamed';
  else
    return new;
  end if;
  insert into public.activity_log (user_id, action, detail)
  values (
    coalesce((select auth.uid()), new.owner_id),
    v_action,
    jsonb_build_object('project_id', new.id, 'name', new.name)
  );
  return new;
end;
$$;

create trigger projects_log_change
  after insert or update on public.projects
  for each row execute function private.log_project_change();

-- ---------------------------------------------------------------------------
-- Rate limits (fixed window). Callable only with the app's shared secret,
-- whose SHA-256 hash is stored here; the secret itself lives in the app env.
-- ---------------------------------------------------------------------------

create table private.app_secrets (
  name text primary key,
  sha256 text not null
);

create table private.rate_limits (
  key text primary key,
  window_start timestamptz not null,
  hits integer not null
);

create or replace function public.rate_limit_hit(
  p_secret text,
  p_key text,
  p_max integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_expected text;
  v_hits integer;
begin
  select s.sha256 into v_expected from private.app_secrets s where s.name = 'rate_limit';
  if v_expected is null
     or encode(extensions.digest(coalesce(p_secret, ''), 'sha256'), 'hex') <> v_expected then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_key is null or char_length(p_key) > 200 or p_max < 1 or p_window_seconds < 1 then
    raise exception 'bad arguments' using errcode = '22023';
  end if;

  insert into private.rate_limits as r (key, window_start, hits)
  values (p_key, now(), 1)
  on conflict (key) do update
    set hits = case
          when r.window_start < now() - make_interval(secs => p_window_seconds) then 1
          else r.hits + 1
        end,
        window_start = case
          when r.window_start < now() - make_interval(secs => p_window_seconds) then now()
          else r.window_start
        end
  returning hits into v_hits;

  -- Occasional cleanup of stale windows.
  if random() < 0.02 then
    delete from private.rate_limits where window_start < now() - interval '1 day';
  end if;

  return v_hits <= p_max;
end;
$$;

revoke all on function public.rate_limit_hit(text, text, integer, integer) from public;
grant execute on function public.rate_limit_hit(text, text, integer, integer) to anon, authenticated;

-- Lock down helper functions.
revoke all on all functions in schema private from public, anon, authenticated;
grant usage on schema private to authenticated;
grant execute on function private.mfa_satisfied() to authenticated;
grant execute on function private.project_role(uuid) to authenticated;
