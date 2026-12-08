const DB_NAME = 'icue-room-attachment-drafts'
const STORE = 'attachments'
let database
let writes = Promise.resolve()
let bufferFallback = false
let activeAccount = null
const isActiveAccount = accountId => Boolean(accountId && accountId === activeAccount)

function open() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  database ??= new Promise(resolve => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => {
      req.result.onversionchange = () => { req.result.close(); database = null }
      resolve(req.result)
    }
    req.onerror = req.onblocked = () => { database = null; resolve(null) }
  })
  return database
}

async function operation(mode, run, fallback) {
  try {
    const db = await open()
    if (!db) return fallback
    return await new Promise(resolve => {
      const tx = db.transaction(STORE, mode), req = run(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(req.result ?? true)
      tx.onabort = tx.onerror = () => resolve(fallback)
    })
  } catch { return fallback }
}

const keys = (...prefix) => IDBKeyRange.bound(prefix, [...prefix, []])
function write(run) {
  // Blob conversion may outlive the click that started it. Serialize writes and
  // removals so logout or removal cannot be followed by a stale write.
  const result = writes.then(run).catch(() => false)
  writes = result
  return result
}

async function toBufferRecord(entry) {
  const { prepared, source, ...fields } = entry
  if (prepared) {
    const { blob, ...manifest } = prepared
    return { ...fields, prepared: manifest, fileBytes: await blob.arrayBuffer(), byteType: blob.type }
  }
  if (!source) return entry
  return { ...fields, fileBytes: await source.arrayBuffer(), byteType: source.type }
}

function fromBufferRecord(entry) {
  if (!entry.fileBytes) return entry
  const { fileBytes, byteType, prepared, ...fields } = entry
  const source = new File([fileBytes], prepared?.name || fields.name, { type: byteType })
  return { ...fields, source, prepared: prepared ? { ...prepared, blob: source } : undefined }
}

export const readAttachmentDrafts = async (accountId, roomId) => {
  await writes
  if (!isActiveAccount(accountId)) return []
  const records = await operation('readonly', store => store.getAll(keys(accountId, roomId)), [])
  return isActiveAccount(accountId) ? records.map(fromBufferRecord) : []
}
export const readAttachmentRooms = async accountId => {
  await writes
  if (!isActiveAccount(accountId)) return new Set()
  const records = await operation('readonly', store => store.getAllKeys(keys(accountId)), [])
  return new Set(isActiveAccount(accountId) ? records.map(key => key[1]) : [])
}
export function saveAttachmentDraft(accountId, roomId, entry) {
  if (!isActiveAccount(accountId)) return Promise.resolve(false)
  return write(async () => {
    if (!isActiveAccount(accountId)) return false
    const put = value => operation('readwrite', store => store.put(value, [accountId, roomId, entry.id]), false)
    if (!bufferFallback) {
      if (await put(entry)) return true
      if (!entry.source && !entry.prepared) return false
    }
    // WebKit can support IndexedDB in contexts where Blob/File cloning fails.
    const bytes = await toBufferRecord(entry)
    if (!isActiveAccount(accountId)) return false
    const saved = await put(bytes)
    if (saved) bufferFallback = true
    return Boolean(saved)
  })
}
export const deleteAttachmentDraft = (accountId, roomId, id) => write(() =>
  operation('readwrite', store => store.delete([accountId, roomId, id]), false))
export const clearAttachmentDrafts = (accountId, roomId) => write(() =>
  operation('readwrite', store => store.delete(keys(...(roomId ? [accountId, roomId] : [accountId]))), false))

// The send envelope is per tab. Keep the client ID across a reload if the
// request was acknowledged by the server but the tab never saw its response.
const sendPrefix = accountId => `icue.room.attachment-send:${accountId}:`
export function readAttachmentSend(accountId, roomId) {
  if (!isActiveAccount(accountId)) return null
  try { return JSON.parse(sessionStorage.getItem(sendPrefix(accountId) + roomId)) } catch { return null }
}
export function saveAttachmentSend(accountId, roomId, draft) {
  if (!isActiveAccount(accountId)) return
  try { sessionStorage.setItem(sendPrefix(accountId) + roomId, JSON.stringify(draft)) } catch { /* In-memory retries still work. */ }
}
export function clearAttachmentSends(accountId, keepRooms = new Set()) {
  try {
    const prefix = sendPrefix(accountId)
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index)
      if (key?.startsWith(prefix) && !keepRooms.has(key.slice(prefix.length))) sessionStorage.removeItem(key)
    }
  } catch { /* Storage access is optional. */ }
}
export function clearAttachmentSend(accountId, roomId) {
  try { sessionStorage.removeItem(sendPrefix(accountId) + roomId) } catch { /* Storage access is optional. */ }
}

export function setRoomAttachmentAccount(accountId) {
  const previous = activeAccount
  if (previous === accountId) return
  activeAccount = accountId
  if (previous) {
    void clearAttachmentDrafts(previous)
    clearAttachmentSends(previous)
  }
}
