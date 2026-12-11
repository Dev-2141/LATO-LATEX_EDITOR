-- LATO Phase 3: Time Rewind (file history, labelled versions, restore).
--
-- Every change to a file is recorded as a full copy of that file in
-- file_revisions. Edits by the same person within 5 minutes are folded into
-- one revision, so history has one entry per 5 minutes of activity. Rows are
-- written only by triggers and the restore functions below; nobody can edit
-- or delete history through the API. History is kept for the life of the
-- project, even after a file is purged from the bin.

------------------------------------------------------------------------------
-- Revisions
------------------------------------------------------------------------------
create table public.file_revisions (
  id bigint generated always as identity primary key,
  project_id uuid not null references public.projects (id) on delete cascade,
  file_id uuid not null,
  path text not null,
  kind text not null check (kind in ('text', 'binary')),
  content text check (content is null or octet_length(content) <= 2 * 1024 * 1024),
  blob_sha text,
  size_bytes integer not null default 0,
  action text not null check (action in ('create', 'edit', 'rename', 'delete', 'restore', 'revert')),
  author uuid references auth.users (id) on delete set null,
  author_name text not null default '',
  started_at timestamptz not null default now(),
  saved_at timestamptz not null default now(),
  sealed boolean not null default false,
  check ((kind = 'text' and content is not null and blob_sha is null)
      or (kind = 'binary' and content is null and blob_sha is not null))
);

create index file_revisions_file_idx on public.file_revisions (project_id, file_id, id desc);
create index file_revisions_project_idx on public.file_revisions (project_id, id desc);
create index file_revisions_blob_idx on public.file_revisions (project_id, blob_sha) where blob_sha is not null;

alter table public.file_revisions enable row level security;

create policy "revisions: members read" on public.file_revisions
  for select to authenticated
  using ((select private.project_role(project_id)) is not null);

create policy "revisions: require 2fa when enrolled" on public.file_revisions
  as restrictive for all to authenticated
  using ((select private.mfa_satisfied()))
  with check ((select private.mfa_satisfied()));

revoke all on public.file_revisions from anon, authenticated;
grant select on public.file_revisions to authenticated;

-- Records each file change. Runs as the table owner so users never need
-- write access to history.
create or replace function private.record_revision()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action text;
  v_last public.file_revisions;
  v_uid uuid := (select auth.uid());
  v_name text;
begin
  if tg_op = 'INSERT' then
    v_action := 'create';
  elsif new.deleted_at is not null and old.deleted_at is null then
    v_action := 'delete';
  elsif new.deleted_at is null and old.deleted_at is not null then
    v_action := 'restore';
  elsif new.path is distinct from old.path then
    v_action := 'rename';
  elsif new.content is distinct from old.content or new.blob_sha is distinct from old.blob_sha then
    v_action := 'edit';
  else
    return null;
  end if;

  -- Restores done through restore_revision / restore_label are marked as such.
  if v_action in ('edit', 'rename', 'restore', 'create')
     and coalesce(current_setting('lato.revert', true), '') = 'on' then
    v_action := 'revert';
  end if;

  if v_action = 'edit' then
    select * into v_last from public.file_revisions
     where project_id = new.project_id and file_id = new.id
     order by id desc limit 1;
    if v_last.id is not null and v_last.action = 'edit' and not v_last.sealed
       and v_last.author is not distinct from v_uid
       and v_last.started_at > now() - interval '5 minutes' then
      update public.file_revisions
         set content = case when new.kind = 'text' then new.content end,
             blob_sha = case when new.kind = 'binary' then new.blob_sha end,
             size_bytes = new.size_bytes,
             saved_at = now()
       where id = v_last.id;
      return null;
    end if;
  end if;

  select coalesce(nullif(p.display_name, ''), '') into v_name from public.profiles p where p.id = v_uid;

  insert into public.file_revisions
    (project_id, file_id, path, kind, content, blob_sha, size_bytes, action, author, author_name)
  values
    (new.project_id, new.id, new.path, new.kind,
     case when new.kind = 'text' then new.content end,
     case when new.kind = 'binary' then new.blob_sha end,
     new.size_bytes, v_action, v_uid, coalesce(v_name, ''));
  return null;
end;
$$;

create trigger project_files_history
  after insert or update on public.project_files
  for each row execute function private.record_revision();

-- Existing files get a first revision so history starts from today.
insert into public.file_revisions
  (project_id, file_id, path, kind, content, blob_sha, size_bytes, action, author, author_name, started_at, saved_at, sealed)
select f.project_id, f.id, f.path, f.kind,
       case when f.kind = 'text' then f.content end,
       case when f.kind = 'binary' then f.blob_sha end,
       f.size_bytes, 'create', f.updated_by, '', f.updated_at, f.updated_at, true
from public.project_files f
where f.deleted_at is null;

------------------------------------------------------------------------------
-- Labelled versions
------------------------------------------------------------------------------
create table public.project_labels (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  main_file text not null default 'main.tex',
  engine text not null default 'pdflatex',
  last_revision bigint not null default 0,
  file_count integer not null default 0,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  author_name text not null default '',
  created_at timestamptz not null default now()
);

create index project_labels_project_idx on public.project_labels (project_id, created_at desc);

alter table public.project_labels enable row level security;

create policy "labels: members read" on public.project_labels
  for select to authenticated
  using ((select private.project_role(project_id)) is not null);

create policy "labels: editors add" on public.project_labels
  for insert to authenticated
  with check ((select private.project_role(project_id)) in ('owner', 'editor'));

create policy "labels: editors rename" on public.project_labels
  for update to authenticated
  using ((select private.project_role(project_id)) in ('owner', 'editor'))
  with check ((select private.project_role(project_id)) in ('owner', 'editor'));

create policy "labels: owner removes" on public.project_labels
  for delete to authenticated
  using ((select private.project_role(project_id)) = 'owner');

create policy "labels: require 2fa when enrolled" on public.project_labels
  as restrictive for all to authenticated
  using ((select private.mfa_satisfied()))
  with check ((select private.mfa_satisfied()));

revoke all on public.project_labels from anon, authenticated;
grant select, delete on public.project_labels to authenticated;
grant insert (project_id, name) on public.project_labels to authenticated;
grant update (name) on public.project_labels to authenticated;

-- A label pins the project as it is now: it records the newest revision and
-- seals every open revision, so later edits start new ones.
create or replace function private.pin_label()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    new.project_id := old.project_id;
    new.main_file := old.main_file;
    new.engine := old.engine;
    new.last_revision := old.last_revision;
    new.file_count := old.file_count;
    new.created_by := old.created_by;
    new.author_name := old.author_name;
    new.created_at := old.created_at;
    new.name := btrim(new.name);
    return new;
  end if;
  if (select count(*) from public.project_labels where project_id = new.project_id) >= 500 then
    raise exception 'a project can hold at most 500 labels' using errcode = '54000';
  end if;
  new.name := btrim(new.name);
  new.created_by := (select auth.uid());
  new.created_at := now();
  select p.main_file, p.engine into new.main_file, new.engine from public.projects p where p.id = new.project_id;
  select coalesce(max(r.id), 0) into new.last_revision from public.file_revisions r where r.project_id = new.project_id;
  select count(*) into new.file_count from public.project_files f where f.project_id = new.project_id and f.deleted_at is null;
  select coalesce(p.display_name, '') into new.author_name from public.profiles p where p.id = new.created_by;
  new.author_name := coalesce(new.author_name, '');
  update public.file_revisions set sealed = true where project_id = new.project_id and not sealed;
  return new;
end;
$$;

create trigger project_labels_pin
  before insert or update on public.project_labels
  for each row execute function private.pin_label();

-- The files of a project as they were at a label (or at any revision id).
create or replace function public.files_at(p_project uuid, p_revision bigint)
returns table (file_id uuid, path text, kind text, content text, blob_sha text, size_bytes integer, revision_id bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select r.file_id, r.path, r.kind, r.content, r.blob_sha, r.size_bytes, r.id
  from (
    select distinct on (file_id) *
    from public.file_revisions
    where project_id = p_project and id <= p_revision
    order by file_id, id desc
  ) r
  where r.action <> 'delete'
  order by r.path;
$$;

revoke all on function public.files_at(uuid, bigint) from public, anon;
grant execute on function public.files_at(uuid, bigint) to authenticated;

------------------------------------------------------------------------------
-- Restore
------------------------------------------------------------------------------
-- Brings one file back to an earlier revision. The current text stays in
-- history, so a restore can itself be undone.
create or replace function public.restore_revision(p_revision bigint)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  r public.file_revisions;
  f public.project_files;
  v_id uuid;
begin
  select * into r from public.file_revisions where id = p_revision;
  if r.id is null or r.action = 'delete' then
    raise exception 'that version can''t be restored' using errcode = '22023';
  end if;
  perform set_config('lato.revert', 'on', true);
  select * into f from public.project_files where id = r.file_id;
  if f.id is not null then
    update public.project_files
       set content = coalesce(r.content, ''),
           blob_sha = r.blob_sha,
           deleted_at = null,
           path = case
             when f.deleted_at is null then f.path
             when exists (select 1 from public.project_files o
                          where o.project_id = r.project_id and o.path = r.path and o.deleted_at is null) then f.path
             else r.path end
     where id = f.id
    returning id into v_id;
  else
    insert into public.project_files (project_id, path, content, kind, blob_sha)
    values (r.project_id, r.path, coalesce(r.content, ''), r.kind, r.blob_sha)
    returning id into v_id;
  end if;
  perform set_config('lato.revert', 'off', true);
  if v_id is null then
    raise exception 'you can''t change this project' using errcode = '42501';
  end if;
  return v_id;
end;
$$;

-- Brings the whole project back to a label: files that were added later go
-- to the bin, files that were deleted come back, and every file gets its
-- labelled text. Runs as the owner after checking the caller's role, because
-- it also resets the main file.
create or replace function public.restore_label(p_label uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.project_labels;
  tf record;
  v_role text;
  v_count integer := 0;
  v_id uuid;
begin
  select * into l from public.project_labels where id = p_label;
  if l.id is null then
    raise exception 'label not found' using errcode = '42501';
  end if;
  v_role := private.project_role(l.project_id);
  if v_role is null or v_role not in ('owner', 'editor') or not private.mfa_satisfied() then
    raise exception 'you can''t change this project' using errcode = '42501';
  end if;
  if exists (select 1 from public.projects where id = l.project_id and deleted_at is not null) then
    raise exception 'restore the project from the bin first' using errcode = '22023';
  end if;

  perform set_config('lato.revert', 'on', true);

  drop table if exists pg_temp.lato_target;
  create temp table lato_target on commit drop as
    select * from public.files_at(l.project_id, l.last_revision);

  -- 1. Live files that weren't in the label go to the bin (except the
  --    current main file, which moves last).
  update public.project_files f
     set deleted_at = now()
   where f.project_id = l.project_id and f.deleted_at is null
     and f.id not in (select file_id from pg_temp.lato_target)
     and f.path <> (select main_file from public.projects where id = l.project_id);

  -- 2. Park labelled files that sit at another path, so swaps can't collide.
  update public.project_files f
     set path = 'lato-restore/' || f.id::text || coalesce(substring(f.path from '\.[A-Za-z0-9]+$'), '')
    from pg_temp.lato_target t
   where f.id = t.file_id and f.path <> t.path and f.deleted_at is null;

  --    The current main file may sit where a labelled file belongs.
  update public.project_files f
     set path = 'lato-restore/' || f.id::text || '.tex'
   where f.project_id = l.project_id and f.deleted_at is null
     and f.id not in (select file_id from pg_temp.lato_target)
     and f.path in (select path from pg_temp.lato_target);

  -- 3. Put every labelled file back.
  for tf in select * from pg_temp.lato_target loop
    if exists (select 1 from public.project_files where id = tf.file_id) then
      update public.project_files
         set path = tf.path, content = coalesce(tf.content, ''), blob_sha = tf.blob_sha, deleted_at = null
       where id = tf.file_id
         and (path is distinct from tf.path or content is distinct from coalesce(tf.content, '')
              or blob_sha is distinct from tf.blob_sha or deleted_at is not null);
    else
      -- Purged from the bin: bring it back as a new file. Move aside any
      -- live file that took its path since.
      update public.project_files
         set deleted_at = now()
       where project_id = l.project_id and path = tf.path and deleted_at is null
         and id not in (select file_id from pg_temp.lato_target);
      insert into public.project_files (project_id, path, content, kind, blob_sha)
      values (l.project_id, tf.path, coalesce(tf.content, ''), tf.kind, tf.blob_sha)
      returning id into v_id;
    end if;
    v_count := v_count + 1;
  end loop;

  -- 4. Main file and engine as labelled, then bin the old main if it is extra.
  update public.projects set main_file = l.main_file, engine = l.engine where id = l.project_id;
  update public.project_files f
     set deleted_at = now()
   where f.project_id = l.project_id and f.deleted_at is null
     and f.id not in (select file_id from pg_temp.lato_target)
     and not exists (select 1 from pg_temp.lato_target t where t.path = f.path);

  perform set_config('lato.revert', 'off', true);
  return v_count;
end;
$$;

revoke all on function public.restore_revision(bigint), public.restore_label(uuid) from public, anon;
grant execute on function public.restore_revision(bigint), public.restore_label(uuid) to authenticated;

------------------------------------------------------------------------------
-- Purge: keep blobs that history still needs
------------------------------------------------------------------------------
create or replace function private.purge_binned_files()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from public.project_files
  where deleted_at is not null and deleted_at < now() - interval '30 days';
  get diagnostics v_count = row_count;
  delete from public.project_blobs b
  where not exists (
          select 1 from public.project_files f where f.project_id = b.project_id and f.blob_sha = b.sha256)
    and not exists (
          select 1 from public.file_revisions r where r.project_id = b.project_id and r.blob_sha = b.sha256)
    and b.created_at < now() - interval '1 day';
  return v_count;
end;
$$;

-- copy_project should start the copy's history fresh, which it does: the
-- insert trigger records a 'create' revision for every copied file.

revoke all on function private.record_revision(), private.pin_label(), private.purge_binned_files()
  from public, anon, authenticated;
