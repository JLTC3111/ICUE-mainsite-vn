import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const schema = path.join(root, 'news-app/supabase')
const container = `icue-newsroom-test-${randomUUID().slice(0, 8)}`
function docker(args, input) {
  const result = spawnSync('docker', args, { input, encoding: 'utf8', timeout: 30_000, maxBuffer: 10 * 1024 * 1024 })
  if (result.status !== 0) throw new Error(result.stderr || result.error?.message || result.stdout || `Docker failed: ${args[0]}`)
  return result.stdout
}
const sql = (database, input) => docker(['exec', '-i', container, 'psql', '-X', '-q', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1'], input)
const file = name => readFileSync(path.join(schema, name), 'utf8')
const bootstrap = readFileSync(path.join(root, 'scripts/fixtures/newsroom-postgres.sql'), 'utf8')
const tests = readdirSync(path.join(schema, 'tests')).filter(name => name.endsWith('.sql')).sort()
let started = false
try {
  docker(['run', '--rm', '-d', '--name', container, '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:17', '-c', 'wal_level=logical'])
  started = true
  for (let attempt = 0; ; attempt++) {
    try { docker(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']); break }
    catch (error) { if (attempt >= 50) throw error; await new Promise(resolve => setTimeout(resolve, 100)) }
  }
  for (const mode of ['fresh', 'upgrade']) {
    const database = `newsroom_${mode}`
    docker(['exec', container, 'createdb', '-U', 'postgres', database])
    sql(database, bootstrap)
    if (mode === 'fresh') sql(database, file('schema.sql'))
    else {
      sql(database, file('schema-base.sql'))
      const migrations = readdirSync(path.join(schema, 'migrations')).filter(name => name.endsWith('.sql')).sort()
      for (const name of migrations) {
        if (name.includes('secure_article_saves_and_drafts')) {
          sql(database, `insert into auth.users(id,email) values ('00000000-0000-4000-8000-000000000099','legacy-private@example.invalid');
            update public.profiles set full_name='legacy-private@example.invalid',display_name='legacy-private' where id='00000000-0000-4000-8000-000000000099';`)
        }
        if (name.includes('room_chat_dm_receipts_realtime')) {
          sql(database, `
            insert into auth.users(id,email) values
              ('00000000-0000-4000-8000-000000000096','legacy-dm-sender@example.invalid'),
              ('00000000-0000-4000-8000-000000000097','legacy-dm-reader@example.invalid');
            update public.profiles set role='member' where id in
              ('00000000-0000-4000-8000-000000000096','00000000-0000-4000-8000-000000000097');
            set role authenticated;
            select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000096',false);
            select public.room_chat_send(
              (public.room_chat_direct('00000000-0000-4000-8000-000000000097')->'room'->>'id')::uuid,
              gen_random_uuid(), '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Legacy DM"}]}]}');
          `)
        }
        if (name.includes('room_chat_media_lifecycle')) {
          sql(database, `
            insert into icue_rooms.files(id,room_id,user_id,client_id,message_id,name,mime,size,sha256,path,state)
              select '00000000-0000-4000-8000-000000000095', room_id, user_id, gen_random_uuid(), id,
                'legacy.png', 'image/png', 37, repeat('a',64), room_id::text || '/00000000-0000-4000-8000-000000000095.png', 'ready'
              from icue_rooms.messages where user_id = '00000000-0000-4000-8000-000000000096';
          `)
        }
        if (name.includes('room_chat_voice_messages')) {
          sql(database, `
            insert into icue_rooms.media_uploads(id,room_id,user_id,client_id,name,mime,mode,size,sha256,received,state)
              select '00000000-0000-4000-8000-000000000094',room_id,user_id,gen_random_uuid(),
                'managed.png','image/png','original',51,repeat('b',64),51,'attached'
              from icue_rooms.messages where user_id='00000000-0000-4000-8000-000000000096';
            insert into icue_rooms.files(id,room_id,user_id,client_id,message_id,name,mime,size,sha256,path,state,media_managed)
              select u.id,u.room_id,u.user_id,u.id,m.id,u.name,u.mime,u.size,u.sha256,u.room_id::text || '/' || u.id::text || '.png','ready',true
              from icue_rooms.media_uploads u join icue_rooms.messages m using (room_id,user_id)
              where u.id='00000000-0000-4000-8000-000000000094';
            insert into storage.objects(bucket_id,name,metadata,version)
              select 'room-chat',path,jsonb_build_object('size',size),gen_random_uuid()::text
              from icue_rooms.files where id='00000000-0000-4000-8000-000000000094';
            insert into icue_rooms.media_objects(object_key,object_id,object_version,upload_id,room_id,variant,phase,size,sha256,mime)
              select f.path,s.id,s.version,f.id,f.room_id,'file','referenced',f.size,f.sha256,f.mime
              from icue_rooms.files f join storage.objects s on s.bucket_id='room-chat' and s.name=f.path
              where f.id='00000000-0000-4000-8000-000000000094';
          `)
        }
        sql(database, file(`migrations/${name}`))
      }
      sql(database, `do $$ begin assert (select full_name is null and display_name='Author' from public.profiles where id='00000000-0000-4000-8000-000000000099'), 'legacy email fallback was not repaired'; end $$;`)
      sql(database, `
        set role authenticated;
        select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000097',false);
        do $$ declare s jsonb; f jsonb; begin
          s := public.room_chat_dm_sync((public.room_chat_direct('00000000-0000-4000-8000-000000000096')->'room'->>'id')::uuid);
          assert s->'state'->>'unread_count' = '1' and s->'state'->>'last_read_id' = '0';
          assert s->'messages'->0->'document'->'content'->0->'content'->0->>'text' = 'Legacy DM';
          assert s->'messages'->0->>'id' = s->'state'->>'first_unread_id';
          assert s->'messages'->0->'files'->0->>'name' = 'legacy.png';
          f := public.room_chat_file_download((s->'state'->>'room_id')::uuid, '00000000-0000-4000-8000-000000000095');
          assert f->>'sha256' = repeat('a',64) and not (f ? 'managed');
          f := public.room_chat_file_download((s->'state'->>'room_id')::uuid, '00000000-0000-4000-8000-000000000094');
          assert f->>'sha256' = repeat('b',64) and (f->>'managed')::boolean and f->>'mime' = 'image/png';
          assert exists (select 1 from jsonb_array_elements(s->'messages'->0->'files') as file
            where file->>'name' = 'managed.png' and not (file ? 'voice_waveform'));
        end $$;
        reset role;
        -- Remove the upgrade-only fixture from the disposable catalog before
        -- running suites that count the full fixture Storage table.
        delete from storage.objects where id = (
          select object_id from icue_rooms.media_objects where upload_id='00000000-0000-4000-8000-000000000094'
        );
        delete from icue_rooms.files where id='00000000-0000-4000-8000-000000000094';
        delete from icue_rooms.media_objects where upload_id='00000000-0000-4000-8000-000000000094';
        delete from icue_rooms.media_uploads where id='00000000-0000-4000-8000-000000000094';
      `)
    }
    // SQL Editor users can reapply this migration after running schema.sql or
    // after an earlier release. Preserve existing messages and dependent callers.
    sql(database, `
      insert into auth.users(id,email) values ('00000000-0000-4000-8000-000000008901','alert-rerun@example.invalid');
      update public.profiles set role='admin' where id='00000000-0000-4000-8000-000000008901';
      insert into icue_support.conversations(id,token_hash,locale)
        values ('00000000-0000-4000-8000-000000008902',sha256(convert_to('alert-rerun','UTF8')),'en');
      insert into icue_support.messages(conversation_id,client_id,sender,content)
        values ('00000000-0000-4000-8000-000000008902','00000000-0000-4000-8000-000000008903','visitor','Keep this message on migration rerun');
      create view icue_support.alert_migration_dependency as select public.support_chat_alerts() as data;
    `)
    sql(database, file('migrations/20261027180300_support_chat_alerts.sql'))
    sql(database, `
      begin;
      select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000008901',true);
      do $$ begin
        assert exists(select 1 from icue_support.messages where client_id='00000000-0000-4000-8000-000000008903'
          and content='Keep this message on migration rerun'), 'Rerunning the migration preserves messages';
        assert (select (data->>'unread')::integer from icue_support.alert_migration_dependency)=1,
          'Existing dependent callers still work after rerunning the migration';
        assert not has_function_privilege('anon','public.support_chat_alerts(bigint)','execute'), 'Rerunning must not expose staff alerts';
        assert has_function_privilege('authenticated','public.support_chat_alerts(bigint)','execute'), 'Staff RPC grants survive';
      end $$;
      drop view icue_support.alert_migration_dependency;
      delete from icue_support.conversations where id='00000000-0000-4000-8000-000000008902';
      delete from auth.users where id='00000000-0000-4000-8000-000000008901';
      commit;
    `)
    console.log(`${mode}: support alert migration reapplication passed`)
    for (const name of tests) { sql(database, file(`tests/${name}`)); console.log(`${mode}: ${name} passed`) }
  }
} finally {
  if (started) docker(['stop', container])
}
