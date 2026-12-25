import test from 'node:test'
import assert from 'node:assert/strict'
import { articleCardUrl, articleImagePaths, articleImageProps, prepareArticleImage } from './articleImages.js'

test('only paired uploads use a small copy', () => {
  assert.equal(articleCardUrl('https://x/a.full.webp'), 'https://x/a.card.webp')
  assert.equal(articleCardUrl('https://x/a.full.jpg'), 'https://x/a.card.jpg')
  for (const url of ['https://x/a.png', 'https://x/a.full.png', 'https://x/a.full.webp?v=1', 'blob:https://x/1', '', null]) {
    assert.equal(articleCardUrl(url), url)
  }
  assert.deepEqual(articleImageProps('https://x/a.png', '10px'), { src: 'https://x/a.png' })
  assert.equal(articleImageProps('https://x/a.full.webp', '10px').srcSet, 'https://x/a.card.webp 800w, https://x/a.full.webp 1920w')
})

test('deleting a paired image deletes both copies', () => {
  assert.deepEqual(articleImagePaths('u/a.full.webp'), ['u/a.full.webp', 'u/a.card.webp'])
  assert.deepEqual(articleImagePaths('u/a.png'), ['u/a.png'])
})

test('videos, animations and unsupported browsers keep the original file', async () => {
  assert.equal(await prepareArticleImage({ type: 'video/mp4' }), null)
  assert.equal(await prepareArticleImage({ type: 'image/gif' }), null)
  assert.equal(await prepareArticleImage({ type: 'image/png' }), null)
})
