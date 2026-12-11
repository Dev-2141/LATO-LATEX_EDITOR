-- LATO Phase 5 database test: personal dictionaries and the project's
-- spelling language. Same pattern as the other tests: throwaway users,
-- real API roles, everything undone by raising ROLLBACK_OK.
create or replace function pg_temp.act_as(p_user uuid, p_aal text default 'aal1')
returns void language sql as $f$
  select set_config('role', 'authenticated', true),
         set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated', 'aal', p_aal)::text, true);
$f$;

create or replace function pg_temp.act_anon()
returns void language sql as $f$
  select set_config('role', 'anon', true), set_config('request.jwt.claims', '{"role":"anon"}', true);
$f$;

create or replace function pg_temp.act_admin()
returns void language sql as $f$
  select set_config('role', 'postgres', true), set_config('request.jwt.claims', '', true);
$f$;

do $$
declare
  ana uuid := gen_random_uuid();
  ben uuid := gen_random_uuid();
  p uuid;
  n integer;
  t text;
  results text[] := '{}';
begin
  insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values
    (ana, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 's-ana@example.invalid', '{"display_name":"Ana"}', now(), now(), now()),
    (ben, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 's-ben@example.invalid', '{"display_name":"Ben"}', now(), now(), now());

  ------------------------------------------------------------ own dictionary
  perform pg_temp.act_as(ana);
  insert into public.user_words (word) values ('Hocuspocus'), ('naïve'), ('fibre-optic'), ('O’Neill');
  select count(*) into n from public.user_words;
  if n <> 4 then raise exception 'FAIL ana sees % words', n; end if;
  begin
    insert into public.user_words (user_id, word) values (ben, 'planted');
    raise exception 'FAIL ana wrote into ben''s dictionary';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.user_words (word) values ('two words');
    raise exception 'FAIL a word with a space was accepted';
  exception when check_violation then null; end;
  begin
    insert into public.user_words (word) values ('<script>');
    raise exception 'FAIL markup accepted as a word';
  exception when check_violation then null; end;
  begin
    insert into public.user_words (word) values (repeat('a', 65));
    raise exception 'FAIL 65-letter word accepted';
  exception when check_violation then null; end;
  results := array_append(results, 'people add words to their own dictionary only, and only real words');

  perform pg_temp.act_as(ben);
  select count(*) into n from public.user_words;
  if n <> 0 then raise exception 'FAIL ben sees ana''s words (%)', n; end if;
  delete from public.user_words where word = 'naïve';
  perform pg_temp.act_as(ana);
  select count(*) into n from public.user_words where word = 'naïve';
  if n <> 1 then raise exception 'FAIL ben removed ana''s word'; end if;
  delete from public.user_words where word = 'naïve';
  select count(*) into n from public.user_words;
  if n <> 3 then raise exception 'FAIL ana could not remove her word'; end if;
  begin
    update public.user_words set word = 'changed';
    raise exception 'FAIL words can be edited in place';
  exception when insufficient_privilege then null; end;
  results := array_append(results, 'nobody else can read or remove your words');

  perform pg_temp.act_anon();
  begin
    perform count(*) from public.user_words;
    raise exception 'FAIL anon can read dictionaries';
  exception when insufficient_privilege then null; end;
  results := array_append(results, 'signed-out visitors see nothing');

  -- The 5,000-word cap.
  perform pg_temp.act_admin();
  insert into public.user_words (user_id, word)
    select ben, 'w' || chr(97 + (g / 676) % 26) || chr(97 + (g / 26) % 26) || chr(97 + g % 26) || chr(97 + (g / 17576) % 26)
    from generate_series(0, 4999) g;
  perform pg_temp.act_as(ben);
  begin
    insert into public.user_words (word) values ('onemore');
    raise exception 'FAIL 5001st word accepted';
  exception when check_violation then null; end;
  results := array_append(results, 'a dictionary holds at most 5,000 words');

  ------------------------------------------------------------ project language
  perform pg_temp.act_as(ana);
  insert into public.projects (name) values ('Tesis') returning id into p;
  select spell_language into t from public.projects where id = p;
  if t <> 'en-US' then raise exception 'FAIL default language %', t; end if;
  update public.projects set spell_language = 'es' where id = p;
  begin
    update public.projects set spell_language = 'xx' where id = p;
    raise exception 'FAIL unknown language accepted';
  exception when check_violation then null; end;
  perform pg_temp.act_admin();
  insert into public.project_members (project_id, user_id, role) values (p, ben, 'editor');
  perform pg_temp.act_as(ben);
  update public.projects set spell_language = 'nl' where id = p;
  select spell_language into t from public.projects where id = p;
  if t <> 'es' then raise exception 'FAIL an editor changed the language (%)', t; end if;
  results := array_append(results, 'the owner sets the project language (es); editors read it but cannot change it');

  ------------------------------------------------------------ 2FA
  perform pg_temp.act_admin();
  insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
  values (gen_random_uuid(), ana, 'test', 'totp', 'verified', now(), now(), 'x');
  perform pg_temp.act_as(ana, 'aal1');
  select count(*) into n from public.user_words;
  if n <> 0 then raise exception 'FAIL aal1 session reads words with 2FA on'; end if;
  perform pg_temp.act_as(ana, 'aal2');
  select count(*) into n from public.user_words;
  if n <> 3 then raise exception 'FAIL aal2 session sees % words', n; end if;
  results := array_append(results, '2FA accounts: a password-only session sees no words');

  raise exception 'ROLLBACK_OK % checks passed: %', array_length(results, 1), array_to_string(results, ' | ');
end;
$$;
