import { randomBytes } from 'node:crypto'
import { pool } from '../config/database.js'

export const DEFAULT_DELIVERY_FEES = { mwea: 150, nearby: 300, county: 500 }
export const DELIVERY_KEYS = Object.keys(DEFAULT_DELIVERY_FEES)

// The smallest order is 1 kg, so less than that left means nobody can buy it.
export const MIN_ORDER_KG = 1

const COLUMNS = 'id, name, description, price, image, badge, stock_kg, active, sort_order'

export function formatProduct(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    price: Number(row.price),
    image: row.image,
    badge: row.badge,
    stockKg: Number(row.stock_kg),
    inStock: Number(row.stock_kg) >= MIN_ORDER_KG,
    active: row.active,
    sortOrder: row.sort_order,
  }
}

export async function listProducts({ includeInactive = false } = {}) {
  const result = includeInactive
    ? await pool.query(`SELECT ${COLUMNS} FROM products ORDER BY sort_order, name`)
    : await pool.query(`SELECT ${COLUMNS} FROM products WHERE active = true ORDER BY sort_order, name`)
  return result.rows.map(formatProduct)
}

function slugify(name) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
  return `${slug || 'product'}-${randomBytes(2).toString('hex')}`
}

export async function createProduct(input) {
  const result = await pool.query(
    `INSERT INTO products (${COLUMNS})
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM products))
     RETURNING ${COLUMNS}`,
    [slugify(input.name), input.name, input.description, input.price, input.image, input.badge, input.stockKg, input.active]
  )
  return formatProduct(result.rows[0])
}

export async function updateProduct(id, input) {
  const result = await pool.query(
    `UPDATE products
        SET name = $2, description = $3, price = $4, image = $5, badge = $6,
            stock_kg = COALESCE($7::numeric, stock_kg), active = $8, updated_at = now()
      WHERE id = $1
      RETURNING ${COLUMNS}`,
    // stockKg is null unless the admin typed a new count, so saving a price never overwrites stock that orders have used.
    [id, input.name, input.description, input.price, input.image, input.badge, input.stockKg ?? null, input.active]
  )
  return result.rows.length ? formatProduct(result.rows[0]) : null
}

export async function deleteProduct(id) {
  const result = await pool.query('DELETE FROM products WHERE id = $1', [id])
  return result.rowCount > 0
}

export async function getDeliveryFees() {
  const result = await pool.query("SELECT value FROM site_settings WHERE key = 'delivery_fees'")
  const stored = result.rows[0]?.value
  const fees = {}
  for (const key of DELIVERY_KEYS) {
    const value = Number(stored?.[key])
    fees[key] = Number.isFinite(value) && value >= 0 ? value : DEFAULT_DELIVERY_FEES[key]
  }
  return fees
}

export async function saveDeliveryFees(fees) {
  const result = await pool.query(
    `INSERT INTO site_settings (key, value, updated_at) VALUES ('delivery_fees', $1::jsonb, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
     RETURNING value`,
    [JSON.stringify(fees)]
  )
  return result.rows[0].value
}

const roundKg = (value) => Math.round(value * 100) / 100

/** Adds up kilograms per product, so the same product listed twice in one order is counted once. */
export function kgByProduct(items) {
  const totals = new Map()
  for (const item of items) totals.set(item.id, roundKg((totals.get(item.id) || 0) + Number(item.kg)))
  return [...totals.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) // same order every time, so two orders never wait on each other
}

/**
 * Takes kilograms out of stock inside the caller's open transaction. Each product is one single
 * UPDATE that checks and subtracts together, so two customers can never both get the last kilograms.
 * Returns null on success, or { name, left, reason } for the first product that is short.
 */
export async function takeStock(client, items) {
  for (const [id, kg] of kgByProduct(items)) {
    const taken = await client.query(
      `UPDATE products SET stock_kg = stock_kg - $2, updated_at = now()
        WHERE id = $1 AND active = true AND stock_kg >= $2
        RETURNING stock_kg`,
      [id, kg]
    )
    if (taken.rows.length) continue
    const current = await client.query('SELECT name, stock_kg, active FROM products WHERE id = $1', [id])
    const product = current.rows[0]
    if (!product || !product.active) return { name: product?.name || 'A product', left: 0, reason: 'gone' }
    const left = roundKg(Number(product.stock_kg))
    return { name: product.name, left, reason: left < MIN_ORDER_KG ? 'out' : 'short' }
  }
  return null
}

/** Puts kilograms back (a product that has since been deleted is simply skipped). */
export async function returnStock(client, items) {
  for (const [id, kg] of kgByProduct(items)) {
    await client.query('UPDATE products SET stock_kg = stock_kg + $2, updated_at = now() WHERE id = $1', [id, kg])
  }
}
