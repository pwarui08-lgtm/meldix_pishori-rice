import { createHash } from 'node:crypto'
import { getImage, saveImage } from '../models/imageModel.js'

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024
export const UPLOAD_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const IMAGE_ID = /^[a-f0-9]{64}$/

/** Decides the real picture type from the first bytes, ignoring whatever the browser claimed. */
export function sniffImageType(bytes) {
  if (bytes.length > 12 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length > 12 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (bytes.length > 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  return null
}

/** Admin only. The request body is the raw picture file (see routes/imageRoutes.js). */
export async function uploadImage(request, response) {
  const bytes = request.body
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
    return response.status(415).json({ error: 'Send a JPG, PNG or WebP picture' })
  }
  if (bytes.length > MAX_IMAGE_BYTES) {
    return response.status(413).json({ error: 'Picture is too large (the limit is 2 MB)' })
  }
  const type = sniffImageType(bytes)
  if (!type) return response.status(415).json({ error: 'That file is not a JPG, PNG or WebP picture' })

  try {
    const id = createHash('sha256').update(bytes).digest('hex')
    return response.status(201).json({ image: await saveImage(id, type, bytes) })
  } catch (error) {
    console.error('Save picture failed:', error.code || error.name || 'unknown')
    return response.status(500).json({ error: 'Could not save the picture' })
  }
}

/** Public: customers' browsers load product pictures from here. */
export async function serveImage(request, response) {
  if (!IMAGE_ID.test(request.params.id)) return response.status(404).json({ error: 'Picture not found' })
  try {
    const image = await getImage(request.params.id)
    if (!image) return response.status(404).json({ error: 'Picture not found' })
    response.set({
      'Content-Type': image.content_type,
      'Content-Length': String(image.data.length),
      // The id is a hash of the bytes, so one id can never show a different picture: safe to cache for a year.
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    })
    return response.send(image.data)
  } catch (error) {
    console.error('Load picture failed:', error.code || error.name || 'unknown')
    return response.status(500).json({ error: 'Could not load the picture' })
  }
}
