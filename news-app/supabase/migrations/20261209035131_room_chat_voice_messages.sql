begin;

-- Voice uses the existing private bucket, upload leases and attachment manifest.
alter table icue_rooms.media_uploads drop constraint media_uploads_mode_check;
alter table icue_rooms.media_uploads add constraint media_uploads_mode_check
  check (mode in ('optimized', 'original', 'video', 'voice') and (mode <> 'voice' or size <= 1000000));
alter table icue_rooms.media_uploads
  add column voice_bytes bytea,
  add column voice_sha256 text,
  add column voice_duration_ms integer,
  add column voice_waveform smallint[],
  add constraint media_uploads_voice_check check (
    (voice_bytes is null or (mode = 'voice' and octet_length(voice_bytes) between 1 and 1000000 and voice_sha256 is not null))
    and (voice_duration_ms is null or (mode = 'voice' and voice_duration_ms between 100 and 60000
      and cardinality(voice_waveform) = 48 and voice_waveform is not null))
  );
alter table icue_rooms.files drop constraint files_mime_check;
alter table icue_rooms.files add constraint files_mime_check check (
  mime in ('image/png','image/jpeg','image/webp','video/mp4')
  or (mime = 'audio/mpeg' and media_managed and size <= 1000000)
);
update storage.buckets set allowed_mime_types = array_append(allowed_mime_types, 'audio/mpeg')
where id = 'room-chat' and not ('audio/mpeg' = any(allowed_mime_types));

create or replace function icue_rooms.media_file_json(f icue_rooms.files) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_strip_nulls(jsonb_build_object('id', f.id, 'name', f.name, 'mime', f.mime, 'size', f.size,
    'thumbnail_width', f.thumbnail_width, 'thumbnail_height', f.thumbnail_height,
    'original', u.mode = 'original', 'recoverable', case when f.media_managed then true end,
    'voice_duration_ms', u.voice_duration_ms, 'voice_waveform', u.voice_waveform))
  from (values (f.id)) as attachment(id)
  left join icue_rooms.media_uploads u on f.media_managed and u.id = attachment.id;
$$;

create or replace function icue_rooms.media_upload_json(u icue_rooms.media_uploads) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('upload_id', u.id, 'offset', u.received, 'state', u.state,
    'file', case when u.state = 'ready' or (u.mode = 'voice' and u.state = 'attached') then (select icue_rooms.media_file_json(f) from icue_rooms.files f where f.id = u.id and f.state = 'ready') end);
$$;

create or replace function icue_rooms.media_begin(p_room_id uuid, p_client_id uuid, p_name text, p_mime text, p_mode text, p_size integer, p_sha256 text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare u icue_rooms.media_uploads; v_ext text;
begin
  perform icue_rooms.authorize(p_room_id, true);
  v_ext := lower(substring(p_name from '\.([a-zA-Z0-9]+)$'));
  if p_client_id is null or p_name is null or char_length(p_name) not between 1 and 180 or p_name ~ '[[:cntrl:]/\\]'
    or v_ext is null or p_size is null or p_size not between 1 and 4194304 or p_sha256 is null or p_sha256 !~ '^[a-f0-9]{64}$'
    or p_mode is null or p_mime is null or not (
      (p_mode = 'video' and p_mime = 'video/mp4' and v_ext = 'mp4')
      or (p_mode = 'voice' and p_size <= 1000000 and (p_mime,v_ext) in
        (('audio/webm','webm'),('audio/ogg','ogg'),('audio/mp4','m4a')))
      or (p_mode in ('original', 'optimized') and (
        (p_mime = 'image/jpeg' and v_ext in ('jpg', 'jpeg')) or (p_mime = 'image/webp' and v_ext = 'webp')
        or (p_mode = 'original' and p_mime = 'image/png' and v_ext = 'png')
      ))
    ) or (p_mode = 'optimized' and p_size > 512000)
  then raise invalid_parameter_value using message = 'Unsupported upload.'; end if;

  perform 1 from public.profiles where id = auth.uid() for update;
  perform 1 from icue_rooms.rooms where id = p_room_id for update;
  perform icue_rooms.authorize(p_room_id, true);
  select * into u from icue_rooms.media_uploads where room_id = p_room_id and user_id = auth.uid() and client_id = p_client_id for update;
  if found then
    if (u.name,u.mime,u.mode,u.size,u.sha256) is distinct from (p_name,p_mime,p_mode,p_size,p_sha256)
    then raise unique_violation using message = 'Upload payload does not match.'; end if;
    if u.state = 'cancelled' or exists (
      select 1 from icue_rooms.media_objects where upload_id = u.id
        and (phase in ('pending_removal', 'removed') or hold_at is not null)
    ) then raise invalid_parameter_value using message = 'Upload unavailable.'; end if;
    if u.state = 'attached' then return icue_rooms.media_upload_json(u); end if;
    if u.state = 'expired' then
      if (select coalesce(sum(size), 0) from icue_rooms.media_uploads
          where user_id = auth.uid() and state in ('open', 'ready') and lease_until > clock_timestamp()) + p_size > 33554432
      then raise program_limit_exceeded using message = 'Too many pending uploads.'; end if;
      update icue_rooms.media_objects set phase = 'pending_upload', inactive_at = null, verified_at = null,
        verified_from = null, attempts = 0, retry_at = null where upload_id = u.id;
      update icue_rooms.media_uploads set state = case when exists (
        select 1 from icue_rooms.files where id = u.id and state = 'ready'
      ) then 'ready' else 'open' end, finish_attempts = 0 where id = u.id returning * into u;
    end if;
    update icue_rooms.media_uploads set lease_until = clock_timestamp() + interval '1 hour'
      where id = u.id returning * into u;
    return icue_rooms.media_upload_json(u);
  end if;

  perform icue_rooms.file_authorize(p_room_id);
  if (select coalesce(sum(size), 0) from icue_rooms.media_uploads
      where user_id = auth.uid() and state in ('open', 'ready') and lease_until > clock_timestamp()) + p_size > 33554432
  then raise program_limit_exceeded using message = 'Too many pending uploads.'; end if;
  insert into icue_rooms.media_uploads(room_id, user_id, client_id, name, mime, mode, size, sha256)
    values(p_room_id, auth.uid(), p_client_id, p_name, p_mime, p_mode, p_size, p_sha256) returning * into u;
  return icue_rooms.media_upload_json(u);
end $$;

create or replace function icue_rooms.media_claim_upload(p_room_id uuid, p_upload_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u icue_rooms.media_uploads;
begin
  perform icue_rooms.authorize(p_room_id, true);
  select * into u from icue_rooms.media_uploads where id = p_upload_id and room_id = p_room_id and user_id = auth.uid() for update;
  if not found then raise insufficient_privilege using message = 'Upload unavailable.'; end if;
  if u.state in ('ready', 'attached') then return icue_rooms.media_upload_json(u); end if;
  if u.state <> 'open' or u.lease_until <= clock_timestamp() or u.received <> u.size
  then raise invalid_parameter_value using message = 'Upload is incomplete.'; end if;
  if u.finish_until > clock_timestamp() then raise unique_violation using message = 'Upload finalization is in progress.'; end if;
  if u.finish_attempts >= 6 then raise program_limit_exceeded using message = 'Upload retry limit reached.'; end if;
  update icue_rooms.media_uploads set finish_token = gen_random_uuid(), finish_until = clock_timestamp() + interval '2 minutes',
    finish_attempts = finish_attempts + 1 where id = u.id returning * into u;
  if u.voice_bytes is not null then
    return icue_rooms.media_upload_json(u) || jsonb_build_object('token', u.finish_token,
      'mode', u.mode, 'voice_ready', true, 'bytes', encode(u.voice_bytes, 'base64'), 'voice_sha256', u.voice_sha256,
      'path', (select path from icue_rooms.files where id = u.id and state = 'reserved'));
  end if;
  return icue_rooms.media_upload_json(u) || jsonb_build_object('token', u.finish_token,
    'name', u.name, 'mime', u.mime, 'mode', u.mode, 'size', u.size, 'sha256', u.sha256,
    'bytes', (select encode(string_agg(bytes, ''::bytea order by position), 'base64') from icue_rooms.media_parts where upload_id = u.id));
end $$;

create or replace function icue_rooms.media_prepare(p_upload_id uuid, p_token uuid, p_size integer, p_sha256 text,
    p_thumb_size integer, p_thumb_sha256 text, p_width integer, p_height integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u icue_rooms.media_uploads; f icue_rooms.files; thumb icue_rooms.media_objects; v_key text;
begin
  select * into u from icue_rooms.media_uploads where id = p_upload_id;
  if not found then raise insufficient_privilege; end if;
  perform 1 from icue_rooms.rooms where id = u.room_id for update;
  select * into u from icue_rooms.media_uploads where id = p_upload_id for update;
  if u.state <> 'open' or p_token is null or u.finish_token is distinct from p_token or u.finish_until <= clock_timestamp()
    or not icue_rooms.media_writable(u.room_id, u.user_id)
  then raise insufficient_privilege using message = 'Upload unavailable.'; end if;
  if p_size is null or p_size not between 1 and 4194304 or p_sha256 is null or p_sha256 !~ '^[a-f0-9]{64}$'
    or (u.mode not in ('video', 'voice') and (u.size <> p_size or u.sha256 <> p_sha256))
    or (u.mode = 'voice' and (u.voice_bytes is null or octet_length(u.voice_bytes) is distinct from p_size
      or u.voice_sha256 is distinct from p_sha256))
    or (u.mode in ('video', 'voice') and (p_thumb_size is not null or p_thumb_sha256 is not null or p_width is not null or p_height is not null))
    or (u.mode not in ('video', 'voice') and (p_thumb_size is null or p_thumb_size not between 1 and 61440
      or p_thumb_sha256 is null or p_thumb_sha256 !~ '^[a-f0-9]{64}$'
      or p_width is null or p_width not between 1 and 480 or p_height is null or p_height not between 1 and 480))
  then raise invalid_parameter_value using message = 'Invalid media manifest.'; end if;

  v_key := u.room_id::text || '/' || u.id::text;
  select * into f from icue_rooms.files where id = u.id;
  select * into thumb from icue_rooms.media_objects where upload_id = u.id and variant = 'thumbnail';
  if f.id is not null then
    if (f.size,f.sha256,f.thumbnail_width,f.thumbnail_height,thumb.size,thumb.sha256)
      is distinct from (p_size,p_sha256,p_width,p_height,p_thumb_size,p_thumb_sha256)
    then raise unique_violation using message = 'Prepared bytes differ from the reservation.'; end if;
  else
    if coalesce((select sum(size) from icue_rooms.files where room_id = u.room_id and not media_managed), 0)
      + coalesce((select sum(bytes) from icue_rooms.media_inventory
        where scope = u.room_id::text and phase not in ('removed', 'recovery_hold')), 0)
      + p_size + coalesce(p_thumb_size, 0) > 209715200
    then raise program_limit_exceeded using message = 'Room file limit reached.'; end if;
    insert into icue_rooms.files(id, room_id, user_id, client_id, name, mime, size, sha256, path, media_managed, thumbnail_width, thumbnail_height)
      values(u.id, u.room_id, u.user_id, u.id,
        case when u.mode = 'voice' then 'voice-message.mp3' else u.name end,
        case when u.mode = 'voice' then 'audio/mpeg' else u.mime end, p_size, p_sha256,
        v_key || '.' || case when u.mode = 'voice' then 'mp3' else lower(substring(u.name from '\.([a-zA-Z0-9]+)$')) end,
        true, p_width, p_height) returning * into f;
    insert into icue_rooms.media_objects(object_key, upload_id, room_id, variant, phase, size, sha256, mime)
      values(f.path, u.id, u.room_id, 'file', 'pending_upload', f.size, f.sha256, f.mime);
    if p_thumb_size is not null then
      insert into icue_rooms.media_objects(object_key, upload_id, room_id, variant, phase, size, sha256, mime)
        values(v_key || '.thumb.webp', u.id, u.room_id, 'thumbnail', 'pending_upload', p_thumb_size, p_thumb_sha256, 'image/webp')
        returning * into thumb;
    end if;
  end if;
  return jsonb_build_object('path', f.path, 'thumbnail_path', thumb.object_key);
end $$;

-- Only the native verifier can checkpoint playable media. Reuse the existing
-- lease and manifest reservation so storage retries use the same encoded bytes.
create function icue_rooms.media_voice_prepare(p_upload_id uuid, p_token uuid, p_bytes text, p_sha256 text,
    p_duration_ms integer, p_waveform smallint[]) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u icue_rooms.media_uploads; v_bytes bytea;
begin
  select * into u from icue_rooms.media_uploads where id = p_upload_id and mode = 'voice';
  if not found then raise insufficient_privilege; end if;
  perform 1 from icue_rooms.rooms where id = u.room_id for update;
  select * into u from icue_rooms.media_uploads where id = p_upload_id for update;
  if u.state <> 'open' or p_token is null or u.finish_token is distinct from p_token or u.finish_until <= clock_timestamp()
    or not icue_rooms.media_writable(u.room_id, u.user_id)
  then raise insufficient_privilege using message = 'Upload unavailable.'; end if;
  if p_bytes is null or length(p_bytes) > 1333336 or p_duration_ms is null or p_duration_ms not between 100 and 60000
    or p_waveform is null or array_ndims(p_waveform) is distinct from 1 or cardinality(p_waveform) <> 48
    or array_position(p_waveform, null) is not null
    or exists (select 1 from unnest(p_waveform) as level where level not between 0 and 100)
  then raise invalid_parameter_value using message = 'Invalid voice recording.'; end if;
  v_bytes := decode(p_bytes, 'base64');
  if octet_length(v_bytes) not between 1 and 1000000 or encode(sha256(v_bytes), 'hex') is distinct from p_sha256
  then raise invalid_parameter_value using message = 'Invalid voice file.'; end if;
  if u.voice_sha256 is not null and (u.voice_sha256,u.voice_duration_ms,u.voice_waveform)
    is distinct from (p_sha256,p_duration_ms,p_waveform)
  then raise unique_violation using message = 'Voice recording does not match the reservation.'; end if;
  update icue_rooms.media_uploads set voice_bytes = v_bytes, voice_sha256 = p_sha256,
    voice_duration_ms = p_duration_ms, voice_waveform = p_waveform where id = u.id;
  return icue_rooms.media_prepare(p_upload_id, p_token, octet_length(v_bytes), p_sha256, null, null, null, null);
end $$;

create function public.room_chat_media_voice_prepare(p_upload_id uuid, p_token uuid, p_bytes text, p_sha256 text,
    p_duration_ms integer, p_waveform smallint[]) returns jsonb
language sql security invoker set search_path='' as $$
  select icue_rooms.media_voice_prepare(p_upload_id, p_token, p_bytes, p_sha256, p_duration_ms, p_waveform);
$$;
revoke all on function icue_rooms.media_voice_prepare(uuid,uuid,text,text,integer,smallint[]),
  public.room_chat_media_voice_prepare(uuid,uuid,text,text,integer,smallint[]) from public, anon, authenticated, service_role;
grant execute on function icue_rooms.media_voice_prepare(uuid,uuid,text,text,integer,smallint[]),
  public.room_chat_media_voice_prepare(uuid,uuid,text,text,integer,smallint[]) to service_role;

create or replace function icue_rooms.media_complete(p_upload_id uuid, p_token uuid, p_file_id uuid, p_thumbnail_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare u icue_rooms.media_uploads; o icue_rooms.media_objects; s storage.objects;
begin
  select * into u from icue_rooms.media_uploads where id = p_upload_id;
  if not found then raise insufficient_privilege; end if;
  perform 1 from icue_rooms.rooms where id = u.room_id for update;
  select * into u from icue_rooms.media_uploads where id = p_upload_id for update;
  if p_token is null or u.state <> 'open' or u.finish_token is distinct from p_token or u.finish_until <= clock_timestamp()
    or not icue_rooms.media_writable(u.room_id, u.user_id)
  then raise insufficient_privilege using message = 'Upload unavailable.'; end if;
  if not exists (select 1 from icue_rooms.files where id = u.id and state = 'reserved') then raise invalid_parameter_value; end if;
  for o in select * from icue_rooms.media_objects where upload_id = u.id for update loop
    select x.* into s from storage.objects x join storage.buckets b on b.id = x.bucket_id
      where x.bucket_id = o.bucket_id and x.name = o.object_key and not b.public
        and x.id = case when o.variant = 'file' then p_file_id else p_thumbnail_id end
        and to_jsonb(x)->>'archived_at' is null and coalesce(to_jsonb(x)->>'is_delete_marker', 'false') = 'false'
        and to_jsonb(x)->'metadata'->>'size' = o.size::text;
    if not found or (o.object_id is not null
      and (o.object_id,o.object_version) is distinct from (s.id,to_jsonb(s)->>'version'))
    then raise invalid_parameter_value using message = 'Storage object does not match upload.'; end if;
    update icue_rooms.media_objects set object_id = s.id, object_version = to_jsonb(s)->>'version' where id = o.id;
  end loop;
  update icue_rooms.files set state = 'ready' where id = u.id;
  delete from icue_rooms.media_parts where upload_id = u.id;
  update icue_rooms.media_uploads set state = 'ready', voice_bytes = null, finish_token = null, finish_until = null,
    lease_until = clock_timestamp() + interval '1 hour' where id = u.id returning * into u;
  return icue_rooms.media_upload_json(u);
end $$;

create or replace function icue_rooms.media_end_upload(p_upload_id uuid, p_state text) returns void
language plpgsql set search_path='' as $$
declare u icue_rooms.media_uploads;
begin
  select * into u from icue_rooms.media_uploads where id = p_upload_id for update;
  if not found or u.state in ('attached', 'cancelled') then return; end if;
  update icue_rooms.media_uploads set state = p_state, voice_bytes = null, finish_token = null, finish_until = null,
    received = case when u.state = 'ready' then u.received else 0 end where id = u.id;
  delete from icue_rooms.media_parts where upload_id = u.id;
  update icue_rooms.media_objects set phase = case when object_id is null then 'potential_orphan' else 'abandoned' end,
    inactive_at = clock_timestamp() where upload_id = u.id and phase = 'pending_upload';
end $$;

-- In DMs, replies may reference or carry voice, and reactions apply to voice.

create or replace function icue_rooms.message_quote(p_room_id uuid, p_id bigint) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object(
    'id', m.id::text, 'display_name', p.display_name, 'alias', icue_rooms.alias_of(m.user_id),
    'full_name', case when icue_rooms.alias_of(m.user_id) is not null then nullif(trim(p.full_name), '') end,
    'text', snippet.body,
    'kind', case
      when exists (select 1 from icue_rooms.files f where f.message_id = m.id and f.state = 'ready' and f.mime = 'audio/mpeg') then 'voice'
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

create or replace function icue_rooms.send(p_room_id uuid, p_client_id uuid, p_document jsonb, p_files uuid[], p_reply_to_id bigint)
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
    if exists (select 1 from icue_rooms.rooms where id = p_room_id and kind = 'dm')
      and not exists (select 1 from icue_rooms.files where room_id = p_room_id and state = 'ready' and mime = 'audio/mpeg'
        and (message_id = p_reply_to_id or (id = any(p_files) and user_id = auth.uid() and message_id is null)))
    then raise insufficient_privilege using message = 'DM replies require a voice message.'; end if;
    perform 1 from icue_rooms.messages
    where room_id = p_room_id and id = p_reply_to_id and deleted_at is null for key share;
    if not found then raise no_data_found using message = 'Original message unavailable.'; end if;
  end if;
  if (select count(*) from icue_rooms.messages where user_id = auth.uid() and created_at > clock_timestamp() - interval '1 minute') >= 30
  then raise program_limit_exceeded using message = 'Please wait before sending more messages.'; end if;

  perform 1 from icue_rooms.files where id = any(p_files) for update;
  select count(*) into v_ready_count from icue_rooms.files where id = any(p_files) and room_id = p_room_id and user_id = auth.uid()
    and state = 'ready' and message_id is null and (
      (not media_managed and created_at > clock_timestamp() - interval '1 hour')
      or (media_managed and exists (select 1 from icue_rooms.media_uploads u where u.id = files.id
        and u.state in ('ready', 'expired'))
        and not exists (select 1 from icue_rooms.media_objects o where o.upload_id = files.id
          and (o.phase not in ('pending_upload', 'abandoned', 'verified_unused') or not icue_rooms.media_storage_matches(o))))
    );
  if v_ready_count <> cardinality(p_files) then raise insufficient_privilege using message = 'Files unavailable.'; end if;
  insert into icue_rooms.messages (room_id, user_id, client_id, document, reply_to_id)
  values (p_room_id, auth.uid(), p_client_id, p_document, p_reply_to_id) returning id into v_id;
  update icue_rooms.files set message_id = v_id where id = any(p_files);
  update icue_rooms.rooms set updated_at = clock_timestamp() where id = p_room_id;
  return jsonb_build_object('message', icue_rooms.message_json(v_id));
end $$;

create or replace function icue_rooms.set_reaction(p_room_id uuid, p_message_id bigint, p_emoji text, p_active boolean)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform icue_rooms.authorize(p_room_id, true);
  if p_emoji is null or p_emoji not in ('thumbs_up', 'heart', 'laugh', 'celebrate', 'eyes') or p_active is null
  then raise invalid_parameter_value using message = 'Invalid reaction.'; end if;

  perform 1 from public.profiles where id = auth.uid() for update;
  perform 1 from icue_rooms.rooms where id = p_room_id for update;
  perform icue_rooms.authorize(p_room_id, true);
  if exists (select 1 from icue_rooms.rooms where id = p_room_id and kind = 'dm')
    and not exists (select 1 from icue_rooms.files
      where room_id = p_room_id and message_id = p_message_id and state = 'ready' and mime = 'audio/mpeg')
  then raise insufficient_privilege using message = 'DM reactions require a voice message.'; end if;
  perform 1 from icue_rooms.messages where room_id = p_room_id and id = p_message_id and deleted_at is null for key share;
  if not found then raise insufficient_privilege using message = 'Message unavailable.'; end if;

  if p_active then
    insert into icue_rooms.reactions(message_id, user_id, emoji)
    values (p_message_id, auth.uid(), p_emoji) on conflict do nothing;
  else
    delete from icue_rooms.reactions where message_id = p_message_id and user_id = auth.uid() and emoji = p_emoji;
  end if;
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
        elsif tg_op = 'UPDATE' and old.deleted_at is not null and new.deleted_at is null then
          v_delta := 1;
        end if;
      end if;
    elsif tg_table_name = 'files' then
      v_message_id := old.message_id;
    end if;
    -- Reactions reuse the participant feed without changing unread counts.
    if v_message_id is null then return null; end if;
    perform icue_rooms.log_dm_change(v_room_id, v_message_id, v_sender, v_delta);
  elsif v_kind is not null then
    insert into public.room_chat_activity as activity (room_id) values (v_room_id)
    on conflict (room_id) do update set revision = activity.revision + 1;
  end if;
  return null;
end $$;

commit;
