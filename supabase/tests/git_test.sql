-- LATO Phase 6 database test: Git links and Git tokens. Same pattern as the
-- other tests: throwaway users, real API roles, everything undone by raising
-- ROLLBACK_OK.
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
  ana uuid := gen_random_uuid();  -- owner
  ben uuid := gen_random_uuid();  -- editor
  cy uuid := gen_random_uuid();   -- viewer
  dee uuid := gen_random_uuid();  -- stranger
  p uuid;
  n integer;
  t text;
  sha1 text := repeat('a', 40);
  sha2 text := repeat('b', 40);
  tok text := 'v1.aaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbb.cccccccccccccccccccccc';
  results text[] := '{}';
begin
  insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  select u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'g-' || u || '@example.invalid', '{"display_name":"T"}', now(), now(), now()
  from unnest(array[ana, ben, cy, dee]) u;

  perform pg_temp.act_as(ana);
  insert into public.projects (name) values ('Paper') returning id into p;
  perform pg_temp.act_admin();
  insert into public.project_members (project_id, user_id, role) values (p, ben, 'editor'), (p, cy, 'viewer');

  ------------------------------------------------------------ links
  perform pg_temp.act_as(ben);
  begin
    insert into public.git_links (project_id, remote_url) values (p, 'https://github.com/x/y.git');
    raise exception 'FAIL an editor created the link';
  exception when insufficient_privilege then null; end;
  perform pg_temp.act_as(ana);
  begin
    insert into public.git_links (project_id, remote_url) values (p, 'file:///etc/passwd');
    raise exception 'FAIL file:// URL accepted';
  exception when check_violation then null; end;
  begin
    insert into public.git_links (project_id, remote_url) values (p, 'https://user:pass@github.com/x/y.git');
    raise exception 'FAIL credentials in URL accepted';
  exception when check_violation then null; end;
  begin
    insert into public.git_links (project_id, remote_url, branch) values (p, 'https://github.com/x/y.git', '../main');
    raise exception 'FAIL bad branch accepted';
  exception when check_violation then null; end;
  insert into public.git_links (project_id, remote_url, branch) values (p, 'https://github.com/x/y.git', 'main');
  results := array_append(results, 'only the owner links a project, and only to a clean https URL and branch');

  perform pg_temp.act_as(ben);
  update public.git_links set last_commit = sha1 where project_id = p;
  select last_commit into t from public.git_links where project_id = p;
  if t is distinct from sha1 then raise exception 'FAIL editor sync not recorded'; end if;
  select count(*) into n from public.git_links where project_id = p and last_synced_by = ben and last_synced_at is not null;
  if n <> 1 then raise exception 'FAIL sync not credited to the editor'; end if;
  begin
    update public.git_links set remote_url = 'https://evil.example/x/y.git' where project_id = p;
    raise exception 'FAIL editor redirected the link';
  exception when insufficient_privilege then null; end;
  delete from public.git_links where project_id = p;
  select count(*) into n from public.git_links where project_id = p;
  if n <> 1 then raise exception 'FAIL editor removed the link'; end if;
  results := array_append(results, 'editors record pushes and pulls but cannot redirect or remove the link');

  perform pg_temp.act_as(cy);
  select count(*) into n from public.git_links where project_id = p;
  if n <> 1 then raise exception 'FAIL viewer cannot see the link'; end if;
  update public.git_links set last_commit = sha2 where project_id = p;
  perform pg_temp.act_as(dee);
  select count(*) into n from public.git_links;
  if n <> 0 then raise exception 'FAIL stranger sees links'; end if;
  update public.git_links set last_commit = sha2;
  perform pg_temp.act_as(ana);
  select last_commit into t from public.git_links where project_id = p;
  if t is distinct from sha1 then raise exception 'FAIL viewer or stranger moved the sync point'; end if;
  results := array_append(results, 'viewers see the link but cannot sync; strangers see nothing');

  update public.git_links set remote_url = 'https://gitlab.com/x/y.git' where project_id = p;
  select last_commit into t from public.git_links where project_id = p;
  if t is not null then raise exception 'FAIL new URL kept the old sync point'; end if;
  delete from public.git_links where project_id = p;
  results := array_append(results, 'the owner can repoint (sync point resets) and remove the link');

  ------------------------------------------------------------ tokens
  perform pg_temp.act_as(ana);
  insert into public.git_tokens (host, token_enc, hint) values ('github.com', tok, 'f3a9');
  begin
    insert into public.git_tokens (host, token_enc, hint) values ('gitlab.com', 'ghp_plaintexttoken123456', 'x');
    raise exception 'FAIL an unencrypted token was stored';
  exception when check_violation then null; end;
  begin
    insert into public.git_tokens (user_id, host, token_enc, hint) values (ben, 'gitlab.com', tok, 'x');
    raise exception 'FAIL ana stored a token for ben';
  exception when insufficient_privilege then null; end;
  perform pg_temp.act_as(ben);
  select count(*) into n from public.git_tokens;
  if n <> 0 then raise exception 'FAIL ben sees ana''s token'; end if;
  update public.git_tokens set hint = 'pwnd';
  delete from public.git_tokens;
  perform pg_temp.act_as(ana);
  select count(*) into n from public.git_tokens where hint = 'f3a9';
  if n <> 1 then raise exception 'FAIL ben changed or removed ana''s token'; end if;
  perform pg_temp.act_anon();
  begin
    perform count(*) from public.git_tokens;
    raise exception 'FAIL anon reads tokens';
  exception when insufficient_privilege then null; end;
  results := array_append(results, 'tokens are stored only encrypted and only their owner can read, change or remove them');

  ------------------------------------------------------------ 2FA
  perform pg_temp.act_admin();
  insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
  values (gen_random_uuid(), ana, 'test', 'totp', 'verified', now(), now(), 'x');
  perform pg_temp.act_as(ana, 'aal1');
  select count(*) into n from public.git_tokens;
  if n <> 0 then raise exception 'FAIL aal1 session reads tokens with 2FA on'; end if;
  perform pg_temp.act_as(ana, 'aal2');
  select count(*) into n from public.git_tokens;
  if n <> 1 then raise exception 'FAIL aal2 session sees % tokens', n; end if;
  results := array_append(results, '2FA accounts: a password-only session sees no tokens');

  raise exception 'ROLLBACK_OK % checks passed: %', array_length(results, 1), array_to_string(results, ' | ');
end;
$$;
