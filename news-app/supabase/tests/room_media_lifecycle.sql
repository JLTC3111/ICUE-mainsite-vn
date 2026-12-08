begin;

insert into auth.users(id,email) values
  ('00000000-0000-4000-8000-000000009591','media-alice@example.invalid'),
  ('00000000-0000-4000-8000-000000009592','media-bob@example.invalid'),
  ('00000000-0000-4000-8000-000000009593','media-outsider@example.invalid');
update public.profiles set role = 'member' where id in (
  '00000000-0000-4000-8000-000000009591', '00000000-0000-4000-8000-000000009592');
update public.profiles set role = 'admin' where id = '00000000-0000-4000-8000-000000009593';

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009591',true);
select set_config('test.room', public.room_chat_direct('00000000-0000-4000-8000-000000009592')->'room'->>'id', true);
select set_config('test.client', gen_random_uuid()::text, true);
select set_config('test.upload', public.room_chat_media_begin(current_setting('test.room')::uuid, current_setting('test.client')::uuid,
  'screenshot.png', 'image/png', 'original', 1048577, repeat('a',64))->>'upload_id', true);
do $$
declare r uuid := current_setting('test.room')::uuid; u uuid := current_setting('test.upload')::uuid; reply jsonb; part text;
begin
  assert not has_function_privilege('authenticated', 'public.room_chat_media_removal_claim(bigint)', 'execute');
  assert not has_function_privilege('authenticated', 'public.room_chat_media_prepare(uuid,uuid,integer,text,integer,text,integer,integer)', 'execute');
  assert not has_table_privilege('authenticated', 'icue_rooms.media_parts', 'select');
  assert public.room_chat_media_begin(r, current_setting('test.client')::uuid, 'screenshot.png', 'image/png',
    'original', 1048577, repeat('a',64))->>'upload_id' = u::text;
  begin
    perform public.room_chat_media_begin(r, current_setting('test.client')::uuid, 'another.png', 'image/png',
      'original', 1048577, repeat('a',64));
    assert false, 'A client ID cannot change its manifest';
  exception when unique_violation then null; end;
  begin perform public.room_chat_media_append(r, u, 1048576, 'YQ==');
    assert false, 'A resumable part must follow the durable cursor';
  exception when invalid_parameter_value then null; end;
  part := replace(encode(convert_to(repeat('a',1048576), 'UTF8'), 'base64'), E'\n','');
  reply := public.room_chat_media_append(r, u, 0, part);
  assert reply->>'offset' = '1048576';
  assert public.room_chat_media_append(r, u, 0, part) = reply, 'Replay after lost acknowledgement is idempotent';
  begin perform public.room_chat_media_append(r, u, 0, 'Yg==' || substr(part, 5));
    assert false, 'An altered retry cannot replace a part';
  exception when invalid_parameter_value or unique_violation then null; end;
  assert public.room_chat_media_append(r, u, 1048576, 'YQ==')->>'offset' = '1048577';
end $$;
select set_config('test.token', public.room_chat_media_claim_upload(current_setting('test.room')::uuid,
  current_setting('test.upload')::uuid)->>'token', true);
do $$ begin
  begin perform public.room_chat_media_cancel(current_setting('test.room')::uuid, current_setting('test.upload')::uuid, null);
    assert false, 'Cancellation cannot release a finalizer lease';
  exception when unique_violation then null; end;
end $$;

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009593',true);
do $$ begin
  begin perform public.room_chat_media_claim_upload(current_setting('test.room')::uuid, current_setting('test.upload')::uuid);
    assert false, 'A nonmember admin cannot claim the upload';
  exception when insufficient_privilege then null; end;
  begin perform public.room_chat_media_append(current_setting('test.room')::uuid, current_setting('test.upload')::uuid, 0, 'YQ==');
    assert false, 'A nonmember admin cannot stage data';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

update public.profiles set role = 'customer' where id = '00000000-0000-4000-8000-000000009591';
do $$ begin
  begin
    perform public.room_chat_media_prepare(current_setting('test.upload')::uuid, current_setting('test.token')::uuid,
      1048577, repeat('a',64), 123, repeat('b',64), 300, 480);
    assert false, 'Uploader revocation fences finalization even after a lease was acquired';
  exception when insufficient_privilege then null; end;
end $$;
update public.profiles set role = 'member' where id = '00000000-0000-4000-8000-000000009591';
select public.room_chat_media_prepare(current_setting('test.upload')::uuid, current_setting('test.token')::uuid,
  1048577, repeat('a',64), 123, repeat('b',64), 300, 480);
insert into storage.objects(bucket_id,name,metadata,version)
select bucket_id,object_key,jsonb_build_object('size',size),gen_random_uuid()::text
from icue_rooms.media_objects where upload_id = current_setting('test.upload')::uuid;
select set_config('test.object',(
  select o.id::text from storage.objects o join icue_rooms.media_objects m on m.object_key = o.name
  where m.upload_id = current_setting('test.upload')::uuid and m.variant = 'file'
),true);
select set_config('test.thumb',(
  select o.id::text from storage.objects o join icue_rooms.media_objects m on m.object_key = o.name
  where m.upload_id = current_setting('test.upload')::uuid and m.variant = 'thumbnail'
),true);
do $$ begin
  begin
    perform public.room_chat_media_complete(current_setting('test.upload')::uuid, current_setting('test.token')::uuid,
      gen_random_uuid(), current_setting('test.thumb')::uuid);
    assert false, 'An unexpected Storage object identity must not finalize';
  exception when invalid_parameter_value then null; end;
end $$;
select public.room_chat_media_complete(current_setting('test.upload')::uuid, current_setting('test.token')::uuid,
  current_setting('test.object')::uuid, current_setting('test.thumb')::uuid);
do $$ begin
  assert not exists (select 1 from icue_rooms.media_parts where upload_id = current_setting('test.upload')::uuid);
end $$;
-- A ready draft remains sendable after its transport lease lapses, provided
-- every object still matches and removal has not been claimed.
update icue_rooms.media_uploads set lease_until = now() - interval '1 minute' where id = current_setting('test.upload')::uuid;
select icue_rooms.cleanup_batch();
do $$ begin
  assert (select state = 'expired' from icue_rooms.media_uploads where id = current_setting('test.upload')::uuid);
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009592',true);
do $$ begin
  begin perform public.room_chat_file_download(current_setting('test.room')::uuid, current_setting('test.upload')::uuid);
    assert false, 'The peer cannot read a private draft';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009591',true);
select set_config('test.message', public.room_chat_send(current_setting('test.room')::uuid, gen_random_uuid(),
  '{"type":"doc","content":[]}', array[current_setting('test.upload')::uuid])->'message'->>'id', true);
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009592',true);
do $$ declare r uuid := current_setting('test.room')::uuid; u uuid := current_setting('test.upload')::uuid;
begin
  assert public.room_chat_file_download(r,u)->>'mime' = 'image/png';
  assert public.room_chat_media_download(r,u,true)->>'mime' = 'image/webp';
  assert public.room_chat_dm_sync(r)->'state'->>'unread_count' = '1';
  assert not exists(select 1 from storage.objects where bucket_id = 'room-chat');
  begin perform public.room_chat_delete_file(r,u);
    assert false, 'The recipient cannot detach another sender’s file';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009591',true);
do $$ declare r uuid := current_setting('test.room')::uuid; u uuid := current_setting('test.upload')::uuid;
begin
  assert public.room_chat_delete_file(r,u)->'message'->'recoverable_files'->0->>'id' = u::text;
  assert public.room_chat_delete_file(r,u)->'message'->>'deleted_at' is not null;
  assert public.room_chat_media_restore(r,u)->'message'->>'deleted_at' is null;
  assert jsonb_array_length(public.room_chat_media_restore(r,u)->'message'->'files') = 1;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009592',true);
do $$ begin
  assert public.room_chat_dm_sync(current_setting('test.room')::uuid)->'state'->>'unread_count' = '1', 'Undo preserves DM unread math';
end $$;

-- Access is rechecked after confirmation and managed objects never enter
-- the scheduled legacy deletion queue.
reset role;
update public.profiles set role = 'customer' where id = '00000000-0000-4000-8000-000000009592';
set local role authenticated;
do $$ begin
  begin perform public.room_chat_media_download(current_setting('test.room')::uuid, current_setting('test.upload')::uuid, true);
    assert false, 'Revocation invalidates previous thumbnail access';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
update public.profiles set role = 'member' where id = '00000000-0000-4000-8000-000000009592';
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009591',true);
select public.room_chat_delete_file(current_setting('test.room')::uuid,current_setting('test.upload')::uuid);
reset role;
insert into storage.objects(bucket_id,name,metadata,version) values ('room-chat','ambiguous/legacy.png','{"size":31}','v0');
select public.room_chat_media_scan_inventory();
select public.room_chat_media_verify();
select set_config('test.remove', (select id::text from icue_rooms.media_objects
  where upload_id = current_setting('test.upload')::uuid and variant = 'file'), true);
do $$ begin
  assert public.room_chat_media_removal_candidates() = '[]';
  assert public.room_chat_media_removal_claim(current_setting('test.remove')::bigint) is null;
  assert exists (select 1 from icue_rooms.media_objects where object_key = 'ambiguous/legacy.png'
    and phase = 'potential_orphan' and hold_at is not null);
  assert not exists (select 1 from icue_rooms.file_cleanup where path in (
    select object_key from icue_rooms.media_objects where upload_id = current_setting('test.upload')::uuid));
end $$;

-- Test-only approval. Age one verified object, then assert that holds,
-- version changes and a live restoration defeat pending deletion.
update icue_rooms.media_policy set permanent_removal = true, eligible_uploads_since = '2000-01-01';
update icue_rooms.media_objects set inactive_at = now() - interval '8 days' where id = current_setting('test.remove')::bigint;
do $$ declare id bigint := current_setting('test.remove')::bigint;
begin
  assert public.room_chat_media_hold(id,true,'local-test','Preserve for recovery');
  assert public.room_chat_media_removal_claim(id) is null;
  assert public.room_chat_media_hold(id,false,'local-test','Evidence reviewed');
end $$;
select public.room_chat_media_verify();
update icue_rooms.media_objects set inactive_at = now() - interval '8 days' where id = current_setting('test.remove')::bigint;
update storage.objects set version = 'unexpected' where id = current_setting('test.object')::uuid;
do $$ begin
  assert public.room_chat_media_removal_claim(current_setting('test.remove')::bigint) is null, 'Changed Storage identity is fenced';
end $$;
update storage.objects set version = (select object_version from icue_rooms.media_objects where id = current_setting('test.remove')::bigint)
  where id = current_setting('test.object')::uuid;
select public.room_chat_media_verify();
select set_config('test.delete_token',public.room_chat_media_removal_claim(current_setting('test.remove')::bigint)->>'token',true);
do $$ begin
  assert current_setting('test.delete_token') <> '';
  assert not public.room_chat_media_hold(current_setting('test.remove')::bigint,true,'local-test','Too late');
end $$;
set local role authenticated;
do $$ begin
  begin perform public.room_chat_media_restore(current_setting('test.room')::uuid,current_setting('test.upload')::uuid);
    assert false, 'Restore cannot race a claimed deletion';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
-- The catalogue mutation here only simulates a provider response in the SQL fixture.
delete from storage.objects where id = current_setting('test.object')::uuid;
do $$
declare outcome jsonb;
begin
  outcome := public.room_chat_media_removal_record(current_setting('test.delete_token')::uuid,false);
  assert outcome->>'outcome' = 'unconfirmed' and outcome->>'bytes_reclaimed' = '0';
  assert public.room_chat_media_removal_record(current_setting('test.delete_token')::uuid,true) = outcome;
  assert public.room_chat_media_removal_claim(current_setting('test.remove')::bigint) is null;
end $$;

rollback;
