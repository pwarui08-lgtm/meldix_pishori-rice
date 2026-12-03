// Stock-in-kilograms tests. REAL Express app + in-memory stand-in for PostgreSQL (with real rollback).
// Run from the server folder: node test/stockSmoke.mjs
const S = new URL('../', import.meta.url).href
process.env.DATABASE_URL = 'postgresql://x:y@localhost:5432/z'
process.env.PORT = '5062'
process.env.ADMIN_PASSWORD = 'test-admin-pass'
process.env.JWT_SECRET = 'x'.repeat(40)

const { pool } = await import(new URL('config/database.js', S).href)
import { installFakeDb } from './fakeDb.mjs'
const db = installFakeDb(pool)
await import(new URL('server.js', S).href)
await new Promise((r) => setTimeout(r, 300))

const base = 'http://localhost:5062'
let pass = 0, fail = 0
const t = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (ok ? '' : '  ' + extra)) }
const J = async (m, path, body, tok) => {
  const r = await fetch(base + path, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { s: r.status, b: await r.json().catch(() => null) }
}
const customer = { name: 'Test Buyer', phone: '0712345678', email: '', county: 'Kirinyaga', town: 'Mwea', area: 'Wamumu', location: '', instructions: '' }
const order = (items, key = crypto.randomUUID()) => J('POST', '/api/orders', { customer, items, deliveryType: 'mwea', idempotencyKey: key })
const tok = (await J('POST', '/api/admin/login', { password: 'test-admin-pass' })).b.token
const stockOf = (id) => Number(db.products.find((p) => p.id === id).stock_kg)
const product = (id, over = {}) => { const p = db.products.find((x) => x.id === id); return { name: p.name, description: p.description, price: Number(p.price), image: p.image, badge: p.badge, active: p.active, ...over } }
const setStock = (id, stockKg) => J('PUT', `/api/admin/products/${id}`, product(id, { stockKg }), tok)
const setStatus = (id, orderStatus) => J('PATCH', `/api/orders/${encodeURIComponent(id)}/status`, { orderStatus }, tok)

// ---- the count is what the shop and admin see
let r = await setStock('grade-1', 12.5)
t('admin sets Grade 1 stock to 12.5 kg', r.s === 200 && r.b.stockKg === 12.5 && r.b.inStock === true, JSON.stringify(r))
r = await J('GET', '/api/catalog'); t('customers see the kg count', r.b.products.find((p) => p.id === 'grade-1').stockKg === 12.5)
r = await setStock('grade-1', 0.5); t('less than 1 kg left counts as out of stock (smallest order is 1 kg)', r.b.stockKg === 0.5 && r.b.inStock === false)
r = await setStock('grade-1', 1); t('exactly 1 kg is still in stock', r.b.inStock === true)
r = await setStock('grade-1', 0); t('0 kg is out of stock', r.b.inStock === false)

// ---- ordering takes stock
await setStock('grade-1', 20)
r = await order([{ id: 'grade-1', kg: 5 }]); t('order of 5 kg is accepted', r.s === 201, JSON.stringify(r))
const firstOrderId = r.b?.id
t('stock falls from 20 to 15 kg', stockOf('grade-1') === 15)
t('the order is holding stock', db.holds.get(firstOrderId)?.active === true)
r = await J('GET', '/api/admin/catalog', undefined, tok); t('admin sees 15 kg', r.b.products.find((p) => p.id === 'grade-1').stockKg === 15)

// ---- ordering more than is left
const ordersBefore = db.orders.size
r = await order([{ id: 'grade-1', kg: 16 }]); t('ordering more than is left -> 409 saying how much is left', r.s === 409 && /Only 15 kg of Grade 1 Pishori Rice is left/.test(r.b.error), JSON.stringify(r))
t('refused order changed nothing (no order, same stock)', db.orders.size === ordersBefore && stockOf('grade-1') === 15)
r = await order([{ id: 'grade-1', kg: 15 }]); t('ordering exactly what is left works', r.s === 201, JSON.stringify(r))
t('stock is now 0', stockOf('grade-1') === 0)
r = await J('GET', '/api/catalog'); t('the product now shows as out of stock', r.b.products.find((p) => p.id === 'grade-1').inStock === false)
r = await order([{ id: 'grade-1', kg: 1 }]); t('next customer gets "out of stock" -> 409', r.s === 409 && /out of stock/i.test(r.b.error), JSON.stringify(r))

// ---- all-or-nothing across several products (this goes through the real rollback path)
await setStock('grade-2', 50); await setStock('grade-3', 3)
const ordersBefore2 = db.orders.size
r = await order([{ id: 'grade-2', kg: 10 }, { id: 'grade-3', kg: 2 }, { id: 'grade-3', kg: 2 }])
t('same product twice is added up (2 + 2 > 3 kg) -> 409', r.s === 409 && /Only 3 kg of Grade 3 Pishori Rice is left/.test(r.b.error), JSON.stringify(r))
t('the first product was NOT charged to stock when a later one fell short', stockOf('grade-2') === 50 && stockOf('grade-3') === 3)
t('and no order or stock hold was left behind', db.orders.size === ordersBefore2 && ![...db.holds.keys()].some((id) => !db.orders.has(id)))
r = await order([{ id: 'grade-2', kg: 10 }, { id: 'grade-3', kg: 3 }]); t('a valid two-product order takes both', r.s === 201 && stockOf('grade-2') === 40 && stockOf('grade-3') === 0, JSON.stringify(r))

// ---- many customers at once for the last kilograms
await setStock('grade-1', 10)
const before = db.orders.size
const results = await Promise.all(Array.from({ length: 6 }, () => order([{ id: 'grade-1', kg: 4 }])))
const won = results.filter((x) => x.s === 201).length, refused = results.filter((x) => x.s === 409).length
t('6 customers each want 4 kg of the 10 kg left: exactly 2 get it, 4 are refused', won === 2 && refused === 4, results.map((x) => x.s).join(','))
t('stock ends at 2 kg, never negative, and only 2 orders were saved', stockOf('grade-1') === 2 && db.orders.size === before + 2)

// ---- a retry of the same checkout does not take stock twice
await setStock('grade-1', 30)
const key = crypto.randomUUID()
r = await order([{ id: 'grade-1', kg: 5 }], key); const id1 = r.b?.id
const retry = await order([{ id: 'grade-1', kg: 5 }], key)
t('retrying the same checkout returns the same order', r.s === 201 && retry.s === 200 && retry.b.id === id1, JSON.stringify(retry))
t('and takes the 5 kg only once', stockOf('grade-1') === 25)

// ---- cancelling gives the kilograms back, once
r = await setStatus(id1, 'cancelled'); t('cancel the order', r.s === 200 && r.b.orderStatus === 'cancelled')
t('its 5 kg return to stock', stockOf('grade-1') === 30)
r = await setStatus(id1, 'cancelled'); t('cancelling again changes nothing', r.s === 200 && stockOf('grade-1') === 30)
r = await setStatus(id1, 'processing'); t('reopening a cancelled order takes the kg again', r.s === 200 && r.b.orderStatus === 'processing' && stockOf('grade-1') === 25, JSON.stringify(r))
r = await setStatus(id1, 'shipped'); t('moving between normal statuses never touches stock', r.s === 200 && stockOf('grade-1') === 25)
await setStatus(id1, 'cancelled'); await setStock('grade-1', 2)
r = await setStatus(id1, 'received'); t('cannot reopen when there is not enough stock -> 409 and still cancelled', r.s === 409 && /cannot be reopened/.test(r.b.error) && db.orders.get(id1).order_status === 'cancelled', JSON.stringify(r))
t('failed reopen left stock and hold alone', stockOf('grade-1') === 2 && db.holds.get(id1).active === false)
r = await setStatus('MPR-does-not-exist', 'cancelled'); t('unknown order -> 404', r.s === 404)
r = await J('PATCH', `/api/orders/${id1}/status`, { orderStatus: 'cancelled' }); t('status change still needs admin sign-in -> 401', r.s === 401)

// ---- orders from before stock counting must not invent stock
db.orders.set('MPR-legacy', { id: 'MPR-legacy', customer, items: [{ id: 'grade-1', name: 'Grade 1 Pishori Rice', price: 180, kg: 8 }], subtotal: '1440', delivery_fee: '150', total: '1590', payment_status: 'pending', order_status: 'received', created_at: new Date() })
await setStock('grade-1', 40)
r = await setStatus('MPR-legacy', 'cancelled'); t('cancelling an old order (placed before stock counting) leaves stock alone', r.s === 200 && stockOf('grade-1') === 40)
r = await setStatus('MPR-legacy', 'received'); t('and reopening it does not take stock either', r.s === 200 && stockOf('grade-1') === 40)

// ---- cancelling an order for a product that was deleted since
r = await J('POST', '/api/admin/products', { name: 'Temp Rice', description: '', price: 100, image: '/images/grade1.svg', badge: '', stockKg: 10, active: true }, tok)
const tempId = r.b.id; r = await order([{ id: tempId, kg: 4 }]); const tempOrder = r.b.id
await J('DELETE', `/api/admin/products/${tempId}`, undefined, tok)
r = await setStatus(tempOrder, 'cancelled'); t('cancelling an order whose product was deleted still works', r.s === 200, JSON.stringify(r))

// ---- saving other details must never overwrite stock that orders have used
await setStock('grade-2', 100)
const edit = product('grade-2', { price: 155 }) // browser that did not touch the stock box
await order([{ id: 'grade-2', kg: 30 }]) // a customer orders while the admin page is open
r = await J('PUT', '/api/admin/products/grade-2', edit, tok)
t('saving a new price without a stock value keeps the live count (70 kg)', r.s === 200 && r.b.price === 155 && r.b.stockKg === 70 && stockOf('grade-2') === 70, JSON.stringify(r))
r = await setStock('grade-2', 95.25); t('typing a stock value sets it exactly', r.s === 200 && r.b.stockKg === 95.25)

// ---- validation
const base2 = { name: 'V', description: '', price: 100, image: '/images/grade1.svg', badge: '', active: true }
for (const [label, body] of [['negative stock', { ...base2, stockKg: -1 }], ['stock as text', { ...base2, stockKg: '5' }], ['3 decimals', { ...base2, stockKg: 1.234 }], ['absurd stock', { ...base2, stockKg: 1e9 }], ['null stock', { ...base2, stockKg: null }]]) {
  r = await J('POST', '/api/admin/products', body, tok); t(`new product: rejects ${label} -> 400`, r.s === 400, JSON.stringify(r))
  r = await J('PUT', '/api/admin/products/grade-3', body, tok); t(`edit: rejects ${label} -> 400`, r.s === 400, JSON.stringify(r))
}
r = await J('POST', '/api/admin/products', base2, tok); t('new product must say how much stock it has -> 400', r.s === 400 && /Stock/.test(r.b.error), JSON.stringify(r))
r = await J('POST', '/api/admin/products', { ...base2, stockKg: 0 }, tok); t('new product with 0 kg is allowed (shown out of stock)', r.s === 201 && r.b.inStock === false)
t('stock never went below zero anywhere', db.products.every((p) => Number(p.stock_kg) >= 0))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
