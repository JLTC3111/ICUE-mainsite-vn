begin;

insert into auth.users(id,email) values
  ('00000000-0000-4000-8000-000000009401','dm-receipts-a@example.invalid'),
  ('00000000-0000-4000-8000-000000009402','dm-receipts-b@example.invalid'),
  ('00000000-0000-4000-8000-000000009403','dm-receipts-outsider@example.invalid');
update public.profiles set role = 'member' where id = '00000000-0000-4000-8000-000000009401';
update public.profiles set role = 'author' where id = '00000000-0000-4000-8000-000000009402';
update public.profiles set role = 'admin' where id = '00000000-0000-4000-8000-000000009403';

-- Existing permissive Realtime policies cannot expose or publish DM signals.
create policy test_allow_other_broadcast_reads on realtime.messages for select to authenticated using (true);
create policy test_allow_other_broadcast_writes on realtime.messages for insert to authenticated with check (true);

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009401',true);
select set_config('test.dm',public.room_chat_direct('00000000-0000-4000-8000-000000009402')->'room'->>'id',true);
select set_config('test.other_dm',public.room_chat_direct('00000000-0000-4000-8000-000000009403')->'room'->>'id',true);
select set_config('test.msg1',public.room_chat_send(current_setting('test.dm')::uuid,gen_random_uuid(),
  '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"First incoming"}]}]}')->'message'->>'id',true);
select set_config('test.msg2',public.room_chat_send(current_setting('test.dm')::uuid,gen_random_uuid(),
  '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Second incoming"}]}]}')->'message'->>'id',true);
select set_config('test.foreign_msg',public.room_chat_send(current_setting('test.other_dm')::uuid,gen_random_uuid(),
  '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Other thread"}]}]}')->'message'->>'id',true);
select public.room_chat_dm_signal(current_setting('test.dm')::uuid,gen_random_uuid(),1,'typing');
do $$ declare r uuid:=current_setting('test.dm')::uuid; s jsonb; begin
  s := public.room_chat_dm_sync(r);
  assert s->'state'->>'unread_count' = '0', 'Own sends do not count as unread';
  assert jsonb_typeof(s->'messages'->0->'id') = 'string';
  assert jsonb_array_length(s->'messages') = 2;
  assert (select count(*) from public.room_chat_dm_state where room_id = r) = 1, 'Only the caller inbox row is visible';
  begin perform public.room_chat_dm_read(r,current_setting('test.msg1')::bigint);
    assert false, 'A sender cannot acknowledge their own message';
  exception when no_data_found then null; end;
  begin
    insert into realtime.messages(topic,extension,payload) values ('icue-dm:'||auth.uid(),'broadcast','{}');
    assert false, 'A client cannot impersonate the DM signal RPC';
  exception when insufficient_privilege then null; end;
end $$;

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009402',true);
select set_config('realtime.topic','icue-dm:00000000-0000-4000-8000-000000009402',true);
do $$
declare
  r uuid := current_setting('test.dm')::uuid;
  first_id bigint := current_setting('test.msg1')::bigint;
  second_id bigint := current_setting('test.msg2')::bigint;
  s jsonb;
begin
  assert (select payload->>'sender_id' from realtime.messages where event = 'dm_signal') = '00000000-0000-4000-8000-000000009401';
  s := public.room_chat_dm_sync(r);
  assert s->'state'->>'unread_count' = '2' and s->'state'->>'first_unread_id' = first_id::text;
  s := public.room_chat_dm_read(r, first_id);
  assert s->>'unread_count' = '1' and s->>'first_unread_id' = second_id::text;
  assert public.room_chat_dm_read(r, first_id) = s, 'Duplicate device receipt is a no-op';
  begin perform public.room_chat_dm_read(r,current_setting('test.foreign_msg')::bigint);
    assert false, 'A foreign ID cannot move the cursor';
  exception when no_data_found then null; end;
end $$;

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009401',true);
do $$ declare r uuid := current_setting('test.dm')::uuid; s jsonb; begin
  s := public.room_chat_dm_sync(r)->'state';
  assert s->>'peer_read_id' = current_setting('test.msg1');
  perform public.room_chat_edit(r,current_setting('test.msg2')::bigint,
    '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Edited unread"}]}]}');
  assert public.room_chat_dm_sync(r,(s->>'message_version')::bigint)->'messages'->0->'document'->'content'->0->'content'->0->>'text' = 'Edited unread';
  perform public.room_chat_delete(r,current_setting('test.msg2')::bigint);
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009402',true);
do $$ declare s jsonb; begin
  s := public.room_chat_dm_sync(current_setting('test.dm')::uuid)->'state';
  assert s->>'unread_count' = '0' and s->'first_unread_id' = 'null'::jsonb, 'Erased unread content leaves the badge';
end $$;

-- Catch-up and an intermediate cursor advance have bounded work even when many
-- messages accumulated while the client was away.
reset role;
select set_config('test.baseline', (select max(message_version)::text from public.room_chat_dm_state where room_id=current_setting('test.dm')::uuid), true);
insert into icue_rooms.messages(room_id,user_id,client_id,document)
select current_setting('test.dm')::uuid,'00000000-0000-4000-8000-000000009401',gen_random_uuid(),
  '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Missed while away"}]}]}'
from generate_series(1,620);
select set_config('test.middle',(select m.id::text from icue_rooms.messages m
  where m.room_id = current_setting('test.dm')::uuid order by m.id offset 322 limit 1),true);
select set_config('test.latest',(select max(id)::text from icue_rooms.messages where room_id=current_setting('test.dm')::uuid),true);

set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009402',true);
do $$
declare
  r uuid := current_setting('test.dm')::uuid;
  middle bigint := current_setting('test.middle')::bigint;
  latest bigint := current_setting('test.latest')::bigint;
  p jsonb;
  s jsonb;
  seen integer := 0;
  cursor bigint := current_setting('test.baseline')::bigint;
begin
  p := public.room_chat_dm_sync(r);
  assert jsonb_array_length(p->'messages') = 50 and (p->>'has_more')::boolean;
  loop
    p := public.room_chat_dm_sync(r,cursor);
    assert jsonb_array_length(p->'messages') <= 50;
    assert (p->>'cursor')::bigint > cursor;
    seen := seen + jsonb_array_length(p->'messages');
    cursor := (p->>'cursor')::bigint;
    exit when not (p->>'has_newer')::boolean;
  end loop;
  assert seen = 620, 'Reconnect returns every missed ID across pages';
  s := public.room_chat_dm_read(r,middle);
  assert (s->>'last_read_id')::bigint < middle and (s->>'unread_count')::integer = 364,
    format('First bounded read towards %s returned %s', middle, s);
  s := public.room_chat_dm_read(r,middle);
  assert (s->>'last_read_id')::bigint = middle and (s->>'unread_count')::integer = 299,
    format('Resumed read towards %s returned %s', middle, s);
  s := public.room_chat_dm_read(r,latest);
  assert s->>'last_read_id' = latest::text and s->>'unread_count' = '0';
  assert public.room_chat_dm_read(r,middle) = s, 'A stale device cannot roll a cursor back';
end $$;

-- A privileged staff member outside the pair has the same denial as any outsider.
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009403',true);
select set_config('realtime.topic','icue-dm:00000000-0000-4000-8000-000000009403',true);
do $$ declare r uuid:=current_setting('test.dm')::uuid; begin
  assert not exists(select 1 from public.room_chat_dm_state where room_id=r);
  assert not exists(select 1 from realtime.messages where event = 'dm_signal');
  begin perform public.room_chat_dm_sync(r); assert false; exception when insufficient_privilege then null; end;
  begin perform public.room_chat_dm_read(r,current_setting('test.msg1')::bigint); assert false; exception when insufficient_privilege then null; end;
  begin perform public.room_chat_dm_signal(r,gen_random_uuid(),1,'online'); assert false; exception when insufficient_privilege then null; end;
end $$;

reset role;
select set_config('test.baseline', (select max(message_version)::text from public.room_chat_dm_state where room_id=current_setting('test.dm')::uuid), true);
delete from icue_rooms.messages where id=current_setting('test.latest')::bigint;
update public.profiles set role = 'customer' where id = '00000000-0000-4000-8000-000000009402';
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009402',true);
do $$ declare r uuid:=current_setting('test.dm')::uuid; begin
  assert not exists(select 1 from public.room_chat_dm_state where room_id=r), 'Revocation applies to an existing JWT';
  begin perform public.room_chat_dm_sync(r); assert false; exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000009401',true);
do $$ declare r uuid:=current_setting('test.dm')::uuid; begin
  assert public.room_chat_dm_sync(r,(current_setting('test.baseline'))::bigint)->'removed'->>0 = current_setting('test.latest');
  assert jsonb_array_length(public.room_chat_dm_sync(r)->'messages') = 50, 'The other participant keeps readable history';
  begin perform public.room_chat_dm_signal(r,gen_random_uuid(),1,'typing'); assert false; exception when insufficient_privilege then null; end;
end $$;
rollback;
