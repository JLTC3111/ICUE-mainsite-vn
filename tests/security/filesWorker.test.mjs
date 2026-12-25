import test from 'node:test'
import assert from 'node:assert/strict'
import worker from '../../cloudflare/files/worker.mjs'

const url = 'https://files.test/docs/capability_statement.pdf'
const env = {
  FILES: {
    head: async () => ({ size: 10, httpEtag: '"v1"', writeHttpMetadata() {} }),
    get: async (key, { range, onlyIf }) => {
      const object = { size: 10, httpEtag: '"v1"', writeHttpMetadata() {}, body: '0123456789' }
      if (onlyIf.get('If-None-Match') === '"v1"') return { ...object, body: undefined }
      if (range.get('Range') === 'bytes=2-5') return { ...object, body: '2345', range: { offset: 2, length: 4 } }
      if (range.get('Range') === 'bytes=-3') return { ...object, body: '789', range: { suffix: 3 } }
      return object
    },
  },
}
const get = (target = url, init) => worker.fetch(new Request(target, init), env)

test('serves the document, with the requested save name', async () => {
  const response = await get(`${url}?name=ICUE-ho-so-nang-luc.pdf`)
  assert.equal(response.status, 200)
  assert.equal(await response.text(), '0123456789')
  assert.equal(response.headers.get('Content-Disposition'), 'attachment; filename="ICUE-ho-so-nang-luc.pdf"')
  assert.equal((await get(`${url}?name=a"b.pdf`)).headers.has('Content-Disposition'), false)
})

test('supports resumed downloads and unchanged copies', async () => {
  const part = await get(url, { headers: { Range: 'bytes=2-5' } })
  assert.equal(part.status, 206)
  assert.equal(part.headers.get('Content-Range'), 'bytes 2-5/10')
  assert.equal((await get(url, { headers: { Range: 'bytes=-3' } })).headers.get('Content-Range'), 'bytes 7-9/10')
  assert.equal((await get(url, { headers: { 'If-None-Match': '"v1"' } })).status, 304)
  assert.equal((await get(url, { method: 'HEAD' })).headers.get('Content-Length'), '10')
})

test('nothing else in the bucket can be read or changed', async () => {
  assert.equal((await get('https://files.test/private.pdf')).status, 404)
  assert.equal((await get(url, { method: 'PUT', body: 'x' })).status, 405)
})
