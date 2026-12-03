import {
  DELIVERY_KEYS,
  createProduct as insertProduct,
  deleteProduct as removeProduct,
  getDeliveryFees,
  listProducts,
  saveDeliveryFees,
  updateProduct as saveProduct,
} from '../models/catalogModel.js'
import { pesapalService } from '../services/pesapalService.js'

const PRODUCT_ID = /^[a-z0-9-]{1,60}$/
const IMAGE_PATH = /^(\/images\/[A-Za-z0-9._-]{1,80}|\/api\/images\/[a-f0-9]{64}|https:\/\/[^\s"'<>]{1,300})$/

function hasAtMostTwoDecimals(value) {
  return Math.abs(value * 100 - Math.round(value * 100)) < 1e-8
}

/** Checks everything an admin can edit on a product. Returns { value } or { error }. */
export function validateProductInput(body, { requireStock = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Product details are required' }

  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 80) return { error: 'Product name is required (up to 80 characters)' }

  const description = body.description === undefined ? '' : body.description
  if (typeof description !== 'string' || description.length > 300) return { error: 'Description must be text of up to 300 characters' }

  if (typeof body.price !== 'number' || !Number.isFinite(body.price) || body.price <= 0 || body.price > 1_000_000 || !hasAtMostTwoDecimals(body.price)) {
    return { error: 'Price per kg must be a number above 0 with at most 2 decimals' }
  }

  const image = body.image === undefined || body.image === '' ? '/images/grade1.svg' : body.image
  if (typeof image !== 'string' || !IMAGE_PATH.test(image)) return { error: 'Image must be one of the site images, an uploaded picture or a secure https link' }

  const badge = body.badge === undefined ? '' : body.badge
  if (typeof badge !== 'string' || badge.trim().length > 30) return { error: 'Badge must be up to 30 characters' }

  // Stock in kg. Left out on an edit means "leave the count alone", so saving a price can never overwrite
  // stock that customer orders have used up since the admin page was opened. A new product must have it.
  let stockKg
  if (body.stockKg !== undefined) {
    if (typeof body.stockKg !== 'number' || !Number.isFinite(body.stockKg) || body.stockKg < 0 || body.stockKg > 1_000_000 || !hasAtMostTwoDecimals(body.stockKg)) {
      return { error: 'Stock must be a number of kg from 0 up, with at most 2 decimals' }
    }
    stockKg = Math.round(body.stockKg * 100) / 100
  } else if (requireStock) {
    return { error: 'Stock (kg) is required for a new product' }
  }

  const active = body.active === undefined ? true : body.active
  if (typeof active !== 'boolean') return { error: 'Visible must be true or false' }

  return { value: { name, description: description.trim(), price: Math.round(body.price * 100) / 100, image, badge: badge.trim(), stockKg, active } }
}

export function validateDeliveryFees(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Delivery fees are required' }
  if (Object.keys(body).some((key) => !DELIVERY_KEYS.includes(key))) return { error: 'Unknown delivery destination' }
  const fees = {}
  for (const key of DELIVERY_KEYS) {
    const value = body[key]
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100_000 || !hasAtMostTwoDecimals(value)) {
      return { error: 'Each delivery fee must be a number from 0 to 100000 with at most 2 decimals' }
    }
    fees[key] = Math.round(value * 100) / 100
  }
  return { value: fees }
}

function fail(response, label, error, message) {
  console.error(`${label} failed:`, error.code || error.name || 'unknown')
  return response.status(500).json({ error: message })
}

/** Public: what the shop shows customers. Hidden products are not included. */
export async function getCatalog(request, response) {
  try {
    const [products, deliveryFees] = await Promise.all([listProducts(), getDeliveryFees()])
    response.set('Cache-Control', 'no-store')
    return response.json({ products, deliveryFees, paymentsEnabled: pesapalService.configured() })
  } catch (error) {
    return fail(response, 'Load catalog', error, 'Could not load products')
  }
}

export async function getAdminCatalog(request, response) {
  try {
    const [products, deliveryFees] = await Promise.all([listProducts({ includeInactive: true }), getDeliveryFees()])
    response.set('Cache-Control', 'no-store')
    return response.json({ products, deliveryFees })
  } catch (error) {
    return fail(response, 'Load admin catalog', error, 'Could not load products')
  }
}

export async function createProduct(request, response) {
  const checked = validateProductInput(request.body, { requireStock: true })
  if (checked.error) return response.status(400).json({ error: checked.error })
  try {
    return response.status(201).json(await insertProduct(checked.value))
  } catch (error) {
    return fail(response, 'Create product', error, 'Could not create product')
  }
}

export async function updateProduct(request, response) {
  if (!PRODUCT_ID.test(request.params.id)) return response.status(400).json({ error: 'Invalid product' })
  const checked = validateProductInput(request.body)
  if (checked.error) return response.status(400).json({ error: checked.error })
  try {
    const product = await saveProduct(request.params.id, checked.value)
    if (!product) return response.status(404).json({ error: 'Product not found' })
    return response.json(product)
  } catch (error) {
    return fail(response, 'Update product', error, 'Could not save product')
  }
}

export async function deleteProduct(request, response) {
  if (!PRODUCT_ID.test(request.params.id)) return response.status(400).json({ error: 'Invalid product' })
  try {
    if (!(await removeProduct(request.params.id))) return response.status(404).json({ error: 'Product not found' })
    return response.json({ deleted: true })
  } catch (error) {
    return fail(response, 'Delete product', error, 'Could not delete product')
  }
}

export async function updateDeliveryFees(request, response) {
  const checked = validateDeliveryFees(request.body)
  if (checked.error) return response.status(400).json({ error: checked.error })
  try {
    await saveDeliveryFees(checked.value)
    return response.json(await getDeliveryFees())
  } catch (error) {
    return fail(response, 'Update delivery fees', error, 'Could not save delivery fees')
  }
}
