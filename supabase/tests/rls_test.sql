-- LATO Phase 0 Row Level Security test.
-- Creates two throwaway users (Ana and Ben), acts as each through the
-- `authenticated` role, checks that neither can see or change the other's
-- data, then removes everything it created. Any failure raises an error.
do $$
declare
  ana uuid := gen_random_uuid();
  ben uuid := gen_random_uuid();
  ana_project uuid;
  n integer;
  ok boolean;
  results text[] := '{}';
begin
  insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values
    (ana, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rls-ana@example.invalid', '{"display_name":"Ana"}', now(), now(), now()),
    (ben, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rls-ben@example.invalid', '{"display_name":"Ben"}', now(), now(), now());

  -- 1. Profiles are created by the trigger.
  select count(*) into n from public.profiles where id in (ana, ben);
  if n <> 2 then raise exception 'FAIL profile trigger: % rows', n; end if;
  results := array_append(results, 'profile trigger creates profiles'::text);

  -- Act as Ana.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', ana, 'role', 'authenticated', 'aal', 'aal1')::text, true);

  insert into public.projects (name) values ('  Ana thesis  ') returning id into ana_project;
  select count(*) into n from public.projects where id = ana_project and owner_id = ana and name = 'Ana thesis';
  if n <> 1 then raise exception 'FAIL ana create/trim'; end if;
  select count(*) into n from public.project_members where project_id = ana_project and user_id = ana and role = 'owner';
  if n <> 1 then raise exception 'FAIL owner membership'; end if;
  results := array_append(results, 'owner can create, name trimmed, owner membership added'::text);

  -- Ana cannot create a project for Ben (owner_id is not writable).
  begin
    execute format('insert into public.projects (name, owner_id) values (%L, %L)', 'spoof', ben);
    raise exception 'FAIL spoofed owner insert allowed';
  exception when insufficient_privilege then
    results := array_append(results, 'cannot set owner_id on insert'::text);
  end;

  -- Ana cannot write the activity log directly.
  begin
    insert into public.activity_log (user_id, action) values (ben, 'signed_in');
    raise exception 'FAIL direct activity insert allowed';
  exception when insufficient_privilege then
    results := array_append(results, 'cannot write activity_log directly'::text);
  end;

  -- Ana cannot call the rate limiter without the secret.
  begin
    perform public.rate_limit_hit('wrong', 'k', 1, 60);
    raise exception 'FAIL rate limiter accepted wrong secret';
  exception when insufficient_privilege then
    results := array_append(results, 'rate limiter rejects wrong secret'::text);
  end;

  -- Ana cannot read the private schema tables.
  begin
    perform 1 from private.app_secrets;
    raise exception 'FAIL private schema readable';
  exception when insufficient_privilege then
    results := array_append(results, 'private schema not readable'::text);
  end;

  -- Act as Ben.
  perform set_config('request.jwt.claims', json_build_object('sub', ben, 'role', 'authenticated', 'aal', 'aal1')::text, true);

  select count(*) into n from public.projects where id = ana_project;
  if n <> 0 then raise exception 'FAIL ben can read ana project'; end if;
  select count(*) into n from public.project_members where project_id = ana_project;
  if n <> 0 then raise exception 'FAIL ben can read ana members'; end if;
  select count(*) into n from public.profiles where id = ana;
  if n <> 0 then raise exception 'FAIL ben can read ana profile'; end if;
  select count(*) into n from public.activity_log where user_id = ana;
  if n <> 0 then raise exception 'FAIL ben can read ana activity'; end if;
  results := array_append(results, 'other user cannot read projects, members, profiles, activity'::text);

  update public.projects set name = 'hacked', deleted_at = now() where id = ana_project;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL ben updated ana project'; end if;
  update public.profiles set display_name = 'hacked' where id = ana;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL ben updated ana profile'; end if;
  results := array_append(results, 'other user cannot update projects or profiles'::text);

  begin
    delete from public.projects where id = ana_project;
    raise exception 'FAIL delete allowed';
  exception when insufficient_privilege then
    results := array_append(results, 'hard delete not allowed through the API'::text);
  end;

  begin
    insert into public.project_members (project_id, user_id, role) values (ana_project, ben, 'owner');
    raise exception 'FAIL ben added himself as member';
  exception when insufficient_privilege then
    results := array_append(results, 'cannot add yourself to a project'::text);
  end;

  -- Back to Ana: soft delete and restore work, deleted_at uses the server clock.
  perform set_config('request.jwt.claims', json_build_object('sub', ana, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  update public.projects set deleted_at = '2000-01-01' where id = ana_project;
  select deleted_at > now() - interval '1 minute' into ok from public.projects where id = ana_project;
  if not ok then raise exception 'FAIL deleted_at not server-set'; end if;
  update public.projects set deleted_at = null where id = ana_project;
  results := array_append(results, 'owner can bin and restore; bin date set by server'::text);

  -- 2-step: once Ana has a verified factor, an aal1 session sees nothing.
  perform set_config('role', 'postgres', true);
  insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
  values (gen_random_uuid(), ana, 'test', 'totp', 'verified', now(), now(), 'x');
  perform set_config('role', 'authenticated', true);
  select count(*) into n from public.projects where id = ana_project;
  if n <> 0 then raise exception 'FAIL aal1 session can read with 2FA enrolled'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', ana, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  select count(*) into n from public.projects where id = ana_project;
  if n <> 1 then raise exception 'FAIL aal2 session cannot read'; end if;
  results := array_append(results, '2FA accounts: password-only session blocked, aal2 session allowed'::text);

  -- Anonymous visitors see nothing.
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  begin
    perform 1 from public.projects;
    raise exception 'FAIL anon can query projects';
  exception when insufficient_privilege then
    results := array_append(results, 'anonymous visitors cannot query tables'::text);
  end;

  perform set_config('role', 'postgres', true);
  -- Fail on purpose so the whole test rolls back and leaves no trace.
  raise exception 'ROLLBACK_OK % checks passed: %', array_length(results, 1), array_to_string(results, ' | ');
end $$;
