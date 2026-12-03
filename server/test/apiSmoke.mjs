// API smoke test. Runs the REAL Express app against an in-memory stand-in for PostgreSQL (no Supabase needed).
// It rejects non-JSON values for JSONB columns like Postgres does. Run: node server/test/apiSmoke.mjs
import { pathToFileURL } from 'node:url'
const S = new URL('../', import.meta.url).href
process.env.DATABASE_URL = 'postgresql://x:y@localhost:5432/z'
process.env.PORT = '5055'
process.env.ADMIN_PASSWORD = 'test-admin-pass'
process.env.JWT_SECRET = 'x'.repeat(40)

const { pool } = await import(new URL('config/database.js', S).href)
import { installFakeDb } from './fakeDb.mjs'
const db = installFakeDb(pool)
await import(new URL('server.js', S).href)
await new Promise((r) => setTimeout(r, 400))

const base = 'http://localhost:5055'
const J = (m, path, body, tok) => fetch(base + path, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, b: await r.json().catch(() => null) }))
let pass = 0, fail = 0
const t = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (ok ? '' : '  ' + extra)) }

const customer = { name: 'Test Buyer', phone: '0712345678', email: '', county: 'Kirinyaga', town: 'Mwea', area: 'Wamumu', location: 'Near market', instructions: '' }
const key = crypto.randomUUID()
const body = { customer, items: [{ id: 'grade-1', kg: 10 }, { id: 'dog-rice', kg: 2.5 }], deliveryType: 'nearby', idempotencyKey: key }

let r = await J('GET', '/api/health'); t('health ok', r.s === 200 && r.b.ok)
r = await J('POST', '/api/orders', body)
const expSub = 180 * 10 + 130 * 2.5
t('create order -> 201', r.s === 201, JSON.stringify(r))
t('subtotal/delivery/total computed server-side', r.b?.subtotal === expSub && r.b?.deliveryFee === 300 && r.b?.total === expSub + 300, JSON.stringify(r.b))
t('items stored as array, customer as object (JSONB round-trip)', Array.isArray(r.b?.items) && r.b.items.length === 2 && r.b.customer.name === 'Test Buyer')
const id = r.b?.id
r = await J('POST', '/api/orders', body); t('same key + same body replay -> 200, same id', r.s === 200 && r.b.id === id, JSON.stringify(r))
r = await J('POST', '/api/orders', { ...body, items: [{ id: 'grade-1', kg: 99 }] }); t('same key, different body -> 409', r.s === 409, JSON.stringify(r))
r = await J('POST', '/api/orders', { ...body, idempotencyKey: crypto.randomUUID(), items: [{ id: 'grade-1', kg: 5, price: 1 }] }); t('client-sent price ignored', r.s === 201 && r.b.subtotal === 900, JSON.stringify(r.b))
r = await J('POST', '/api/orders', { ...body, idempotencyKey: undefined, items: [] }); t('empty cart rejected 400', r.s === 400)
r = await J('POST', '/api/orders', { ...body, idempotencyKey: undefined, items: [{ id: 'bogus', kg: 5 }] }); t('unknown product rejected 400', r.s === 400)
r = await J('POST', '/api/orders', { ...body, idempotencyKey: undefined, customer: { ...customer, phone: 'abc' } }); t('bad phone rejected 400', r.s === 400)
r = await J('POST', '/api/orders', { ...body, idempotencyKey: undefined, deliveryType: 'moon' }); t('bad delivery type rejected 400', r.s === 400)
r = await fetch(base + '/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' }); t('malformed JSON -> 400', r.status === 400)
r = await J('GET', '/api/orders'); t('list orders without token -> 401', r.s === 401)
r = await J('POST', '/api/admin/login', { password: 'wrong' }); t('wrong admin password -> 401', r.s === 401)
r = await J('POST', '/api/admin/login', { password: 'test-admin-pass' }); t('admin login -> token', r.s === 200 && !!r.b.token)
const tok = r.b?.token
r = await J('GET', '/api/orders', null, tok); t('admin lists saved orders', r.s === 200 && r.b.length === 2 && r.b.some((o) => o.id === id), JSON.stringify(r).slice(0, 200))
r = await J('GET', '/api/orders/' + id, null, tok); t('admin gets order by id', r.s === 200 && r.b.id === id)
r = await J('PATCH', `/api/orders/${id}/status`, { orderStatus: 'shipped' }, tok); t('admin updates status', r.s === 200 && r.b.orderStatus === 'shipped')
r = await J('PATCH', `/api/orders/${id}/status`, { orderStatus: 'paid!' }, tok); t('invalid status rejected', r.s === 400)
r = await J('GET', `/api/payments/pesapal/status/${id}`, null, tok); t('payment status stays pending', r.s === 200 && r.b.status === 'pending')
r = await J('POST', '/api/payments/pesapal/callback', {}); t('pesapal callback without a payment reference is rejected (400)', r.s === 400)
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
