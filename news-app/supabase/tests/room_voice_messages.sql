begin;

insert into auth.users(id,email) values
  ('00000000-0000-4000-8000-000000009611','voice-sender@example.invalid'),
  ('00000000-0000-4000-8000-000000009612','voice-reader@example.invalid'),
  ('00000000-0000-4000-8000-000000009613','voice-outsider@example.invalid');
update public.profiles set role = 'member' where id in (
  '00000000-0000-4000-8000-000000009611','00000000-0000-4000-8000-000000009612');
update public.profiles set role = 'admin' where id = '00000000-0000-4000-8000-000000009613';

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009611',true);
select set_config('test.voice_room', public.room_chat_direct('00000000-0000-4000-8000-000000009612')->'room'->>'id', true);
select set_config('test.voice_client', gen_random_uuid()::text, true);
select set_config('test.voice_hash', encode(sha256(convert_to('stage','UTF8')),'hex'), true);
select set_config('test.voice_clean_hash', encode(sha256(convert_to('verified','UTF8')),'hex'), true);
do $$
declare room_id uuid := current_setting('test.voice_room')::uuid; digest text := current_setting('test.voice_hash');
begin
  assert not has_function_privilege('authenticated','public.room_chat_media_voice_prepare(uuid,uuid,text,text,integer,smallint[])','execute');
  assert not has_function_privilege('anon','public.room_chat_media_voice_prepare(uuid,uuid,text,text,integer,smallint[])','execute');
  begin
    perform public.room_chat_media_begin(room_id,gen_random_uuid(),'note.webm','audio/webm','voice',1000001,digest);
    assert false, 'Voice transport caps files at one million bytes';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.room_chat_media_begin(room_id,gen_random_uuid(),'note.mp3','audio/mpeg','voice',5,digest);
    assert false, 'Playable output cannot use the input interface';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.room_chat_file_reserve(room_id,gen_random_uuid(),'note.mp3','audio/mpeg',5,digest);
    assert false, 'Legacy reservations cannot bypass voice verification';
  exception when invalid_parameter_value then null; end;
end $$;
select set_config('test.voice_upload', public.room_chat_media_begin(current_setting('test.voice_room')::uuid,
  current_setting('test.voice_client')::uuid,'voice-message.webm','audio/webm','voice',5,current_setting('test.voice_hash'))->>'upload_id',true);
select public.room_chat_media_append(current_setting('test.voice_room')::uuid,current_setting('test.voice_upload')::uuid,0,'c3RhZ2U=');
select set_config('test.voice_token', public.room_chat_media_claim_upload(current_setting('test.voice_room')::uuid,
  current_setting('test.voice_upload')::uuid)->>'token',true);
reset role;

set local role service_role;
do $$
declare upload_id uuid := current_setting('test.voice_upload')::uuid; token uuid := current_setting('test.voice_token')::uuid;
  digest text := current_setting('test.voice_clean_hash');
begin
  begin
    perform public.room_chat_media_voice_prepare(upload_id,token,'dmVyaWZpZWQ=',digest,60001,array_fill(20::smallint,array[48]));
    assert false, 'The trusted manifest enforces duration';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.room_chat_media_voice_prepare(upload_id,token,'dmVyaWZpZWQ=',digest,1000,array_fill(101::smallint,array[48]));
    assert false, 'Waveform values must be bounded';
  exception when invalid_parameter_value then null; end;
  assert public.room_chat_media_voice_prepare(upload_id,token,'dmVyaWZpZWQ=',digest,1000,array_fill(20::smallint,array[48]))
    ->>'path' = current_setting('test.voice_room') || '/' || upload_id::text || '.mp3';
  perform public.room_chat_media_release(upload_id,token);
end $$;
reset role;
set local role authenticated;
select set_config('test.voice_claim', public.room_chat_media_claim_upload(current_setting('test.voice_room')::uuid,
  current_setting('test.voice_upload')::uuid)::text,true);
do $$ begin
  assert current_setting('test.voice_claim')::jsonb->>'bytes' = 'dmVyaWZpZWQ=', 'A retry resumes the verified bytes';
end $$;
reset role;

insert into storage.objects(bucket_id,name,metadata,version)
select bucket_id,object_key,jsonb_build_object('size',size),gen_random_uuid()::text
from icue_rooms.media_objects where upload_id = current_setting('test.voice_upload')::uuid;
select public.room_chat_media_complete(current_setting('test.voice_upload')::uuid,
  (current_setting('test.voice_claim')::jsonb->>'token')::uuid,(
    select s.id from storage.objects s where s.name = current_setting('test.voice_claim')::jsonb->>'path'
  ),null);
do $$ begin
  assert (select voice_bytes is null from icue_rooms.media_uploads where id = current_setting('test.voice_upload')::uuid);
  assert (select not public and 'audio/mpeg' = any(allowed_mime_types) from storage.buckets where id = 'room-chat');
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009612',true);
do $$ begin
  begin
    perform public.room_chat_file_download(current_setting('test.voice_room')::uuid,current_setting('test.voice_upload')::uuid);
    assert false, 'The partner cannot read an unsent draft';
  exception when insufficient_privilege then null; end;
  begin
    perform public.room_chat_send(current_setting('test.voice_room')::uuid,gen_random_uuid(),'{"type":"doc","content":[]}',
      array[current_setting('test.voice_upload')::uuid]);
    assert false, 'The partner cannot attach another person''s recording';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009611',true);
do $$
declare r uuid := current_setting('test.voice_room')::uuid; c uuid := current_setting('test.voice_client')::uuid;
  f uuid := current_setting('test.voice_upload')::uuid; sent jsonb; quoted jsonb;
  body jsonb := '{"type":"doc","content":[]}';
begin
  quoted := public.room_chat_send(r,gen_random_uuid(),'{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Original"}]}]}')->'message';
  sent := public.room_chat_send(r,c,body,array[f],(quoted->>'id')::bigint)->'message';
  assert sent->'quote'->>'text' = 'Original';
  assert sent->'files'->0->>'voice_duration_ms' = '1000' and jsonb_array_length(sent->'files'->0->'voice_waveform') = 48;
  assert public.room_chat_send(r,c,body,array[f],(quoted->>'id')::bigint)->'message'->>'id' = sent->>'id';
  perform set_config('test.voice_message',sent->>'id',true);
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009612',true);
do $$
declare r uuid := current_setting('test.voice_room')::uuid; m bigint := current_setting('test.voice_message')::bigint; state jsonb; reply jsonb;
begin
  state := public.room_chat_dm_sync(r);
  assert state->'state'->>'unread_count' = '2';
  assert public.room_chat_file_download(r,current_setting('test.voice_upload')::uuid)->>'mime' = 'audio/mpeg';
  perform public.room_chat_set_reaction(r,m,'heart',true);
  perform public.room_chat_set_reaction(r,m,'heart',true);
  state := public.room_chat_dm_sync(r,(state->>'cursor')::bigint);
  assert state->'state'->>'unread_count' = '2';
  assert state->'messages'->0->'reactions'->0->>'count' = '1';
  reply := public.room_chat_send(r,gen_random_uuid(),'{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Heard"}]}]}','{}',m);
  assert reply->'message'->'quote'->>'kind' = 'voice';
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009613',true);
do $$ begin
  begin perform public.room_chat_file_download(current_setting('test.voice_room')::uuid,current_setting('test.voice_upload')::uuid);
    assert false, 'Admin outside the DM cannot get voice bytes';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

update public.profiles set role = 'customer' where id = '00000000-0000-4000-8000-000000009611';
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009611',true);
do $$ begin
  begin perform public.room_chat_file_download(current_setting('test.voice_room')::uuid,current_setting('test.voice_upload')::uuid);
    assert false, 'Demotion revokes the sender''s audio access';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009612',true);
do $$ begin
  assert public.room_chat_file_download(current_setting('test.voice_room')::uuid,current_setting('test.voice_upload')::uuid)->>'mime' = 'audio/mpeg';
end $$;
reset role;

update public.profiles set role = 'member' where id = '00000000-0000-4000-8000-000000009611';
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009611',true);
select public.room_chat_delete_file(current_setting('test.voice_room')::uuid,current_setting('test.voice_upload')::uuid);
reset role;
do $$
declare record_id bigint;
begin
  select id into record_id from icue_rooms.media_objects where upload_id = current_setting('test.voice_upload')::uuid;
  assert (select phase = 'detached' from icue_rooms.media_objects where id = record_id);
  assert icue_rooms.media_hold(record_id,true,'test','recover recording');
  perform icue_rooms.media_verify();
  assert (select phase = 'detached' from icue_rooms.media_objects where id = record_id);
  assert not (select permanent_removal from icue_rooms.media_policy where singleton);
  assert icue_rooms.media_removal_claim(record_id) is null;
  assert icue_rooms.media_hold(record_id,false,'test','release recording');
end $$;
set local role authenticated;
select public.room_chat_media_restore(current_setting('test.voice_room')::uuid,current_setting('test.voice_upload')::uuid);
reset role;
do $$ begin
  assert (select phase = 'referenced' from icue_rooms.media_objects where upload_id = current_setting('test.voice_upload')::uuid);
end $$;

rollback;
