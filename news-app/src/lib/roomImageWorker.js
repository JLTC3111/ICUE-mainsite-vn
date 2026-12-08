import { optimizeRoomPhoto } from './roomImageOptimization'

self.onmessage = async ({ data: file }) => {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') {
    self.postMessage({ fallback: true })
    return
  }
  try { self.postMessage({ result: await optimizeRoomPhoto(file) }) }
  catch (error) {
    // Some WebKit builds expose canvas and bitmap APIs to workers but only
    // decode/encode particular image formats on the window.
    const key = error.mediaKey
    self.postMessage(['mediaInvalid', 'mediaDimensions', 'mediaQuality'].includes(key) ? { key } : { fallback: true })
  }
}
