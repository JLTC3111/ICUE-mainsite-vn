import assert from 'node:assert/strict'
import test from 'node:test'
import { keyHeaders, publishableKey, secretKey } from '../../news-app/supabase/functions/_shared/supabase-keys.mjs'

const env = values => name => values[name]

test('replaceable keys are preferred and legacy keys remain the fallback', () => {
  const legacy = { SUPABASE_SERVICE_ROLE_KEY: 'old-secret', SUPABASE_ANON_KEY: 'old-public' }
  assert.equal(secretKey(env({ ...legacy, SUPABASE_SECRET_KEYS: '{"default":"sb_secret_a"}' })), 'sb_secret_a')
  assert.equal(publishableKey(env({ ...legacy, SUPABASE_PUBLISHABLE_KEYS: '{"default":"sb_publishable_a"}' })), 'sb_publishable_a')
  for (const value of [undefined, '', '{}', 'not json']) {
    assert.equal(secretKey(env({ ...legacy, SUPABASE_SECRET_KEYS: value })), 'old-secret')
    assert.equal(publishableKey(env({ ...legacy, SUPABASE_PUBLISHABLE_KEYS: value })), 'old-public')
  }
})

test('only legacy keys are sent as a bearer token', () => {
  assert.deepEqual(keyHeaders('sb_secret_a'), { apikey: 'sb_secret_a' })
  assert.deepEqual(keyHeaders('old.jwt.key'), { apikey: 'old.jwt.key', Authorization: 'Bearer old.jwt.key' })
})
