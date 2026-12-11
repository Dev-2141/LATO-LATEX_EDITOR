-- LATO Phase 4 database test: sharing, roles, invites and expiring links,
-- Margin notes, mentions, Redline suggestions and the collab service's
-- functions. Like the other tests it creates throwaway users, acts as each
-- through the real API roles, and undoes everything by raising ROLLBACK_OK.
-- Any failed check raises FAIL instead.
create or replace function pg_temp.act_as(p_user uuid, p_email text, p_aal text default 'aal1')
returns void language sql as $f$
  select set_config('role', 'authenticated', true),
         set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated', 'aal', p_aal, 'email', p_email)::text, true);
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
  ben uuid := gen_random_uuid();  -- invited by email as editor
  cat uuid := gen_random_uuid();  -- joins through an expiring view link
  dan uuid := gen_random_uuid();  -- outsider
  eve uuid := gen_random_uuid();  -- invited as commenter
  p uuid;
  main_id uuid;
  inv_ben uuid;
  inv_link uuid;
  tok_ben text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  tok_link text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  tok_eve text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  tok_old text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  c1 uuid;
  c2 uuid;
  s1 uuid;
  v_gen uuid;
  v_version integer;
  n integer;
  t text;
  r record;
  anchor jsonb := '{"from":"AQIDBA==","to":"BQYHCA=="}';
  secret text := 'collab-test-secret-' || gen_random_uuid();
  results text[] := '{}';
begin
  insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values
    (ana, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c-ana@example.invalid', '{"display_name":"Ana"}', now(), now(), now()),
    (ben, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c-ben@example.invalid', '{"display_name":"Ben"}', now(), now(), now()),
    (cat, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c-cat@example.invalid', '{"display_name":"Cat"}', now(), now(), now()),
    (dan, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c-dan@example.invalid', '{"display_name":"Dan"}', now(), now(), now()),
    (eve, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c-eve@example.invalid', '{"display_name":"Eve"}', now(), now(), now());

  -------------------------------------------------------------------- invites
  perform pg_temp.act_as(ana, 'c-ana@example.invalid');
  insert into public.projects (name) values ('Shared paper') returning id into p;
  select id into main_id from public.project_files where project_id = p and path = 'main.tex';

  inv_ben := public.create_invite(p, 'editor', 'C-Ben@Example.invalid', 7, 1, false, tok_ben);
  inv_link := public.create_invite(p, 'viewer', null, 7, 10, true, tok_link);
  perform public.create_invite(p, 'commenter', 'c-eve@example.invalid', 7, 1, false, tok_eve);
  perform public.create_invite(p, 'editor', null, 1, 5, false, tok_old);
  select count(*) into n from public.project_invites where project_id = p and email = 'c-ben@example.invalid';
  if n <> 1 then raise exception 'FAIL invite email stored lower-case'; end if;
  begin
    select count(*) into n from public.project_invites where token_hash is not null;
    raise exception 'FAIL token_hash readable';
  exception when insufficient_privilege then null; end;
  begin
    perform public.create_invite(p, 'owner', null, 7, 1, false, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''));
    raise exception 'FAIL owner-role invite';
  exception when check_violation then null; end;
  begin
    perform public.create_invite(p, 'viewer', null, 7, 1, false, 'short');
    raise exception 'FAIL short token accepted';
  exception when sqlstate '22023' then null; end;
  results := array_append(results, 'owner creates invites; only hashes are stored and they are unreadable');

  perform pg_temp.act_as(dan, 'c-dan@example.invalid');
  begin
    perform public.create_invite(p, 'editor', null, 7, 1, false, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''));
    raise exception 'FAIL outsider created invite';
  exception when insufficient_privilege then null; end;
  select count(*) into n from public.project_invites where project_id = p;
  if n <> 0 then raise exception 'FAIL outsider sees invites'; end if;
  select status into t from public.invite_preview(tok_ben);
  if t <> 'wrong_account' then raise exception 'FAIL preview for wrong account: %', t; end if;
  select count(*) into n from public.invite_preview(tok_ben || 'x');
  if n <> 0 then raise exception 'FAIL preview of a bad token says something'; end if;
  begin
    perform public.accept_invite(tok_ben);
    raise exception 'FAIL email invite accepted by another account';
  exception when insufficient_privilege then null; end;
  begin
    perform public.accept_invite(tok_ben || 'x');
    raise exception 'FAIL tampered token accepted';
  exception when sqlstate '22023' then null; end;
  results := array_append(results, 'outsiders cannot invite, list invites, or use someone else''s invite');

  perform pg_temp.act_as(ben, 'c-ben@example.invalid');
  select status into t from public.invite_preview(tok_ben);
  if t <> 'ok' then raise exception 'FAIL preview for invitee: %', t; end if;
  select role into t from public.accept_invite(tok_ben);
  if t <> 'editor' then raise exception 'FAIL ben joined as %', t; end if;
  select role into t from public.accept_invite(tok_ben);  -- already a member: no-op, no use spent
  if t <> 'editor' then raise exception 'FAIL second accept'; end if;
  perform pg_temp.act_as(eve, 'c-eve@example.invalid');
  perform public.accept_invite(tok_eve);
  perform pg_temp.act_admin();
  select uses into n from public.project_invites where id = inv_ben;
  if n <> 1 then raise exception 'FAIL uses counted %', n; end if;
  results := array_append(results, 'an email invite works once, for that account only');

  -- Single-use link already used up.
  perform pg_temp.act_as(dan, 'c-dan@example.invalid');
  select status into t from public.invite_preview(tok_eve);
  if t not in ('used', 'wrong_account') then raise exception 'FAIL used invite preview %', t; end if;

  -- Expired link.
  perform pg_temp.act_admin();
  update public.project_invites set expires_at = now() - interval '1 minute' where token_hash = encode(sha256(convert_to(tok_old, 'UTF8')), 'hex');
  perform pg_temp.act_as(dan, 'c-dan@example.invalid');
  begin
    perform public.accept_invite(tok_old);
    raise exception 'FAIL expired invite accepted';
  exception when sqlstate '22023' then null; end;
  results := array_append(results, 'expired and used-up links are refused');

  -------------------------------------------------------------------- view link
  perform pg_temp.act_as(cat, 'c-cat@example.invalid');
  select role into t from public.accept_invite(tok_link);
  if t <> 'viewer' then raise exception 'FAIL cat role %', t; end if;
  select count(*) into n from public.project_files where project_id = p;
  if n <> 1 then raise exception 'FAIL viewer cannot read files'; end if;
  update public.project_files set content = 'vandal' where id = main_id;
  select count(*) into n from public.project_files where id = main_id and content = 'vandal';
  if n <> 0 then raise exception 'FAIL viewer changed a file'; end if;
  select count(*) into n from public.project_people(p) where email is not null and not is_you;
  if n <> 0 then raise exception 'FAIL viewer sees other people''s email'; end if;
  select count(*) into n from public.project_people(p);
  if n <> 4 then raise exception 'FAIL people count %', n; end if;
  perform pg_temp.act_admin();
  select count(*) into n from public.project_members where project_id = p and user_id = cat and expires_at is not null;
  if n <> 1 then raise exception 'FAIL link access should expire'; end if;
  perform pg_temp.act_as(ana, 'c-ana@example.invalid');
  select count(*) into n from public.project_people(p) where email is not null;
  if n <> 4 then raise exception 'FAIL owner sees emails: %', n; end if;
  results := array_append(results, 'a view link gives read-only access; emails stay hidden from non-owners');

  perform pg_temp.act_admin();
  update public.project_members set expires_at = now() - interval '1 second' where project_id = p and user_id = cat;
  perform pg_temp.act_as(cat, 'c-cat@example.invalid');
  select count(*) into n from public.project_files where project_id = p;
  if n <> 0 then raise exception 'FAIL expired access still reads files'; end if;
  select count(*) into n from public.projects where id = p;
  if n <> 0 then raise exception 'FAIL expired access still sees project'; end if;
  results := array_append(results, 'access through a link ends when the link expires');

  perform pg_temp.act_admin();
  update public.project_members set expires_at = now() + interval '1 day' where project_id = p and user_id = cat;
  perform pg_temp.act_as(ana, 'c-ana@example.invalid');
  perform public.revoke_invite(inv_link);
  perform pg_temp.act_admin();
  select count(*) into n from public.project_members where project_id = p and user_id = cat;
  if n <> 0 then raise exception 'FAIL revoke kept link members'; end if;
  perform pg_temp.act_as(cat, 'c-cat@example.invalid');
  begin
    perform public.accept_invite(tok_link);
    raise exception 'FAIL revoked link accepted';
  exception when sqlstate '22023' then null; end;
  results := array_append(results, 'revoking a link removes the people who joined through it');

  -------------------------------------------------------------------- roles
  perform pg_temp.act_as(ben, 'c-ben@example.invalid');
  begin
    perform public.set_member_role(p, eve, 'editor');
    raise exception 'FAIL editor changed roles';
  exception when insufficient_privilege then null; end;
  begin
    perform public.remove_member(p, eve);
    raise exception 'FAIL editor removed someone';
  exception when insufficient_privilege then null; end;
  perform pg_temp.act_admin();
  insert into public.project_members (project_id, user_id, role) values (p, dan, 'viewer');
  perform pg_temp.act_as(ben, 'c-ben@example.invalid');
  begin
    insert into public.project_members (project_id, user_id, role) values (p, gen_random_uuid(), 'editor');
    raise exception 'FAIL direct membership insert';
  exception when insufficient_privilege then null; end;
  perform pg_temp.act_as(ana, 'c-ana@example.invalid');
  begin
    perform public.set_member_role(p, ana, 'viewer');
    raise exception 'FAIL owner demoted';
  exception when sqlstate 'P0002' then null; end;
  begin
    perform public.remove_member(p, ana);
    raise exception 'FAIL owner removed';
  exception when sqlstate 'P0002' then null; end;
  perform public.set_member_role(p, dan, 'commenter');
  perform pg_temp.act_as(dan, 'c-dan@example.invalid');
  perform public.remove_member(p, dan);  -- leaving is allowed
  select count(*) into n from public.projects where id = p;
  if n <> 0 then raise exception 'FAIL left but still sees project'; end if;
  results := array_append(results, 'only the owner changes roles or removes people; anyone may leave; the owner stays');

  -------------------------------------------------------------------- notes
  perform pg_temp.act_as(eve, 'c-eve@example.invalid');
  c1 := public.add_comment(main_id, 'Is this right, @Ana?', null, anchor, 'e^{i\pi}', 12, array[ana, dan, gen_random_uuid()]);
  select cardinality(mentions) into n from public.file_comments where id = c1;
  if n <> 1 then raise exception 'FAIL mentions kept non-members: %', n; end if;
  update public.project_files set content = 'commenter edit' where id = main_id;
  perform pg_temp.act_admin();
  select count(*) into n from public.project_files where id = main_id and content = 'commenter edit';
  if n <> 0 then raise exception 'FAIL commenter edited a file'; end if;
  select count(*) into n from public.notifications where comment_id = c1;
  if n <> 1 then raise exception 'FAIL mention notifications %', n; end if;
  perform pg_temp.act_as(eve, 'c-eve@example.invalid');
  begin
    insert into public.file_comments (project_id, file_id, author_id, body, anchor) values (p, main_id, ana, 'forged', anchor);
    raise exception 'FAIL direct comment insert';
  exception when insufficient_privilege then null; end;
  begin
    perform public.add_comment(main_id, 'bad anchor', null, '{"from":"x","to":"y","evil":1}', null, 1, null);
    raise exception 'FAIL bad anchor accepted';
  exception when check_violation then null; end;
  results := array_append(results, 'commenters add notes (not edits); mentions reach project members only');

  perform pg_temp.act_as(ana, 'c-ana@example.invalid');
  select count(*) into n from public.notifications where kind = 'mention' and read_at is null;
  if n <> 1 then raise exception 'FAIL ana sees her mention'; end if;
  update public.notifications set read_at = now() where comment_id = c1;
  c2 := public.add_comment(main_id, 'Yes, Euler.', c1, null, null, null, null);
  begin
    perform public.edit_comment(c1, 'rewritten by ana');
    raise exception 'FAIL edited another person''s note';
  exception when insufficient_privilege then null; end;
  perform pg_temp.act_as(eve, 'c-eve@example.invalid');
  select count(*) into n from public.notifications where kind = 'reply' and comment_id = c2;
  if n <> 1 then raise exception 'FAIL reply notification'; end if;
  select count(*) into n from public.notifications where kind = 'mention';
  if n <> 0 then raise exception 'FAIL eve sees ana''s notifications'; end if;
  perform public.edit_comment(c1, 'Is this right, @Ana? (checked twice)');
  perform public.resolve_thread(c1, true);
  results := array_append(results, 'replies notify the thread author; people edit only their own notes');

  perform pg_temp.act_as(ben, 'c-ben@example.invalid');
  perform public.resolve_thread(c1, false);
  perform pg_temp.act_as(ana, 'c-ana@example.invalid');
  perform public.delete_comment(c2);
  select body into t from public.file_comments where id = c2;
  if t <> '(deleted)' then raise exception 'FAIL owner delete: %', t; end if;
  results := array_append(results, 'editors resolve threads; the owner can delete any note');

  -------------------------------------------------------------------- suggestions
  perform pg_temp.act_as(eve, 'c-eve@example.invalid');
  s1 := public.add_suggestion(main_id, anchor, 'Introduction', 'Background', 10);
  perform public.update_suggestion(s1, anchor, 'Introduction', 'Background and aims');
  begin
    perform public.decide_suggestion(s1, 'accepted');
    raise exception 'FAIL commenter accepted';
  exception when insufficient_privilege then null; end;
  perform pg_temp.act_as(ben, 'c-ben@example.invalid');
  begin
    perform public.update_suggestion(s1, anchor, 'Introduction', 'hijacked');
    raise exception 'FAIL changed someone else''s suggestion';
  exception when insufficient_privilege then null; end;
  begin
    perform public.decide_suggestion(s1, 'withdrawn');
    raise exception 'FAIL withdrew someone else''s suggestion';
  exception when insufficient_privilege then null; end;
  perform public.decide_suggestion(s1, 'accepted');
  select status into t from public.file_suggestions where id = s1;
  if t <> 'accepted' then raise exception 'FAIL accept'; end if;
  begin
    perform public.decide_suggestion(s1, 'rejected');
    raise exception 'FAIL decided twice';
  exception when sqlstate 'P0002' then null; end;
  results := array_append(results, 'commenters suggest; editors accept or reject; a decision is final');

  -------------------------------------------------------------------- collab
  perform pg_temp.act_as(dan, 'c-dan@example.invalid');
  begin
    perform public.collab_open(main_id);
    raise exception 'FAIL outsider opened live doc';
  exception when sqlstate 'P0002' then null; end;
  perform pg_temp.act_as(eve, 'c-eve@example.invalid');
  select role, gen into t, v_gen from public.collab_open(main_id);
  if t <> 'commenter' or v_gen is null then raise exception 'FAIL collab_open %', t; end if;

  perform pg_temp.act_admin();
  delete from private.app_secrets where name = 'collab';
  insert into private.app_secrets (name, sha256) values ('collab', encode(extensions.digest(secret, 'sha256'), 'hex'));

  perform pg_temp.act_anon();
  begin
    perform public.collab_load('wrong', main_id);
    raise exception 'FAIL collab_load with wrong secret';
  exception when insufficient_privilege then null; end;
  begin
    perform public.project_people(p);
    raise exception 'FAIL anon called project_people';
  exception when insufficient_privilege then null; end;
  select version into v_version from public.collab_load(secret, main_id);
  select status into t from public.collab_store(secret, main_id, v_gen, ben, encode('state-1', 'base64'), 'live text by ben', v_version);
  if t <> 'ok' then raise exception 'FAIL collab_store ok: %', t; end if;
  select status, version into t, n from public.collab_store(secret, main_id, v_gen, ben, encode('state-2', 'base64'), 'again', v_version);
  if t <> 'conflict' or n <> v_version + 1 then raise exception 'FAIL stale base must conflict: % %', t, n; end if;
  select status into t from public.collab_store(secret, main_id, gen_random_uuid(), ben, encode('x', 'base64'), 'x', v_version + 1);
  if t <> 'stale' then raise exception 'FAIL wrong gen: %', t; end if;
  select status into t from public.collab_store(secret, main_id, v_gen, eve, encode('x', 'base64'), 'commenter via collab', v_version + 1);
  if t <> 'forbidden' then raise exception 'FAIL commenter write via collab: %', t; end if;
  select count(*) into n from public.collab_roles(secret, p, array[ana, ben, eve, dan]);
  if n <> 3 then raise exception 'FAIL collab_roles %', n; end if;

  perform pg_temp.act_admin();
  select content into t from public.project_files where id = main_id;
  if t <> 'live text by ben' then raise exception 'FAIL live text not saved: %', t; end if;
  select author_name into t from public.file_revisions where file_id = main_id order by id desc limit 1;
  if t <> 'Ben' then raise exception 'FAIL live save attributed to %', t; end if;
  select coalesce(current_setting('request.jwt.claims', true), '') into t;
  if t <> '' then raise exception 'FAIL claims leaked after collab_store: %', t; end if;
  results := array_append(results, 'collab service needs its secret; saves as the writer, refuses non-editors, detects outside changes');

  -------------------------------------------------------------------- 2FA
  insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
  values (gen_random_uuid(), eve, 'test', 'totp', 'verified', now(), now(), 'x');
  perform pg_temp.act_as(eve, 'c-eve@example.invalid', 'aal1');
  begin
    perform public.add_comment(main_id, 'no 2fa', null, anchor, null, 1, null);
    raise exception 'FAIL aal1 comment with 2FA on';
  exception when insufficient_privilege then null; end;
  begin
    perform public.collab_open(main_id);
    raise exception 'FAIL aal1 collab_open with 2FA on';
  exception when sqlstate 'P0002' then null; end;
  perform pg_temp.act_as(eve, 'c-eve@example.invalid', 'aal2');
  perform public.add_comment(main_id, 'with 2fa', null, anchor, null, 1, null);
  results := array_append(results, '2FA accounts: sharing, notes and live editing need a 2-step session');

  raise exception 'ROLLBACK_OK % checks passed: %', array_length(results, 1), array_to_string(results, ' | ');
end;
$$;
