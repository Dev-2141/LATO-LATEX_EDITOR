-- LATO Phase 1: project files (the LaTeX source) and build settings.

alter table public.projects
  add column main_file text not null default 'main.tex'
    check (main_file ~ '^[A-Za-z0-9._/ -]{1,200}\.tex$'),
  add column engine text not null default 'pdflatex'
    check (engine in ('pdflatex', 'xelatex', 'lualatex'));

grant update (engine) on public.projects to authenticated;

create table public.project_files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  path text not null
    check (path ~ '^[A-Za-z0-9._/ -]{1,200}$' and path !~ '(^|/)\.' and path !~ '//' and path !~ '/$'),
  content text not null default ''
    check (octet_length(content) <= 2 * 1024 * 1024),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null,
  unique (project_id, path)
);

alter table public.project_files enable row level security;

create policy "files: members read" on public.project_files
  for select to authenticated
  using ((select private.project_role(project_id)) is not null);

create policy "files: editors write" on public.project_files
  for update to authenticated
  using ((select private.project_role(project_id)) in ('owner', 'editor'))
  with check ((select private.project_role(project_id)) in ('owner', 'editor'));

create policy "files: editors add" on public.project_files
  for insert to authenticated
  with check ((select private.project_role(project_id)) in ('owner', 'editor'));

create policy "files: require 2fa when enrolled" on public.project_files
  as restrictive for all to authenticated
  using ((select private.mfa_satisfied()))
  with check ((select private.mfa_satisfied()));

revoke all on public.project_files from anon, authenticated;
grant select on public.project_files to authenticated;
grant insert (project_id, path, content) on public.project_files to authenticated;
grant update (content) on public.project_files to authenticated;

-- Every content change bumps the version and records who and when.
create or replace function private.touch_file()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    new.version := old.version + 1;
    new.created_at := old.created_at;
  else
    new.version := 1;
    new.created_at := now();
  end if;
  new.updated_at := now();
  new.updated_by := (select auth.uid());
  return new;
end;
$$;

create trigger project_files_touch
  before insert or update on public.project_files
  for each row execute function private.touch_file();

-- Saves only if nobody else saved since `p_base_version` (no lost edits).
-- Returns the new version, or null when the file changed underneath.
create or replace function public.save_file(p_file uuid, p_content text, p_base_version integer)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_version integer;
begin
  update public.project_files
     set content = p_content
   where id = p_file and version = p_base_version
  returning version into v_version;
  return v_version;
end;
$$;

revoke all on function public.save_file(uuid, text, integer) from public, anon;
grant execute on function public.save_file(uuid, text, integer) to authenticated;

-- Makes arbitrary text safe to place inside a LaTeX document.
create or replace function private.latex_escape(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select replace(replace(replace(
    regexp_replace(
      replace(replace(replace(p, E'\\', chr(1)), '{', E'\\{'), '}', E'\\}'),
      '([#$%&_])', E'\\\\\\1', 'g'),
    '~', E'\\textasciitilde{}'), '^', E'\\textasciicircum{}'), chr(1), E'\\textbackslash{}');
$$;

-- New projects start with a small, friendly main.tex.
create or replace function private.add_starter_file()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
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

create trigger projects_add_starter
  after insert on public.projects
  for each row execute function private.add_starter_file();

-- Existing projects get a starter file too.
insert into public.project_files (project_id, path, content)
select p.id, 'main.tex', E'\\documentclass{article}\n\\begin{document}\nHello from LATO.\n\\end{document}\n'
from public.projects p
where not exists (select 1 from public.project_files f where f.project_id = p.id);

revoke all on function private.touch_file(), private.latex_escape(text), private.add_starter_file()
  from public, anon, authenticated;
