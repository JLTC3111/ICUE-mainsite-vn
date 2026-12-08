import { useEffect, useMemo, useReducer } from 'react'
import { cancelRoomAttachment, transferRoomAttachment } from '../lib/roomChat'
import { describeRoomMedia, optimizeRoomPhoto, prepareRoomUpload, roomMediaError } from '../lib/roomImageOptimization'
import { clearAttachmentDrafts, deleteAttachmentDraft, readAttachmentDrafts, readAttachmentRooms, saveAttachmentDraft } from '../lib/roomAttachmentDrafts'

const EMPTY = []
const MAX_TRANSFERS = 2
let encoding = Promise.resolve()

function workerPhoto(file, signal) {
  const run = encoding.then(async () => {
    signal.throwIfAborted()
    if (typeof Worker !== 'function') return optimizeRoomPhoto(file, signal)
    const result = await new Promise((resolve, reject) => {
      let worker
      try { worker = new Worker(new URL('../lib/roomImageWorker.js', import.meta.url), { type: 'module' }) }
      catch { resolve(null); return }
      const finish = (value, error) => {
        worker.terminate()
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
        if (error) reject(error)
        else resolve(value)
      }
      const abort = () => finish(null, signal.reason)
      const timer = setTimeout(() => finish(null, roomMediaError('mediaInvalid')), 30_000)
      signal.addEventListener('abort', abort, { once: true })
      worker.onmessage = ({ data }) => finish(data.result, data.key && roomMediaError(data.key))
      worker.onerror = () => finish(null)
      worker.postMessage(file)
    })
    return result || optimizeRoomPhoto(file, signal)
  })
  encoding = run.catch(() => {})
  return run
}

function errorLabel(error) {
  if (error.mediaKey) return error.mediaKey
  if (error.status === 401 || error.status === 403) return 'mediaDenied'
  if (error.status === 413) return 'mediaFileTooLarge'
  if (error.status === 415 || error.status === 400) return 'mediaInvalid'
  if (error.status === 429) return 'mediaBusy'
  if (error.status === 409) return 'mediaConflict'
  return 'mediaInterrupted'
}

function createAttachments(accountId, changed) {
  const rooms = new Map(), loaded = new Set(), transfers = new Map()
  let allowed = new Set(), suspended = true, allowedKey
  const items = roomId => rooms.get(roomId) || EMPTY

  function set(roomId, values) {
    rooms.set(roomId, values)
    if (!suspended) changed()
  }
  function update(roomId, id, fields) {
    set(roomId, items(roomId).map(item => item.id === id ? { ...item, ...fields } : item))
  }
  function persist(roomId, item) {
    const entry = { ...item }
    delete entry.progress
    delete entry.volatile
    return saveAttachmentDraft(accountId, roomId, entry).then(saved => {
      if (!saved && items(roomId).some(file => file.id === entry.id)) update(roomId, entry.id, { volatile: true })
    })
  }
  function forget(roomId, id) {
    set(roomId, items(roomId).filter(item => item.id !== id))
    void deleteAttachmentDraft(accountId, roomId, id)
  }

  function allow(ids) {
    allowed = ids
    const key = [...ids].sort().join(',')
    if (key === allowedKey) return
    allowedKey = key
    for (const [roomId, files] of rooms) {
      if (ids.has(roomId)) continue
      for (const item of files) transfers.get(item.id)?.abort()
      rooms.delete(roomId)
      loaded.delete(roomId)
    }
    if (!suspended) changed()
    void readAttachmentRooms(accountId).then(idsOnDisk => {
      if (suspended) return
      for (const id of idsOnDisk) if (!allowed.has(id)) void clearAttachmentDrafts(accountId, id)
    })
  }

  async function hydrate(roomId) {
    if (!roomId || !allowed.has(roomId) || loaded.has(roomId)) return
    const stored = await readAttachmentDrafts(accountId, roomId)
    if (suspended || !allowed.has(roomId) || loaded.has(roomId)) return
    loaded.add(roomId)
    const active = items(roomId)
    const known = new Set(active.map(item => item.id))
    set(roomId, [...active, ...stored.filter(item => !known.has(item.id)).map(item => {
      const held = ['cancelled', 'failed'].includes(item.state)
      return { ...item, state: held ? item.state : 'queued', progress: 0 }
    })])
    pump()
  }

  function pump() {
    if (suspended || transfers.size >= MAX_TRANSFERS) return
    for (const [roomId, files] of rooms) {
      if (!allowed.has(roomId)) continue
      for (const item of files) {
        if (transfers.size >= MAX_TRANSFERS) return
        if (item.state === 'queued' && !transfers.has(item.id)) void run(roomId, item)
      }
    }
  }

  async function run(roomId, item) {
    const controller = new AbortController(), { signal } = controller
    transfers.set(item.id, controller)
    let current = item
    const stillActive = () => !suspended && !signal.aborted && allowed.has(roomId)
      && transfers.get(item.id) === controller && items(roomId).some(file => file.id === item.id)
    const record = (fields, durable = false) => {
      if (!stillActive()) return
      current = { ...current, ...fields }
      update(roomId, item.id, fields)
      if (durable) return persist(roomId, current)
    }
    try {
      if (!current.prepared) {
        const format = describeRoomMedia(current.source, current.original)
        record({ state: format.optimize ? 'optimizing' : 'uploading' })
        current.prepared = await prepareRoomUpload(current.source, current.original, signal, workerPhoto)
      }
      signal.throwIfAborted()
      await record({ prepared: current.prepared, source: current.prepared.blob, state: 'uploading', progress: 0 }, true)
      signal.throwIfAborted()
      let progress = 0
      const result = await transferRoomAttachment(roomId, item.id, current.prepared, {
        accountId, signal,
        onProgress: received => {
          const next = Math.floor(received / current.prepared.blob.size * 20) * 5
          if (next > progress) { progress = next; record({ progress }) }
        },
      })
      if (!stillActive()) return
      if (result.state === 'attached') { forget(roomId, item.id); return }
      if (result.state !== 'ready' || !result.file?.id) throw new Error('ROOM_UPLOAD_STATE')
      // Keep the prepared bytes and manifest for a reload or uncertain response.
      record({ state: 'uploaded', file: result.file, progress: 100 }, true)
    } catch (error) {
      record({ state: 'failed', issue: errorLabel(error) }, true)
    } finally {
      if (transfers.get(item.id) === controller) transfers.delete(item.id)
      pump()
    }
  }
  return {
    items, allow, hydrate,
    ready: roomId => items(roomId).filter(item => item.state === 'uploaded').map(item => item.file),
    loading: roomId => Boolean(roomId && allowed.has(roomId) && !loaded.has(roomId)),
    start() { suspended = false; pump() },
    stop() {
      suspended = true
      for (const controller of transfers.values()) controller.abort()
      transfers.clear()
      for (const [roomId, files] of rooms) rooms.set(roomId, files.map(item => ['optimizing', 'uploading'].includes(item.state)
        ? { ...item, state: 'queued' } : item))
    },
    add(roomId, selected, original) {
      if (!allowed.has(roomId) || items(roomId).length + selected.length > 5) return
      const next = selected.map(source => {
        const entry = { id: crypto.randomUUID(), name: source.name, size: source.size, source, original, state: 'queued', progress: 0 }
        try { describeRoomMedia(source, original) }
        catch (error) { return { ...entry, source: null, state: 'failed', issue: errorLabel(error) } }
        return entry
      })
      set(roomId, [...items(roomId), ...next])
      for (const item of next) persist(roomId, item)
      pump()
    },
    cancel(roomId, id) {
      const item = items(roomId).find(file => file.id === id)
      if (!item || !['queued', 'optimizing', 'uploading'].includes(item.state)) return
      transfers.get(id)?.abort()
      const cancelled = { ...item, state: 'cancelled' }
      update(roomId, id, { state: 'cancelled' })
      persist(roomId, cancelled)
    },
    retry(roomId, id) {
      const item = items(roomId).find(file => file.id === id)
      if (!item?.source || !['failed', 'cancelled'].includes(item.state)) return
      const queued = { ...item, state: 'queued', issue: null }
      update(roomId, id, { state: 'queued', issue: null })
      persist(roomId, queued)
      pump()
    },
    remove(roomId, id) {
      transfers.get(id)?.abort()
      forget(roomId, id)
      // If the server is finishing or unreachable, the short lease still
      // protects any bytes. Its expiry moves them to review, never to deletion.
      void cancelRoomAttachment(roomId, id, { accountId }).catch(() => {})
    },
    consume(roomId, fileIds) {
      for (const item of items(roomId)) if (fileIds.includes(item.file?.id)) forget(roomId, item.id)
    },
  }
}

export default function useRoomAttachments(accountId) {
  const [, changed] = useReducer(count => count + 1, 0)
  const attachments = useMemo(() => createAttachments(accountId, changed), [accountId])
  useEffect(() => { attachments.start(); return () => attachments.stop() }, [attachments])
  return attachments
}
