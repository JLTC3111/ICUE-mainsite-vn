// Reads JPEG marker boundaries, including the multiple scans in progressive
// JPEGs. APP markers and comments can be dropped without re-encoding the pixels.
export function jpegLayout(bytes) {
 if (bytes.length < 12 || bytes[0] !== 255 || bytes[1] !== 216) return null
 const metadata = []
 let width = 0, height = 0, index = 2, scanning = false
 while (index < bytes.length) {
  if (scanning && bytes[index] !== 255) { index++; continue }
  const start = index++
  if (bytes[start] !== 255) return null
  while (bytes[index] === 255) index++
  const tag = bytes[index++]
  if (scanning && (tag === 0 || (tag >= 208 && tag <= 215))) continue
  scanning = false
  if (tag === 217) return { width, height, end: index, metadata }
  if (!tag || tag === 216 || index + 2 > bytes.length) return null
  if (tag === 1) continue
  const length = bytes[index] * 256 + bytes[index + 1]
  const end = index + length
  if (length < 2 || end > bytes.length) return null
  if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(tag)) {
   if (length < 8) return null
   height = bytes[index + 3] * 256 + bytes[index + 4]
   width = bytes[index + 5] * 256 + bytes[index + 6]
  }
  // Minimal JFIF framing and Adobe's component transform contain no source
  // metadata. They can be kept for decoders that use the colour transform.
  const app = tag >= 224 && tag <= 239
  if (app || tag === 254) {
   const label = String.fromCharCode(...bytes.subarray(index + 2, index + 7))
   const jfif = tag === 224 && length === 16 && label === 'JFIF\0' && bytes[end - 2] === 0 && bytes[end - 1] === 0
   const adobe = tag === 238 && length === 14 && label === 'Adobe'
   if (!jfif && !adobe) metadata.push([start, end])
  }
  index = end
  scanning = tag === 218
 }
 return null
}

export function stripOptimizedMetadata(bytes, mime) {
 if (mime === 'image/jpeg') {
  const jpeg = jpegLayout(bytes)
  if (!jpeg) throw new Error('Invalid JPEG')
  if (!jpeg.metadata.length && jpeg.end === bytes.length) return bytes
  const clean = new Uint8Array(jpeg.end - jpeg.metadata.reduce((sum, [start, end]) => sum + end - start, 0))
  let start = 0, position = 0
  for (const [from, to] of [...jpeg.metadata, [jpeg.end, jpeg.end]]) {
   clean.set(bytes.subarray(start, from), position)
   position += from - start
   start = to
  }
  return clean
 }
 if (mime !== 'image/webp' || bytes.length < 20) throw new Error('Invalid WebP')
 const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
 const tag = offset => String.fromCharCode(...bytes.subarray(offset, offset + 4))
 if (tag(0) !== 'RIFF' || tag(8) !== 'WEBP' || view.getUint32(4, true) + 8 !== bytes.length) throw new Error('Invalid WebP')
 const parts = [bytes.subarray(0, 12)]
 let size = 12, rewritten = false
 for (let offset = 12; offset < bytes.length;) {
  if (offset + 8 > bytes.length) throw new Error('Invalid WebP')
  const name = tag(offset), length = view.getUint32(offset + 4, true), end = offset + 8 + length + length % 2
  if (end > bytes.length || name === 'ANIM' || name === 'ANMF') throw new Error('Invalid WebP')
  if (['VP8 ', 'VP8L', 'VP8X', 'ALPH'].includes(name)) {
   let part = bytes.subarray(offset, end)
   if (name === 'VP8X') {
    if (length !== 10 || (part[8] & 2)) throw new Error('Invalid WebP')
    if (part[8] & 0x2c) {
     part = part.slice()
     part[8] &= ~0x2c // ICC, EXIF and XMP. The canvas converted to sRGB.
     rewritten = true
    }
   }
   parts.push(part)
   size += part.length
  } else rewritten = true
  offset = end
 }
 if (!rewritten) return bytes
 const clean = new Uint8Array(size)
 let offset = 0
 for (const part of parts) { clean.set(part, offset); offset += part.length }
 new DataView(clean.buffer).setUint32(4, size - 8, true)
 return clean
}
