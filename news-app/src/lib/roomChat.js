import { supabase } from './supabase'
import { withDeadline } from '../../../shared/resilience/requests.js'

export async function roomChatRpc(name, args = {}, { signal } = {}) {
  return withDeadline(async requestSignal => {
    const { data, error } = await supabase.rpc(`room_chat_${name}`, args).abortSignal(requestSignal)
    if (error) throw error
    return data
  }, { signal, timeoutMs: 12_000 })
}

export function subscribeRoomActivity(roomId, refresh) {
  if (!supabase.channel) return undefined
  const channel = supabase.channel(`room-activity:${roomId}:${crypto.randomUUID()}`)
  for (const event of ['INSERT', 'UPDATE']) {
    channel.on('postgres_changes', {
      event, schema: 'public', table: 'room_chat_activity', filter: `room_id=eq.${roomId}`,
    }, refresh)
  }
  channel.subscribe(status => {
    if (status === 'SUBSCRIBED') refresh()
  })
  return () => { void supabase.removeChannel(channel) }
}

const closingDmChannels = new Map()

export function subscribeDirectInbox(userId, { onState, onSignal, onConnected }) {
  if (!supabase.channel) return undefined
  let channel, closed = false
  const join = () => {
    if (closed) return
    channel = supabase.channel(`icue-dm:${userId}`, { config: { private: true } })
    for (const event of ['INSERT', 'UPDATE']) {
      channel.on('postgres_changes', {
        event, schema: 'public', table: 'room_chat_dm_state', filter: `user_id=eq.${userId}`,
      }, ({ new: state }) => { if (!closed) onState(state) })
    }
    channel.on('broadcast', { event: 'dm_signal' }, ({ payload }) => { if (!closed) onSignal(payload) })
    channel.subscribe(status => { if (!closed) onConnected(status === 'SUBSCRIBED') })
  }
  const closing = closingDmChannels.get(userId)
  if (closing) void closing.then(join)
  else join()
  return () => {
    closed = true
    if (!channel) return
    const leaving = supabase.removeChannel(channel).catch(() => {})
    closingDmChannels.set(userId, leaving)
    void leaving.then(() => { if (closingDmChannels.get(userId) === leaving) closingDmChannels.delete(userId) })
  }
}

export function validateRoomFile(file) {
  const extension = file?.name?.split('.').at(-1)?.toLowerCase()
  const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', mp4: 'video/mp4' }[extension]
  const types = new Set(['', 'application/octet-stream', mime])
  if (mime === 'image/jpeg') { types.add('image/jpg'); types.add('image/pjpeg') }
  if (!mime || !file.size || file.size > 4 * 1024 * 1024 || !types.has(file.type)) throw new Error('ROOM_FILE_TYPE_SIZE')
}

const ROOM_FILES_URL = '/.netlify/functions/room-chat-files'
const MEDIA_PART_BYTES = 1024 * 1024

async function roomFileAuth(accountId) {
  const session = await supabase.auth.getSession()
  const active = session.data?.session
  if (session.error || !active || (accountId && active.user.id !== accountId)) {
    throw Object.assign(new Error('ROOM_AUTH'), { status: 403 })
  }
  return `Bearer ${active.access_token}`
}

async function roomFileRequest(body, { signal, accountId, read = response => response } = {}) {
  const headers = { Authorization: await roomFileAuth(accountId) }
  const form = body instanceof FormData
  if (!form) headers['Content-Type'] = 'application/json'
  return withDeadline(async requestSignal => {
    const response = await fetch(ROOM_FILES_URL, { method: 'POST', credentials: 'omit', cache: 'no-store', headers, body: form ? body : JSON.stringify(body), signal: requestSignal })
    if (!response.ok) throw Object.assign(new Error('ROOM_FILE_FAILED'), { status: response.status })
    return read(response)
  }, { signal, timeoutMs: 90_000 })
}

async function uploadRoomPart(roomId, uploadId, offset, prepared, { accountId, signal, onProgress }) {
  const part = prepared.blob.slice(offset, offset + MEDIA_PART_BYTES, prepared.mime)
  const form = new FormData()
  form.append('room_id', roomId)
  form.append('upload_id', uploadId)
  form.append('offset', String(offset))
  form.append('file', part, prepared.name)
  const authorization = await roomFileAuth(accountId)
  return withDeadline(requestSignal => new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    const fail = status => reject(Object.assign(new Error('ROOM_FILE_FAILED'), { status }))
    const abort = () => request.abort()
    requestSignal.throwIfAborted()
    request.open('POST', ROOM_FILES_URL)
    request.setRequestHeader('Authorization', authorization)
    request.responseType = 'json'
    request.onload = () => request.status >= 200 && request.status < 300 ? resolve(request.response) : fail(request.status)
    request.onerror = () => fail(503)
    request.onabort = () => reject(requestSignal.reason || new DOMException('Upload cancelled', 'AbortError'))
    request.onloadend = () => requestSignal.removeEventListener('abort', abort)
    request.upload.onprogress = event => {
      if (event.lengthComputable) onProgress(offset + Math.round(part.size * event.loaded / event.total))
    }
    requestSignal.addEventListener('abort', abort, { once: true })
    request.send(form)
  }), { signal, timeoutMs: 25_000 })
}

// Retries use the same manifest and bytes. The server returns its durable
// offset, so a lost acknowledgement never creates another attachment.
async function retryPart(operation, signal) {
  for (const delay of [500, 1250, null]) {
    signal.throwIfAborted()
    try { return await operation() } catch (error) {
      signal.throwIfAborted()
      if (delay == null || (error.status && ![409, 429].includes(error.status) && error.status < 500)) throw error
      await new Promise((resolve, reject) => {
        const finish = () => { signal.removeEventListener('abort', abort); resolve() }
        const abort = () => { clearTimeout(timer); reject(signal.reason) }
        const timer = setTimeout(finish, delay)
        signal.addEventListener('abort', abort, { once: true })
      })
    }
  }
}

export async function transferRoomAttachment(roomId, clientId, prepared, options) {
  const { signal, onProgress } = options
  const action = (name, fields) => retryPart(async () =>
    (await roomFileRequest({ action: name, room_id: roomId, ...fields }, options)).json(), signal)
  let state = await action('media_begin', {
    client_id: clientId, name: prepared.name, mime: prepared.mime, mode: prepared.mode,
    size: prepared.blob.size, sha256: prepared.hash,
  })
  if (state?.state === 'attached' || state?.file) return state
  const uploadId = state?.upload_id
  if (!uploadId || !Number.isInteger(state.offset) || state.offset < 0 || state.offset > prepared.blob.size) throw new Error('ROOM_UPLOAD_STATE')
  onProgress(state.offset)
  while (state.offset < prepared.blob.size) {
    const offset = state.offset
    state = await retryPart(() => uploadRoomPart(roomId, uploadId, offset, prepared, options), signal)
    if (state?.state === 'attached' || state?.file) return state
    if (state?.upload_id !== uploadId || !Number.isInteger(state.offset) || state.offset > prepared.blob.size
      || state.offset < Math.min(offset + MEDIA_PART_BYTES, prepared.blob.size)) {
      throw new Error('ROOM_UPLOAD_STATE')
    }
    onProgress(state.offset)
  }
  return action('media_finalize', { upload_id: uploadId })
}

export async function cancelRoomAttachment(roomId, clientId, options) {
  await roomFileRequest({ action: 'media_cancel', room_id: roomId, client_id: clientId }, options)
}

export async function recordRoomNetwork({ signal } = {}) {
  const { data, error } = await supabase.auth.getSession()
  if (error || !data.session) return
  await withDeadline(async requestSignal => {
    await fetch('/.netlify/functions/room-chat-network', { method: 'POST', credentials: 'omit', cache: 'no-store', headers: { Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' }, body: '{}', signal: requestSignal })
  }, { signal, timeoutMs: 10_000 })
}

export async function uploadRoomFile(roomId, file, clientId, options) {
  validateRoomFile(file)
  const form = new FormData()
  form.append('file', file, file.name)
  form.append('room_id', roomId)
  form.append('client_id', clientId)
  return (await roomFileRequest(form, options)).json()
}

export async function discardRoomFile(roomId, fileId, options) {
  await roomFileRequest({ action: 'discard', room_id: roomId, file_id: fileId }, options)
}

export async function downloadRoomFile(roomId, file, options) {
  const blob = await readRoomMedia(roomId, file.id, false, options)
  if (options?.signal?.aborted) return
  const url = URL.createObjectURL(blob), link = document.createElement('a')
  link.href = url; link.download = file.name
  document.body.appendChild(link); link.click(); link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export async function readRoomMedia(roomId, fileId, thumbnail, options) {
  return roomFileRequest({ action: thumbnail ? 'thumbnail' : 'download', room_id: roomId, file_id: fileId },
    { ...options, read: response => response.blob() })
}
