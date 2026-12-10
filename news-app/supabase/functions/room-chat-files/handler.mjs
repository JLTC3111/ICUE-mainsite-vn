import { jpegLayout, stripOptimizedMetadata } from './imageFormat.mjs'
import { VOICE_INPUT_EXTENSIONS, VOICE_LIMIT, VOICE_OUTPUT_MIME } from './voiceFormat.mjs'

export const IMAGE_LIMIT = 4 * 1024 * 1024
export const VIDEO_LIMIT = 4 * 1024 * 1024
export const IMAGE_PIXELS = 8_000_000
const BUCKET = 'room-chat'
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const PART_SIZE = 1024 * 1024
const legacyPath = /^[a-f0-9-]{36}\/[a-f0-9-]{36}\.(png|jpe?g|webp|mp4)$/i
const managedPath = /^[a-f0-9-]{36}\/[a-f0-9-]{36}\.(png|jpe?g|webp|mp4|mp3|thumb\.webp)$/i
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-cleanup-key', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
const json = (body, status = 200) => Response.json(body, { status, headers: cors })
export const mediaIssue = (message, status = 400) => Object.assign(new Error(message), { status })
const ascii = (bytes, start, count) => String.fromCharCode(...bytes.subarray(start, start + count))
const extensions = { 'image/png': ['png'], 'image/jpeg': ['jpg', 'jpeg'], 'image/webp': ['webp'], 'video/mp4': ['mp4'] }
const extensionFor = mime => extensions[mime]?.[0]
const storedExtension = mime => mime === VOICE_OUTPUT_MIME ? 'mp3' : extensionFor(mime)

export function inspectMedia(bytes, name, declared = '') {
 if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > VIDEO_LIMIT) throw mediaIssue('Choose a complete image or MP4 video up to 4 MB.', 413)
 let mime
 if (bytes.length >= 33 && [137,80,78,71,13,10,26,10].every((value, index) => bytes[index] === value)) mime = 'image/png'
 else if (jpegLayout(bytes)) mime = 'image/jpeg'
 else if (bytes.length >= 20 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
  if (new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true) + 8 !== bytes.length) throw mediaIssue('This WebP file is incomplete or corrupt.')
  mime = 'image/webp'
 } else if (bytes.length >= 24 && ascii(bytes, 4, 4) === 'ftyp') mime = 'video/mp4'
 const extension = name.toLowerCase().split('.').at(-1)
 const jpegAlias = mime === 'image/jpeg' && (declared === 'image/jpg' || declared === 'image/pjpeg')
 if (!mime || !extensions[mime].includes(extension) || (declared && declared !== 'application/octet-stream' && declared !== mime && !jpegAlias)) throw mediaIssue('Only PNG, JPG, JPEG, WebP and MP4 files with matching file content are accepted.', 415)
 if (mime !== 'video/mp4' && bytes.length > IMAGE_LIMIT) throw mediaIssue('Images must be no larger than 4 MB.', 413)
 return mime
}

function inspectVoice(bytes, name, mime) {
 if (!bytes.length || bytes.length > VOICE_LIMIT) throw mediaIssue('Voice messages must be 1 MB or smaller.', 413)
 const extension = VOICE_INPUT_EXTENSIONS[mime]
 const webmHeader = bytes.length >= 12 && [26,69,223,163].every((value, index) => bytes[index] === value)
  && ascii(bytes, 4, Math.min(bytes.length - 4, 252)).includes('\x42\x82\x84webm')
 const matches = { 'audio/webm': webmHeader, 'audio/ogg': ascii(bytes, 0, 4) === 'OggS', 'audio/mp4': ascii(bytes, 4, 4) === 'ftyp' }
 if (!extension || !name.toLowerCase().endsWith(`.${extension}`) || !matches[mime])
  throw mediaIssue('Unsupported voice recording format.', 415)
}

export async function readBounded(request, limit) {
 if (Number(request.headers.get('content-length')) > limit) throw mediaIssue('Request too large.', 413)
 const reader = request.body?.getReader(), chunks = []
 let size = 0
 if (!reader) return new Uint8Array()
 while (true) {
  const { done, value } = await reader.read()
  if (done) break
  size += value.byteLength
  if (size > limit) { await reader.cancel(); throw mediaIssue('Request too large.', 413) }
  chunks.push(value)
 }
 const bytes = new Uint8Array(size)
 let offset = 0
 for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
 return bytes
}
const digest = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('')
const encode64 = bytes => {
 if (bytes.toBase64) return bytes.toBase64()
 let binary = ''
 for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
 return btoa(binary)
}
const fileName = name => {
 if (typeof name !== 'string' || name.length > 512) throw mediaIssue('Invalid file name.')
 const clean = name.normalize('NFKC').replace(/[\u0000-\u001f\u007f/\\]/g, '_')
 const extension = clean.match(/\.[a-z0-9]{1,5}$/i)?.[0] || ''
 return clean.slice(0, clean.length - extension.length).slice(0, 150) + extension
}
async function call(client, name, args = {}, prefix = 'room_chat_') {
 const query = client.rpc(`${prefix}${name}`, args)
 const { data, error } = await (query.abortSignal ? query.abortSignal(AbortSignal.timeout(12_000)) : query)
 if (error) {
  const status = error.code === '42501' ? 403 : ['P0001', '54000'].includes(error.code) ? 429 : error.code === '23505' ? 409 : ['22023', '23514'].includes(error.code) ? 400 : 503
  throw mediaIssue(status === 403 ? 'File or room unavailable.' : status === 429 ? 'Upload limit reached. Please try again later.' : status === 409 ? 'This upload ID was already used for another file.' : status === 400 ? 'This file is no longer available.' : 'The file service is temporarily unavailable.', status)
 }
 return data
}
const assertUuid = value => { if (typeof value !== 'string' || !uuid.test(value)) throw mediaIssue('Invalid file or room identifier.'); return value }
function checkedPath(file, roomId = null) {
 if (!file || !(file.managed ? managedPath : legacyPath).test(file.path || '') || (roomId && !file.path.toLowerCase().startsWith(`${roomId.toLowerCase()}/`))) throw mediaIssue('Invalid file reservation.', 503)
 return file.path
}

// Storage is reached only after the database verifies the account and current
// room membership. Only regenerated bytes are stored; original uploads live in
// request memory. Decoders/transcoders are injected by the hosting adapter.
export function createRoomFilesHandler({ userClient, admin, sanitizeImage, sanitizeVideo = undefined, prepareImage = undefined, prepareVoice = undefined }) {
 let finishing = 0
 async function putImmutable(path, bytes, mime, hash) {
  const bucket = admin.storage.from(BUCKET)
  const uploaded = await bucket.upload(path, bytes, { contentType: mime, cacheControl: '0', upsert: false })
  if (!uploaded.error && uuid.test(uploaded.data?.id || '')) return uploaded.data.id
  if (uploaded.error && String(uploaded.error.statusCode) !== '409' && !/already exists|duplicate/i.test(uploaded.error.message || '')) {
   throw mediaIssue('The upload failed. Please retry.', 503)
  }
  const identity = await bucket.info(path)
  const stored = await bucket.download(path)
  if (identity.error || !uuid.test(identity.data?.id || '') || stored.error || stored.data?.size !== bytes.length
   || await digest(new Uint8Array(await stored.data.arrayBuffer())) !== hash) {
   throw mediaIssue('The existing upload did not match. Remove it and select the file again.', 409)
  }
  return identity.data.id
 }
 async function finishVoice(claim, roomId, uploadId, token) {
  if (!prepareVoice) throw mediaIssue('Voice recording validation is unavailable on this server.', 415)
  const path = `${roomId}/${uploadId}.mp3`.toLowerCase()
  let bytes, hash
  if (claim.voice_ready) {
   if (typeof claim.bytes !== 'string' || claim.bytes.length > 1_360_000 || claim.path !== path) throw mediaIssue('Invalid voice upload.', 503)
   bytes = Uint8Array.from(atob(claim.bytes), character => character.charCodeAt(0))
   hash = await digest(bytes)
   if (!bytes.length || bytes.length > VOICE_LIMIT || hash !== claim.voice_sha256) throw mediaIssue('Invalid voice upload.', 503)
  } else {
   if (typeof claim.bytes !== 'string' || claim.bytes.length > 1_360_000) throw mediaIssue('Invalid voice upload.', 413)
   const original = Uint8Array.from(atob(claim.bytes), character => character.charCodeAt(0))
   if (original.length !== claim.size || await digest(original) !== claim.sha256) throw mediaIssue('The recording is incomplete.')
   inspectVoice(original, claim.name, claim.mime)
   const voice = await prepareVoice(original, claim.mime)
   if (voice.mime !== VOICE_OUTPUT_MIME || !voice.bytes?.length || voice.bytes.length > VOICE_LIMIT) throw mediaIssue('Invalid voice upload.', 503)
   bytes = voice.bytes
   hash = await digest(bytes)
   const prepared = await call(admin, 'media_voice_prepare', {
    p_upload_id: uploadId, p_token: token, p_bytes: encode64(bytes), p_sha256: hash,
    p_duration_ms: voice.durationMs, p_waveform: voice.waveform,
   })
   if (prepared?.path !== path || prepared.thumbnail_path !== null) throw mediaIssue('Invalid voice upload.', 503)
  }
  const identity = await putImmutable(path, bytes, VOICE_OUTPUT_MIME, hash)
  return call(admin, 'media_complete', { p_upload_id: uploadId, p_token: token, p_file_id: identity, p_thumbnail_id: null })
 }

 async function finishUpload(client, roomId, uploadId) {
  if (finishing >= 2) throw mediaIssue('Media processing is busy. Please retry.', 429)
  finishing++
  let token
  try {
   const claim = await call(client, 'media_claim_upload', { p_room_id: roomId, p_upload_id: uploadId })
   if (claim.state === 'ready' || claim.state === 'attached') return claim
   token = assertUuid(claim.token)
   if (claim.mode === 'voice') return await finishVoice(claim, roomId, uploadId, token)
   // Postgres emits base64 line breaks. The staged bytes have a checked limit
   // and an immutable digest, independently of the decoder and output checks.
   if (typeof claim.bytes !== 'string' || claim.bytes.length > 5_700_000) throw mediaIssue('Invalid upload payload.', 413)
   const original = Uint8Array.from(atob(claim.bytes), character => character.charCodeAt(0))
   if (original.length !== claim.size || await digest(original) !== claim.sha256) throw mediaIssue('The upload is incomplete.')
   const mime = inspectMedia(original, claim.name, claim.mime)
   let bytes = original, thumbnail
   if (mime === 'video/mp4') {
    if (!sanitizeVideo) throw mediaIssue('Video sanitization is unavailable on this server.', 415)
    const clean = await sanitizeVideo(original, mime)
    bytes = clean.bytes
    inspectMedia(bytes, claim.name, mime)
   } else {
    if (mime === 'image/jpeg' && jpegLayout(original)?.end !== original.length)
     throw mediaIssue('This JPEG contains data after the image. Select the optimized option.', 415)
    if (claim.mode === 'optimized') {
     let stripped
     try { stripped = stripOptimizedMetadata(original, mime) } catch { throw mediaIssue('Invalid optimized image.', 415) }
     if (original.length > 512000 || stripped !== original) throw mediaIssue('Invalid optimized image.', 415)
    }
    thumbnail = await prepareImage(original, mime, { optimized: claim.mode === 'optimized' })
    inspectMedia(thumbnail.bytes, 'thumbnail.webp', 'image/webp')
   }
   const hash = bytes === original ? claim.sha256 : await digest(bytes)
   const thumbnailHash = thumbnail ? await digest(thumbnail.bytes) : null
   const prepared = await call(admin, 'media_prepare', {
    p_upload_id: uploadId, p_token: token, p_size: bytes.length, p_sha256: hash,
    p_thumb_size: thumbnail?.bytes.length ?? null, p_thumb_sha256: thumbnailHash,
    p_width: thumbnail?.width ?? null, p_height: thumbnail?.height ?? null,
   })
   const base = `${roomId}/${uploadId}`.toLowerCase()
   const extension = claim.name.split('.').at(-1).toLowerCase()
   if (prepared?.path !== `${base}.${extension}` || prepared?.thumbnail_path !== (thumbnail ? `${base}.thumb.webp` : null))
    throw mediaIssue('Invalid file reservation.', 503)
   const identity = await putImmutable(prepared.path, bytes, mime, hash)
   const thumbnailId = thumbnail ? await putImmutable(prepared.thumbnail_path, thumbnail.bytes, 'image/webp', thumbnailHash) : null
   return await call(admin, 'media_complete', { p_upload_id: uploadId, p_token: token, p_file_id: identity, p_thumbnail_id: thumbnailId })
  } catch (error) {
   if (token) await call(admin, 'media_release', { p_upload_id: uploadId, p_token: token }).catch(() => {})
   throw error
  } finally { finishing-- }
 }

 async function runMediaCleanup(step) {
  if (step === 'inventory') return call(admin, 'media_scan_inventory')
  if (step === 'verify') return call(admin, 'media_verify')
  if (step !== 'remove') throw mediaIssue('Unknown media cleanup step.')
  const ids = await call(admin, 'media_removal_candidates')
  if (!Array.isArray(ids) || ids.length > 10 || ids.some(id => !/^\d{1,19}$/.test(id))) throw mediaIssue('Invalid cleanup batch.', 503)
  const outcomes = []
  for (const id of ids) {
   const claim = await call(admin, 'media_removal_claim', { p_id: id })
   if (!claim) continue
   if (claim.bucket !== BUCKET) throw mediaIssue('Invalid cleanup bucket.', 503)
   const path = checkedPath({ path: claim.path, managed: true })
   const token = assertUuid(claim.token)
   const objectId = assertUuid(claim.object_id)
   const result = await admin.storage.from(BUCKET).remove([path]).catch(() => null)
   const ack = !result?.error && Array.isArray(result?.data)
    && result.data.some(object => object.name === path && object.id === objectId)
   outcomes.push(await call(admin, 'media_removal_record', { p_token: token, p_ack: ack }))
  }
  return { outcomes }
 }

 async function rejectFile(file) {
  // Queue first: failure or process termination during physical removal leaves
  // a durable cleanup entry. A corrupt file stops being downloadable at once.
  await call(admin, 'file_reject', { p_id: file.id })
  if (!file.managed) await admin.storage.from(BUCKET).remove([checkedPath(file)])
 }
 return async request => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return json({ error: 'POST required.' }, 405)
  try {
   const multipart = request.headers.get('content-type')?.startsWith('multipart/form-data')
   if (multipart && !/^Bearer \S+$/i.test(request.headers.get('authorization') || '')) throw mediaIssue('Sign in to upload files.', 401)
   const raw = await readBounded(request, multipart ? VIDEO_LIMIT + 64 * 1024 : 4096)
   if (multipart) {
    let form
    try { form = await new Response(raw, { headers: { 'Content-Type': request.headers.get('content-type') } }).formData() } catch { throw mediaIssue('The file upload is incomplete.') }
    const file = form.get('file'), roomId = assertUuid(form.get('room_id'))
    if (!file || typeof file === 'string') throw mediaIssue('Choose an image or MP4 file.')
    const client = userClient(request)
    if (form.has('upload_id')) {
     const position = form.get('offset')
     if (!prepareImage || !file.size || file.size > PART_SIZE || typeof position !== 'string' || !/^\d{1,7}$/.test(position))
      throw mediaIssue('Invalid upload part.')
     return json(await call(client, 'media_append', {
      p_room_id: roomId, p_upload_id: assertUuid(form.get('upload_id')), p_offset: Number(position),
      p_bytes: encode64(new Uint8Array(await file.arrayBuffer())),
     }))
    }
    const clientId = assertUuid(form.get('client_id'))
    await call(client, 'file_authorize', { p_room_id: roomId })
    const original = new Uint8Array(await file.arrayBuffer())
    const originalName = fileName(file.name)
    const mime = inspectMedia(original, originalName, file.type)
    const sanitize = mime === 'video/mp4' ? sanitizeVideo : sanitizeImage
    if (!sanitize) throw mediaIssue(mime === 'video/mp4' ? 'Video sanitization is unavailable on this server.' : 'Image sanitization is unavailable on this server.', 415)
    let safe
    try { safe = await sanitize(original, mime) } catch (error) { throw error.status ? error : mediaIssue('The file is incomplete, corrupt or incompatible. Choose another file.') }
    if (!safe || !(safe.bytes instanceof Uint8Array) || !extensions[safe.mime] || (mime === 'video/mp4') !== (safe.mime === 'video/mp4')) throw mediaIssue('The file could not be sanitized.', 503)
    const name = `${originalName.replace(/\.[^.]*$/, '') || 'file'}.${extensionFor(safe.mime)}`
    inspectMedia(safe.bytes, name, safe.mime)
    const hash = await digest(safe.bytes)
    const reserved = await call(client, 'file_reserve', { p_room_id: roomId, p_client_id: clientId, p_name: name, p_mime: safe.mime, p_size: safe.bytes.length, p_sha256: hash })
    checkedPath(reserved, roomId)
    if ((reserved.status || reserved.state) !== 'ready') {
     const { error } = await admin.storage.from(BUCKET).upload(reserved.path, safe.bytes, { contentType: safe.mime, cacheControl: '0', upsert: false })
     if (error) {
      if (String(error.statusCode) !== '409' && !/already exists|duplicate/i.test(error.message || '')) throw mediaIssue('The upload failed. Please retry.', 503)
      const existing = await admin.storage.from(BUCKET).download(reserved.path)
      if (existing.error || !existing.data || existing.data.size !== safe.bytes.length || await digest(new Uint8Array(await existing.data.arrayBuffer())) !== hash) {
       await rejectFile(reserved)
       throw mediaIssue('The stored file failed verification. Choose the file again.', 409)
      }
     }
    }
    try { return json(await call(admin, 'file_ready', { p_id: reserved.id, p_size: safe.bytes.length, p_sha256: hash })) }
    catch (error) {
     // An acknowledgement lost to a network error may have committed. Retain
     // the reservation for an idempotent retry; never delete on uncertainty.
     if (error.status < 500) await rejectFile(reserved)
     throw error
    }
   }
   let body
   try { body = JSON.parse(new TextDecoder().decode(raw)) } catch { throw mediaIssue('Invalid request.') }
   if (!body || typeof body !== 'object' || Array.isArray(body)) throw mediaIssue('Invalid request.')
   if (body.action === 'cleanup' || body.action === 'media_cleanup') {
    const key = request.headers.get('x-cleanup-key') || ''
    if (!/^[a-f0-9]{64}$/.test(key) || !await call(admin, 'cleanup_key_valid', { p_key: key }, 'support_chat_')) throw mediaIssue('Not authorized.', 403)
    if (body.action === 'media_cleanup') return json(await runMediaCleanup(body.step))
    const batch = await call(admin, 'cleanup_batch'), paths = batch?.paths || []
    if (!Array.isArray(paths) || paths.length > 100
     || paths.some(path => typeof path !== 'string' || !legacyPath.test(path))) throw mediaIssue('Invalid cleanup batch.', 503)
    if (paths.length) {
     const { error } = await admin.storage.from(BUCKET).remove(paths)
     if (error) throw mediaIssue('Storage cleanup will retry.', 503)
     await call(admin, 'cleanup_ack', { p_paths: paths })
    }
    return json({ files_deleted: paths.length })
   }
   if (!/^Bearer \S+$/i.test(request.headers.get('authorization') || '')) throw mediaIssue('Sign in to access files.', 401)
   const roomId = assertUuid(body.room_id)
   const client = userClient(request)
   if (body.action === 'media_begin') {
    if (!prepareImage) throw mediaIssue('Durable uploads require the native file service.', 503)
    if (body.mode === 'voice' && !prepareVoice) throw mediaIssue('Voice recording validation is unavailable on this server.', 415)
    return json(await call(client, 'media_begin', {
     p_room_id: roomId, p_client_id: assertUuid(body.client_id), p_name: fileName(body.name),
     p_mime: body.mime, p_mode: body.mode, p_size: body.size, p_sha256: body.sha256,
    }))
   }
   if (body.action === 'media_finalize') {
    if (!prepareImage) throw mediaIssue('Durable uploads require the native file service.', 503)
    return json(await finishUpload(client, roomId, assertUuid(body.upload_id)))
   }
   if (body.action === 'media_cancel') {
    await call(client, 'media_cancel', {
     p_room_id: roomId, p_upload_id: body.upload_id == null ? null : assertUuid(body.upload_id),
     p_client_id: body.client_id == null ? null : assertUuid(body.client_id),
    })
    return json({ ok: true })
   }
   const fileId = assertUuid(body.file_id)
   if (body.action === 'discard') {
    await call(client, 'file_discard', { p_room_id: roomId, p_file: fileId })
    return json({ ok: true })
   }
   if (!['download', 'thumbnail'].includes(body.action)) throw mediaIssue('Unknown action.')
   const file = body.action === 'thumbnail'
    ? await call(client, 'media_download', { p_room_id: roomId, p_file: fileId, p_thumbnail: true })
    : await call(client, 'file_download', { p_room_id: roomId, p_file: fileId })
   checkedPath(file, roomId)
   const { data, error } = await admin.storage.from(BUCKET).download(file.path)
   if (error || !data) throw mediaIssue('File unavailable.', 404)
   if (!storedExtension(file.mime) || data.size !== file.size || await digest(new Uint8Array(await data.arrayBuffer())) !== file.sha256) {
    if (body.action === 'thumbnail') throw mediaIssue('This preview failed verification.', 410)
    await rejectFile(file)
    throw mediaIssue('This file failed verification and was removed.', 410)
   }
   const safeName = String(file.name).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 180)
   return new Response(data, { headers: { ...cors, 'Content-Type': file.mime, 'Content-Security-Policy': "default-src 'none'; sandbox", 'Content-Disposition': `attachment; filename="download.${storedExtension(file.mime)}"; filename*=UTF-8''${encodeURIComponent(safeName).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())}` } })
  } catch (error) { return json({ error: error.status ? error.message : 'The file service is temporarily unavailable.' }, error.status || 503) }
 }
}
