import { randomUUID } from 'node:crypto'
import { pool } from '../config/database.js'
import { getDeliveryFees, listProducts, returnStock, takeStock } from '../models/catalogModel.js'

const requiredCustomerFields = ['name', 'phone', 'county', 'town', 'area']

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function normalizeCustomer(customer) {
  if (!customer || typeof customer !== 'object' || Array.isArray(customer)) return null

  const normalized = {}
  for (const field of ['name', 'phone', 'email', 'county', 'town', 'area', 'location', 'instructions']) {
    const value = customer[field] ?? ''
    if (typeof value !== 'string' || value.length > 500) return null
    normalized[field] = value.trim()
  }

  if (!requiredCustomerFields.every((field) => isNonEmptyString(normalized[field]))) return null
  if (normalized.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized.email)) return null
  if (!/^[+()\d\s-]{7,20}$/.test(normalized.phone)) return null
  const phoneDigits = normalized.phone.replace(/\D/g, '')
  if (phoneDigits.length < 7 || phoneDigits.length > 15) return null

  return normalized
}

// Prices always come from the database catalog, never from the browser.
// Returns { items }, { invalid: true }, or { unavailable: 'message for the customer' }.
function normalizeItems(items, catalog) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 50) return { invalid: true }

  const normalized = []
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { invalid: true }
    const product = typeof item.id === 'string' ? catalog.get(item.id) : null
    const kg = Number(item.kg)
    if (!product || typeof item.kg !== 'number' || !Number.isFinite(kg) || kg < 1 || kg > 5000 ||
      Math.abs(kg * 100 - Math.round(kg * 100)) > 1e-8) return { invalid: true }
    if (!product.active) return { unavailable: `${product.name} is no longer available. Please remove it from your cart.` }
    if (!product.inStock) return { unavailable: `${product.name} is out of stock. Please remove it from your cart.` }
    if (kg > product.stockKg) return { unavailable: shortageMessage({ name: product.name, left: product.stockKg, reason: 'short' }) }
    normalized.push({ id: item.id, name: product.name, price: product.price, kg })
  }
  return { items: normalized }
}

// What to tell the customer when a product has run short (or was hidden) while they were ordering.
function shortageMessage({ name, left, reason }) {
  if (reason === 'gone') return `${name} is no longer available. Please remove it from your cart.`
  if (reason === 'out') return `${name} is out of stock. Please remove it from your cart.`
  return `Only ${left} kg of ${name} is left. Please lower the quantity.`
}

function roundCurrency(amount) {
  return Math.round((amount + Number.EPSILON) * 100) / 100
}

function formatOrder(row) {
  return {
    id: row.id,
    customer: row.customer,
    items: row.items,
    subtotal: Number(row.subtotal),
    deliveryFee: Number(row.delivery_fee),
    total: Number(row.total),
    paymentStatus: row.payment_status,
    orderStatus: row.order_status,
    createdAt: row.created_at,
  }
}

export async function listOrders(request, response) {
  try {
    const result = await pool.query('SELECT * FROM orders ORDER BY created_at DESC')
    return response.json(result.rows.map(formatOrder))
  } catch (error) {
    console.error('List orders failed:', error.code || 'unknown')
    return response.status(500).json({ error: 'Could not load orders' })
  }
}

export async function getOrder(request, response) {
  try {
    const result = await pool.query('SELECT * FROM orders WHERE id = $1', [request.params.id])
    if (!result.rows.length) return response.status(404).json({ error: 'Order not found' })
    return response.json(formatOrder(result.rows[0]))
  } catch (error) {
    console.error('Get order failed:', error.code || 'unknown')
    return response.status(500).json({ error: 'Could not load order' })
  }
}

export async function createOrder(request, response) {
  try {
    const customer = normalizeCustomer(request.body?.customer)
    const [products, deliveryFees] = await Promise.all([listProducts({ includeInactive: true }), getDeliveryFees()])
    const catalog = new Map(products.map((product) => [product.id, product]))
    const itemsResult = normalizeItems(request.body?.items, catalog)
    const items = itemsResult.items
    const deliveryType = request.body?.deliveryType
    const idempotencyKey = request.body?.idempotencyKey
    const validIdempotencyKey = typeof idempotencyKey === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)
    const deliveryFee = typeof deliveryType === 'string' && Object.prototype.hasOwnProperty.call(deliveryFees, deliveryType)
      ? deliveryFees[deliveryType]
      : undefined

    if (!customer || itemsResult.invalid || deliveryFee === undefined || (idempotencyKey !== undefined && !validIdempotencyKey)) {
      return response.status(400).json({ error: 'Invalid customer, items, or delivery destination' })
    }
    if (itemsResult.unavailable) {
      return response.status(409).json({ error: itemsResult.unavailable })
    }

    const subtotal = roundCurrency(items.reduce((sum, item) => sum + item.price * item.kg, 0))
    const total = roundCurrency(subtotal + deliveryFee)
    const id = `MPR-${validIdempotencyKey ? idempotencyKey : randomUUID()}`
    const createdAt = new Date().toISOString()
    // One transaction: save the order and take its kilograms out of stock together, or do neither.
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const result = await client.query(
        `INSERT INTO orders
          (id, customer, items, subtotal, delivery_fee, total,
           payment_status, order_status, created_at)
         VALUES ($1, $2::jsonb, $3::jsonb, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (id) DO NOTHING
         RETURNING *`,
        [
          id,
          JSON.stringify(customer),
          JSON.stringify(items),
          subtotal,
          deliveryFee,
          total,
          'pending',
          'received',
          createdAt,
        ]
      )
      if (result.rows.length) {
        const shortage = await takeStock(client, items)
        if (shortage) {
          await client.query('ROLLBACK')
          return response.status(409).json({ error: shortageMessage(shortage) })
        }
        await client.query('INSERT INTO stock_holds (order_id) VALUES ($1)', [id])
        await client.query('COMMIT')
        return response.status(201).json(formatOrder(result.rows[0]))
      }

      // Same checkout sent again (a retry): return the order already saved. Its stock was taken the first time.
      await client.query('COMMIT')
      const existing = await client.query(
        `SELECT * FROM orders
         WHERE id = $1 AND customer = $2::jsonb AND items = $3::jsonb
           AND subtotal = $4 AND delivery_fee = $5 AND total = $6`,
        [id, JSON.stringify(customer), JSON.stringify(items), subtotal, deliveryFee, total]
      )
      if (!existing.rows.length) {
        return response.status(409).json({ error: 'This order request was already used with different details' })
      }
      return response.status(200).json(formatOrder(existing.rows[0]))
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  } catch (error) {
    console.error('Create order failed:', error.code || 'unknown')
    return response.status(500).json({ error: 'Could not save order. Please try again.' })
  }
}

export async function updateOrderStatus(request, response) {
  const allowedStatuses = new Set(['received', 'processing', 'shipped', 'delivered', 'cancelled'])
  const { orderStatus } = request.body || {}
  if (!allowedStatuses.has(orderStatus)) {
    return response.status(400).json({ error: 'Invalid order status' })
  }

  // Cancelling returns the order's kilograms to stock (once); reopening a cancelled order takes them again.
  // Orders placed before stock counting existed have no hold, so they never change the count.
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const found = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [request.params.id])
    const order = found.rows[0]
    if (!order) {
      await client.query('ROLLBACK')
      return response.status(404).json({ error: 'Order not found' })
    }
    if (orderStatus === 'cancelled' && order.order_status !== 'cancelled') {
      const hold = await client.query(
        'UPDATE stock_holds SET active = false, updated_at = now() WHERE order_id = $1 AND active = true RETURNING order_id',
        [order.id]
      )
      if (hold.rows.length) await returnStock(client, order.items)
    } else if (order.order_status === 'cancelled' && orderStatus !== 'cancelled') {
      const hold = await client.query(
        'UPDATE stock_holds SET active = true, updated_at = now() WHERE order_id = $1 AND active = false RETURNING order_id',
        [order.id]
      )
      const shortage = hold.rows.length ? await takeStock(client, order.items) : null
      if (shortage) {
        await client.query('ROLLBACK')
        const left = shortage.reason === 'gone' ? 'it is no longer available' : `only ${shortage.left} kg is in stock`
        return response.status(409).json({ error: `This order cannot be reopened: for ${shortage.name}, ${left}.` })
      }
    }
    const result = await client.query(
      'UPDATE orders SET order_status = $1 WHERE id = $2 RETURNING *',
      [orderStatus, request.params.id]
    )
    await client.query('COMMIT')
    return response.json(formatOrder(result.rows[0]))
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    console.error('Update order status failed:', error.code || 'unknown')
    return response.status(500).json({ error: 'Could not update order status' })
  } finally {
    client.release()
  }
}

export async function getPaymentStatus(request, response) {
  try {
    const result = await pool.query(
      'SELECT id, payment_status FROM orders WHERE id = $1',
      [request.params.orderId]
    )
    if (!result.rows.length) return response.status(404).json({ error: 'Order not found' })
    return response.json({ orderId: result.rows[0].id, status: result.rows[0].payment_status })
  } catch (error) {
    console.error('Get payment status failed:', error.code || 'unknown')
    return response.status(500).json({ error: 'Could not load payment status' })
  }
}
