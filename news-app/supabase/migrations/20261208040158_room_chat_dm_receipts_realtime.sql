begin;

create index room_dm_unread_idx on icue_rooms.messages(room_id, user_id, id) where deleted_at is null;
create index room_internal_list_idx on icue_rooms.rooms(updated_at desc, id) where kind in ('members', 'staff');

-- One authoritative inbox row per participant. Realtime never publishes message
-- bodies or media. A hard-delete event on this table contains only its opaque key.
create table public.room_chat_dm_state (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null,
  user_id uuid not null,
  last_read_id bigint not null default 0,
  peer_read_id bigint not null default 0,
  first_unread_id bigint,
  unread_count bigint not null default 0 check (unread_count >= 0),
  message_version bigint not null default 0,
  version bigint not null default 0,
  unique (room_id, user_id),
  foreign key (room_id, user_id) references icue_rooms.participants(room_id, user_id) on delete cascade
);
create index room_dm_state_account_idx on public.room_chat_dm_state(user_id, room_id);
alter table public.room_chat_dm_state enable row level security;
revoke all on public.room_chat_dm_state from public, anon, authenticated, service_role;
grant select on public.room_chat_dm_state to authenticated;
create policy room_dm_state_read on public.room_chat_dm_state for select to authenticated
using (user_id = (select auth.uid()) and icue_rooms.can_read_activity(room_id));

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.room_chat_dm_state;
  end if;
end $$;

create sequence icue_rooms.dm_version;
revoke all on sequence icue_rooms.dm_version from public, anon, authenticated, service_role;

-- Keep only the latest version of each changed ID, including hard-delete
-- tombstones. Older unmodified messages continue to use the existing timeline.
create table icue_rooms.dm_changes (
  room_id uuid not null references icue_rooms.rooms(id) on delete cascade,
  message_id bigint not null,
  version bigint not null,
  primary key (room_id, message_id)
);
create unique index room_dm_change_page_idx on icue_rooms.dm_changes(room_id, version);
alter table icue_rooms.dm_changes enable row level security;
revoke all on icue_rooms.dm_changes from public, anon, authenticated, service_role;

-- Historic messages had no receipts. Count existing incoming messages as unread
-- until each participant actually reads them.
insert into public.room_chat_dm_state(room_id, user_id, first_unread_id, unread_count)
select p.room_id, p.user_id, unread.first_id, unread.total
from icue_rooms.rooms r join icue_rooms.participants p on p.room_id = r.id
left join icue_rooms.participants peer on peer.room_id = r.id and peer.user_id <> p.user_id
cross join lateral (
  select min(m.id) as first_id, count(*) as total from icue_rooms.messages m
  where m.room_id = p.room_id and m.user_id = peer.user_id and m.deleted_at is null
) unread
where r.kind = 'dm';

create function icue_rooms.init_dm_state() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into public.room_chat_dm_state(room_id, user_id)
  select id, new.user_id from icue_rooms.rooms where id = new.room_id and kind = 'dm';
  return null;
end $$;
create trigger room_dm_participant_state after insert on icue_rooms.participants
for each row execute function icue_rooms.init_dm_state();

create function icue_rooms.dm_state_json(s public.room_chat_dm_state) returns jsonb
language sql immutable set search_path='' as $$
  select jsonb_build_object(
    'room_id', s.room_id, 'user_id', s.user_id, 'unread_count', s.unread_count,
    'last_read_id', s.last_read_id::text, 'peer_read_id', s.peer_read_id::text,
    'first_unread_id', s.first_unread_id::text,
    'version', s.version::text, 'message_version', s.message_version::text
  );
$$;

-- Message writes and receipts share the existing per-room serialization lock.
-- Taking the lock before allocating versions keeps cursor order in commit order.
create function icue_rooms.log_dm_change(p_room_id uuid, p_message_id bigint, p_sender uuid, p_delta integer)
returns void language plpgsql set search_path='' as $$
declare v_version bigint;
begin
  perform 1 from icue_rooms.rooms where id = p_room_id for update;
  if not found then return; end if;
  v_version := nextval('icue_rooms.dm_version');
  insert into icue_rooms.dm_changes(room_id, message_id, version) values (p_room_id, p_message_id, v_version)
  on conflict (room_id, message_id) do update set version = excluded.version;
  update public.room_chat_dm_state s set
    version = v_version, message_version = v_version,
    unread_count = case when s.user_id <> p_sender and s.last_read_id < p_message_id
      then s.unread_count + p_delta else s.unread_count end,
    first_unread_id = case
      when p_delta = 1 and s.user_id <> p_sender and s.last_read_id < p_message_id then least(s.first_unread_id, p_message_id)
      when p_delta = -1 and s.user_id <> p_sender and s.first_unread_id = p_message_id then (
        select m.id from icue_rooms.messages m where m.room_id = p_room_id
          and m.user_id = p_sender and m.id > p_message_id and m.deleted_at is null order by m.id limit 1
      )
      else s.first_unread_id
    end
  where s.room_id = p_room_id;
end $$;

create or replace function icue_rooms.bump_activity() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  v_room_id uuid;
  v_message_id bigint;
  v_kind text;
  v_sender uuid;
  v_delta integer := 0;
begin
  if tg_table_name = 'reactions' then
    v_message_id := case when tg_op = 'DELETE' then old.message_id else new.message_id end;
    select room_id into v_room_id from icue_rooms.messages where id = v_message_id;
  else
    v_room_id := case when tg_op = 'DELETE' then old.room_id else new.room_id end;
  end if;

  select kind into v_kind from icue_rooms.rooms where id = v_room_id;
  if v_kind = 'dm' then
    if tg_table_name = 'messages' then
      if tg_op = 'DELETE' then
        v_message_id := old.id;
        v_sender := old.user_id;
        if old.deleted_at is null then v_delta := -1; end if;
      else
        v_message_id := new.id;
        v_sender := new.user_id;
        if tg_op = 'INSERT' and new.deleted_at is null then
          v_delta := 1;
        elsif tg_op = 'UPDATE' and old.deleted_at is null and new.deleted_at is not null then
          v_delta := -1;
        end if;
      end if;
    elsif tg_table_name = 'files' then
      v_message_id := old.message_id;
    else
      return null;
    end if;
    perform icue_rooms.log_dm_change(v_room_id, v_message_id, v_sender, v_delta);
  elsif v_kind is not null then
    insert into public.room_chat_activity as activity (room_id) values (v_room_id)
    on conflict (room_id) do update set revision = activity.revision + 1;
  end if;
  return null;
end $$;

-- Keep the existing room availability heartbeat cheap while a DM is open.
-- The full directory is fetched when its panel is opened.
create function icue_rooms.set_presence(p_status text, p_include_directory boolean) returns jsonb language plpgsql security definer set search_path='' as $$
declare a jsonb:=icue_rooms.account();
begin
 if a->>'role' not in ('member','author','manager','admin','owner') then raise insufficient_privilege using message='Chat membership required.';end if;
 if p_status is null or p_status not in ('available','busy') then raise invalid_parameter_value using message='Status must be available or busy.';end if;
 insert into icue_rooms.presence(user_id,status,seen_at) values(auth.uid(),p_status,clock_timestamp())
 on conflict(user_id) do update set status=excluded.status,seen_at=excluded.seen_at;
 if not coalesce(p_include_directory, false) then return '{}'::jsonb; end if;
 return jsonb_build_object('members',coalesce((
  select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',s.id,'display_name',s.display_name,'full_name',s.full_name,'email',s.email,'role',s.role,'status',s.presence,'alias',s.alias))
   order by case s.presence when 'available' then 0 when 'busy' then 1 else 2 end,
    coalesce(s.alias, s.full_name, case when lower(s.display_name) in ('author','customer') then null else nullif(trim(s.display_name),'') end, s.email), s.id)
  from (
   select p.id,p.display_name,nullif(trim(p.full_name),'') as full_name,nullif(trim(u.email),'') as email,p.role::text as role,x.alias,
    case when h.seen_at>clock_timestamp()-interval '45 seconds' then h.status else 'offline' end as presence
   from public.profiles p
   join auth.users u on u.id=p.id
   left join icue_rooms.presence h on h.user_id=p.id
   left join icue_rooms.aliases x on x.user_id=p.id
   where p.role::text in ('member','author','manager','admin','owner')
    and not coalesce(u.is_anonymous,false) and u.email_confirmed_at is not null and u.deleted_at is null
    and (u.banned_until is null or u.banned_until<=clock_timestamp())
  ) s
 ),'[]'::jsonb));
end $$;

create or replace function icue_rooms.set_presence(p_status text) returns jsonb
language sql security invoker set search_path='' as $$
  select icue_rooms.set_presence(p_status, true);
$$;

create function public.room_chat_presence(p_status text, p_include_directory boolean) returns jsonb
language sql security invoker set search_path='' as $$
  select icue_rooms.set_presence(p_status, p_include_directory);
$$;

revoke all on function icue_rooms.set_presence(text,boolean), public.room_chat_presence(text,boolean)
from public, anon, authenticated, service_role;
grant execute on function icue_rooms.set_presence(text,boolean), public.room_chat_presence(text,boolean) to authenticated;

create or replace function icue_rooms.room_json(p_room_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select to_jsonb(r) || case when r.kind = 'dm' then jsonb_build_object(
    'peer', (select jsonb_strip_nulls(jsonb_build_object('id', p.id, 'display_name', p.display_name,
      'full_name', nullif(trim(p.full_name), ''), 'email', nullif(trim(u.email), ''), 'alias', icue_rooms.alias_of(p.id)))
      from icue_rooms.participants x join public.profiles p on p.id = x.user_id join auth.users u on u.id = p.id
      where x.room_id = r.id and x.user_id <> auth.uid() limit 1),
    'read_only', not icue_rooms.direct_writable(r.id, auth.uid()),
    'dm_state', (select icue_rooms.dm_state_json(s) from public.room_chat_dm_state s where s.room_id = r.id and s.user_id = auth.uid())
  ) else '{}'::jsonb end
  from icue_rooms.rooms r where r.id = p_room_id;
$$;

create or replace function icue_rooms.bootstrap() returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  a jsonb := icue_rooms.account();
  v_internal boolean := a->>'role' in ('member', 'author', 'manager', 'admin', 'owner');
  v_rooms jsonb;
begin
  select coalesce(jsonb_agg(icue_rooms.room_json(r.id) order by r.updated_at desc, r.id), '[]'::jsonb) into v_rooms
  from (
    select id, updated_at from icue_rooms.rooms where v_internal and kind in ('members', 'staff')
    union all
    select r.id, r.updated_at from icue_rooms.participants p join icue_rooms.rooms r on r.id = p.room_id
    where p.user_id = auth.uid() and (r.kind = 'customers' or (v_internal and r.kind = 'dm'))
  ) r;
  return jsonb_build_object('account', a, 'rooms', v_rooms, 'can_manage', icue_rooms.can_manage(),
    'alias', case when v_internal then icue_rooms.alias_state(auth.uid()) end, 'dm_realtime', v_internal);
end $$;

create function icue_rooms.dm_sync(p_room_id uuid, p_since bigint, p_before bigint) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_state public.room_chat_dm_state;
  v_result jsonb;
begin
  perform icue_rooms.authorize(p_room_id);
  select * into v_state from public.room_chat_dm_state where room_id = p_room_id and user_id = auth.uid();
  if not found then raise insufficient_privilege using message = 'Direct conversation unavailable.'; end if;
  if p_since < 0 or (p_before is not null and (p_before <= 0 or p_since is not null)) then
    raise invalid_parameter_value using message = 'Invalid message cursor.';
  end if;

  if p_since is null then
    with candidates as materialized (
      select id from icue_rooms.messages
      where room_id = p_room_id and (p_before is null or id < p_before)
      order by id desc limit 51
    ), page as (
      select id, icue_rooms.message_json(id) || jsonb_build_object('id', id::text) as body
      from candidates order by id desc limit 50
    )
    select jsonb_build_object('messages', coalesce(jsonb_agg(body order by id) filter (where body is not null), '[]'::jsonb),
      'has_more', (select count(*) > 50 from candidates), 'cursor', v_state.message_version::text)
    into v_result from page;
  else
    with candidates as materialized (
      select message_id, version from icue_rooms.dm_changes
      where room_id = p_room_id and version > p_since order by version limit 51
    ), page as (
      select message_id, version, icue_rooms.message_json(message_id) || jsonb_build_object('id', message_id::text) as body
      from candidates order by version limit 50
    )
    select jsonb_build_object(
      'messages', coalesce(jsonb_agg(body order by message_id) filter (where body is not null), '[]'::jsonb),
      'removed', coalesce(jsonb_agg(message_id::text) filter (where body is null), '[]'::jsonb),
      'has_newer', (select count(*) > 50 from candidates),
      'cursor', coalesce(max(version), v_state.message_version)::text)
    into v_result from page;
  end if;
  return v_result || jsonb_build_object('state', icue_rooms.dm_state_json(v_state));
end $$;

create function icue_rooms.dm_read(p_room_id uuid, p_message_id bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  v_state public.room_chat_dm_state;
  v_sender uuid;
  v_remaining bigint;
  v_first bigint;
  v_consumed bigint;
  v_checkpoint bigint;
  v_version bigint;
begin
  perform icue_rooms.authorize(p_room_id);
  perform 1 from icue_rooms.rooms where id = p_room_id and kind = 'dm' for update;
  if not found then raise insufficient_privilege using message = 'Direct conversation unavailable.'; end if;
  perform icue_rooms.authorize(p_room_id);
  select * into v_state from public.room_chat_dm_state where room_id = p_room_id and user_id = auth.uid();
  select user_id into v_sender from icue_rooms.messages where room_id = p_room_id and id = p_message_id and user_id <> auth.uid();
  if v_state.id is null or v_sender is null then
    raise no_data_found using message = 'Incoming message unavailable.';
  end if;
  if p_message_id <= v_state.last_read_id then return icue_rooms.dm_state_json(v_state); end if;

  -- Most reads are near the end. Count at most 257 rows. For a large
  -- intermediate jump, consume at most 256 and return the actual checkpoint.
  select count(*), min(id) into v_remaining, v_first from (
    select id from icue_rooms.messages where room_id = p_room_id and user_id = v_sender
      and id > p_message_id and deleted_at is null order by id limit 257
  ) tail;
  v_checkpoint := p_message_id;
  if v_remaining = 257 then
    select count(*), max(id) into v_consumed, v_checkpoint from (
      select id from icue_rooms.messages where room_id = p_room_id and user_id = v_sender
        and id > v_state.last_read_id and id <= p_message_id and deleted_at is null order by id limit 256
    ) head;
    if v_consumed < 256 then v_checkpoint := p_message_id; end if;
    v_remaining := v_state.unread_count - v_consumed;
    select id into v_first from icue_rooms.messages where room_id = p_room_id and user_id = v_sender
      and id > v_checkpoint and deleted_at is null order by id limit 1;
  end if;

  v_version := nextval('icue_rooms.dm_version');
  update public.room_chat_dm_state set last_read_id = v_checkpoint, unread_count = v_remaining,
    first_unread_id = v_first, version = v_version where id = v_state.id returning * into v_state;
  update public.room_chat_dm_state set peer_read_id = greatest(peer_read_id, v_checkpoint), version = v_version
    where room_id = p_room_id and user_id = v_sender;
  return icue_rooms.dm_state_json(v_state);
end $$;

-- Private Broadcast join permissions are cached. Send ephemeral events to the
-- peer's account topic only after a fresh conversation authorization. Clients
-- cannot write into this namespace even if another app has a broad policy.
create policy room_dm_broadcast_receive on realtime.messages for select to authenticated
using (extension = 'broadcast' and topic = (select realtime.topic()) and topic = 'icue-dm:' || (select auth.uid())::text);
create policy room_dm_broadcast_isolation on realtime.messages as restrictive for select to anon, authenticated
using (
  (coalesce((select realtime.topic()), '') not like 'icue-dm:%' and coalesce(topic, '') not like 'icue-dm:%')
  or (extension = 'broadcast' and topic = (select realtime.topic()) and topic = 'icue-dm:' || (select auth.uid())::text)
);
create policy room_dm_broadcast_server_only on realtime.messages as restrictive for insert to anon, authenticated
with check (coalesce((select realtime.topic()), '') not like 'icue-dm:%' and coalesce(topic, '') not like 'icue-dm:%');

create function icue_rooms.dm_signal(p_room_id uuid, p_device_id uuid, p_sequence integer, p_kind text) returns void
language plpgsql security definer set search_path='' as $$
declare v_peer uuid;
begin
  perform icue_rooms.authorize(p_room_id, true);
  if p_device_id is null or p_sequence is null or p_sequence < 1 or p_kind is null
    or p_kind not in ('join', 'online', 'leave', 'typing', 'stop_typing') then
    raise invalid_parameter_value using message = 'Invalid direct message signal.';
  end if;
  select p.user_id into v_peer from icue_rooms.rooms r join icue_rooms.participants p on p.room_id = r.id
  where r.id = p_room_id and r.kind = 'dm' and p.user_id <> auth.uid() and icue_rooms.active_internal(p.user_id);
  if not found then raise insufficient_privilege using message = 'Direct conversation unavailable.'; end if;
  perform realtime.send(jsonb_build_object('room_id', p_room_id, 'sender_id', auth.uid(),
    'device_id', p_device_id, 'sequence', p_sequence, 'kind', p_kind, 'sent_at', clock_timestamp()),
    'dm_signal', 'icue-dm:' || v_peer::text, true);
end $$;

create function public.room_chat_dm_sync(p_room_id uuid, p_since bigint default null, p_before bigint default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  select icue_rooms.dm_sync(p_room_id, p_since, p_before);
$$;
create function public.room_chat_dm_read(p_room_id uuid, p_message_id bigint)
returns jsonb language sql security invoker set search_path='' as $$
  select icue_rooms.dm_read(p_room_id, p_message_id);
$$;
create function public.room_chat_dm_signal(p_room_id uuid, p_device_id uuid, p_sequence integer, p_kind text)
returns void language sql security invoker set search_path='' as $$
  select icue_rooms.dm_signal(p_room_id, p_device_id, p_sequence, p_kind);
$$;

revoke all on function icue_rooms.init_dm_state(), icue_rooms.dm_state_json(public.room_chat_dm_state),
  icue_rooms.log_dm_change(uuid,bigint,uuid,integer), icue_rooms.dm_sync(uuid,bigint,bigint),
  icue_rooms.dm_read(uuid,bigint), icue_rooms.dm_signal(uuid,uuid,integer,text),
  public.room_chat_dm_sync(uuid,bigint,bigint), public.room_chat_dm_read(uuid,bigint), public.room_chat_dm_signal(uuid,uuid,integer,text)
from public, anon, authenticated, service_role;
grant execute on function icue_rooms.dm_sync(uuid,bigint,bigint), icue_rooms.dm_read(uuid,bigint),
  icue_rooms.dm_signal(uuid,uuid,integer,text), public.room_chat_dm_sync(uuid,bigint,bigint),
  public.room_chat_dm_read(uuid,bigint), public.room_chat_dm_signal(uuid,uuid,integer,text) to authenticated;

commit;
