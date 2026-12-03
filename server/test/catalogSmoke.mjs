// Admin products / prices / stock / delivery-fee tests. REAL Express app + in-memory stand-in for PostgreSQL.
// Run from the server folder: node test/catalogSmoke.mjs
const S = new URL('../', import.meta.url).href
process.env.DATABASE_URL = 'postgresql://x:y@localhost:5432/z'
process.env.PORT = '5058'
process.env.ADMIN_PASSWORD = 'test-admin-pass'
process.env.JWT_SECRET = 'x'.repeat(40)

const { pool } = await import(new URL('config/database.js', S).href)
import { installFakeDb } from './fakeDb.mjs'
const db = installFakeDb(pool)
await import(new URL('server.js', S).href)
await new Promise((r) => setTimeout(r, 300))

const base = 'http://localhost:5058'
const J = async (m, path, body, tok) => {
  const r = await fetch(base + path, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { s: r.status, b: await r.json().catch(() => null), h: r.headers }
}
let pass = 0, fail = 0
const t = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (ok ? '' : '  ' + extra)) }
const customer = { name: 'Test Buyer', phone: '0712345678', email: '', county: 'Kirinyaga', town: 'Mwea', area: 'Wamumu', location: '', instructions: '' }
const order = (items, deliveryType = 'mwea') => J('POST', '/api/orders', { customer, items, deliveryType, idempotencyKey: crypto.randomUUID() })

const login = await J('POST', '/api/admin/login', { password: 'test-admin-pass' })
const tok = login.b.token

// ---- public catalog
let r = await J('GET', '/api/catalog')
t('public catalog lists the 4 starting products with numeric prices', r.s === 200 && r.b.products.length === 4 && r.b.products.every((p) => typeof p.price === 'number') && r.b.products[0].id === 'grade-1', JSON.stringify(r.b).slice(0, 200))
t('public catalog includes delivery fees', r.b.deliveryFees.mwea === 150 && r.b.deliveryFees.nearby === 300 && r.b.deliveryFees.county === 500)
t('catalog is never cached (so price changes show immediately)', r.h.get('cache-control') === 'no-store')
t('payments reported as not enabled until Pesapal is configured', r.b.paymentsEnabled === false)
Object.assign(process.env, { PESAPAL_CONSUMER_KEY: 'k', PESAPAL_CONSUMER_SECRET: 's', PESAPAL_IPN_ID: 'i', PESAPAL_CALLBACK_URL: 'http://localhost:5173/payment/status' })
t('payments reported as enabled once Pesapal is configured', (await J('GET', '/api/catalog')).b.paymentsEnabled === true)
for (const k of ['PESAPAL_CONSUMER_KEY', 'PESAPAL_CONSUMER_SECRET', 'PESAPAL_IPN_ID', 'PESAPAL_CALLBACK_URL']) delete process.env[k]

// ---- admin protection
for (const [m, path, body] of [['GET', '/api/admin/catalog'], ['POST', '/api/admin/products', { name: 'x', price: 1 }], ['PUT', '/api/admin/products/grade-1', { name: 'x', price: 1 }], ['DELETE', '/api/admin/products/grade-1'], ['PUT', '/api/admin/delivery-fees', { mwea: 1, nearby: 1, county: 1 }]]) {
  r = await J(m, path, body); t(`${m} ${path} without admin token -> 401`, r.s === 401, String(r.s))
}
t('nothing changed by the rejected requests', db.products.length === 4 && db.products[0].price === '180.00')

// ---- edit price
const g1 = (await J('GET', '/api/admin/catalog', undefined, tok)).b.products.find((p) => p.id === 'grade-1')
r = await J('PUT', '/api/admin/products/grade-1', { ...g1, price: 200 }, tok)
t('admin changes Grade 1 price to 200', r.s === 200 && r.b.price === 200, JSON.stringify(r))
r = await J('GET', '/api/catalog'); t('customers now see price 200', r.b.products.find((p) => p.id === 'grade-1').price === 200)
r = await order([{ id: 'grade-1', kg: 10 }]); t('new order is charged the NEW price from the database (2000 + 150)', r.s === 201 && r.b.subtotal === 2000 && r.b.total === 2150 && r.b.items[0].price === 200, JSON.stringify(r.b))
r = await J('POST', '/api/orders', { customer, items: [{ id: 'grade-1', kg: 1, price: 1 }], deliveryType: 'mwea' }); t('a price sent by the browser is still ignored', r.s === 201 && r.b.subtotal === 200)
const oldOrder = db.orders.get((await order([{ id: 'grade-2', kg: 1 }])).b.id)
await J('PUT', '/api/admin/products/grade-2', { ...g1, id: undefined, name: 'Grade 2 Pishori Rice', description: 'd', price: 999, image: '/images/grade2.svg', badge: 'Popular', stockKg: 100, active: true }, tok)
t('earlier orders keep the price they were placed at', Number(oldOrder.subtotal) === 150 && oldOrder.items[0].price === 150)

// ---- stock
r = await J('PUT', '/api/admin/products/grade-3', { name: 'Grade 3 Pishori Rice', description: 'x', price: 120, image: '/images/grade3.svg', badge: 'Value', stockKg: 0, active: true }, tok)
t('admin marks Grade 3 out of stock', r.s === 200 && r.b.inStock === false)
r = await J('GET', '/api/catalog'); t('out-of-stock product is still listed, flagged inStock:false', r.b.products.find((p) => p.id === 'grade-3').inStock === false)
r = await order([{ id: 'grade-3', kg: 5 }]); t('ordering an out-of-stock product -> 409 with a clear message', r.s === 409 && /out of stock/i.test(r.b.error), JSON.stringify(r))
r = await order([{ id: 'grade-1', kg: 1 }, { id: 'grade-3', kg: 5 }]); t('cart mixing in-stock and out-of-stock is rejected as a whole', r.s === 409)

// ---- hide / show
r = await J('PUT', '/api/admin/products/dog-rice', { name: 'Dog Rice', description: 'x', price: 130, image: '/images/dog-rice.svg', badge: 'Economy', stockKg: 100, active: false }, tok)
r = await J('GET', '/api/catalog'); t('hidden product disappears from the public shop', !r.b.products.some((p) => p.id === 'dog-rice'))
r = await J('GET', '/api/admin/catalog', undefined, tok); t('admin still sees the hidden product', r.b.products.some((p) => p.id === 'dog-rice' && p.active === false))
r = await order([{ id: 'dog-rice', kg: 2 }]); t('ordering a hidden product -> 409 no longer available', r.s === 409 && /no longer available/i.test(r.b.error), JSON.stringify(r))

// ---- add / delete
r = await J('POST', '/api/admin/products', { name: 'Brown Rice (Organic)', description: 'Wholegrain', price: 250.5, image: '/images/grade1.svg', badge: 'New', stockKg: 100, active: true }, tok)
t('admin adds a new product (id generated, price kept)', r.s === 201 && /^brown-rice-organic-[0-9a-f]{4}$/.test(r.b.id) && r.b.price === 250.5, JSON.stringify(r))
const newId = r.b?.id
r = await J('GET', '/api/catalog'); t('new product shows in the shop, after the others', r.b.products[r.b.products.length - 1].id === newId)
r = await order([{ id: newId, kg: 4 }]); t('new product can be ordered at its price (1002 + 150)', r.s === 201 && r.b.subtotal === 1002 && r.b.total === 1152, JSON.stringify(r.b))
r = await J('DELETE', `/api/admin/products/${newId}`, undefined, tok); t('admin deletes the product', r.s === 200 && r.b.deleted === true)
r = await J('GET', '/api/catalog'); t('deleted product is gone from the shop', !r.b.products.some((p) => p.id === newId))
r = await order([{ id: newId, kg: 1 }]); t('ordering a deleted product -> 400', r.s === 400)
r = await J('DELETE', `/api/admin/products/${newId}`, undefined, tok); t('deleting it again -> 404', r.s === 404)
r = await J('PUT', '/api/admin/products/does-not-exist', { name: 'x', price: 5 }, tok); t('editing an unknown product -> 404', r.s === 404)
r = await J('DELETE', '/api/admin/products/..%2F..%2Fetc', undefined, tok); t('malformed product id rejected', r.s === 400 || r.s === 404)
const orderSnapshot = db.orders.size
t('placed orders are untouched by deleting a product', [...db.orders.values()].some((o) => o.items[0].id === newId))

// ---- validation
const ok = { name: 'Valid', description: '', price: 100, image: '/images/grade1.svg', badge: '', stockKg: 100, active: true }
const bad = [
  ['price 0', { ...ok, price: 0 }], ['negative price', { ...ok, price: -5 }], ['price as text', { ...ok, price: '100' }],
  ['price NaN-ish (null)', { ...ok, price: null }], ['price 3 decimals', { ...ok, price: 10.123 }], ['absurd price', { ...ok, price: 1e9 }],
  ['empty name', { ...ok, name: '   ' }], ['name too long', { ...ok, name: 'x'.repeat(81) }],
  ['javascript: image', { ...ok, image: 'javascript:alert(1)' }], ['http image', { ...ok, image: 'http://x.com/a.png' }], ['path traversal image', { ...ok, image: '/images/../secret' }],
  ['stock as text', { ...ok, stockKg: '5' }], ['badge too long', { ...ok, badge: 'x'.repeat(31) }],
]
for (const [label, body] of bad) { r = await J('POST', '/api/admin/products', body, tok); t(`rejects ${label} -> 400`, r.s === 400, JSON.stringify(r)) }
r = await J('POST', '/api/admin/products', { ...ok, image: 'https://example.com/rice.png' }, tok); t('accepts a secure https image link', r.s === 201)
const countBefore = db.products.length
await J('POST', '/api/admin/products', { ...ok, price: -1 }, tok)
t('rejected requests created nothing', db.products.length === countBefore)

// ---- delivery fees
r = await J('PUT', '/api/admin/delivery-fees', { mwea: 200, nearby: 350, county: 600 }, tok); t('admin updates delivery fees', r.s === 200 && r.b.mwea === 200 && r.b.county === 600, JSON.stringify(r))
r = await order([{ id: 'grade-1', kg: 1 }], 'nearby'); t('orders use the new delivery fee (350)', r.s === 201 && r.b.deliveryFee === 350 && r.b.total === 200 + 350, JSON.stringify(r.b))
r = await J('PUT', '/api/admin/delivery-fees', { mwea: 0, nearby: 350, county: 600 }, tok); t('free local delivery (0) is allowed', r.s === 200 && r.b.mwea === 0)
for (const [label, body] of [['negative fee', { mwea: -1, nearby: 1, county: 1 }], ['text fee', { mwea: '100', nearby: 1, county: 1 }], ['missing destination', { mwea: 1, nearby: 1 }], ['unknown destination', { mwea: 1, nearby: 1, county: 1, mars: 5 }], ['array', [1, 2, 3]]]) {
  r = await J('PUT', '/api/admin/delivery-fees', body, tok); t(`delivery fees: rejects ${label} -> 400`, r.s === 400, JSON.stringify(r))
}
r = await J('GET', '/api/catalog'); t('failed fee updates changed nothing', r.b.deliveryFees.mwea === 0 && r.b.deliveryFees.nearby === 350)
r = await order([{ id: 'grade-1', kg: 1 }], 'mars'); t('unknown delivery destination still rejected -> 400', r.s === 400)

// ---- old file-based settings endpoints are gone
r = await J('GET', '/api/settings', undefined, tok); t('old unused /api/settings endpoint removed', r.s === 404)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
