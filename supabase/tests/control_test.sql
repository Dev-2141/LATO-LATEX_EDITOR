-- LATO Phase 7 database test: the Control room (admins, quotas, build log,
-- suspensions, audit log). Same pattern as the other tests: throwaway users,
-- real API roles, everything undone by raising ROLLBACK_OK.
create or replace function pg_temp.act_as(p_user uuid, p_aal text default 'aal1', p_role text default '')
returns void language sql as $f$
  select set_config('role', 'authenticated', true),
         set_config('request.jwt.claims', json_build_object(
           'sub', p_user, 'role', 'authenticated', 'aal', p_aal,
           'app_metadata', json_build_object('lato_role', p_role))::text, true);
$f$;

create or replace function pg_temp.act_db()
returns void language sql as $f$
  select set_config('role', 'postgres', true), set_config('request.jwt.claims', '', true);
$f$;

do $$
declare
  root uuid := gen_random_uuid();   -- admin
  root2 uuid := gen_random_uuid();  -- second admin
  ana uuid := gen_random_uuid();    -- ordinary person
  ben uuid := gen_random_uuid();    -- ordinary person
  p uuid;
  n integer;
  j jsonb;
  results text[] := '{}';
begin
  insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, raw_app_meta_data, email_confirmed_at, created_at, updated_at)
  select u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c-' || u || '@example.invalid', '{"display_name":"T"}',
         case when u in (root, root2) then '{"lato_role":"admin"}'::jsonb else '{}'::jsonb end, now(), now(), now()
  from unnest(array[root, root2, ana, ben]) u;

  ------------------------------------------------------------ who is an admin
  perform pg_temp.act_as(ana, 'aal2');
  begin perform public.admin_overview(); raise exception 'FAIL a normal person opened the Control room';
  exception when insufficient_privilege then null; end;
  -- Claiming admin in the token isn't enough: the account must be an admin.
  perform pg_temp.act_as(ana, 'aal2', 'admin');
  begin perform public.admin_overview(); raise exception 'FAIL a forged admin claim was accepted';
  exception when insufficient_privilege then null; end;
  perform pg_temp.act_as(root, 'aal1', 'admin');
  begin perform public.admin_overview(); raise exception 'FAIL an admin without 2-step sign-in got in';
  exception when insufficient_privilege then null; end;
  perform pg_temp.act_as(root, 'aal2', 'admin');
  j := public.admin_overview();
  if (j ->> 'people')::int < 4 then raise exception 'FAIL overview counts people: %', j; end if;
  results := array_append(results, 'only real admins with a 2-step session open the Control room; forged claims fail');

  ------------------------------------------------------------ quotas
  perform pg_temp.act_as(ana);
  begin
    insert into public.user_limits (user_id, max_projects) values (ana, 9999);
    raise exception 'FAIL a person set their own limits';
  exception when insufficient_privilege then null; end;
  begin perform public.admin_set_limits(ana, 9999, 9999); raise exception 'FAIL a person used admin_set_limits';
  exception when insufficient_privilege then null; end;
  perform pg_temp.act_as(root, 'aal2', 'admin');
  perform public.admin_set_limits(ana, 1, 5, 'class account');
  perform pg_temp.act_as(ana);
  select max_projects into n from public.my_limits();
  if n <> 1 then raise exception 'FAIL my_limits shows %', n; end if;
  insert into public.projects (name) values ('One') returning id into p;
  begin
    insert into public.projects (name) values ('Two');
    raise exception 'FAIL project limit not enforced';
  exception when program_limit_exceeded then null; end;
  results := array_append(results, 'admins set quotas; people cannot raise their own; the project cap is enforced by the database');

  ------------------------------------------------------------ build log
  perform pg_temp.act_as(ana);
  perform public.record_build(p, 'pdflatex', 1234, 'ok');
  perform pg_temp.act_as(ben);
  begin perform public.record_build(p, 'pdflatex', 1, 'ok'); raise exception 'FAIL build logged for a project ben cannot read';
  exception when insufficient_privilege then null; end;
  begin insert into public.build_log (engine, ms, outcome) values ('pdflatex', 1, 'ok'); raise exception 'FAIL direct insert into build_log';
  exception when insufficient_privilege then null; end;
  select count(*) into n from public.build_log;
  if n <> 0 then raise exception 'FAIL ben reads others'' builds'; end if;
  perform pg_temp.act_as(root, 'aal2', 'admin');
  j := public.admin_overview();
  if (j ->> 'builds_24h')::int < 1 or (j ->> 'median_ms_24h')::int <> 1234 then raise exception 'FAIL build stats %', j; end if;
  results := array_append(results, 'builds are logged only by members, only through the function; admins see build health');

  ------------------------------------------------------------ people list
  perform pg_temp.act_as(root, 'aal2', 'admin');
  select count(*) into n from public.admin_people('c-' || ana::text);
  if n <> 1 then raise exception 'FAIL search found % people', n; end if;
  perform pg_temp.act_as(ben, 'aal2');
  begin perform public.admin_people(''); raise exception 'FAIL a person listed everyone';
  exception when insufficient_privilege then null; end;
  results := array_append(results, 'only admins can list and search people');

  ------------------------------------------------------------ suspend
  perform pg_temp.act_db();
  insert into auth.sessions (user_id) values (ana), (ana);
  perform pg_temp.act_as(root, 'aal2', 'admin');
  begin perform public.admin_suspend(root, 7); raise exception 'FAIL admin suspended themself';
  exception when invalid_parameter_value then null; end;
  begin perform public.admin_suspend(root2, 7); raise exception 'FAIL admin suspended another admin';
  exception when insufficient_privilege then null; end;
  perform public.admin_suspend(ana, 7, 'spam');
  perform pg_temp.act_db();
  select count(*) into n from auth.sessions where user_id = ana;
  if n <> 0 then raise exception 'FAIL sessions not ended'; end if;
  -- A token issued before the ban now sees nothing.
  perform pg_temp.act_as(ana);
  select count(*) into n from public.projects;
  if n <> 0 then raise exception 'FAIL suspended person still reads projects'; end if;
  perform pg_temp.act_as(root, 'aal2', 'admin');
  perform public.admin_suspend(ana, null);
  perform pg_temp.act_as(ana);
  select count(*) into n from public.projects;
  if n <> 1 then raise exception 'FAIL unsuspended person sees % projects', n; end if;
  results := array_append(results, 'suspending ends sessions and blocks old tokens; lifting it restores access; admins can''t be suspended');

  ------------------------------------------------------------ audit
  perform pg_temp.act_as(root, 'aal2', 'admin');
  select count(*) into n from public.admin_audit(ana, null, null, 100)
    where action in ('admin_limits_changed', 'admin_suspended', 'admin_unsuspended');
  if n <> 3 then raise exception 'FAIL audit shows % admin actions', n; end if;
  perform pg_temp.act_as(ana);
  begin perform public.admin_audit(); raise exception 'FAIL a person read the audit log';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.activity_log (user_id, action) values (ana, 'admin_suspended');
    raise exception 'FAIL a person wrote the audit log';
  exception when insufficient_privilege then null; end;
  results := array_append(results, 'every admin action is in the audit log; only admins read it and nobody can write it');

  ------------------------------------------------------------ sharing is audited
  perform pg_temp.act_db();
  insert into public.project_members (project_id, user_id, role) values (p, ben, 'editor');
  update public.project_members set role = 'viewer' where project_id = p and user_id = ben;
  delete from public.project_members where project_id = p and user_id = ben;
  perform pg_temp.act_as(root, 'aal2', 'admin');
  select count(*) into n from public.admin_audit(ben, null, null, 100)
    where action in ('member_added', 'member_role_changed', 'member_removed');
  if n <> 3 then raise exception 'FAIL sharing changes logged: %', n; end if;
  perform pg_temp.act_as(ana);
  begin perform public.log_activity('admin_suspended'); raise exception 'FAIL person logged an admin action';
  exception when invalid_parameter_value then null; end;
  results := array_append(results, 'sharing changes are logged by the database; people can''t log admin actions');

  raise exception 'ROLLBACK_OK % checks passed: %', array_length(results, 1), array_to_string(results, ' | ');
end;
$$;
