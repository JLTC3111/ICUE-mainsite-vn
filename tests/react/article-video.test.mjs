import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('an article video is only requested after the reader presses play', () => {
  const source = readFileSync(new URL('../../news-app/src/components/magicui/HeroVideoDialog.jsx', import.meta.url), 'utf8')
  const trigger = source.slice(source.lastIndexOf('  return ('))
  assert.match(trigger, /hero-video-dialog__trigger/)
  assert.doesNotMatch(trigger, /<video|videoSrc/)
  assert.equal(source.match(/<video/g).length, 1)
  assert.match(source, /const overlay = open \? \(/)
})
