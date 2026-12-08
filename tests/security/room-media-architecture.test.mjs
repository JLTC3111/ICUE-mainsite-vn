import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import { createRoomFilesHandler, inspectMedia } from '../../news-app/supabase/functions/room-chat-files/handler.mjs'
import { jpegLayout, stripOptimizedMetadata } from '../../news-app/supabase/functions/room-chat-files/imageFormat.mjs'
import { prepareRoomImage } from '../../netlify/functions/lib/room-media.mjs'
import { describeRoomMedia, roomPhotoError } from '../../news-app/src/lib/roomImageOptimization.js'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACAQMAAABIeJ9nAAAAA1BMVEX/AAAZ4gk3AAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC', 'base64')
const webp = Buffer.from('UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoCAAIAAgA0JaACdLoB+AADsAD+8MQL/yC5YXXI1/8gP+QH/ID/+PIAAAA=', 'base64')
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const roomId = randomUUID(), uploadId = randomUUID(), token = randomUUID(), fileId = randomUUID(), thumbId = randomUUID()
const path = `${roomId}/${uploadId}.png`, thumbPath = `${roomId}/${uploadId}.thumb.webp`
const request = (action, fields = {}, headers = { Authorization: 'Bearer test-account' }) => new Request('https://local.invalid', {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify({ action, room_id: roomId, upload_id: uploadId, ...fields }),
})

test('photo input and encoded limits are independent and avoid lossy rewriting of screenshots', () => {
  assert.equal(describeRoomMedia({ name: 'large.jpg', size: 8_000_000, type: 'image/jpeg' }).mode, 'optimized')
  assert.throws(() => describeRoomMedia({ name: 'large.jpg', size: 8_000_000, type: 'image/jpeg' }, true), /mediaFileTooLarge/)
  assert.throws(() => describeRoomMedia({ name: 'large.jpg', size: 25_000_000, type: 'image/jpeg' }), /mediaPhotoTooLarge/)
  assert.equal(describeRoomMedia({ name: 'screen.png', size: 2_000_000, type: 'image/png' }).mode, 'original')
  assert.equal(describeRoomMedia({ name: 'transparent.webp', size: 1000, type: 'image/webp' }).optimize, false)
  assert.deepEqual(roomPhotoError([0, 100, 200, 255], [10, 110, 210, 255]), { mean: 10, high: 0 })
})

test('optimized codestreams omit private JPEG segments, WebP metadata and trailing bytes', () => {
  const exif = Buffer.from('Exif\0\0 private GPS data')
  const markers = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, exif.length + 2])
  const scans = Buffer.from([0xff, 0xc2, 0, 8, 8, 0, 2, 0, 2, 1, 0xff, 0xda, 0, 2, 8, 0xff, 0, 4,
    0xff, 0xda, 0, 2, 5, 0xff, 0xd9])
  const source = Buffer.concat([markers, exif, scans, Buffer.from('trailing')])
  assert.equal(jpegLayout(source).width, 2)
  const cleaned = stripOptimizedMetadata(source, 'image/jpeg')
  assert.deepEqual(Buffer.from(cleaned), Buffer.concat([markers.subarray(0, 2), scans]))
  assert.equal(stripOptimizedMetadata(cleaned, 'image/jpeg'), cleaned)
  const appended = Buffer.concat([webp, Buffer.from('EXIF\x04\0\0\0GPS!')])
  appended.writeUInt32LE(appended.length - 8, 4)
  assert.deepEqual(Buffer.from(stripOptimizedMetadata(appended, 'image/webp')), webp)
  assert.throws(() => stripOptimizedMetadata(appended.subarray(0, -1), 'image/webp'))
})

test('native preview validates actual image bytes and rejects truncated originals', async () => {
  const result = await prepareRoomImage(png, 'image/png')
  assert.equal(result.width, 2)
  assert.equal(result.height, 2)
  assert.equal(inspectMedia(result.bytes, 'preview.webp', 'image/webp'), 'image/webp')
  assert.ok(result.bytes.length <= 60 * 1024)
  await assert.rejects(prepareRoomImage(png.subarray(0, -10), 'image/png'))
})

test('finalization after a lost Storage upload response reconciles immutable bytes and IDs', async () => {
  const objects = new Map(), events = []
  let confirmed = false, lost = true, encodeCount = 0
  const database = {
    rpc: async (name, args) => {
      events.push(name)
      if (name.endsWith('media_claim_upload')) return { data: confirmed ? { state:'ready', file:{ id: uploadId } } : {
        token, state:'open', size:png.length, bytes:png.toString('base64'), sha256:digest(png), name:'screen.png', mime:'image/png', mode:'original',
      } }
      if (name.endsWith('media_prepare')) return { data: { path, thumbnail_path: thumbPath } }
      if (name.endsWith('media_complete')) {
        assert.equal(args.p_file_id, fileId)
        assert.equal(args.p_thumbnail_id, thumbId)
        confirmed = true
        return { data:{ state:'ready', file:{ id: uploadId } } }
      }
      return { data: null }
    },
    storage: { from: () => ({
      upload: async (key, bytes, options) => {
        assert.equal(options.upsert, false)
        const id = key === path ? fileId : thumbId
        if (objects.has(key)) return { error: { statusCode: 409 } }
        objects.set(key, { id, blob: new Blob([bytes]) })
        if (lost) { lost = false; throw new Error('Disconnected after storing the object') }
        return { data: { id } }
      },
      info: async key => ({ data:{ id:objects.get(key).id } }),
      download: async key => ({ data:objects.get(key).blob }),
    }) },
  }
  const handler = createRoomFilesHandler({ userClient:()=>database, admin:database, prepareImage:async bytes => {
    encodeCount++
    assert.deepEqual(Buffer.from(bytes),png)
    return { width:2, height:2, bytes:webp }
  } })
  assert.equal((await handler(request('media_finalize'))).status,503)
  assert.equal((await handler(request('media_finalize'))).status,200)
  assert.equal((await handler(request('media_finalize'))).status,200)
  assert.equal(objects.size,2)
  assert.equal(encodeCount,2, 'Ready retries do not decode or upload again')
  assert.ok(events.includes('room_chat_media_release'))
})

test('guarded cleanup uses the Storage API only for a current exact claim and records actual acknowledgements', async () => {
  const events = []
  const database = {
    rpc: async (name, args) => {
      events.push([name, args])
      if (name.endsWith('cleanup_key_valid')) return { data: true }
      if (name.endsWith('removal_candidates')) return { data: ['1', '2'] }
      if (name.endsWith('removal_claim')) return { data: args.p_id === '1' ? null : { token, bucket:'room-chat', path, object_id:fileId } }
      if (name.endsWith('removal_record')) return { data: { outcome:args.p_ack ? 'confirmed' : 'retry', bytes_reclaimed:args.p_ack ? 223 : 0 } }
    },
    storage: { from: bucket => ({ remove: async paths => {
      events.push(['Storage.remove', paths])
      assert.equal(bucket,'room-chat')
      return { data: [{ name:path, id:fileId }] }
    } }) },
  }
  const handler = createRoomFilesHandler({ admin:database })
  assert.equal((await handler(request('media_cleanup',{ step:'remove' },{}))).status,403)
  const result = await handler(request('media_cleanup',{ step:'remove' },{ 'x-cleanup-key':'a'.repeat(64) }))
  assert.equal(result.status,200)
  assert.deepEqual(await result.json(),{ outcomes: [{ outcome:'confirmed', bytes_reclaimed:223 }] })
  assert.deepEqual(events.map(([event])=>event), ['support_chat_cleanup_key_valid','room_chat_media_removal_candidates',
    'room_chat_media_removal_claim','room_chat_media_removal_claim','Storage.remove','room_chat_media_removal_record'])
})
