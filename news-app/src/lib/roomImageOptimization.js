import { jpegLayout, stripOptimizedMetadata } from '../../supabase/functions/room-chat-files/imageFormat.mjs'

export const ROOM_FILE_BYTES = 4 * 1024 * 1024
export const ROOM_PHOTO_INPUT_BYTES = 20 * 1024 * 1024
const PHOTO_BYTES = 500 * 1024
const MAX_PHOTO_PIXELS = 24_000_000
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', mp4: 'video/mp4' }
export const roomMediaError = key => Object.assign(new Error(key), { mediaKey: key })

export function describeRoomMedia(file, original = false) {
  const mime = MIME[file.name?.split('.').at(-1)?.toLowerCase()]
  const declared = file.type?.toLowerCase()
  if (!mime || (declared && declared !== 'application/octet-stream' && declared !== mime
    && !(mime === 'image/jpeg' && ['image/jpg', 'image/pjpeg'].includes(declared)))) throw roomMediaError('mediaBadType')
  const optimize = !original && mime === 'image/jpeg'
  if (!file.size || file.size > (optimize ? ROOM_PHOTO_INPUT_BYTES : ROOM_FILE_BYTES)) {
    throw roomMediaError(optimize ? 'mediaPhotoTooLarge' : 'mediaFileTooLarge')
  }
  return { mime, optimize, mode: optimize ? 'optimized' : mime === 'video/mp4' ? 'video' : 'original' }
}

function canvas(width, height) {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height)
  const target = document.createElement('canvas')
  target.width = width
  target.height = height
  return target
}

const encode = (target, type, quality) => target.convertToBlob
  ? target.convertToBlob({ type, quality })
  : new Promise(resolve => target.toBlob(resolve, type, quality))

async function decodeImage(blob) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image', colorSpaceConversion: 'default' })
      return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() }
    } catch {
      if (typeof document === 'undefined') throw roomMediaError('mediaDecodeFallback')
    }
  }
  const img = new Image(), url = URL.createObjectURL(blob)
  try {
    img.src = url
    await img.decode()
    return { image: img, width: img.naturalWidth, height: img.naturalHeight, close: () => { img.src = '' } }
  } catch { throw roomMediaError('mediaInvalid') } finally { URL.revokeObjectURL(url) }
}

export function roomPhotoError(reference, result) {
  let total = 0, high = 0
  for (let offset = 0; offset < reference.length; offset += 4) {
    const error = (Math.abs(reference[offset] - result[offset])
      + Math.abs(reference[offset + 1] - result[offset + 1])
      + Math.abs(reference[offset + 2] - result[offset + 2])) / 3
    total += error
    if (error > 28) high++
  }
  return { mean: total * 4 / reference.length, high: high * 4 / reference.length }
}

function stripes(context, width, height) {
  // Compare the exact encoder raster with the decoded result, at equal
  // dimensions. Sample rows at native resolution to retain fine edges.
  const rows = Math.min(32, height), pixels = new Uint8ClampedArray(rows * width * 4)
  for (let row = 0; row < rows; row++) {
    const y = Math.floor(row * height / rows)
    pixels.set(context.getImageData(0, y, width, 1).data, row * width * 4)
  }
  return pixels
}

export async function optimizeRoomPhoto(file, signal) {
  const original = new Uint8Array(await file.arrayBuffer()), source = jpegLayout(original)
  if (!source?.width || !source?.height) throw roomMediaError('mediaInvalid')
  if (Math.max(source.width, source.height) > 8192 || source.width * source.height > MAX_PHOTO_PIXELS) {
    throw roomMediaError('mediaDimensions')
  }
  signal?.throwIfAborted()
  // Small, already-clean images do not need another lossy encode.
  if (file.size <= PHOTO_BYTES && Math.max(source.width, source.height) <= 1920
    && !source.metadata.length && source.end === file.size) return { blob: file, mime: 'image/jpeg' }

  const decoded = await decodeImage(file)
  const target = canvas(1, 1), check = canvas(1, 1)
  try {
    let lastEdge = Infinity, type = 'image/webp'
    for (const edge of [1920, 1600, 1280]) {
      signal?.throwIfAborted()
      const scale = Math.min(1, edge / Math.max(decoded.width, decoded.height))
      const width = Math.max(1, Math.round(decoded.width * scale)), height = Math.max(1, Math.round(decoded.height * scale))
      if (Math.max(width, height) >= lastEdge) continue
      lastEdge = Math.max(width, height)
      target.width = check.width = width
      target.height = check.height = height
      const options = { colorSpace: 'srgb', alpha: false, willReadFrequently: true }
      const raster = target.getContext('2d', options), candidate = check.getContext('2d', options)
      raster.imageSmoothingQuality = 'high'
      raster.drawImage(decoded.image, 0, 0, width, height)
      const reference = stripes(raster, width, height)
      for (const quality of [0.86, 0.78, 0.69]) {
        signal?.throwIfAborted()
        let body = await encode(target, type, quality).catch(() => null)
        if (type === 'image/webp' && body?.type !== type) {
          type = 'image/jpeg'
          body = await encode(target, type, quality)
        }
        if (!body?.size || body.size > PHOTO_BYTES || body.type !== type) continue
        const bytes = new Uint8Array(await body.arrayBuffer())
        const clean = stripOptimizedMetadata(bytes, type)
        if (clean !== bytes) body = new Blob([clean], { type })
        const result = await decodeImage(body)
        try {
          if (result.width !== width || result.height !== height) continue
          candidate.drawImage(result.image, 0, 0)
          const error = roomPhotoError(reference, stripes(candidate, width, height))
          if (error.mean <= 8 && error.high <= 0.045) return { blob: body, mime: type }
        } finally { result.close() }
      }
    }
    throw roomMediaError('mediaQuality')
  } finally {
    decoded.close()
    target.width = target.height = check.width = check.height = 1
  }
}

export async function prepareRoomUpload(file, original, signal, optimize = optimizeRoomPhoto) {
  const description = describeRoomMedia(file, original)
  const result = description.optimize ? await optimize(file, signal) : { blob: file, mime: description.mime }
  signal.throwIfAborted()
  if (!result.blob.size || result.blob.size > (description.optimize ? PHOTO_BYTES : ROOM_FILE_BYTES)
    || (description.optimize && !['image/webp', 'image/jpeg'].includes(result.mime))) throw roomMediaError('mediaQuality')
  const name = result.mime === description.mime ? file.name : file.name.replace(/\.[^.]+$/, '.webp')
  const hash = await roomUploadDigest(result.blob, signal)
  return { ...result, name, mode: description.mode, hash }
}

export async function roomUploadDigest(blob, signal) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))
  signal.throwIfAborted()
  return Array.from(hash, value => value.toString(16).padStart(2, '0')).join('')
}

export const formatRoomFileSize = (bytes, locale) => new Intl.NumberFormat(locale, {
  style: 'unit', unit: bytes < 1024 * 1024 ? 'kilobyte' : 'megabyte',
  unitDisplay: 'short', maximumFractionDigits: bytes < 1024 * 1024 ? 0 : 2,
}).format(bytes < 1024 * 1024 ? Math.max(1, bytes / 1024) : bytes / (1024 * 1024))
