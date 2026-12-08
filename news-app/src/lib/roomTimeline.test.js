import assert from 'node:assert/strict'
import test from 'node:test'
import { createRoomRefresher, readRoomHistory, refreshRoomTimeline } from './roomTimeline.js'

const page = (first, last, has_more, revision) => ({
  messages: Array.from({ length: last - first + 1 }, (_, index) => ({ id: first + index })),
  has_more,
  revision,
})

test('reconnecting across several pages keeps loaded history and refreshes older reactions', async () => {
  const previous = page(1, 51, false, '1')
  const pages = new Map([
    [undefined, page(103, 152, true, '4')],
    [103, page(53, 102, true, '4')],
    [53, page(3, 52, true, '4')],
    [3, page(1, 2, false, '4')],
  ])
  pages.get(3).messages[0].reactions = [{ emoji: 'heart', mine: true, count: 2 }]
  const requests = []
  const read = async before => { requests.push(before); return pages.get(before) }
  const snapshot = await refreshRoomTimeline(read, previous)
  assert.deepEqual(requests, [undefined, 103, 53, 3])
  assert.deepEqual(snapshot.messages.map(message => message.id), page(1, 152).messages.map(message => message.id))
  assert.equal(snapshot.messages[0].reactions[0].count, 2)
  assert.equal(snapshot.has_more, false)
  requests.length = 0
  await refreshRoomTimeline(read, snapshot)
  assert.deepEqual(requests, [undefined], 'A stable revision reuses the loaded prefix')
})

test('a quote jump pages back to its target and a mixed revision requests another refresh', async () => {
  const last = page(101, 150, true, '4')
  const middle = page(51, 100, true, '5')
  const first = page(1, 50, false, '5')
  const result = await readRoomHistory(async before => before === 101 ? middle : first, last, '17')
  assert.equal(result.messages[16].id, 17)
  assert.equal(result.revision, null)
  assert.equal(result.has_more, false)
})

test('refreshing overlapping pages keeps the requested history boundary', async () => {
  const current = page(51, 100, true, '1')
  const refreshed = await refreshRoomTimeline(async before => before == null ? page(52, 101, true, '2') : page(2, 51, true, '2'), current)
  assert.equal(refreshed.messages[0].id, 51)
  assert.equal(refreshed.messages.at(-1).id, 101)
  assert.equal(refreshed.has_more, true)
})

test('live invalidations coalesce and resume queues a fresh read after aborting the hidden one', async () => {
  const started = [], events = []
  const refresher = createRoomRefresher(signal => new Promise(resolve => {
    const serial = started.length + 1
    events.push(signal)
    started.push(() => { if (!signal.aborted) events.push(serial); resolve() })
  }))
  const idle = refresher.refresh()
  await Promise.resolve()
  assert.equal(started.length, 1)
  refresher.refresh()
  refresher.refresh()
  refresher.pause()
  assert.equal(events[0].aborted, true)
  assert.equal(refresher.refresh(), idle)
  started[0]()
  await Promise.resolve()
  assert.equal(started.length, 2)
  started[1]()
  await idle
  assert.equal(events.at(-1), 2)
  assert.equal(events.includes(1), false)
  refresher.dispose()
  await refresher.refresh()
  assert.equal(started.length, 2)
})
