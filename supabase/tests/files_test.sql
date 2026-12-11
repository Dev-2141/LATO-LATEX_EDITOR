-- LATO Phase 2 and 3 database test: files, blobs, the bin, history,
-- labels and restore. Like rls_test.sql it creates throwaway users, acts as
-- each through the `authenticated` role, and undoes everything at the end by
-- raising ROLLBACK_OK. Any failed check raises FAIL instead.
do $$
declare
  ana uuid := gen_random_uuid();
  ben uuid := gen_random_uuid();
  p uuid;
  p2 uuid;
  main_id uuid;
  img_id uuid;
  extra_id uuid;
  thesis_id uuid;
  v_sha text;
  v_label uuid;
  v_label2 uuid;
  v_rev bigint;
  v_first_edit bigint;
  n integer;
  t text;
  results text[] := '{}';
  png text := encode(decode('89504e470d0a1a0a0000000d49484452', 'hex'), 'base64');
  png2 text := encode(decode('89504e470d0a1a0a0000000d4948445200', 'hex'), 'base64');
begin
  insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values
    (ana, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'files-ana@example.invalid', '{"display_name":"Ana"}', now(), now(), now()),
    (ben, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'files-ben@example.invalid', '{"display_name":"Ben"}', now(), now(), now());

  -------------------------------------------------------------------- Ana
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', ana, 'role', 'authenticated', 'aal', 'aal1')::text, true);

  insert into public.projects (name) values ('Ana history') returning id into p;
  select id into main_id from public.project_files where project_id = p and path = 'main.tex';
  select count(*) into n from public.file_revisions where project_id = p and file_id = main_id and action = 'create' and author_name = 'Ana';
  if n <> 1 then raise exception 'FAIL create revision: %', n; end if;
  results := array_append(results, 'new file gets a create revision with the author name');

  perform public.save_file(main_id, 'edit one', 1);
  perform public.save_file(main_id, 'edit two', 2);
  select count(*), max(content) into n, t from public.file_revisions where file_id = main_id and action = 'edit';
  if n <> 1 or t <> 'edit two' then raise exception 'FAIL coalesce: % %', n, t; end if;
  select id into v_first_edit from public.file_revisions where file_id = main_id and action = 'edit';
  results := array_append(results, 'edits within 5 minutes fold into one revision');

  -- Age that revision past the 5-minute window (as the database owner).
  perform set_config('role', 'postgres', true);
  update public.file_revisions set started_at = started_at - interval '10 minutes' where id = v_first_edit;
  perform set_config('role', 'authenticated', true);
  perform public.save_file(main_id, 'edit three', 3);
  select count(*) into n from public.file_revisions where file_id = main_id and action = 'edit';
  if n <> 2 then raise exception 'FAIL new revision after 5 min: %', n; end if;
  results := array_append(results, 'a later edit starts a new revision');

  -- Blobs: the database computes the hash; binary files record it.
  v_sha := public.put_blob(p, png);
  if v_sha <> encode(extensions.digest(decode(png, 'base64'), 'sha256'), 'hex') then raise exception 'FAIL blob hash'; end if;
  if public.put_blob(p, png) <> v_sha then raise exception 'FAIL put_blob idempotent'; end if;
  insert into public.project_files (project_id, path, kind, blob_sha, mime)
  values (p, 'figures/a.png', 'binary', v_sha, 'image/png') returning id into img_id;
  select count(*) into n from public.file_revisions where file_id = img_id and blob_sha = v_sha and kind = 'binary';
  if n <> 1 then raise exception 'FAIL binary revision'; end if;
  begin
    insert into public.project_blobs (project_id, sha256, bytes) values (p, repeat('0', 64), decode(png2, 'base64'));
    select count(*) into n from public.project_blobs where project_id = p and sha256 = repeat('0', 64);
    if n <> 0 then raise exception 'FAIL spoofed blob hash stored'; end if;
  end;
  results := array_append(results, 'blob hashes are computed by the database, never trusted');

  -- History is read-only for users.
  begin
    insert into public.file_revisions (project_id, file_id, path, kind, content, action) values (p, main_id, 'x.tex', 'text', 'x', 'edit');
    raise exception 'FAIL history insert allowed';
  exception when insufficient_privilege then null; end;
  begin
    update public.file_revisions set content = 'forged' where file_id = main_id;
    raise exception 'FAIL history update allowed';
  exception when insufficient_privilege then null; end;
  begin
    delete from public.file_revisions where file_id = main_id;
    raise exception 'FAIL history delete allowed';
  exception when insufficient_privilege then null; end;
  results := array_append(results, 'users cannot write, change or delete history');

  -- The main file can't be binned.
  begin
    update public.project_files set deleted_at = now() where id = main_id;
    raise exception 'FAIL main binned';
  exception when sqlstate '22023' then null; end;
  results := array_append(results, 'main file cannot be binned');

  -- Label v1: two files, main.tex = 'edit three'.
  insert into public.project_labels (project_id, name) values (p, '  Draft for review ') returning id into v_label;
  select count(*) into n from public.project_labels
   where id = v_label and name = 'Draft for review' and file_count = 2 and main_file = 'main.tex' and author_name = 'Ana'
     and last_revision = (select max(id) from public.file_revisions where project_id = p);
  if n <> 1 then raise exception 'FAIL label pin'; end if;
  select count(*) into n from public.file_revisions where project_id = p and not sealed;
  if n <> 0 then raise exception 'FAIL label seals revisions'; end if;
  begin
    update public.project_labels set last_revision = 1, main_file = 'x.tex' where id = v_label;
    raise exception 'FAIL label pin columns writable';
  exception when insufficient_privilege then null; end;
  results := array_append(results, 'a label pins the project and seals open revisions');

  perform public.save_file(main_id, 'after label', 4);
  select count(*) into n from public.file_revisions where file_id = main_id and action = 'edit';
  if n <> 3 then raise exception 'FAIL edit after label should start new revision: %', n; end if;
  results := array_append(results, 'edits after a label never change the labelled text');

  -- Restore one revision.
  perform public.restore_revision(v_first_edit);
  select content into t from public.project_files where id = main_id;
  if t <> 'edit two' then raise exception 'FAIL restore_revision content: %', t; end if;
  select action into t from public.file_revisions where file_id = main_id order by id desc limit 1;
  if t <> 'revert' then raise exception 'FAIL restore recorded as %', t; end if;
  results := array_append(results, 'one file restores to an earlier revision, recorded as a revert');

  -- Change the project a lot, then restore the label.
  insert into public.project_files (project_id, path, content) values (p, 'extra.tex', 'extra') returning id into extra_id;
  update public.project_files set deleted_at = now() where id = img_id;
  insert into public.project_files (project_id, path, content) values (p, 'thesis.tex', 'thesis') returning id into thesis_id;
  update public.projects set main_file = 'thesis.tex' where id = p;
  update public.project_files set path = 'old/main.tex' where id = main_id;
  update public.project_files set deleted_at = now() where id = main_id;
  -- thesis.tex now sits where nothing was; put a newcomer at main.tex's old path.
  update public.project_files set path = 'main.tex' where id = extra_id;

  select count(*) into n from public.files_at(p, (select last_revision from public.project_labels where id = v_label));
  if n <> 2 then raise exception 'FAIL files_at count %', n; end if;

  n := public.restore_label(v_label);
  if n <> 2 then raise exception 'FAIL restore_label count %', n; end if;
  select count(*) into n from public.project_files
   where project_id = p and deleted_at is null
     and ((id = main_id and path = 'main.tex' and content = 'edit three')
       or (id = img_id and path = 'figures/a.png' and blob_sha = v_sha));
  if n <> 2 then raise exception 'FAIL restored files'; end if;
  select count(*) into n from public.project_files where project_id = p and deleted_at is null;
  if n <> 2 then raise exception 'FAIL extra files not binned: %', n; end if;
  select main_file into t from public.projects where id = p;
  if t <> 'main.tex' then raise exception 'FAIL main file not restored: %', t; end if;
  results := array_append(results, 'whole project restores to a label (swaps, bin and main file handled)');

  -------------------------------------------------------------------- Ben, outsider
  perform set_config('request.jwt.claims', json_build_object('sub', ben, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  select count(*) into n from public.file_revisions where project_id = p;
  if n <> 0 then raise exception 'FAIL outsider sees history'; end if;
  select count(*) into n from public.project_labels where project_id = p;
  if n <> 0 then raise exception 'FAIL outsider sees labels'; end if;
  select count(*) into n from public.files_at(p, 9223372036854775807);
  if n <> 0 then raise exception 'FAIL outsider files_at'; end if;
  select count(*) into n from public.get_blobs(p, array[v_sha]);
  if n <> 0 then raise exception 'FAIL outsider reads blobs'; end if;
  begin
    perform public.restore_revision(v_first_edit);
    raise exception 'FAIL outsider restore_revision';
  exception when sqlstate '22023' or insufficient_privilege then null; end;
  begin
    perform public.restore_label(v_label);
    raise exception 'FAIL outsider restore_label';
  exception when insufficient_privilege then null; end;
  begin
    perform public.put_blob(p, png2);
    raise exception 'FAIL outsider put_blob';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.project_labels (project_id, name) values (p, 'spoof');
    raise exception 'FAIL outsider label';
  exception when insufficient_privilege then null; end;
  begin
    perform public.copy_project(p, 'stolen');
    raise exception 'FAIL outsider copy';
  exception when insufficient_privilege then null; end;
  results := array_append(results, 'outsiders cannot read history, labels or blobs, or restore, label, upload or copy');

  -------------------------------------------------------------------- Ben, viewer
  perform set_config('role', 'postgres', true);
  insert into public.project_members (project_id, user_id, role) values (p, ben, 'viewer');
  perform set_config('role', 'authenticated', true);
  select count(*) into n from public.file_revisions where project_id = p;
  if n = 0 then raise exception 'FAIL viewer cannot read history'; end if;
  begin
    perform public.restore_label(v_label);
    raise exception 'FAIL viewer restore_label';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.project_labels (project_id, name) values (p, 'viewer label');
    raise exception 'FAIL viewer label';
  exception when insufficient_privilege then null; end;
  begin
    perform public.restore_revision(v_first_edit);
    raise exception 'FAIL viewer restore_revision';
  exception when insufficient_privilege then null; end;
  select content into t from public.project_files where id = main_id;
  if t <> 'edit three' then raise exception 'FAIL viewer restore_revision changed the file'; end if;
  results := array_append(results, 'viewers can read history but not restore or label');

  -------------------------------------------------------------------- Ben, editor
  perform set_config('role', 'postgres', true);
  update public.project_members set role = 'editor' where project_id = p and user_id = ben;
  perform set_config('role', 'authenticated', true);
  insert into public.project_labels (project_id, name) values (p, 'Ben label') returning id into v_label2;
  n := public.restore_label(v_label);
  if n <> 2 then raise exception 'FAIL editor restore_label'; end if;
  delete from public.project_labels where id = v_label;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL editor deleted a label'; end if;
  results := array_append(results, 'editors can label and restore; only owners remove labels');

  -------------------------------------------------------------------- purge keeps history blobs
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', json_build_object('sub', ana, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  update public.projects set main_file = 'main.tex' where id = p;
  update public.project_files set deleted_at = now() where id = img_id;
  perform set_config('session_replication_role', 'replica', true);  -- skip triggers to backdate
  update public.project_files set deleted_at = now() - interval '31 days' where id = img_id;
  perform set_config('session_replication_role', 'origin', true);
  update public.project_blobs set created_at = now() - interval '2 days' where project_id = p;
  perform private.purge_binned_files();
  select count(*) into n from public.project_files where id = img_id;
  if n <> 0 then raise exception 'FAIL purge file'; end if;
  select count(*) into n from public.project_blobs where project_id = p and sha256 = v_sha;
  if n <> 1 then raise exception 'FAIL purge removed a blob history needs'; end if;
  perform set_config('role', 'authenticated', true);
  n := public.restore_label(v_label);
  select count(*) into n from public.project_files where project_id = p and path = 'figures/a.png' and deleted_at is null and blob_sha = v_sha;
  if n <> 1 then raise exception 'FAIL purged file not brought back'; end if;
  results := array_append(results, 'purged files come back from a label; their blobs are kept');

  -------------------------------------------------------------------- copy and templates
  p2 := public.copy_project(p, 'Copy of Ana');
  select count(*) into n from public.project_files where project_id = p2 and deleted_at is null;
  if n <> 2 then raise exception 'FAIL copy files: %', n; end if;
  select count(*) into n from public.project_blobs where project_id = p2 and sha256 = v_sha;
  if n <> 1 then raise exception 'FAIL copy blobs'; end if;
  select count(*) into n from public.file_revisions where project_id = p2 and action = 'create';
  if n <> 2 then raise exception 'FAIL copy history'; end if;
  p2 := public.create_project_from_files('From template', 'xelatex', 'paper.tex',
    '[{"path":"paper.tex","content":"x"},{"path":"refs.bib","content":"@misc{a,title={A}}"}]'::jsonb);
  select count(*) into n from public.project_files where project_id = p2;
  if n <> 2 then raise exception 'FAIL template files (starter skipped?): %', n; end if;
  begin
    perform public.create_project_from_files('Bad', 'pdflatex', 'missing.tex', '[{"path":"a.tex","content":"x"}]'::jsonb);
    raise exception 'FAIL template without main';
  exception when sqlstate '22023' then null; end;
  results := array_append(results, 'copies and templates carry files, blobs and a fresh history');

  -------------------------------------------------------------------- 2FA
  perform set_config('role', 'postgres', true);
  insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
  values (gen_random_uuid(), ana, 'test', 'totp', 'verified', now(), now(), 'x');
  perform set_config('role', 'authenticated', true);
  select count(*) into n from public.file_revisions where project_id = p;
  if n <> 0 then raise exception 'FAIL aal1 reads history with 2FA on'; end if;
  begin
    perform public.restore_label(v_label);
    raise exception 'FAIL aal1 restore_label';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', ana, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  select count(*) into n from public.file_revisions where project_id = p;
  if n = 0 then raise exception 'FAIL aal2 cannot read history'; end if;
  results := array_append(results, '2FA accounts: history needs a 2-step session');

  raise exception 'ROLLBACK_OK % checks passed: %', array_length(results, 1), array_to_string(results, ' | ');
end;
$$;
