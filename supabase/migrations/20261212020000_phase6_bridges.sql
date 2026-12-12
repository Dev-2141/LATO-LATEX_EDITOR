-- LATO Phase 6: Bridges (Git).
--   * git_links: a project's link to a Git repository (HTTPS URL + branch)
--     and the commit it was last in step with. Members can see it; the
--     owner sets or removes it; editors can push and pull, which moves
--     last_commit.
--   * git_tokens: each person's access tokens for Git hosts, stored only
--     encrypted (AES-256-GCM, key held by the web server, never in the
--     database). Nobody else can read them, not even project owners.

create table public.git_links (
  project_id uuid primary key references public.projects (id) on delete cascade,
  remote_url text not null
    check (char_length(remote_url) between 12 and 300 and remote_url ~ '^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?/[A-Za-z0-9._~/-]+$'),
  branch text not null default 'main'
    check (branch ~ '^[A-Za-z0-9._/-]{1,100}$' and branch !~ '\.\.' and branch !~ '^[/.-]' and branch !~ '(/|\.lock)$'),
  last_commit text check (last_commit ~ '^[0-9a-f]{40}$'),
  last_synced_at timestamptz,
  last_synced_by uuid references auth.users (id) on delete set null,
  created_by uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.git_links enable row level security;

create policy "git links: members read" on public.git_links
  for select to authenticated
  using ((select private.project_role(project_id)) is not null);

create policy "git links: owner adds" on public.git_links
  for insert to authenticated
  with check ((select private.project_role(project_id)) = 'owner' and created_by = (select auth.uid()));

create policy "git links: editors sync" on public.git_links
  for update to authenticated
  using (private.role_rank((select private.project_role(project_id))) >= 3)
  with check (private.role_rank((select private.project_role(project_id))) >= 3);

create policy "git links: owner removes" on public.git_links
  for delete to authenticated
  using ((select private.project_role(project_id)) = 'owner');

create policy "git links: require 2fa when enrolled" on public.git_links
  as restrictive for all to authenticated
  using ((select private.mfa_satisfied()))
  with check ((select private.mfa_satisfied()));

revoke all on public.git_links from anon, authenticated;
grant select, delete on public.git_links to authenticated;
grant insert (project_id, remote_url, branch) on public.git_links to authenticated;
grant update (remote_url, branch, last_commit) on public.git_links to authenticated;

-- Only the owner may point the link somewhere else; a sync records who did it.
create or replace function private.git_links_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if (new.remote_url is distinct from old.remote_url or new.branch is distinct from old.branch) then
      if private.project_role(old.project_id) is distinct from 'owner' then
        raise exception 'Only the project owner can change the Git link.' using errcode = '42501';
      end if;
      -- A new place: forget the old sync point.
      new.last_commit := null;
    end if;
    new.project_id := old.project_id;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  if tg_op = 'INSERT' then
    new.last_commit := null;
  end if;
  if tg_op = 'INSERT' or new.last_commit is distinct from old.last_commit then
    new.last_synced_at := case when new.last_commit is null then null else now() end;
    new.last_synced_by := case when new.last_commit is null then null else auth.uid() end;
  end if;
  return new;
end;
$$;

revoke all on function private.git_links_guard() from public, anon, authenticated;

create trigger git_links_guard
  before insert or update on public.git_links
  for each row execute function private.git_links_guard();

create table public.git_tokens (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  host text not null check (host ~ '^[a-z0-9.-]{1,253}(:[0-9]{1,5})?$'),
  token_enc text not null check (char_length(token_enc) between 20 and 4000 and token_enc ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  hint text not null check (char_length(hint) <= 8),
  created_at timestamptz not null default now(),
  primary key (user_id, host)
);

alter table public.git_tokens enable row level security;

create policy "git tokens: own read" on public.git_tokens
  for select to authenticated using (user_id = (select auth.uid()));
create policy "git tokens: own add" on public.git_tokens
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "git tokens: own change" on public.git_tokens
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "git tokens: own remove" on public.git_tokens
  for delete to authenticated using (user_id = (select auth.uid()));
create policy "git tokens: require 2fa when enrolled" on public.git_tokens
  as restrictive for all to authenticated
  using ((select private.mfa_satisfied()))
  with check ((select private.mfa_satisfied()));

revoke all on public.git_tokens from anon, authenticated;
grant select, delete on public.git_tokens to authenticated;
grant insert (host, token_enc, hint) on public.git_tokens to authenticated;
grant update (token_enc, hint) on public.git_tokens to authenticated;

-- At most 20 tokens per person.
create or replace function private.git_tokens_cap()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('git_tokens:' || new.user_id::text, 0));
  if (select count(*) from public.git_tokens where user_id = new.user_id) >= 20 then
    raise exception 'You can keep up to 20 Git tokens.' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke all on function private.git_tokens_cap() from public, anon, authenticated;

create trigger git_tokens_cap
  before insert on public.git_tokens
  for each row execute function private.git_tokens_cap();
