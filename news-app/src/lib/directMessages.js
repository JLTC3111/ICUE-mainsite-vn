import { mergeRoomMessages } from './roomDocument.js'
import { validateRoomPage } from './roomTimeline.js'

export const DM_PRESENCE_MS = 36_000
export const DM_TYPING_MS = 5500
export const DM_TYPING_INTERVAL_MS = 2500
const DM_SIGNALS = new Set(['join', 'online', 'leave', 'typing', 'stop_typing'])

const isCursor = value => /^\d+$/.test(String(value))
export const afterDmCursor = (id, cursor) => BigInt(id) > BigInt(cursor)

export function newerDmState(previous, state) {
  const count = Number(state?.unread_count)
  if (!state || !isCursor(state.version) || !isCursor(state.message_version) || !isCursor(state.last_read_id)
    || !isCursor(state.peer_read_id) || (state.first_unread_id != null && !isCursor(state.first_unread_id))
    || !Number.isSafeInteger(count) || count < 0 || state.unread_count == null) return previous
  return !previous || afterDmCursor(state.version, previous.version) ? { ...state, unread_count: count } : previous
}

export function applyDmPage(previous, page) {
  validateRoomPage(page)
  if (!isCursor(page.cursor)) throw new Error('ROOM_RESPONSE')
  if (previous?.dmCursor == null) return { messages: page.messages, has_more: page.has_more, dmCursor: page.cursor }
  const floor = previous.messages[0]?.id
  const removed = new Set(page.removed || [])
  const retained = previous.messages.filter(message => !removed.has(String(message.id)))
  // Updates to older, unloaded messages belong to their original history page.
  const changes = previous.has_more && floor != null
    ? page.messages.filter(message => BigInt(message.id) >= BigInt(floor))
    : page.messages
  return {
    ...previous,
    messages: changes.length || retained.length !== previous.messages.length ? mergeRoomMessages(retained, changes) : previous.messages,
    dmCursor: page.cursor,
  }
}

export function visibleDmReadTarget(messages, state, seen, userId) {
  if (state?.first_unread_id == null) return null
  const start = String(state.first_unread_id)
  let target = null, found = false
  for (const message of messages) {
    if (String(message.id) === start) found = true
    if (!found || message.user_id === userId || message.deleted_at) continue
    if (!seen.has(String(message.id))) break
    target = message.id
  }
  return target
}

export function applyDmSignal(devices, signal, now) {
  if (!DM_SIGNALS.has(signal?.kind) || !signal.device_id || !Number.isSafeInteger(signal.sequence)) return false
  const before = devices.get(signal.device_id)
  if (before && signal.sequence <= before.sequence) return false
  for (const [id, device] of devices) if (device.retainUntil <= now) devices.delete(id)
  if (!devices.has(signal.device_id) && devices.size >= 24) devices.delete(devices.keys().next().value)
  const onlineUntil = signal.kind === 'leave' ? 0 : now + DM_PRESENCE_MS
  const typingUntil = signal.kind === 'typing' ? now + DM_TYPING_MS
    : signal.kind === 'leave' || signal.kind === 'stop_typing' ? 0 : before?.typingUntil || 0
  devices.set(signal.device_id, { sequence: signal.sequence, onlineUntil, typingUntil, retainUntil: now + DM_PRESENCE_MS * 2 })
  return true
}
