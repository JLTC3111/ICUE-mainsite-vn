begin;

insert into auth.users(id, email) values
  ('00000000-0000-4000-8000-000000009301', 'room-actions-a@example.invalid'),
  ('00000000-0000-4000-8000-000000009302', 'room-actions-b@example.invalid'),
  ('00000000-0000-4000-8000-000000009303', 'room-actions-outsider@example.invalid');
update public.profiles set role = 'manager' where id = '00000000-0000-4000-8000-000000009301';
update public.profiles set role = 'member' where id = '00000000-0000-4000-8000-000000009302';

select set_config('test.room', '00000000-0000-4000-8000-000000009311', true);
select set_config('test.other', '00000000-0000-4000-8000-000000009312', true);
insert into icue_rooms.rooms(id, name, kind) values
  (current_setting('test.room')::uuid, 'Private room', 'customers'),
  (current_setting('test.other')::uuid, 'Other private room', 'customers');
insert into icue_rooms.participants(room_id, user_id)
select r.id, u.id from icue_rooms.rooms r cross join auth.users u
where r.id in (current_setting('test.room')::uuid, current_setting('test.other')::uuid)
  and u.id in ('00000000-0000-4000-8000-000000009301', '00000000-0000-4000-8000-000000009302');

do $$ begin
  assert not has_table_privilege('authenticated', 'icue_rooms.reactions', 'select');
  assert not has_table_privilege('authenticated', 'public.room_chat_activity', 'update');
  assert not has_table_privilege('anon', 'public.room_chat_activity', 'select');
  assert not has_function_privilege('anon', 'public.room_chat_set_reaction(uuid,bigint,text,boolean)', 'execute');
  assert not has_function_privilege('authenticated', 'icue_rooms.message_quote(uuid,bigint)', 'execute');
  assert exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'room_chat_activity');
  assert not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'icue_rooms');
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000009301', true);
select set_config('test.original', public.room_chat_send(current_setting('test.room')::uuid, gen_random_uuid(),
  '{"type":"doc","content":[{"type":"bulletList","content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"Pri","marks":[{"type":"bold"}]},{"type":"text","text":"vate original"}]}]}]}]}')->'message'->>'id', true);
select set_config('test.other_message', public.room_chat_send(current_setting('test.other')::uuid, gen_random_uuid(),
  '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Other room secret"}]}]}')->'message'->>'id', true);
select set_config('test.dm', public.room_chat_direct('00000000-0000-4000-8000-000000009302')->'room'->>'id', true);
select set_config('test.dm_message', public.room_chat_send(current_setting('test.dm')::uuid, gen_random_uuid(),
  '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Existing direct message"}]}]}')->'message'->>'id', true);

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000009302', true);
do $$
declare
  r uuid := current_setting('test.room')::uuid;
  original bigint := current_setting('test.original')::bigint;
  other_message bigint := current_setting('test.other_message')::bigint;
  dm uuid := current_setting('test.dm')::uuid;
  dm_message bigint := current_setting('test.dm_message')::bigint;
  client uuid := gen_random_uuid();
  body jsonb := '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"New reply"}]}]}';
  reply jsonb;
begin
  reply := public.room_chat_send(r, client, body, '{}', original)->'message';
  perform set_config('test.reply', reply->>'id', true);
  perform set_config('test.client', client::text, true);
  perform set_config('test.body', body::text, true);
  assert reply->>'reply_to_id' = original::text;
  assert reply->'quote'->>'text' = 'Private original';
  assert reply->'document' = body;
  assert (public.room_chat_send(r, client, body, '{}', original)->'message'->>'id') = reply->>'id';
  begin perform public.room_chat_send(r, client, body);
    assert false, 'A retry cannot change its original message';
  exception when invalid_parameter_value then null; end;
  begin perform public.room_chat_send(r, gen_random_uuid(), body, '{}', other_message);
    assert false, 'Membership in both rooms cannot authorize cross-room replies';
  exception when no_data_found then null; end;
  begin perform public.room_chat_send(dm, gen_random_uuid(), body, '{}', dm_message);
    assert false, 'The Phase 1 reply API is scoped to rooms';
  exception when insufficient_privilege then null; end;
  begin perform public.room_chat_set_reaction(dm, dm_message, 'heart', true);
    assert false, 'The Phase 1 reaction API is scoped to rooms';
  exception when insufficient_privilege then null; end;
  assert not exists (select 1 from public.room_chat_activity where room_id = dm);
end $$;

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000009301', true);
do $$
declare
  r uuid := current_setting('test.room')::uuid;
  original bigint := current_setting('test.original')::bigint;
  version bigint;
begin
  perform public.room_chat_set_reaction(r, original, 'heart', true);
  select revision into version from public.room_chat_activity where room_id = r;
  assert version is not null;
  perform public.room_chat_set_reaction(r, original, 'heart', true);
  assert (select revision = version from public.room_chat_activity where room_id = r), 'Idempotent retry does not create an event';
end $$;

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000009302', true);
do $$
declare
  r uuid := current_setting('test.room')::uuid;
  original bigint := current_setting('test.original')::bigint;
  version bigint;
begin
  assert public.room_chat_messages(r)->'messages'->0->'reactions' = '[{"emoji":"heart","count":1,"mine":false}]'::jsonb;
  perform public.room_chat_set_reaction(r, original, 'heart', true);
  assert public.room_chat_messages(r)->'messages'->0->'reactions' = '[{"emoji":"heart","count":2,"mine":true}]'::jsonb;
  select revision into version from public.room_chat_activity where room_id = r;
  perform public.room_chat_set_reaction(r, original, 'heart', false);
  assert (select revision > version from public.room_chat_activity where room_id = r), 'A removal updates the RLS-checked signal';
  perform public.room_chat_set_reaction(r, original, 'heart', false);
  assert public.room_chat_messages(r)->'messages'->0->'reactions' = '[{"emoji":"heart","count":1,"mine":false}]'::jsonb;
  begin perform public.room_chat_set_reaction(r, original, 'unsupported', true);
    assert false;
  exception when invalid_parameter_value then null; end;
  begin perform public.room_chat_set_reaction(current_setting('test.other')::uuid, original, 'heart', false);
    assert false;
  exception when insufficient_privilege then null; end;
end $$;

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000009303', true);
do $$
declare
  r uuid := current_setting('test.room')::uuid;
  original bigint := current_setting('test.original')::bigint;
begin
  assert not exists (select 1 from public.room_chat_activity where room_id = r), 'The Realtime SELECT policy denies outsiders';
  begin perform public.room_chat_messages(r);
    assert false;
  exception when insufficient_privilege then null; end;
  begin perform public.room_chat_set_reaction(r, original, 'heart', true);
    assert false;
  exception when insufficient_privilege then null; end;
  begin perform public.room_chat_set_reaction(r, original, 'heart', false);
    assert false;
  exception when insufficient_privilege then null; end;
end $$;

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000009301', true);
do $$
declare
  r uuid := current_setting('test.room')::uuid;
  original bigint := current_setting('test.original')::bigint;
begin
  perform public.room_chat_members(r, '00000000-0000-4000-8000-000000009302', 'remove');
  perform public.room_chat_archive(r, true);
  assert public.room_chat_messages(r)->'messages'->0->'reactions' = '[{"emoji":"heart","count":1,"mine":true}]'::jsonb;
  begin perform public.room_chat_set_reaction(r, original, 'heart', false);
    assert false, 'Archived conversations are read-only';
  exception when insufficient_privilege then null; end;
  perform public.room_chat_archive(r, false);
  perform public.room_chat_edit(r, original, '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Edited original"}]}]}');
  assert public.room_chat_messages(r)->'messages'->1->'quote'->>'text' = 'Edited original';
  perform public.room_chat_delete(r, original);
  assert public.room_chat_messages(r)->'messages'->0->'reactions' = '[]'::jsonb;
  assert public.room_chat_messages(r)->'messages'->1->'quote' = 'null'::jsonb;
  assert public.room_chat_messages(r)->'messages'->1->>'reply_to_id' = original::text;
  begin perform public.room_chat_send(r, gen_random_uuid(), current_setting('test.body')::jsonb, '{}', original);
    assert false, 'A deleted message cannot become a new reply target';
  exception when no_data_found then null; end;
end $$;

reset role;
delete from icue_rooms.messages where id = current_setting('test.original')::bigint;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000009301', true);
do $$ begin
  assert public.room_chat_messages(current_setting('test.room')::uuid)->'messages'->0->'quote' = 'null'::jsonb;
  assert public.room_chat_messages(current_setting('test.room')::uuid)->'messages'->0->>'reply_to_id' = current_setting('test.original');
end $$;

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000009302', true);
do $$ begin
  assert not exists (select 1 from public.room_chat_activity where room_id = current_setting('test.room')::uuid), 'Revocation applies to an existing session';
  begin perform public.room_chat_messages(current_setting('test.room')::uuid);
    assert false;
  exception when insufficient_privilege then null; end;
end $$;

rollback;
