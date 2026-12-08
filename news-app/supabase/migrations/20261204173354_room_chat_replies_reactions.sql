begin;

-- Keep the reference even if the original is later erased or removed. Only the
-- checked send function can set it, and quote reads are scoped to the same room.
alter table icue_rooms.messages add column reply_to_id bigint;

create table icue_rooms.reactions (
  message_id bigint not null references icue_rooms.messages(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  emoji text not null check (emoji in ('thumbs_up', 'heart', 'laugh', 'celebrate', 'eyes')),
  primary key (message_id, user_id, emoji)
);
create index room_reactions_user_idx on icue_rooms.reactions(user_id);
alter table icue_rooms.reactions enable row level security;
revoke all on icue_rooms.reactions from public, anon, authenticated, service_role;

-- Realtime sends invalidations through INSERT/UPDATE, which each recheck RLS.
-- Reaction deletes bump the same row. No message or reaction data is published.
-- If a room itself is removed, the activity row's DELETE key is an opaque UUID.
create table public.room_chat_activity (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null unique references icue_rooms.rooms(id) on delete cascade,
  revision bigint not null default 1
);
alter table public.room_chat_activity enable row level security;
revoke all on public.room_chat_activity from public, anon, authenticated, service_role;
grant select on public.room_chat_activity to authenticated;

create function icue_rooms.can_read_activity(p_room_id uuid) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
  perform icue_rooms.authorize(p_room_id);
  return true;
exception when insufficient_privilege then
  return false;
end $$;

create policy room_activity_read on public.room_chat_activity for select to authenticated
using (icue_rooms.can_read_activity(room_id));

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.room_chat_activity;
  end if;
end $$;

create function icue_rooms.bump_activity() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  v_room_id uuid;
  v_message_id bigint;
begin
  if tg_table_name = 'reactions' then
    v_message_id := case when tg_op = 'DELETE' then old.message_id else new.message_id end;
    select room_id into v_room_id from icue_rooms.messages where id = v_message_id;
  else
    v_room_id := case when tg_op = 'DELETE' then old.room_id else new.room_id end;
  end if;

  insert into public.room_chat_activity as activity (room_id)
  select id from icue_rooms.rooms where id = v_room_id and kind <> 'dm'
  on conflict (room_id) do update set revision = activity.revision + 1;
  return null;
end $$;

create trigger room_message_activity after insert or update or delete on icue_rooms.messages
for each row execute function icue_rooms.bump_activity();
create trigger room_reaction_activity after insert or delete on icue_rooms.reactions
for each row execute function icue_rooms.bump_activity();
create trigger room_file_activity after delete on icue_rooms.files
for each row when (old.message_id is not null) execute function icue_rooms.bump_activity();

create function icue_rooms.message_quote(p_room_id uuid, p_id bigint) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object(
    'id', m.id::text, 'display_name', p.display_name, 'alias', icue_rooms.alias_of(m.user_id),
    'full_name', case when icue_rooms.alias_of(m.user_id) is not null then nullif(trim(p.full_name), '') end,
    'text', snippet.body,
    'kind', case
      when exists (select 1 from icue_rooms.files f where f.message_id = m.id and f.state = 'ready') then 'attachment'
      when m.document @? '$.content[*] ? (@.type == "sticker")' then 'sticker'
    end
  )
  from icue_rooms.messages m
  join public.profiles p on p.id = m.user_id
  cross join lateral (
    select nullif(left(btrim(regexp_replace(string_agg(line.body, ' ' order by p_ord), '[[:space:]]+', ' ', 'g')), 160), '') as body
    from jsonb_path_query(m.document, 'strict $.** ? (@.type == "paragraph")') with ordinality as paragraphs(node, p_ord)
    cross join lateral (
      select string_agg(word->>'text', '' order by w_ord) as body
      from jsonb_array_elements(coalesce(paragraphs.node->'content', '[]'::jsonb)) with ordinality as words(word, w_ord)
    ) line
  ) snippet
  where m.room_id = p_room_id and m.id = p_id and m.deleted_at is null;
$$;

create function icue_rooms.message_reactions(p_id bigint) returns jsonb
language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(to_jsonb(summary) order by summary.emoji), '[]'::jsonb)
  from (
    select emoji, count(*) as count, bool_or(user_id = auth.uid()) as mine
    from icue_rooms.reactions where message_id = p_id
    group by emoji
  ) summary;
$$;

create or replace function icue_rooms.message_json(p_id bigint) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'id', m.id, 'client_id', m.client_id, 'user_id', m.user_id, 'display_name', p.display_name,
    'alias', icue_rooms.alias_of(m.user_id),
    'full_name', case when icue_rooms.alias_of(m.user_id) is not null then nullif(trim(p.full_name), '') end,
    'document', case when m.deleted_at is null then m.document else '{"type":"doc","content":[]}'::jsonb end,
    'created_at', m.created_at, 'edited_at', m.edited_at, 'deleted_at', m.deleted_at,
    'files', case when m.deleted_at is null then coalesce((
      select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'mime', f.mime, 'size', f.size) order by f.created_at, f.id)
      from icue_rooms.files f where f.message_id = m.id and f.state = 'ready'
    ), '[]'::jsonb) else '[]'::jsonb end,
    'reply_to_id', case when m.deleted_at is null then m.reply_to_id::text end,
    'quote', case when m.deleted_at is null and m.reply_to_id is not null then icue_rooms.message_quote(m.room_id, m.reply_to_id) end,
    'reactions', case when m.deleted_at is null then icue_rooms.message_reactions(m.id) else '[]'::jsonb end
  )
  from icue_rooms.messages m join public.profiles p on p.id = m.user_id where m.id = p_id;
$$;

create or replace function icue_rooms.read_messages(p_room_id uuid, p_before bigint default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  v_page jsonb;
begin
  perform icue_rooms.authorize(p_room_id);
  -- Read the page and its revision in the same database snapshot.
  with page as (
    select id from icue_rooms.messages
    where room_id = p_room_id and (p_before is null or id < p_before)
    order by id desc limit 50
  ), summary as (
    select coalesce(jsonb_agg(icue_rooms.message_json(id) order by id), '[]'::jsonb) as messages, min(id) as first_id
    from page
  )
  select jsonb_build_object(
    'messages', messages,
    'has_more', exists (select 1 from icue_rooms.messages where room_id = p_room_id and id < first_id),
    'revision', (select revision::text from public.room_chat_activity where room_id = p_room_id)
  ) into v_page from summary;
  return v_page;
end $$;

create function icue_rooms.send(p_room_id uuid, p_client_id uuid, p_document jsonb, p_files uuid[], p_reply_to_id bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_id bigint;
  v_document jsonb;
  v_reply_to_id bigint;
  v_files uuid[];
  v_ready_count integer;
  v_text integer;
begin
  perform icue_rooms.authorize(p_room_id, true);
  if p_client_id is null or p_files is null or cardinality(p_files) > 5 or array_position(p_files, null) is not null
    or cardinality(p_files) <> (select count(distinct x) from unnest(p_files) x)
  then raise invalid_parameter_value using message = 'Invalid message or files.'; end if;
  v_text := icue_rooms.validate_document(p_document);
  if v_text = 0 and cardinality(p_files) = 0 then
    raise invalid_parameter_value using message = 'Message is empty.';
  end if;

  perform 1 from public.profiles where id = auth.uid() for update;
  perform 1 from icue_rooms.rooms where id = p_room_id for update;
  perform icue_rooms.authorize(p_room_id, true);
  select id, document, reply_to_id into v_id, v_document, v_reply_to_id
  from icue_rooms.messages where room_id = p_room_id and user_id = auth.uid() and client_id = p_client_id;
  if v_id is not null then
    select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_files from icue_rooms.files where message_id = v_id;
    if v_document <> p_document or v_reply_to_id is distinct from p_reply_to_id
      or v_files <> (select coalesce(array_agg(x order by x), '{}'::uuid[]) from unnest(p_files) x)
    then raise invalid_parameter_value using message = 'Retry payload does not match.'; end if;
    return jsonb_build_object('message', icue_rooms.message_json(v_id));
  end if;

  if p_reply_to_id is not null then
    if exists (select 1 from icue_rooms.rooms where id = p_room_id and kind = 'dm') then
      raise insufficient_privilege using message = 'Room replies unavailable.';
    end if;
    perform 1 from icue_rooms.messages
    where room_id = p_room_id and id = p_reply_to_id and deleted_at is null for key share;
    if not found then raise no_data_found using message = 'Original message unavailable.'; end if;
  end if;
  if (select count(*) from icue_rooms.messages where user_id = auth.uid() and created_at > clock_timestamp() - interval '1 minute') >= 30
  then raise program_limit_exceeded using message = 'Please wait before sending more messages.'; end if;

  perform 1 from icue_rooms.files where id = any(p_files) for update;
  select count(*) into v_ready_count from icue_rooms.files where id = any(p_files) and room_id = p_room_id and user_id = auth.uid()
    and state = 'ready' and message_id is null and created_at > clock_timestamp() - interval '1 hour';
  if v_ready_count <> cardinality(p_files) then raise insufficient_privilege using message = 'Files unavailable.'; end if;
  insert into icue_rooms.messages (room_id, user_id, client_id, document, reply_to_id)
  values (p_room_id, auth.uid(), p_client_id, p_document, p_reply_to_id) returning id into v_id;
  update icue_rooms.files set message_id = v_id where id = any(p_files);
  update icue_rooms.rooms set updated_at = clock_timestamp() where id = p_room_id;
  return jsonb_build_object('message', icue_rooms.message_json(v_id));
end $$;

create or replace function icue_rooms.send(p_room_id uuid, p_client_id uuid, p_document jsonb, p_files uuid[] default '{}')
returns jsonb language sql security invoker set search_path='' as $$
  select icue_rooms.send(p_room_id, p_client_id, p_document, p_files, null::bigint);
$$;

create function public.room_chat_send(p_room_id uuid, p_client_id uuid, p_document jsonb, p_files uuid[], p_reply_to_id bigint)
returns jsonb language sql security invoker set search_path='' as $$
  select icue_rooms.send(p_room_id, p_client_id, p_document, p_files, p_reply_to_id);
$$;

create function icue_rooms.set_reaction(p_room_id uuid, p_message_id bigint, p_emoji text, p_active boolean)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform icue_rooms.authorize(p_room_id, true);
  if p_emoji is null or p_emoji not in ('thumbs_up', 'heart', 'laugh', 'celebrate', 'eyes') or p_active is null
  then raise invalid_parameter_value using message = 'Invalid reaction.'; end if;

  perform 1 from public.profiles where id = auth.uid() for update;
  perform 1 from icue_rooms.rooms where id = p_room_id for update;
  perform icue_rooms.authorize(p_room_id, true);
  if exists (select 1 from icue_rooms.rooms where id = p_room_id and kind = 'dm') then
    raise insufficient_privilege using message = 'Room reactions unavailable.';
  end if;
  perform 1 from icue_rooms.messages where room_id = p_room_id and id = p_message_id and deleted_at is null for key share;
  if not found then raise insufficient_privilege using message = 'Message unavailable.'; end if;

  if p_active then
    insert into icue_rooms.reactions(message_id, user_id, emoji)
    values (p_message_id, auth.uid(), p_emoji) on conflict do nothing;
  else
    delete from icue_rooms.reactions where message_id = p_message_id and user_id = auth.uid() and emoji = p_emoji;
  end if;
end $$;

create function public.room_chat_set_reaction(p_room_id uuid, p_message_id bigint, p_emoji text, p_active boolean)
returns void language sql security invoker set search_path='' as $$
  select icue_rooms.set_reaction(p_room_id, p_message_id, p_emoji, p_active);
$$;

revoke all on function icue_rooms.can_read_activity(uuid), icue_rooms.bump_activity(),
  icue_rooms.message_quote(uuid,bigint), icue_rooms.message_reactions(bigint),
  icue_rooms.send(uuid,uuid,jsonb,uuid[],bigint), icue_rooms.set_reaction(uuid,bigint,text,boolean),
  public.room_chat_send(uuid,uuid,jsonb,uuid[],bigint), public.room_chat_set_reaction(uuid,bigint,text,boolean)
from public, anon, authenticated, service_role;

grant execute on function icue_rooms.can_read_activity(uuid),
  icue_rooms.send(uuid,uuid,jsonb,uuid[],bigint), icue_rooms.set_reaction(uuid,bigint,text,boolean),
  public.room_chat_send(uuid,uuid,jsonb,uuid[],bigint), public.room_chat_set_reaction(uuid,bigint,text,boolean)
to authenticated;

commit;
