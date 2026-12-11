-- LATO Phase 5: spell checking.
--   * projects.spell_language: the language a project is checked in (the
--     owner picks it, like the engine).
--   * user_words: each person's own dictionary of accepted words. It
--     follows them across projects and is part of their data export and
--     the Vault backups.

alter table public.projects
  add column spell_language text not null default 'en-US'
    check (spell_language in ('en-US', 'en-GB', 'es', 'nl', 'off'));

grant update (spell_language) on public.projects to authenticated;

create table public.user_words (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  word text not null
    check (char_length(word) between 1 and 64 and word ~ '^[[:alpha:]][[:alpha:]''’-]*$'),
  created_at timestamptz not null default now(),
  primary key (user_id, word)
);

alter table public.user_words enable row level security;

create policy "words: own read" on public.user_words
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy "words: own add" on public.user_words
  for insert to authenticated
  with check (user_id = (select auth.uid()));

create policy "words: own remove" on public.user_words
  for delete to authenticated
  using (user_id = (select auth.uid()));

create policy "words: require 2fa when enrolled" on public.user_words
  as restrictive for all to authenticated
  using ((select private.mfa_satisfied()))
  with check ((select private.mfa_satisfied()));

revoke all on public.user_words from anon, authenticated;
grant select, delete on public.user_words to authenticated;
grant insert (word) on public.user_words to authenticated;

-- At most 5,000 words per person.
create or replace function private.user_words_cap()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- One insert at a time per person, so the count is exact.
  perform pg_advisory_xact_lock(hashtextextended('user_words:' || new.user_id::text, 0));
  if (select count(*) from public.user_words where user_id = new.user_id) >= 5000 then
    raise exception 'Your dictionary is full (5,000 words). Remove some words first.'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke all on function private.user_words_cap() from public, anon, authenticated;

create trigger user_words_cap
  before insert on public.user_words
  for each row execute function private.user_words_cap();
