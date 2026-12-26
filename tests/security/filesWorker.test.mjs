import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import worker, { FILES } from '../../cloudflare/files/worker.mjs'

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

test('videos and archives keep their own type and cache time', async () => {
  const video = await get('https://files.test/newsroom/b4c91dc6-4d85-40fc-b44b-c700bad8ef17.mp4', { headers: { Range: 'bytes=2-5' } })
  assert.equal(video.status, 206)
  assert.equal(video.headers.get('Content-Type'), 'video/mp4')
  assert.match(video.headers.get('Cache-Control'), /immutable/)
  const archive = await get('https://files.test/files/photos.zip')
  assert.equal(archive.headers.get('Content-Type'), 'application/zip')
  assert.equal(archive.headers.get('Cache-Control'), 'public, max-age=86400')
})

test('every listed file is sent with a known type', async () => {
  for (const key of FILES) {
    assert.match((await get(`https://files.test/${key}`)).headers.get('Content-Type'), /^(application|audio|font|video)\//, key)
  }
})

test('every redirect to the file server names a file it serves', async () => {
  const redirects = await readFile(new URL('../../_redirects', import.meta.url), 'utf8')
  const targets = [...redirects.matchAll(/https:\/\/icue-files\.[\w.-]+\/(\S+)/g)].map((match) => match[1])
  assert(targets.length >= 6)
  for (const target of targets) assert(FILES.has(target), target)
})

test('only fonts can be read by scripts on other sites', async () => {
  const font = await get('https://files.test/fonts/NotoSansCJKjp-Regular.ttf')
  assert.equal(font.headers.get('Content-Type'), 'font/ttf')
  assert.equal(font.headers.get('Access-Control-Allow-Origin'), '*')
  assert.equal((await get()).headers.has('Access-Control-Allow-Origin'), false)
})
