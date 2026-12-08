begin;

-- New uploads use immutable, server-assigned keys in the existing private bucket.
-- Legacy file rows and the legacy cleanup queue keep their original semantics.
alter table icue_rooms.files
  add column media_managed boolean not null default false,
  add column detached_at timestamptz,
  add column thumbnail_width integer,
  add column thumbnail_height integer;
alter table icue_rooms.files drop constraint files_state_check;
alter table icue_rooms.files add constraint files_state_check
  check (state in ('reserved', 'ready') or (media_managed and state in ('detached', 'blocked')));
create index room_legacy_file_expiry on icue_rooms.files(created_at) where message_id is null and not media_managed;
alter table icue_rooms.messages add column media_emptied boolean not null default false;

create table icue_rooms.media_uploads (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null,
  user_id uuid not null,
  client_id uuid not null,
  name text not null,
  mime text not null,
  mode text not null check (mode in ('optimized', 'original', 'video')),
  size integer not null check (size between 1 and 4194304),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  received integer not null default 0 check (received >= 0 and received <= size),
  state text not null default 'open' check (state in ('open', 'ready', 'attached', 'expired', 'cancelled')),
  created_at timestamptz not null default clock_timestamp(),
  lease_until timestamptz not null default (clock_timestamp() + interval '1 hour'),
  finish_token uuid,
  finish_until timestamptz,
  finish_attempts integer not null default 0,
  unique (room_id, user_id, client_id)
);
create index room_media_upload_expiry on icue_rooms.media_uploads(lease_until, id) where state in ('open', 'ready');
create index room_media_active_account on icue_rooms.media_uploads(user_id, lease_until) where state in ('open', 'ready');
create table icue_rooms.media_parts (
  upload_id uuid not null references icue_rooms.media_uploads(id) on delete cascade,
  position integer not null,
  bytes bytea not null check (octet_length(bytes) between 1 and 1048576),
  primary key (upload_id, position)
);

-- Retained after an attachment row is removed. The managed manifest is created
-- before Storage is touched. A historical observation has no trusted upload ID.
create table icue_rooms.media_objects (
  id bigint generated always as identity primary key,
  bucket_id text not null default 'room-chat' check (bucket_id = 'room-chat'),
  object_key text not null,
  object_id uuid,
  object_version text,
  upload_id uuid references icue_rooms.media_uploads(id),
  room_id uuid,
  variant text not null check (variant in ('file', 'thumbnail', 'historical')),
  phase text not null check (phase in (
    'pending_upload', 'referenced', 'abandoned', 'detached', 'potential_orphan',
    'verified_unused', 'pending_removal', 'removed'
  )),
  size integer not null check (size >= 0),
  sha256 text check (sha256 ~ '^[a-f0-9]{64}$'),
  mime text,
  inactive_at timestamptz,
  verified_at timestamptz,
  verified_from text check (verified_from in ('abandoned', 'detached', 'potential_orphan')),
  hold_at timestamptz,
  attempts integer not null default 0,
  retry_at timestamptz,
  removal_token uuid,
  unique (bucket_id, object_key),
  unique (upload_id, variant),
  check ((variant = 'historical') = (upload_id is null))
);
create index room_media_verify_page on icue_rooms.media_objects(id)
  where phase in ('abandoned', 'detached', 'potential_orphan') and upload_id is not null and hold_at is null;
create index room_media_removal_page on icue_rooms.media_objects(id)
  where phase in ('verified_unused', 'pending_removal') and hold_at is null;
create table icue_rooms.media_inventory (
  scope text not null,
  phase text not null,
  object_count bigint not null,
  bytes bigint not null,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (scope, phase)
);
create table icue_rooms.media_jobs (
  job text primary key,
  object_cursor text not null default '',
  checked_at timestamptz
);
insert into icue_rooms.media_jobs(job) values ('inventory'), ('verify'), ('remove');
create table icue_rooms.media_policy (
  singleton boolean primary key default true check (singleton),
  permanent_removal boolean not null default false,
  eligible_uploads_since timestamptz,
  abandoned_after interval not null default interval '24 hours' check (abandoned_after >= interval '24 hours'),
  orphan_after interval not null default interval '72 hours' check (orphan_after >= interval '72 hours'),
  detached_after interval not null default interval '7 days' check (detached_after >= interval '7 days'),
  check (not permanent_removal or eligible_uploads_since is not null)
);
insert into icue_rooms.media_policy default values;
create table icue_rooms.media_removals (
  token uuid primary key,
  object_record_id bigint not null references icue_rooms.media_objects(id),
  object_id uuid not null,
  object_version text,
  started_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  outcome text not null default 'started' check (outcome in ('started', 'retry', 'unconfirmed', 'confirmed')),
  bytes_reclaimed integer not null default 0
);
create table icue_rooms.media_holds (
  id bigint generated always as identity primary key,
  object_record_id bigint not null references icue_rooms.media_objects(id),
  recorded_at timestamptz not null default clock_timestamp(),
  held boolean not null,
  actor text not null,
  reason text not null
);

do $$
declare t text;
begin
  foreach t in array array['media_uploads', 'media_parts', 'media_objects', 'media_inventory',
    'media_jobs', 'media_policy', 'media_removals', 'media_holds'] loop
    execute format('alter table icue_rooms.%I enable row level security', t);
    execute format('revoke all on icue_rooms.%I from public, anon, authenticated, service_role', t);
  end loop;
end $$;
revoke all on sequence icue_rooms.media_objects_id_seq, icue_rooms.media_holds_id_seq from public, anon, authenticated, service_role;

create function icue_rooms.media_inventory_delta(p_scope text, p_phase text, p_count integer, p_bytes integer)
returns void language sql set search_path='' as $$
  insert into icue_rooms.media_inventory as summary(scope, phase, object_count, bytes)
  values (p_scope, p_phase, p_count, p_bytes)
  on conflict (scope, phase) do update set object_count = summary.object_count + excluded.object_count,
    bytes = summary.bytes + excluded.bytes, updated_at = clock_timestamp();
$$;

create function icue_rooms.media_inventory_changed() returns trigger
language plpgsql set search_path='' as $$
declare v_scope text := coalesce(new.room_id::text, 'historical');
begin
  -- Lock counters in a consistent order when two phases change concurrently.
  if tg_op = 'UPDATE' and old.phase = new.phase and old.hold_at is not distinct from new.hold_at then return null; end if;
  if tg_op = 'UPDATE' and old.phase < new.phase then
    perform icue_rooms.media_inventory_delta(v_scope, old.phase, -1, -old.size);
    perform icue_rooms.media_inventory_delta(v_scope, new.phase, 1, new.size);
  elsif tg_op = 'UPDATE' and old.phase > new.phase then
    perform icue_rooms.media_inventory_delta(v_scope, new.phase, 1, new.size);
    perform icue_rooms.media_inventory_delta(v_scope, old.phase, -1, -old.size);
  elsif tg_op = 'INSERT' then
    perform icue_rooms.media_inventory_delta(v_scope, new.phase, 1, new.size);
  end if;
  if tg_op = 'INSERT' then
    if new.hold_at is not null then perform icue_rooms.media_inventory_delta(v_scope, 'recovery_hold', 1, new.size); end if;
  elsif old.hold_at is null and new.hold_at is not null then
    perform icue_rooms.media_inventory_delta(v_scope, 'recovery_hold', 1, new.size);
  elsif old.hold_at is not null and new.hold_at is null then
    perform icue_rooms.media_inventory_delta(v_scope, 'recovery_hold', -1, -old.size);
  end if;
  return null;
end $$;
create trigger room_media_inventory_changed after insert or update of phase, hold_at on icue_rooms.media_objects
for each row execute function icue_rooms.media_inventory_changed();

create function icue_rooms.media_writable(p_room uuid, p_user uuid) returns boolean
language sql stable set search_path='' as $$
  select exists (
    select 1 from auth.users u join public.profiles p on p.id = u.id join icue_rooms.rooms r on r.id = p_room
    where u.id = p_user and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false)
      and u.deleted_at is null and (u.banned_until is null or u.banned_until <= clock_timestamp()) and not r.archived
      and ((r.kind in ('members','staff') and p.role::text in ('member','author','manager','admin','owner'))
        or (r.kind = 'customers' and exists (select 1 from icue_rooms.participants x where x.room_id = r.id and x.user_id = u.id))
        or (r.kind = 'dm' and icue_rooms.direct_writable(r.id, u.id)))
  );
$$;

create function icue_rooms.media_storage_matches(o icue_rooms.media_objects) returns boolean
language sql stable set search_path='' as $$
  select exists (
    select 1 from storage.objects s join storage.buckets b on b.id = s.bucket_id
    where s.bucket_id = o.bucket_id and s.name = o.object_key and s.id = o.object_id
      and to_jsonb(s)->>'archived_at' is null and coalesce(to_jsonb(s)->>'is_delete_marker', 'false') = 'false'
      and (to_jsonb(s)->>'version') is not distinct from o.object_version
      and to_jsonb(s)->'metadata'->>'size' = o.size::text and not b.public
  );
$$;

create function icue_rooms.media_file_json(f icue_rooms.files) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_strip_nulls(jsonb_build_object('id', f.id, 'name', f.name, 'mime', f.mime, 'size', f.size,
    'thumbnail_width', f.thumbnail_width, 'thumbnail_height', f.thumbnail_height,
    'original', case when f.media_managed then (select u.mode = 'original' from icue_rooms.media_uploads u where u.id = f.id) end,
    'recoverable', case when f.media_managed then true end));
$$;

create function icue_rooms.media_upload_json(u icue_rooms.media_uploads) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('upload_id', u.id, 'offset', u.received, 'state', u.state,
    'file', case when u.state = 'ready' then (select icue_rooms.media_file_json(f) from icue_rooms.files f where f.id = u.id and f.state = 'ready') end);
$$;

create function icue_rooms.media_begin(p_room_id uuid, p_client_id uuid, p_name text, p_mime text, p_mode text, p_size integer, p_sha256 text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare u icue_rooms.media_uploads; v_ext text;
begin
  perform icue_rooms.authorize(p_room_id, true);
  v_ext := lower(substring(p_name from '\.([a-zA-Z0-9]+)$'));
  if p_client_id is null or p_name is null or char_length(p_name) not between 1 and 180 or p_name ~ '[[:cntrl:]/\\]'
    or v_ext is null or p_size is null or p_size not between 1 and 4194304 or p_sha256 is null or p_sha256 !~ '^[a-f0-9]{64}$'
    or p_mode is null or p_mime is null or not (
      (p_mode = 'video' and p_mime = 'video/mp4' and v_ext = 'mp4')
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

create function icue_rooms.media_append(p_room_id uuid, p_upload_id uuid, p_offset integer, p_bytes text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare u icue_rooms.media_uploads; part bytea;
begin
  perform icue_rooms.authorize(p_room_id, true);
  select * into u from icue_rooms.media_uploads where id = p_upload_id and room_id = p_room_id and user_id = auth.uid() for update;
  if not found then raise insufficient_privilege using message = 'Upload unavailable.'; end if;
  if u.state in ('ready', 'attached') then return icue_rooms.media_upload_json(u); end if;
  if u.state <> 'open' or u.lease_until <= clock_timestamp() or p_offset is null or p_offset < 0 or p_offset >= u.size
    or p_offset % 1048576 <> 0 or p_offset > u.received or p_bytes is null or length(p_bytes) > 1398104
  then raise invalid_parameter_value using message = 'Invalid upload part.'; end if;
  part := decode(p_bytes, 'base64');
  if octet_length(part) <> least(1048576, u.size - p_offset) then
    raise invalid_parameter_value using message = 'Upload part has an unexpected size.';
  end if;
  if p_offset < u.received then
    if part is distinct from (select bytes from icue_rooms.media_parts where upload_id = u.id and position = p_offset)
    then raise unique_violation using message = 'Upload part does not match.'; end if;
  else
    insert into icue_rooms.media_parts(upload_id, position, bytes) values(u.id, p_offset, part);
    update icue_rooms.media_uploads set received = p_offset + octet_length(part),
      lease_until = clock_timestamp() + interval '1 hour' where id = u.id returning * into u;
  end if;
  return icue_rooms.media_upload_json(u);
end $$;

create function icue_rooms.media_claim_upload(p_room_id uuid, p_upload_id uuid) returns jsonb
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
  return icue_rooms.media_upload_json(u) || jsonb_build_object('token', u.finish_token,
    'name', u.name, 'mime', u.mime, 'mode', u.mode, 'size', u.size, 'sha256', u.sha256,
    'bytes', (select encode(string_agg(bytes, ''::bytea order by position), 'base64') from icue_rooms.media_parts where upload_id = u.id));
end $$;

create function icue_rooms.media_prepare(p_upload_id uuid, p_token uuid, p_size integer, p_sha256 text,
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
    or (u.mode <> 'video' and (u.size <> p_size or u.sha256 <> p_sha256))
    or (u.mode = 'video' and (p_thumb_size is not null or p_thumb_sha256 is not null or p_width is not null or p_height is not null))
    or (u.mode <> 'video' and (p_thumb_size is null or p_thumb_size not between 1 and 61440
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
      values(u.id, u.room_id, u.user_id, u.id, u.name, u.mime, p_size, p_sha256,
        v_key || '.' || lower(substring(u.name from '\.([a-zA-Z0-9]+)$')), true, p_width, p_height) returning * into f;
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

create function icue_rooms.media_complete(p_upload_id uuid, p_token uuid, p_file_id uuid, p_thumbnail_id uuid) returns jsonb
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
  update icue_rooms.media_uploads set state = 'ready', finish_token = null, finish_until = null,
    lease_until = clock_timestamp() + interval '1 hour' where id = u.id returning * into u;
  return icue_rooms.media_upload_json(u);
end $$;

create function icue_rooms.media_release(p_upload_id uuid, p_token uuid) returns void
language sql security definer set search_path='' as $$
  update icue_rooms.media_uploads set finish_token = null, finish_until = null
  where id = p_upload_id and finish_token = p_token;
$$;

create function icue_rooms.media_end_upload(p_upload_id uuid, p_state text) returns void
language plpgsql set search_path='' as $$
declare u icue_rooms.media_uploads;
begin
  select * into u from icue_rooms.media_uploads where id = p_upload_id for update;
  if not found or u.state in ('attached', 'cancelled') then return; end if;
  update icue_rooms.media_uploads set state = p_state, finish_token = null, finish_until = null,
    received = case when u.state = 'ready' then u.received else 0 end where id = u.id;
  delete from icue_rooms.media_parts where upload_id = u.id;
  update icue_rooms.media_objects set phase = case when object_id is null then 'potential_orphan' else 'abandoned' end,
    inactive_at = clock_timestamp() where upload_id = u.id and phase = 'pending_upload';
end $$;

create function icue_rooms.media_cancel(p_room_id uuid, p_upload_id uuid, p_client_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare u icue_rooms.media_uploads;
begin
  perform icue_rooms.authorize(p_room_id);
  perform 1 from icue_rooms.rooms where id = p_room_id for update;
  perform icue_rooms.authorize(p_room_id);
  select * into u from icue_rooms.media_uploads where room_id = p_room_id and user_id = auth.uid()
    and (id = p_upload_id or client_id = p_client_id)
    and (p_upload_id is null or id = p_upload_id) and (p_client_id is null or client_id = p_client_id) for update;
  if not found or u.state in ('attached', 'cancelled') then return; end if;
  -- Cancel never races a provider call or deletes a referenced object.
  if u.finish_until > clock_timestamp() then raise unique_violation using message = 'Upload finalization is in progress.'; end if;
  perform icue_rooms.media_end_upload(u.id, 'cancelled');
end $$;

create function icue_rooms.media_attachment_changed() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.state = 'ready' and not exists (
    select 1 from icue_rooms.media_objects where upload_id = new.id and variant = 'file' and object_id is not null
      and phase not in ('pending_removal', 'removed')
  ) then raise insufficient_privilege using message = 'Managed storage object unavailable.'; end if;
  if new.state = 'ready' and new.message_id is not null then
    update icue_rooms.media_uploads set state = 'attached' where id = new.id;
    update icue_rooms.media_objects set phase = 'referenced', inactive_at = null, verified_at = null, verified_from = null,
      attempts = 0, retry_at = null where upload_id = new.id;
  elsif new.state = 'detached' then
    update icue_rooms.media_objects set phase = 'detached', inactive_at = new.detached_at,
      verified_at = null, verified_from = null where upload_id = new.id;
  elsif new.state = 'blocked' then
    update icue_rooms.media_objects set phase = 'potential_orphan', inactive_at = clock_timestamp(),
      hold_at = coalesce(hold_at, clock_timestamp()), verified_at = null, verified_from = null where upload_id = new.id;
  end if;
  return null;
end $$;
create trigger room_media_attachment_changed after update of message_id, state on icue_rooms.files
for each row when (new.media_managed) execute function icue_rooms.media_attachment_changed();
create trigger room_media_attachment_activity after update of state on icue_rooms.files
for each row when (new.media_managed and old.message_id is not null and old.state <> new.state)
execute function icue_rooms.bump_activity();

create or replace function icue_rooms.queue_deleted_file() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if old.media_managed then
    update icue_rooms.media_objects set phase = 'potential_orphan', inactive_at = clock_timestamp(),
      verified_at = null, verified_from = null
      where upload_id = old.id and phase not in ('pending_removal', 'removed');
  else
    insert into icue_rooms.file_cleanup(path) values(old.path) on conflict do nothing;
  end if;
  return old;
end $$;

create or replace function icue_rooms.file_discard(p_room_id uuid, p_file uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform icue_rooms.authorize(p_room_id);
  perform 1 from icue_rooms.rooms where id = p_room_id for update;
  perform icue_rooms.media_cancel(p_room_id, p_file, null);
  delete from icue_rooms.files where id = p_file and room_id = p_room_id and user_id = auth.uid()
    and message_id is null and not media_managed;
end $$;

create or replace function icue_rooms.file_reject(p_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare v_room uuid;
begin
  select room_id into v_room from icue_rooms.files where id = p_id;
  perform 1 from icue_rooms.rooms where id = v_room for update;
  update icue_rooms.files set state = 'blocked' where id = p_id and media_managed and state = 'ready';
  delete from icue_rooms.files where id = p_id and not media_managed;
end $$;

create function icue_rooms.media_download(p_room_id uuid, p_file uuid, p_thumbnail boolean)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare f icue_rooms.files; o icue_rooms.media_objects;
begin
  perform icue_rooms.authorize(p_room_id);
  select * into f from icue_rooms.files where id = p_file and room_id = p_room_id and state = 'ready'
    and ((message_id is not null and exists (select 1 from icue_rooms.messages m where m.id = message_id and m.deleted_at is null))
      or (message_id is null and user_id = auth.uid() and (
        (not media_managed and created_at > clock_timestamp() - interval '1 hour')
        or (media_managed and exists (select 1 from icue_rooms.media_uploads u where u.id = p_file
          and u.state = 'ready' and u.lease_until > clock_timestamp()))
      )));
  if not found then raise insufficient_privilege using message = 'File unavailable.'; end if;
  if f.media_managed then
    select * into o from icue_rooms.media_objects where upload_id = f.id and variant = case when p_thumbnail then 'thumbnail' else 'file' end
      and phase in ('pending_upload', 'referenced');
    if not found or not icue_rooms.media_storage_matches(o) then raise insufficient_privilege using message = 'File unavailable.'; end if;
    return jsonb_build_object('id', f.id, 'name', f.name, 'mime', o.mime, 'size', o.size, 'sha256', o.sha256,
      'path', o.object_key, 'managed', true);
  end if;
  if p_thumbnail then raise insufficient_privilege using message = 'Thumbnail unavailable.'; end if;
  return jsonb_build_object('id', f.id, 'name', f.name, 'mime', f.mime, 'size', f.size, 'sha256', f.sha256, 'path', f.path);
end $$;

create or replace function icue_rooms.file_download(p_room_id uuid, p_file uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select icue_rooms.media_download(p_room_id, p_file, false);
$$;

create function icue_rooms.media_recoverable(f icue_rooms.files) returns boolean
language sql stable set search_path='' as $$
  select f.media_managed and f.state = 'detached' and f.user_id = auth.uid()
    and exists (select 1 from icue_rooms.media_objects where upload_id = f.id and variant = 'file')
    and not exists (
      select 1 from icue_rooms.media_objects o where o.upload_id = f.id
        and (o.phase not in ('detached', 'verified_unused') or not icue_rooms.media_storage_matches(o))
    );
$$;

create or replace function icue_rooms.delete_message(p_room_id uuid, p_message_id bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare m icue_rooms.messages;
begin
  perform icue_rooms.authorize(p_room_id, true);
  if p_message_id is null then raise invalid_parameter_value using message = 'Invalid message.'; end if;
  perform 1 from public.profiles where id = auth.uid() for update;
  perform 1 from icue_rooms.rooms where id = p_room_id for update;
  perform icue_rooms.authorize(p_room_id, true);
  select * into m from icue_rooms.messages where id = p_message_id and room_id = p_room_id for update;
  if m.id is null or m.user_id is distinct from auth.uid() then raise insufficient_privilege using message = 'Message unavailable.'; end if;
  if m.deleted_at is not null then
    if m.media_emptied then update icue_rooms.messages set media_emptied = false where id = m.id; end if;
    return jsonb_build_object('message', icue_rooms.message_json(m.id));
  end if;
  if m.created_at <= clock_timestamp() - interval '24 hours' then
    raise invalid_parameter_value using message = 'The time limit for this change has passed.';
  end if;
  update icue_rooms.messages set document = '{"type":"doc","content":[]}'::jsonb, deleted_at = clock_timestamp(),
    edited_at = null, media_emptied = false where id = m.id;
  update icue_rooms.files set state = 'detached', detached_at = clock_timestamp()
    where message_id = m.id and media_managed and state = 'ready';
  delete from icue_rooms.files where message_id = m.id and not media_managed;
  return jsonb_build_object('message', icue_rooms.message_json(m.id));
end $$;

create or replace function icue_rooms.delete_message_file(p_room_id uuid, p_file uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare f icue_rooms.files; m icue_rooms.messages;
begin
  perform icue_rooms.authorize(p_room_id, true);
  if p_file is null then raise invalid_parameter_value using message = 'Invalid file.'; end if;
  perform 1 from public.profiles where id = auth.uid() for update;
  perform 1 from icue_rooms.rooms where id = p_room_id for update;
  perform icue_rooms.authorize(p_room_id, true);
  select * into f from icue_rooms.files where id = p_file and room_id = p_room_id for update;
  select * into m from icue_rooms.messages where id = f.message_id and room_id = p_room_id for update;
  if f.id is null or m.id is null or f.user_id is distinct from auth.uid() or m.user_id is distinct from auth.uid()
  then raise insufficient_privilege using message = 'File unavailable.'; end if;
  if m.deleted_at is not null or f.state = 'detached' then return jsonb_build_object('message', icue_rooms.message_json(m.id)); end if;
  if m.created_at <= clock_timestamp() - interval '24 hours' then
    raise invalid_parameter_value using message = 'The time limit for this change has passed.';
  end if;
  if f.media_managed then
    update icue_rooms.files set state = 'detached', detached_at = clock_timestamp() where id = f.id and state = 'ready';
  else
    delete from icue_rooms.files where id = f.id;
  end if;
  if icue_rooms.validate_document(m.document) = 0 and not exists (
    select 1 from icue_rooms.files where message_id = m.id and state = 'ready'
  ) then
    update icue_rooms.messages set document = '{"type":"doc","content":[]}'::jsonb, deleted_at = clock_timestamp(),
      edited_at = null, media_emptied = exists (select 1 from icue_rooms.files where message_id = m.id and state = 'detached')
      where id = m.id;
  end if;
  return jsonb_build_object('message', icue_rooms.message_json(m.id));
end $$;

create function icue_rooms.media_restore(p_room_id uuid, p_file uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare f icue_rooms.files; m icue_rooms.messages;
begin
  perform icue_rooms.authorize(p_room_id, true);
  perform 1 from public.profiles where id = auth.uid() for update;
  perform 1 from icue_rooms.rooms where id = p_room_id for update;
  perform icue_rooms.authorize(p_room_id, true);
  select * into f from icue_rooms.files where id = p_file and room_id = p_room_id and user_id = auth.uid() and media_managed for update;
  select * into m from icue_rooms.messages where id = f.message_id and room_id = p_room_id and user_id = auth.uid() for update;
  if f.id is null or m.id is null or (m.deleted_at is not null and not m.media_emptied)
  then raise insufficient_privilege using message = 'Recovery unavailable.'; end if;
  if f.state = 'ready' then return jsonb_build_object('message', icue_rooms.message_json(m.id)); end if;
  if not icue_rooms.media_recoverable(f) then raise insufficient_privilege using message = 'Recovery unavailable.'; end if;
  update icue_rooms.files set state = 'ready', detached_at = null where id = f.id;
  if m.media_emptied then
    update icue_rooms.messages set deleted_at = null, media_emptied = false where id = m.id;
  end if;
  return jsonb_build_object('message', icue_rooms.message_json(m.id));
end $$;

-- Scheduled legacy worker still handles only its original queue. Transport
-- parts are temporary database data. Expiry never removes managed Storage.
create or replace function icue_rooms.cleanup_batch() returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_id uuid;
begin
  delete from icue_rooms.files where id in (
    select id from icue_rooms.files where message_id is null and not media_managed
      and created_at <= clock_timestamp() - interval '1 hour' order by created_at limit 100 for update skip locked
  );
  for v_id in select id from icue_rooms.media_uploads where state in ('open', 'ready') and lease_until <= clock_timestamp()
    and (finish_until is null or finish_until <= clock_timestamp()) order by lease_until, id limit 25 for update skip locked
  loop
    perform icue_rooms.media_end_upload(v_id, 'expired');
  end loop;
  delete from icue_rooms.network_events where created_at < clock_timestamp() - interval '7 days';
  delete from icue_rooms.upload_attempts where created_at <= clock_timestamp() - interval '10 minutes';
  return jsonb_build_object('paths', coalesce((select jsonb_agg(path) from (
    select path from icue_rooms.file_cleanup order by created_at limit 100
  ) s), '[]'::jsonb));
end $$;

-- Inventory discovers unknown objects in bounded catalogue pages. Historical
-- entries never become removal candidates, even if a legacy link disappears.
create function icue_rooms.media_scan_inventory() returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_cursor text; v_last text; v_count integer;
begin
  select object_cursor into v_cursor from icue_rooms.media_jobs where job = 'inventory' for update;
  with page as materialized (
    select id, name, to_jsonb(s)->>'version' as version, to_jsonb(s)->'metadata'->>'size' as size
    from storage.objects s where bucket_id = 'room-chat' and name > v_cursor order by name limit 100
  ), observed as (
    insert into icue_rooms.media_objects(object_key, object_id, object_version, variant, phase, size, hold_at)
    select p.name, p.id, p.version, 'historical',
      case when exists(select 1 from icue_rooms.files where path = p.name and state = 'ready' and message_id is not null)
        then 'referenced' else 'potential_orphan' end,
      case when p.size ~ '^[0-9]{1,9}$' then p.size::integer else 0 end, clock_timestamp()
    from page p on conflict (bucket_id, object_key) do nothing
  )
  select max(name), count(*) into v_last, v_count from page;
  update icue_rooms.media_jobs set object_cursor = case when v_count < 100 then '' else v_last end,
    checked_at = clock_timestamp() where job = 'inventory';
  return jsonb_build_object('checked', v_count, 'has_more', v_count = 100);
end $$;

create function icue_rooms.media_inventory_read(p_room_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('phase', phase, 'objects', object_count, 'bytes', bytes,
    'updated_at', updated_at) order by phase), '[]'::jsonb)
  from icue_rooms.media_inventory where scope = coalesce(p_room_id::text, 'historical');
$$;

create function icue_rooms.media_unused(o icue_rooms.media_objects) returns boolean
language sql stable set search_path='' as $$
  select o.upload_id is not null and o.object_id is not null and o.hold_at is null and o.inactive_at is not null
    and not exists (
      select 1 from icue_rooms.files f where f.id = o.upload_id and f.state = 'ready'
        and f.message_id is not null
    )
    and not exists (
      select 1 from icue_rooms.media_uploads u where u.id = o.upload_id and u.state in ('open', 'ready')
        and greatest(u.lease_until, u.finish_until) > clock_timestamp()
    )
    and icue_rooms.media_storage_matches(o);
$$;

create function icue_rooms.media_verify() returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_cursor bigint; v_last bigint; id_to_check bigint; n integer := 0; verified integer := 0; o icue_rooms.media_objects;
begin
  select coalesce(nullif(object_cursor, ''), '0')::bigint into v_cursor from icue_rooms.media_jobs where job = 'verify' for update;
  for id_to_check in
    select id from icue_rooms.media_objects where id > v_cursor and upload_id is not null and hold_at is null
      and phase in ('abandoned', 'detached', 'potential_orphan') order by id limit 25
  loop
    v_last := id_to_check;
    n := n + 1;
    select * into o from icue_rooms.media_objects where id = id_to_check;
    perform 1 from icue_rooms.rooms where id = o.room_id for update skip locked;
    if not found and exists (select 1 from icue_rooms.rooms where id = o.room_id) then continue; end if;
    perform 1 from icue_rooms.media_uploads where id = o.upload_id for update skip locked;
    if not found then continue; end if;
    select * into o from icue_rooms.media_objects where id = id_to_check for update;
    if o.phase in ('abandoned', 'detached', 'potential_orphan') and icue_rooms.media_unused(o) then
      update icue_rooms.media_objects set phase = 'verified_unused', verified_from = o.phase,
        verified_at = clock_timestamp(), retry_at = null where id = o.id;
      verified := verified + 1;
    end if;
  end loop;
  update icue_rooms.media_jobs set object_cursor = case when n < 25 then '' else v_last::text end,
    checked_at = clock_timestamp() where job = 'verify';
  return jsonb_build_object('checked', n, 'verified', verified, 'has_more', n = 25);
end $$;

create function icue_rooms.media_due(o icue_rooms.media_objects, p icue_rooms.media_policy) returns boolean
language sql stable set search_path='' as $$
  select p.permanent_removal and o.hold_at is null and o.attempts < 5
    and (o.retry_at is null or o.retry_at <= clock_timestamp())
    and o.phase in ('verified_unused', 'pending_removal')
    and case o.verified_from
      when 'abandoned' then o.inactive_at + p.abandoned_after
      when 'detached' then o.inactive_at + p.detached_after
      when 'potential_orphan' then o.verified_at + p.orphan_after
    end <= clock_timestamp()
    and exists (select 1 from icue_rooms.media_uploads where id = o.upload_id and created_at >= p.eligible_uploads_since);
$$;

create function icue_rooms.media_removal_candidates() returns jsonb
language plpgsql security definer set search_path='' as $$
declare p icue_rooms.media_policy; v_cursor bigint; v_last bigint; v_count integer; v_ids jsonb;
begin
  select * into p from icue_rooms.media_policy where singleton;
  if not p.permanent_removal then return '[]'::jsonb; end if;
  select coalesce(nullif(object_cursor, ''), '0')::bigint into v_cursor
    from icue_rooms.media_jobs where job = 'remove' for update;
  with page as materialized (
    select o from icue_rooms.media_objects o where id > v_cursor and hold_at is null
      and phase in ('verified_unused', 'pending_removal') order by id limit 10
  )
  select max((o).id), count(*),
    coalesce(jsonb_agg((o).id::text order by (o).id) filter (where icue_rooms.media_due(o, p)), '[]'::jsonb)
    into v_last, v_count, v_ids from page;
  update icue_rooms.media_jobs set object_cursor = case when v_count < 10 then '' else v_last::text end,
    checked_at = clock_timestamp() where job = 'remove';
  return v_ids;
end $$;

-- Claim one exact object immediately before the supported Storage API call.
-- The durable pending-removal state fences attachments/restores during that call.
create function icue_rooms.media_removal_claim(p_id bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare o icue_rooms.media_objects; p icue_rooms.media_policy; v_token uuid := gen_random_uuid();
begin
  select * into p from icue_rooms.media_policy where singleton for share;
  if not p.permanent_removal then return null; end if;
  select * into o from icue_rooms.media_objects where id = p_id and upload_id is not null;
  if not found then return null; end if;
  perform 1 from icue_rooms.rooms where id = o.room_id for update;
  perform 1 from icue_rooms.media_uploads where id = o.upload_id for update;
  select * into o from icue_rooms.media_objects where id = p_id for update;
  if not coalesce(icue_rooms.media_due(o, p), false) then return null; end if;
  if not icue_rooms.media_unused(o) or exists (
    select 1 from storage.buckets b where b.id = o.bucket_id
      and lower(coalesce(to_jsonb(b)->>'versioning_status', 'disabled')) not in ('disabled', 'unversioned')
  ) then
    if o.phase = 'pending_removal' then
      update icue_rooms.media_removals set outcome = 'unconfirmed', finished_at = clock_timestamp()
        where token = o.removal_token and outcome = 'started';
      update icue_rooms.media_objects set attempts = 5 where id = o.id;
    else
      update icue_rooms.media_objects set phase = coalesce(o.verified_from, 'potential_orphan'),
        verified_at = null, verified_from = null where id = o.id;
    end if;
    return null;
  end if;
  update icue_rooms.media_removals set outcome = 'retry', finished_at = clock_timestamp()
    where token = o.removal_token and outcome = 'started';
  update icue_rooms.media_objects set phase = 'pending_removal', removal_token = v_token,
    attempts = attempts + 1, retry_at = clock_timestamp() + interval '2 minutes' where id = o.id;
  insert into icue_rooms.media_removals(token, object_record_id, object_id, object_version)
    values(v_token, o.id, o.object_id, o.object_version);
  return jsonb_build_object('token', v_token, 'bucket', o.bucket_id, 'path', o.object_key, 'object_id', o.object_id);
end $$;

create function icue_rooms.media_removal_record(p_token uuid, p_ack boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare d icue_rooms.media_removals; o icue_rooms.media_objects; v_outcome text; v_bytes integer := 0; v_absent boolean;
begin
  select * into d from icue_rooms.media_removals where token = p_token;
  if not found then raise invalid_parameter_value; end if;
  select * into o from icue_rooms.media_objects where id = d.object_record_id;
  perform 1 from icue_rooms.rooms where id = o.room_id for update;
  select * into o from icue_rooms.media_objects where id = o.id for update;
  select * into d from icue_rooms.media_removals where token = p_token for update;
  if d.outcome <> 'started' or o.removal_token is distinct from p_token then
    return jsonb_build_object('outcome', d.outcome, 'bytes_reclaimed', d.bytes_reclaimed);
  end if;
  v_absent := not exists (select 1 from storage.objects where bucket_id = o.bucket_id and name = o.object_key);
  if p_ack and v_absent then
    v_outcome := 'confirmed';
    v_bytes := o.size;
    update icue_rooms.media_objects set phase = 'removed', retry_at = null where id = o.id;
  elsif v_absent or not icue_rooms.media_storage_matches(o) then
    v_outcome := 'unconfirmed';
    update icue_rooms.media_objects set attempts = 5, retry_at = null where id = o.id;
  else
    v_outcome := 'retry';
    update icue_rooms.media_objects set retry_at = clock_timestamp() + o.attempts * interval '2 minutes' where id = o.id;
  end if;
  update icue_rooms.media_removals set outcome = v_outcome, bytes_reclaimed = v_bytes,
    finished_at = clock_timestamp() where token = p_token;
  return jsonb_build_object('outcome', v_outcome, 'bytes_reclaimed', v_bytes);
end $$;

create function icue_rooms.media_hold(p_id bigint, p_held boolean, p_actor text, p_reason text) returns boolean
language plpgsql security definer set search_path='' as $$
declare o icue_rooms.media_objects;
begin
  if p_held is null or nullif(btrim(p_actor), '') is null or char_length(p_actor) > 100
    or nullif(btrim(p_reason), '') is null or char_length(p_reason) > 400 then raise invalid_parameter_value; end if;
  select * into o from icue_rooms.media_objects where id = p_id and upload_id is not null;
  if not found then return false; end if;
  perform 1 from icue_rooms.rooms where id = o.room_id for update;
  select * into o from icue_rooms.media_objects where id = p_id for update;
  if o.phase in ('pending_removal', 'removed') or not icue_rooms.media_storage_matches(o) then return false; end if;
  if (o.hold_at is not null) = p_held then return true; end if;
  update icue_rooms.media_objects set hold_at = case when p_held then clock_timestamp() end,
    phase = case when phase = 'verified_unused' then verified_from else phase end, verified_at = null, verified_from = null,
    inactive_at = case when not p_held and inactive_at is not null then clock_timestamp() else inactive_at end
    where id = p_id;
  insert into icue_rooms.media_holds(object_record_id, held, actor, reason) values(p_id, p_held, p_actor, p_reason);
  return true;
end $$;

-- Preserve the Phase 1/2 response shape and cursor updates for other messages.
create or replace function icue_rooms.message_json(p_id bigint) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'id', m.id, 'client_id', m.client_id, 'user_id', m.user_id, 'display_name', p.display_name,
    'alias', icue_rooms.alias_of(m.user_id),
    'full_name', case when icue_rooms.alias_of(m.user_id) is not null then nullif(trim(p.full_name), '') end,
    'document', case when m.deleted_at is null then m.document else '{"type":"doc","content":[]}'::jsonb end,
    'created_at', m.created_at, 'edited_at', m.edited_at, 'deleted_at', m.deleted_at,
    'files', case when m.deleted_at is null then coalesce((
      select jsonb_agg(icue_rooms.media_file_json(f) order by f.created_at, f.id)
      from icue_rooms.files f where f.message_id = m.id and f.state = 'ready'
    ), '[]'::jsonb) else '[]'::jsonb end,
    'recoverable_files', case when m.user_id = auth.uid() and (m.deleted_at is null or m.media_emptied) then coalesce((
      select jsonb_agg(icue_rooms.media_file_json(f) order by f.created_at, f.id)
      from icue_rooms.files f where f.message_id = m.id and f.state = 'detached' and icue_rooms.media_recoverable(f)
    ), '[]'::jsonb) else '[]'::jsonb end,
    'reply_to_id', case when m.deleted_at is null then m.reply_to_id::text end,
    'quote', case when m.deleted_at is null and m.reply_to_id is not null then icue_rooms.message_quote(m.room_id, m.reply_to_id) end,
    'reactions', case when m.deleted_at is null then icue_rooms.message_reactions(m.id) else '[]'::jsonb end
  )
  from icue_rooms.messages m join public.profiles p on p.id = m.user_id where m.id = p_id;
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

-- Private implementation helpers are internal. Browser and worker endpoints get separate grants.
revoke all on function icue_rooms.media_inventory_delta(text,text,integer,integer),
  icue_rooms.media_inventory_changed(), icue_rooms.media_writable(uuid,uuid),
  icue_rooms.media_storage_matches(icue_rooms.media_objects), icue_rooms.media_file_json(icue_rooms.files),
  icue_rooms.media_upload_json(icue_rooms.media_uploads), icue_rooms.media_end_upload(uuid,text),
  icue_rooms.media_attachment_changed(), icue_rooms.media_recoverable(icue_rooms.files),
  icue_rooms.media_unused(icue_rooms.media_objects),
  icue_rooms.media_due(icue_rooms.media_objects,icue_rooms.media_policy)
from public, anon, authenticated, service_role;

create function public.room_chat_media_begin(p_room_id uuid, p_client_id uuid, p_name text, p_mime text, p_mode text, p_size integer, p_sha256 text)
returns jsonb language sql security invoker set search_path='' as $$
  select icue_rooms.media_begin(p_room_id, p_client_id, p_name, p_mime, p_mode, p_size, p_sha256);
$$;
revoke all on function icue_rooms.media_begin(uuid, uuid, text, text, text, integer, text), public.room_chat_media_begin(uuid, uuid, text, text, text, integer, text) from public, anon, authenticated, service_role;
grant execute on function icue_rooms.media_begin(uuid, uuid, text, text, text, integer, text), public.room_chat_media_begin(uuid, uuid, text, text, text, integer, text) to authenticated;

create function public.room_chat_media_append(p_room_id uuid, p_upload_id uuid, p_offset integer, p_bytes text)
returns jsonb language sql security invoker set search_path='' as $$
  select icue_rooms.media_append(p_room_id, p_upload_id, p_offset, p_bytes);
$$;
revoke all on function icue_rooms.media_append(uuid, uuid, integer, text), public.room_chat_media_append(uuid, uuid, integer, text) from public, anon, authenticated, service_role;
grant execute on function icue_rooms.media_append(uuid, uuid, integer, text), public.room_chat_media_append(uuid, uuid, integer, text) to authenticated;

create function public.room_chat_media_claim_upload(p_room_id uuid, p_upload_id uuid)
returns jsonb language sql security invoker set search_path='' as $$
  select icue_rooms.media_claim_upload(p_room_id, p_upload_id);
$$;
revoke all on function icue_rooms.media_claim_upload(uuid, uuid), public.room_chat_media_claim_upload(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function icue_rooms.media_claim_upload(uuid, uuid), public.room_chat_media_claim_upload(uuid, uuid) to authenticated;

create function public.room_chat_media_cancel(p_room_id uuid, p_upload_id uuid, p_client_id uuid)
returns void language sql security invoker set search_path='' as $$
  select icue_rooms.media_cancel(p_room_id, p_upload_id, p_client_id);
$$;
revoke all on function icue_rooms.media_cancel(uuid, uuid, uuid), public.room_chat_media_cancel(uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function icue_rooms.media_cancel(uuid, uuid, uuid), public.room_chat_media_cancel(uuid, uuid, uuid) to authenticated;

create function public.room_chat_media_download(p_room_id uuid, p_file uuid, p_thumbnail boolean)
returns jsonb language sql security invoker set search_path='' as $$
  select icue_rooms.media_download(p_room_id, p_file, p_thumbnail);
$$;
revoke all on function icue_rooms.media_download(uuid, uuid, boolean), public.room_chat_media_download(uuid, uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function icue_rooms.media_download(uuid, uuid, boolean), public.room_chat_media_download(uuid, uuid, boolean) to authenticated;

create function public.room_chat_media_restore(p_room_id uuid, p_file uuid)
returns jsonb language sql security invoker set search_path='' as $$
  select icue_rooms.media_restore(p_room_id, p_file);
$$;
revoke all on function icue_rooms.media_restore(uuid, uuid), public.room_chat_media_restore(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function icue_rooms.media_restore(uuid, uuid), public.room_chat_media_restore(uuid, uuid) to authenticated;

create function public.room_chat_media_prepare(p_upload_id uuid, p_token uuid, p_size integer, p_sha256 text, p_thumb_size integer, p_thumb_sha256 text, p_width integer, p_height integer)
returns jsonb language sql security invoker set search_path='' as $$
  select icue_rooms.media_prepare(p_upload_id, p_token, p_size, p_sha256, p_thumb_size, p_thumb_sha256, p_width, p_height);
$$;
revoke all on function icue_rooms.media_prepare(uuid, uuid, integer, text, integer, text, integer, integer), public.room_chat_media_prepare(uuid, uuid, integer, text, integer, text, integer, integer) from public, anon, authenticated, service_role;
grant execute on function icue_rooms.media_prepare(uuid, uuid, integer, text, integer, text, integer, integer), public.room_chat_media_prepare(uuid, uuid, integer, text, integer, text, integer, integer) to service_role;

create function public.room_chat_media_complete(p_upload_id uuid, p_token uuid, p_file_id uuid, p_thumbnail_id uuid)
returns jsonb language sql security invoker set search_path='' as $$
  select icue_rooms.media_complete(p_upload_id, p_token, p_file_id, p_thumbnail_id);
$$;
revoke all on function icue_rooms.media_complete(uuid, uuid, uuid, uuid), public.room_chat_media_complete(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function icue_rooms.media_complete(uuid, uuid, uuid, uuid), public.room_chat_media_complete(uuid, uuid, uuid, uuid) to service_role;

create function public.room_chat_media_release(p_upload_id uuid, p_token uuid)
returns void language sql security invoker set search_path='' as $$
  select icue_rooms.media_release(p_upload_id, p_token);
$$;
revoke all on function icue_rooms.media_release(uuid, uuid), public.room_chat_media_release(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function icue_rooms.media_release(uuid, uuid), public.room_chat_media_release(uuid, uuid) to service_role;

create function public.room_chat_media_scan_inventory()
returns jsonb language sql security invoker set search_path='' as $$
  select icue_rooms.media_scan_inventory();
$$;
revoke all on function icue_rooms.media_scan_inventory(), public.room_chat_media_scan_inventory() from public, anon, authenticated, service_role;
grant execute on function icue_rooms.media_scan_inventory(), public.room_chat_media_scan_inventory() to service_role;

create function public.room_chat_media_inventory_read(p_room_id uuid)
returns jsonb language sql security invoker set search_path='' as $$
  select icue_rooms.media_inventory_read(p_room_id);
$$;
revoke all on function icue_rooms.media_inventory_read(uuid), public.room_chat_media_inventory_read(uuid) from public, anon, authenticated, service_role;
grant execute on function icue_rooms.media_inventory_read(uuid), public.room_chat_media_inventory_read(uuid) to service_role;

create function public.room_chat_media_verify()
returns jsonb language sql security invoker set search_path='' as $$
  select icue_rooms.media_verify();
$$;
revoke all on function icue_rooms.media_verify(), public.room_chat_media_verify() from public, anon, authenticated, service_role;
grant execute on function icue_rooms.media_verify(), public.room_chat_media_verify() to service_role;

create function public.room_chat_media_removal_candidates()
returns jsonb language sql security invoker set search_path='' as $$
  select icue_rooms.media_removal_candidates();
$$;
revoke all on function icue_rooms.media_removal_candidates(), public.room_chat_media_removal_candidates() from public, anon, authenticated, service_role;
grant execute on function icue_rooms.media_removal_candidates(), public.room_chat_media_removal_candidates() to service_role;

create function public.room_chat_media_removal_claim(p_id bigint)
returns jsonb language sql security invoker set search_path='' as $$
  select icue_rooms.media_removal_claim(p_id);
$$;
revoke all on function icue_rooms.media_removal_claim(bigint), public.room_chat_media_removal_claim(bigint) from public, anon, authenticated, service_role;
grant execute on function icue_rooms.media_removal_claim(bigint), public.room_chat_media_removal_claim(bigint) to service_role;

create function public.room_chat_media_removal_record(p_token uuid, p_ack boolean)
returns jsonb language sql security invoker set search_path='' as $$
  select icue_rooms.media_removal_record(p_token, p_ack);
$$;
revoke all on function icue_rooms.media_removal_record(uuid, boolean), public.room_chat_media_removal_record(uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function icue_rooms.media_removal_record(uuid, boolean), public.room_chat_media_removal_record(uuid, boolean) to service_role;

create function public.room_chat_media_hold(p_id bigint, p_held boolean, p_actor text, p_reason text)
returns boolean language sql security invoker set search_path='' as $$
  select icue_rooms.media_hold(p_id, p_held, p_actor, p_reason);
$$;
revoke all on function icue_rooms.media_hold(bigint, boolean, text, text), public.room_chat_media_hold(bigint, boolean, text, text) from public, anon, authenticated, service_role;
grant execute on function icue_rooms.media_hold(bigint, boolean, text, text), public.room_chat_media_hold(bigint, boolean, text, text) to service_role;

commit;
