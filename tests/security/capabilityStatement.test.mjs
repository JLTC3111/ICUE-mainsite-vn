import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { capabilityStatementFilename, capabilityStatementUrl } from '../../shared/site-routes/capabilityStatement.js'

test('the capability statement leaves for R2 before the general /docs rule', async () => {
  const rules = (await readFile(new URL('../../_redirects', import.meta.url), 'utf8')).split('\n').map((line) => line.trim().split(/\s+/))
  const pdf = rules.findIndex(([from]) => from === '/docs/capability_statement.pdf')
  assert(pdf >= 0 && pdf < rules.findIndex(([from]) => from === '/docs/*'))
  assert.match(rules[pdf][1], /^https:\/\/icue-files\.[\w-]+\.workers\.dev\/docs\/capability_statement\.pdf$/)
  assert.equal(rules[pdf][2], '302')
})

test('every language keeps its own save name, in a form the file server accepts', () => {
  for (const lang of ['vi', 'en', 'de', 'fr', 'ko', 'ja']) {
    const name = new URL(capabilityStatementUrl(lang), 'https://vi.icue.vn').searchParams.get('name')
    assert.equal(name, capabilityStatementFilename(lang))
    assert.match(name, /^[\w-]{1,80}\.pdf$/)
  }
})
