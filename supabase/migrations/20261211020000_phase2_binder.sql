-- LATO Phase 2: multi-file projects (Binder), uploads, file bin, templates.
--
-- Binary files (images, PDFs, fonts) live in Postgres as content-addressed
-- blobs, one copy per project per SHA-256. Keeping them in the database means
-- Row Level Security, backups (pg_dump), the 30-day bin and purges all work
-- the same way for every kind of file, with no second storage service.

------------------------------------------------------------------------------
-- Blobs
------------------------------------------------------------------------------
create table public.project_blobs (
  project_id uuid not null references public.projects (id) on delete cascade,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  bytes bytea not null check (octet_length(bytes) between 1 and 25 * 1024 * 1024),
  size_bytes integer generated always as (octet_length(bytes)) stored,
  created_at timestamptz not null default now(),
  primary key (project_id, sha256)
);

alter table public.project_blobs enable row level security;

create policy "blobs: members read" on public.project_blobs
  for select to authenticated
  using ((select private.project_role(project_id)) is not null);

create policy "blobs: editors add" on public.project_blobs
  for insert to authenticated
  with check ((select private.project_role(project_id)) in ('owner', 'editor'));

create policy "blobs: require 2fa when enrolled" on public.project_blobs
  as restrictive for all to authenticated
  using ((select private.mfa_satisfied()))
  with check ((select private.mfa_satisfied()));

revoke all on public.project_blobs from anon, authenticated;
grant select on public.project_blobs to authenticated;
grant insert (project_id, sha256, bytes) on public.project_blobs to authenticated;

-- The database computes the hash itself, and enforces the project quota.
create or replace function private.check_blob()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_used bigint;
begin
  new.sha256 := encode(extensions.digest(new.bytes, 'sha256'), 'hex');
  new.created_at := now();
  select coalesce(sum(size_bytes), 0) into v_used
    from public.project_blobs where project_id = new.project_id;
  if v_used + octet_length(new.bytes) > 500 * 1024 * 1024 then
    raise exception 'project storage limit reached (500 MB)' using errcode = '54000';
  end if;
  return new;
end;
$$;

create trigger project_blobs_check
  before insert on public.project_blobs
  for each row execute function private.check_blob();

-- Stores bytes (sent as base64) and returns their SHA-256. Idempotent.
create or replace function public.put_blob(p_project uuid, p_b64 text)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_bytes bytea := decode(p_b64, 'base64');
  v_sha text := encode(extensions.digest(v_bytes, 'sha256'), 'hex');
begin
  insert into public.project_blobs (project_id, sha256, bytes)
  values (p_project, v_sha, v_bytes)
  on conflict (project_id, sha256) do nothing;
  return v_sha;
end;
$$;

-- Reads blobs as base64 (what Forge and the browser need).
create or replace function public.get_blobs(p_project uuid, p_shas text[])
returns table (sha256 text, b64 text)
language sql
stable
security invoker
set search_path = ''
as $$
  select b.sha256, encode(b.bytes, 'base64')
  from public.project_blobs b
  where b.project_id = p_project and b.sha256 = any (p_shas);
$$;

revoke all on function public.put_blob(uuid, text), public.get_blobs(uuid, text[]) from public, anon;
grant execute on function public.put_blob(uuid, text), public.get_blobs(uuid, text[]) to authenticated;

------------------------------------------------------------------------------
-- Files: kinds, bin, sizes
------------------------------------------------------------------------------
alter table public.project_files
  add column kind text not null default 'text' check (kind in ('text', 'binary')),
  add column blob_sha text,
  add column mime text check (mime ~ '^[a-z]+/[a-z0-9.+-]{1,80}$'),
  add column size_bytes integer not null default 0,
  add column deleted_at timestamptz,
  add constraint project_files_kind_shape check (
    (kind = 'text' and blob_sha is null) or (kind = 'binary' and blob_sha is not null and content = '')
  ),
  add constraint project_files_blob_fk foreign key (project_id, blob_sha)
    references public.project_blobs (project_id, sha256);

-- A deleted file keeps its path while in the bin; only live paths are unique.
alter table public.project_files drop constraint project_files_project_id_path_key;
create unique index project_files_live_path on public.project_files (project_id, path) where deleted_at is null;
create index project_files_project_idx on public.project_files (project_id);

update public.project_files set size_bytes = octet_length(content);

revoke insert, update on public.project_files from authenticated;
grant insert (project_id, path, content, kind, blob_sha, mime) on public.project_files to authenticated;
grant update (content, path, blob_sha, mime, deleted_at) on public.project_files to authenticated;

-- Version, sizes, kind and bin times are always set by the database.
create or replace function private.touch_file()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_count integer;
begin
  if tg_op = 'UPDATE' then
    new.version := old.version + 1;
    new.created_at := old.created_at;
    new.kind := old.kind;
    new.project_id := old.project_id;
    if new.deleted_at is distinct from old.deleted_at and new.deleted_at is not null then
      new.deleted_at := now();
    end if;
  else
    select count(*) into v_count from public.project_files where project_id = new.project_id and deleted_at is null;
    if v_count >= 2000 then
      raise exception 'a project can hold at most 2000 files' using errcode = '54000';
    end if;
    new.version := 1;
    new.created_at := now();
    new.deleted_at := null;
  end if;
  if new.kind = 'binary' then
    new.content := '';
    select b.size_bytes into new.size_bytes
      from public.project_blobs b where b.project_id = new.project_id and b.sha256 = new.blob_sha;
    new.size_bytes := coalesce(new.size_bytes, 0);
  else
    new.blob_sha := null;
    new.size_bytes := octet_length(new.content);
  end if;
  new.updated_at := now();
  new.updated_by := (select auth.uid());
  return new;
end;
$$;

-- The main file can't be binned, and must stay a .tex file.
create or replace function private.guard_file()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_main text;
begin
  select main_file into v_main from public.projects where id = old.project_id;
  if old.path = v_main and old.deleted_at is null then
    if new.deleted_at is not null then
      raise exception 'the main file can''t be deleted; choose another main file first' using errcode = '22023';
    end if;
    if new.path !~ '\.tex$' then
      raise exception 'the main file must end in .tex' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;

create trigger project_files_guard
  before update on public.project_files
  for each row execute function private.guard_file();

-- Renaming or moving the main file updates the project to match.
create or replace function private.follow_main_file()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.path is distinct from old.path then
    update public.projects set main_file = new.path
    where id = new.project_id and main_file = old.path;
  end if;
  return new;
end;
$$;

create trigger project_files_follow_main
  after update of path on public.project_files
  for each row execute function private.follow_main_file();

-- Moves or renames a whole folder in one step.
create or replace function public.rename_folder(p_project uuid, p_from text, p_to text)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_from is null or p_to is null or p_from = '' or p_to = '' or p_from = p_to
     or left(p_to, length(p_from) + 1) = p_from || '/' then
    raise exception 'bad folder name' using errcode = '22023';
  end if;
  update public.project_files
     set path = p_to || substr(path, length(p_from) + 1)
   where project_id = p_project and deleted_at is null
     and left(path, length(p_from) + 1) = p_from || '/';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Moves every file in a folder to the bin.
create or replace function public.bin_folder(p_project uuid, p_folder text)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.project_files
     set deleted_at = now()
   where project_id = p_project and deleted_at is null
     and left(path, length(p_folder) + 1) = p_folder || '/';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.rename_folder(uuid, text, text), public.bin_folder(uuid, text) from public, anon;
grant execute on function public.rename_folder(uuid, text, text), public.bin_folder(uuid, text) to authenticated;

------------------------------------------------------------------------------
-- Projects: main file picker, templates
------------------------------------------------------------------------------
alter table public.projects add column is_template boolean not null default false;
grant update (main_file, is_template) on public.projects to authenticated;

-- The main file must be a live .tex file in the project.
create or replace function private.check_main_file()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.main_file is distinct from old.main_file and not exists (
    select 1 from public.project_files
    where project_id = new.id and path = new.main_file and deleted_at is null and kind = 'text'
  ) then
    raise exception 'main file % is not in the project', new.main_file using errcode = '22023';
  end if;
  return new;
end;
$$;

create trigger projects_check_main
  before update of main_file on public.projects
  for each row execute function private.check_main_file();

-- Projects made from a template skip the starter file.
create or replace function private.add_starter_file()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('lato.skip_starter', true), '') = 'on' then
    return new;
  end if;
  insert into public.project_files (project_id, path, content)
  values (
    new.id,
    'main.tex',
    format(E'\\documentclass[11pt]{article}\n\\usepackage[T1]{fontenc}\n\\usepackage{amsmath}\n\\usepackage[margin=1in]{geometry}\n\n\\title{%s}\n\\author{}\n\\date{\\today}\n\n\\begin{document}\n\\maketitle\n\n\\section{Introduction}\nStart writing here. Press \\textbf{Forge} (or Ctrl+Enter) to build the PDF.\n\n\\begin{equation}\n  e^{i\\pi} + 1 = 0\n\\end{equation}\n\n\\end{document}\n',
      private.latex_escape(new.name))
  );
  return new;
end;
$$;

-- New project from a built-in template: text files only.
create or replace function public.create_project_from_files(
  p_name text, p_engine text, p_main text, p_files jsonb
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if jsonb_typeof(p_files) <> 'array' or jsonb_array_length(p_files) not between 1 and 200 then
    raise exception 'bad template' using errcode = '22023';
  end if;
  perform set_config('lato.skip_starter', 'on', true);
  insert into public.projects (name) values (p_name) returning id into v_id;
  perform set_config('lato.skip_starter', 'off', true);
  insert into public.project_files (project_id, path, content)
  select v_id, f ->> 'path', coalesce(f ->> 'content', '')
  from jsonb_array_elements(p_files) f;
  if not exists (select 1 from public.project_files where project_id = v_id and path = p_main) then
    raise exception 'main file % is not in the template', p_main using errcode = '22023';
  end if;
  update public.projects set main_file = p_main, engine = p_engine where id = v_id;
  return v_id;
end;
$$;

-- New project as a copy of one you can read (your own templates).
create or replace function public.copy_project(p_source uuid, p_name text)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
  v_src public.projects;
begin
  select * into v_src from public.projects where id = p_source and deleted_at is null;
  if v_src.id is null then
    raise exception 'project not found' using errcode = '42501';
  end if;
  perform set_config('lato.skip_starter', 'on', true);
  insert into public.projects (name) values (p_name) returning id into v_id;
  perform set_config('lato.skip_starter', 'off', true);
  insert into public.project_blobs (project_id, sha256, bytes)
  select v_id, b.sha256, b.bytes
  from public.project_blobs b
  where b.project_id = p_source
    and exists (select 1 from public.project_files f
                where f.project_id = p_source and f.blob_sha = b.sha256 and f.deleted_at is null);
  insert into public.project_files (project_id, path, content, kind, blob_sha, mime)
  select v_id, f.path, f.content, f.kind, f.blob_sha, f.mime
  from public.project_files f
  where f.project_id = p_source and f.deleted_at is null;
  update public.projects set main_file = v_src.main_file, engine = v_src.engine where id = v_id;
  return v_id;
end;
$$;

revoke all on function public.create_project_from_files(text, text, text, jsonb), public.copy_project(uuid, text)
  from public, anon;
grant execute on function public.create_project_from_files(text, text, text, jsonb), public.copy_project(uuid, text)
  to authenticated;

------------------------------------------------------------------------------
-- Purges: binned files after 30 days, then blobs nothing points to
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
    select 1 from public.project_files f where f.project_id = b.project_id and f.blob_sha = b.sha256
  ) and b.created_at < now() - interval '1 day';
  return v_count;
end;
$$;

revoke all on function private.touch_file(), private.guard_file(), private.follow_main_file(),
  private.check_main_file(), private.check_blob(), private.add_starter_file(), private.purge_binned_files()
  from public, anon, authenticated;

select cron.schedule('lato-purge-files', '30 3 * * *', $$select private.purge_binned_files()$$);
