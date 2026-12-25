// Article photos are stored twice: `<id>.full.webp` for reading and
// `<id>.card.webp` for thumbnails. The name alone says that the smaller copy
// exists, so older uploads and external covers keep working unchanged.
export const ARTICLE_IMAGE_WIDTHS = { full: 1920, card: 800 }
const QUALITY = { full: 0.82, card: 0.76 }
const RESIZABLE = new Set(['image/jpeg', 'image/png', 'image/webp'])
const PAIRED = /\.full\.(webp|jpg)$/

export function articleCardUrl(url) {
  return typeof url === 'string' ? url.replace(PAIRED, '.card.$1') : url
}

// The stored files that belong to one saved path, for deletion.
export function articleImagePaths(path) {
  const card = articleCardUrl(path)
  return card === path ? [path] : [path, card]
}

export function articleImageProps(url, sizes) {
  const card = articleCardUrl(url)
  if (card === url) return { src: url }
  return {
    src: url,
    srcSet: `${card} ${ARTICLE_IMAGE_WIDTHS.card}w, ${url} ${ARTICLE_IMAGE_WIDTHS.full}w`,
    sizes,
  }
}

function draw(image, sourceWidth, sourceHeight, maxWidth, opaque) {
  const scale = Math.min(1, maxWidth / sourceWidth)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(sourceWidth * scale))
  canvas.height = Math.max(1, Math.round(sourceHeight * scale))
  const context = canvas.getContext('2d')
  if (!context) return null
  context.imageSmoothingQuality = 'high'
  if (opaque) {
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
  }
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}

const encode = (canvas, type, quality) => new Promise(resolve => canvas.toBlob(resolve, type, quality))

// Returns { full, card, ext, type }, or null when the file should be uploaded
// as it is (GIF, SVG, video, undecodable, or already smaller than our copy).
export async function prepareArticleImage(file) {
  if (!RESIZABLE.has(file?.type) || typeof createImageBitmap !== 'function') return null
  let bitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    return null
  }
  try {
    // Safari returns PNG when it cannot encode WebP; use JPEG there.
    for (const [type, ext] of [['image/webp', 'webp'], ['image/jpeg', 'jpg']]) {
      const copies = {}
      for (const size of ['full', 'card']) {
        const canvas = draw(bitmap, bitmap.width, bitmap.height, ARTICLE_IMAGE_WIDTHS[size], ext === 'jpg')
        const blob = canvas && await encode(canvas, type, QUALITY[size])
        if (canvas) canvas.width = canvas.height = 1
        if (blob?.type !== type) break
        copies[size] = blob
      }
      if (!copies.card) continue
      if (bitmap.width <= ARTICLE_IMAGE_WIDTHS.card && copies.full.size >= file.size) return null
      return { ...copies, ext, type }
    }
    return null
  } finally {
    bitmap.close()
  }
}
