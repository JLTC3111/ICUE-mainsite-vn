import { roomDocumentHasContent, roomDocumentText } from './roomDocument.js'
import { VOICE_DURATION_MS, VOICE_OUTPUT_MIME, VOICE_WAVEFORM_BARS } from '../../supabase/functions/room-chat-files/voiceFormat.mjs'

export const ROOM_REACTIONS = {
  thumbs_up: '👍',
  heart: '❤️',
  laugh: '😂',
  celebrate: '🎉',
  eyes: '👀',
}

export const isRoomVoiceFile = file => file?.mime === VOICE_OUTPUT_MIME
  && file.voice_duration_ms >= 100 && file.voice_duration_ms <= VOICE_DURATION_MS
  && file.voice_waveform?.length === VOICE_WAVEFORM_BARS

export function quoteFromRoomMessage(message) {
  if (!message || message.deleted_at) return null
  return {
    id: message.id,
    display_name: message.display_name,
    alias: message.alias,
    full_name: message.full_name,
    text: roomDocumentText(message.document).replace(/\s+/g, ' ').trim().slice(0, 160),
    kind: message.files?.some(isRoomVoiceFile) ? 'voice'
      : message.files?.length ? 'attachment' : roomDocumentHasContent(message.document) ? 'sticker' : null,
  }
}

export function validateRoomPage(page) {
  let previous = 0n
  if (!Array.isArray(page?.messages)) throw new Error('ROOM_RESPONSE')
  for (const message of page.messages) {
    const id = String(message?.id)
    if (!/^\d+$/.test(id) || BigInt(id) <= previous) throw new Error('ROOM_RESPONSE')
    previous = BigInt(id)
  }
  return page
}

export async function readRoomHistory(readPage, firstPage, throughId) {
  const pages = [validateRoomPage(firstPage)]
  let page = firstPage
  while (throughId != null && page.has_more && page.messages.length && BigInt(page.messages[0].id) > BigInt(throughId)) {
    const before = page.messages[0].id
    page = validateRoomPage(await readPage(before))
    if (page.messages.length && BigInt(page.messages.at(-1).id) >= BigInt(before)) throw new Error('ROOM_RESPONSE')
    pages.push(page)
  }
  return {
    messages: pages.reverse().flatMap(part => part.messages),
    has_more: Boolean(page.has_more),
    revision: pages.every(part => part.revision === firstPage.revision) ? firstPage.revision : null,
  }
}

// Refresh from the latest page through the oldest loaded row. A revision change
// can affect older quotes and reactions, and a reconnect can miss several pages.
export async function refreshRoomTimeline(readPage, previous) {
  const page = validateRoomPage(await readPage())
  const first = page.messages[0]
  const oldestLoaded = previous?.messages[0]
  if (!first || !oldestLoaded || BigInt(first.id) <= BigInt(oldestLoaded.id) || !page.has_more) return page

  if (page.revision != null && page.revision === previous.revision) {
    const older = previous.messages.filter(message => BigInt(message.id) < BigInt(first.id))
    return { ...page, messages: [...older, ...page.messages], has_more: previous.has_more }
  }
  const history = await readRoomHistory(readPage, page, oldestLoaded.id)
  const messages = history.messages.filter(message => BigInt(message.id) >= BigInt(oldestLoaded.id))
  return { ...history, messages, has_more: history.has_more || messages.length < history.messages.length }
}

// Coalesce signals received during a read into one follow-up read. Never apply a
// read started before a visibility pause once the page resumes.
export function createRoomRefresher(read) {
  let controller, running, queued = false, disposed = false
  async function drain() {
    try {
      while (queued && !disposed) {
        queued = false
        controller = new AbortController()
        await read(controller.signal)
      }
    } finally {
      controller = null
      running = null
    }
  }
  function pause() {
    queued = false
    controller?.abort()
  }
  return {
    refresh() {
      if (disposed) return Promise.resolve()
      queued = true
      running ||= Promise.resolve().then(drain)
      return running
    },
    pause,
    dispose() {
      disposed = true
      pause()
    },
  }
}
