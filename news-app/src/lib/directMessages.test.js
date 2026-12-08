import assert from 'node:assert/strict'
import test from 'node:test'
import { applyDmPage, applyDmSignal, DM_PRESENCE_MS, DM_TYPING_MS, newerDmState, visibleDmReadTarget } from './directMessages.js'

const msg = (id, user_id = 'peer') => ({ id: String(id), user_id })

test('incremental DM sync merges stable IDs and removes tombstones without opening older pages', () => {
  const initial = applyDmPage(undefined, { cursor: '5', has_more: true, messages: [msg(100), msg(101)] })
  const changes = { cursor: '9', removed: ['101'], messages: [msg(40), { ...msg(100), edited_at: 'now' }, msg(102), msg(103)] }
  const next = applyDmPage(initial, changes)
  assert.deepEqual(next.messages.map(message => message.id), ['100', '102', '103'])
  assert.equal(next.messages[0].edited_at, 'now')
  assert.deepEqual(applyDmPage(next, changes), next)
  assert.equal(next.has_more, true)
  assert.equal(next.dmCursor, '9')
  assert.equal(applyDmPage(next, { cursor: '9', messages: [] }).messages, next.messages)
})

test('metadata delivered out of order cannot restore an old unread counter or receipt', () => {
  const first = newerDmState(null, { version: '9007199254740992', message_version: '4', last_read_id: '80', peer_read_id: '77', first_unread_id: '90', unread_count: '12' })
  const second = newerDmState(first, { ...first, version: '9007199254740993', last_read_id: '102', first_unread_id: null, unread_count: 0 })
  assert.equal(first.unread_count, 12)
  assert.equal(second.last_read_id, '102')
  assert.equal(newerDmState(second, first), second)
})

test('read targets stop at the first unseen inbound message', () => {
  const state = { first_unread_id: '13' }
  const messages = [msg(12), msg(13), msg(14, 'self'), { ...msg(15), deleted_at: 'now' }, msg(16), msg(17)]
  const seen = new Set(['16'])
  assert.equal(visibleDmReadTarget(messages, state, seen, 'self'), null)
  assert.equal(visibleDmReadTarget(messages.slice(3), state, seen, 'self'), null)
  seen.add('13')
  assert.equal(visibleDmReadTarget(messages, state, seen, 'self'), '16')
})

test('leaving one device preserves another device and older typing events cannot revive it', () => {
  const devices = new Map()
  const signal = (device_id, sequence, kind) => ({ device_id, sequence, kind })
  assert.ok(applyDmSignal(devices, signal('desktop', 1, 'typing'), 10))
  assert.equal(devices.get('desktop').typingUntil, 10 + DM_TYPING_MS)
  assert.ok(applyDmSignal(devices, signal('phone', 1, 'join'), 12))
  assert.ok(applyDmSignal(devices, signal('desktop', 3, 'leave'), 20))
  assert.equal(applyDmSignal(devices, signal('desktop', 2, 'typing'), 23), false)
  assert.equal(devices.get('desktop').onlineUntil, 0)
  assert.equal(devices.get('phone').onlineUntil, 12 + DM_PRESENCE_MS)
})
