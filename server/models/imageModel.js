import { pool } from '../config/database.js'

export const IMAGE_URL_PREFIX = '/api/images/'

/** Stores a picture (or finds the identical one already stored). Returns its public path. */
export async function saveImage(id, contentType, data) {
  await pool.query(
    `INSERT INTO product_images (id, content_type, data) VALUES ($1, $2, $3)
     ON CONFLICT (id) DO NOTHING`,
    [id, contentType, data]
  )
  return `${IMAGE_URL_PREFIX}${id}`
}

export async function getImage(id) {
  const result = await pool.query('SELECT content_type, data FROM product_images WHERE id = $1', [id])
  return result.rows[0] || null
}
