import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = name => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8')
const lines = name => read(name).split('\n').filter(line => line.trim() && !line.startsWith('#'))

const cacheRules = []
let folder = ''
for (const line of lines('_headers')) {
  if (line.startsWith('/')) folder = line.trim()
  else if (/^\s+cache-control:/i.test(line)) cacheRules.push({ folder, value: line.split(':')[1].trim() })
}
const redirects = lines('_redirects').map(line => line.trim().split(/\s+/))
const matches = (pattern, path) => pattern.endsWith('/*') ? `${path}/`.startsWith(pattern.slice(0, -1)) : pattern === path
const firstRedirect = path => redirects.find(([from]) => matches(from, path))

test('a missing script is redirected, so browsers never keep a page in its place for a year', () => {
  const yearLong = cacheRules.filter(rule => /immutable/.test(rule.value))
  assert.ok(yearLong.length)
  for (const { folder } of yearLong) {
    assert.match(folder, /\/assets\/\*$/, 'only script folders have names that change with the contents')
    assert.deepEqual(firstRedirect(folder.replace('*', 'index-0ldHash1.js')).slice(1), ['/missing-file', '302'], folder)
  }
  assert.equal(cacheRules.some(rule => matches(rule.folder, '/missing-file')), false)
})

test('every section published by the build has a cache rule for its scripts', () => {
  const sections = [...read('scripts/postbuild.mjs').matchAll(/copyDir\(path\.join\(root, '([\w-]+)'\), path\.join\(homeDist, '\1'\)\)/g)]
    .map(match => match[1]).filter(name => name !== 'public')
  assert.ok(sections.length >= 9)
  for (const path of ['/assets/*', ...sections.map(name => `/${name}/assets/*`)]) {
    assert.ok(cacheRules.some(rule => rule.folder === path), path)
  }
})

test('no file gets two cache rules, because Netlify joins them', () => {
  for (const { folder } of cacheRules) {
    assert.match(folder, /^\/.+\/\*$/)
    assert.deepEqual(cacheRules.filter(rule => matches(rule.folder, folder.replace('*', 'file'))).map(rule => rule.folder), [folder])
  }
})

test('pages and documents are still checked on every visit', () => {
  for (const path of ['/', '/index.html', '/about-us', '/news-archive/3', '/past-projects/1', '/newsroom/article/a', '/files/speech.pdf', '/public/files/compliance/a.pdf']) {
    assert.equal(cacheRules.some(rule => matches(rule.folder, path)), false, path)
  }
})
