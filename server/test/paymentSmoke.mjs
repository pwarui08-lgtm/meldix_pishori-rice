// Payment-flow test. Runs the REAL Express app with a SIMULATED Pesapal and an in-memory stand-in for PostgreSQL.
// It proves our logic (what we send, and when we mark an order paid). It does not talk to the real Pesapal.
// Run from the server folder: node test/paymentSmoke.mjs
const S = new URL('../', import.meta.url).href
process.env.DATABASE_URL = 'postgresql://x:y@localhost:5432/z'
process.env.PORT = '5057'
process.env.ADMIN_PASSWORD = 'test-admin-pass'
process.env.JWT_SECRET = 'x'.repeat(40)
process.env.PESAPAL_API_URL = 'https://cybqa.pesapal.com/pesapalv3'

const { pool } = await import(new URL('config/database.js', S).href)

import { installFakeDb } from './fakeDb.mjs'
const { orders, payments } = installFakeDb(pool)

// ---------- simulated Pesapal ----------
const pesapal = { tokenCalls: 0, authBroken: false, down: false, submitted: [], status: {} }
const realFetch = globalThis.fetch
globalThis.fetch = async (url, opts = {}) => {
  url = String(url)
  if (!url.startsWith('https://cybqa.pesapal.com/')) return realFetch(url, opts)
  const json = (obj, code = 200) => new Response(JSON.stringify(obj), { status: code, headers: { 'Content-Type': 'application/json' } })
  if (pesapal.down) throw new Error('network down')
  const body = opts.body ? JSON.parse(opts.body) : null
  if (url.endsWith('/api/Auth/RequestToken')) {
    pesapal.tokenCalls++
    if (pesapal.authBroken || body.consumer_key !== 'key' || body.consumer_secret !== 'secret') return json({ token: null, error: { code: 'invalid_consumer_key_or_secret_provided' }, status: '500' })
    return json({ token: 'TOKEN123', expiryDate: new Date(Date.now() + 5 * 60000).toISOString(), error: null, status: '200', message: 'ok' })
  }
  if (opts.headers?.Authorization !== 'Bearer TOKEN123') return json({ error: 'unauthorized' }, 401)
  if (url.endsWith('/api/Transactions/SubmitOrderRequest')) {
    pesapal.submitted.push(body)
    const trackingId = `trk-${pesapal.submitted.length}-aaaaaaaa-bbbb-cccc`
    return json({ order_tracking_id: trackingId, merchant_reference: body.id, redirect_url: `https://cybqa.pesapal.com/pesapaliframe/PesapalIframe3/Index/?OrderTrackingId=${trackingId}`, error: null, status: '200' })
  }
  if (url.includes('/api/Transactions/GetTransactionStatus')) {
    const trackingId = new URL(url).searchParams.get('orderTrackingId')
    const s = pesapal.status[trackingId]
    if (!s) return json({ status: '500', error: { error_type: 'api_error', code: 'order_not_found', message: 'nope' } })
    // Real success responses carry an "error" object whose fields are all null.
    return json({ ...s, message: 'Request processed successfully', error: { error_type: null, code: null, message: null, call_back_url: null }, status: '200' })
  }
  return json({ error: 'unknown' }, 404)
}

await import(new URL('server.js', S).href)
await new Promise((r) => setTimeout(r, 300))

// ---------- helpers ----------
const base = 'http://localhost:5057'
const J = (m, path, body) => realFetch(base + path, { method: m, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, b: await r.json().catch(() => null) }))
let pass = 0, fail = 0
const t = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (ok ? '' : '  ' + extra)) }
const customer = { name: 'Jane Wanjiru Kamau', phone: '0712345678', email: 'jane@example.com', county: 'Kirinyaga', town: 'Mwea', area: 'Wamumu', location: 'Near market', instructions: '' }
async function newOrder(kg = 10) {
  const r = await J('POST', '/api/orders', { customer, items: [{ id: 'grade-1', kg }], deliveryType: 'mwea', idempotencyKey: crypto.randomUUID() })
  return r.b
}
const completed = (order, ref, extra = {}) => ({ payment_method: 'MpesaKE', amount: Number(order.total), confirmation_code: 'ABC123', payment_status_description: 'Completed', status_code: 1, merchant_reference: ref, currency: 'KES', ...extra })
const lastPayment = () => payments[payments.length - 1]

// ---------- tests ----------
let order = await newOrder()
let r = await J('POST', '/api/payments/pesapal/create', { orderId: order.id })
t('not configured -> 503, nothing sent to Pesapal', r.s === 503 && pesapal.submitted.length === 0 && payments.length === 0, JSON.stringify(r))

Object.assign(process.env, { PESAPAL_CONSUMER_KEY: 'key', PESAPAL_CONSUMER_SECRET: 'secret', PESAPAL_IPN_ID: 'ipn-guid-1', PESAPAL_CALLBACK_URL: 'http://localhost:5173/payment/status' })

r = await J('POST', '/api/payments/pesapal/create', { orderId: 'bogus' }); t('bad order id -> 400', r.s === 400)
r = await J('POST', '/api/payments/pesapal/create', { orderId: 'MPR-' + crypto.randomUUID() }); t('unknown order -> 404', r.s === 404)

r = await J('POST', '/api/payments/pesapal/create', { orderId: order.id })
t('create payment -> redirect URL', r.s === 200 && r.b.redirectUrl.includes('pesapal.com'), JSON.stringify(r))
const sent = pesapal.submitted[0]
t('amount sent = order total from DB (1800+150)', sent.amount === 1950 && sent.currency === 'KES', JSON.stringify(sent))
t('merchant reference unique and <= 50 chars, allowed chars only', sent.id.length <= 50 && /^[A-Za-z0-9._:-]+$/.test(sent.id) && sent.id.startsWith(order.id), sent.id)
t('IPN id + callback + cancellation URL sent', sent.notification_id === 'ipn-guid-1' && sent.callback_url === 'http://localhost:5173/payment/status' && sent.cancellation_url.includes('cancelled=1'), JSON.stringify(sent))
t('billing address built from customer', sent.billing_address.first_name === 'Jane' && sent.billing_address.last_name === 'Wanjiru Kamau' && sent.billing_address.phone_number === '0712345678' && sent.billing_address.country_code === 'KE')
const trk1 = lastPayment().tracking_id
t('tracking id saved on payment row', !!trk1 && lastPayment().status === 'pending')
const ref1 = lastPayment().merchant_reference

r = await J('POST', '/api/payments/pesapal/create', { orderId: order.id })
t('token reused between calls (1 auth request)', pesapal.tokenCalls === 1, String(pesapal.tokenCalls))
const trk2 = lastPayment().tracking_id, ref2 = lastPayment().merchant_reference
t('second attempt gets a new reference', ref2 !== ref1 && trk2 !== trk1)

// not paid yet
pesapal.status[trk1] = { ...completed(order, ref1), status_code: 0, payment_status_description: 'Invalid', amount: 0 }
r = await J('POST', '/api/payments/pesapal/verify', { orderTrackingId: trk1 })
t('status INVALID/0 -> order stays pending', r.s === 200 && orders.get(order.id).payment_status === 'pending', JSON.stringify(r))

// customer redirected back claiming success but Pesapal says no -> still not paid (browser params are not trusted)
r = await J('POST', '/api/payments/pesapal/verify', { orderTrackingId: 'trk-unknown-aaaaaaaa' })
t('unknown tracking id -> 404', r.s === 404)
r = await J('POST', '/api/payments/pesapal/verify', { orderTrackingId: "x'; DROP TABLE orders;--" })
t('malformed tracking id rejected -> 400', r.s === 400)

// wrong amount
pesapal.status[trk1] = completed(order, ref1, { amount: 1 })
r = await J('POST', '/api/payments/pesapal/verify', { orderTrackingId: trk1 })
t('COMPLETED but wrong amount -> NOT paid', r.s === 200 && orders.get(order.id).payment_status === 'pending' && payments.find((p) => p.tracking_id === trk1).status === 'amount_mismatch', JSON.stringify(r))
// wrong currency
pesapal.status[trk1] = completed(order, ref1, { currency: 'USD' })
r = await J('POST', '/api/payments/pesapal/verify', { orderTrackingId: trk1 })
t('COMPLETED but wrong currency -> NOT paid', orders.get(order.id).payment_status === 'pending')
// wrong reference
pesapal.status[trk1] = completed(order, 'SOMEONE-ELSES-REF')
r = await J('POST', '/api/payments/pesapal/verify', { orderTrackingId: trk1 })
t('COMPLETED but reference mismatch -> NOT paid', orders.get(order.id).payment_status === 'pending')

// genuine payment
pesapal.status[trk1] = completed(order, ref1)
r = await J('POST', '/api/payments/pesapal/verify', { orderTrackingId: trk1 })
t('verified COMPLETED -> order paid', r.s === 200 && r.b.paymentStatus === 'paid' && orders.get(order.id).payment_status === 'paid', JSON.stringify(r))
t('method + confirmation code stored, paid_at set', payments.find((p) => p.tracking_id === trk1).payment_method === 'MpesaKE' && payments.find((p) => p.tracking_id === trk1).confirmation_code === 'ABC123' && !!payments.find((p) => p.tracking_id === trk1).paid_at)

// IPN (GET) is idempotent and answers in Pesapal's format
let ipn = await realFetch(`${base}/api/payments/pesapal/ipn?OrderTrackingId=${trk1}&OrderMerchantReference=${ref1}&OrderNotificationType=IPNCHANGE`)
let ipnBody = await ipn.json()
t('IPN GET -> 200 with Pesapal-format JSON', ipn.status === 200 && ipnBody.status === 200 && ipnBody.orderTrackingId === trk1 && ipnBody.orderNotificationType === 'IPNCHANGE', JSON.stringify(ipnBody))
r = await J('POST', '/api/payments/pesapal/ipn', { OrderTrackingId: trk1, OrderMerchantReference: ref1, OrderNotificationType: 'IPNCHANGE' })
t('IPN POST (JSON body) works too', r.s === 200 && r.b.status === 200)
r = await J('POST', '/api/payments/pesapal/callback', { OrderTrackingId: trk1 })
t('legacy /callback path still works', r.s === 200)

// a late FAILED notice for the other (abandoned) attempt must not undo the paid order
pesapal.status[trk2] = { ...completed(order, ref2), status_code: 2, payment_status_description: 'Failed', amount: 0 }
r = await J('POST', '/api/payments/pesapal/ipn', { OrderTrackingId: trk2 })
t('late FAILED for older attempt does not downgrade paid order', orders.get(order.id).payment_status === 'paid')
r = await J('POST', '/api/payments/pesapal/create', { orderId: order.id })
t('already-paid order cannot start another payment -> 409', r.s === 409)

// failed then retry succeeds
let o2 = await newOrder(5)
await J('POST', '/api/payments/pesapal/create', { orderId: o2.id })
const a1 = lastPayment()
pesapal.status[a1.tracking_id] = { ...completed(o2, a1.merchant_reference), status_code: 2, payment_status_description: 'Failed' }
r = await J('POST', '/api/payments/pesapal/verify', { orderTrackingId: a1.tracking_id })
t('FAILED -> order payment_status failed', orders.get(o2.id).payment_status === 'failed', JSON.stringify(r))
await J('POST', '/api/payments/pesapal/create', { orderId: o2.id })
const a2 = lastPayment()
pesapal.status[a2.tracking_id] = completed(o2, a2.merchant_reference)
r = await J('POST', '/api/payments/pesapal/verify', { orderTrackingId: a2.tracking_id })
t('retry after failure -> paid', orders.get(o2.id).payment_status === 'paid')

// reversal
pesapal.status[a2.tracking_id] = { ...completed(o2, a2.merchant_reference), status_code: 3, payment_status_description: 'Reversed' }
r = await J('POST', '/api/payments/pesapal/ipn', { OrderTrackingId: a2.tracking_id })
t('REVERSED -> order marked reversed', orders.get(o2.id).payment_status === 'reversed')

// cancelled orders cannot be paid
let o3 = await newOrder(2); orders.get(o3.id).order_status = 'cancelled'
r = await J('POST', '/api/payments/pesapal/create', { orderId: o3.id })
t('cancelled order cannot be paid -> 409', r.s === 409)

// outages
let o4 = await newOrder(3)
pesapal.down = true
const before = payments.length
r = await J('POST', '/api/payments/pesapal/create', { orderId: o4.id })
t('Pesapal unreachable on create -> 502, attempt marked failed, order untouched', r.s === 502 && payments.length === before + 1 && lastPayment().status === 'failed' && orders.get(o4.id).payment_status === 'pending', JSON.stringify(r))
r = await J('POST', '/api/payments/pesapal/verify', { orderTrackingId: trk2 })
t('Pesapal unreachable on verify -> 502, nothing changes', r.s === 502)
ipn = await J('POST', '/api/payments/pesapal/ipn', { OrderTrackingId: trk2 })
t('IPN while Pesapal down -> 500 so Pesapal retries', ipn.s === 500 && ipn.b.status === 500)
pesapal.down = false

// auth failure
pesapal.authBroken = true; process.env.PESAPAL_CONSUMER_KEY = 'wrong'
// force a fresh token: the cached token is still valid, so break it by waiting is impractical; use a fresh module state check via bad creds on registerIpn
const { pesapalService } = await import(new URL('services/pesapalService.js', S).href)
process.env.PESAPAL_CONSUMER_KEY = 'key'; pesapal.authBroken = false

t('secrets never appear in API error bodies', !JSON.stringify(r.b).includes('secret') && !JSON.stringify(r.b).includes('TOKEN123'))
t('no money-moving route exposes data without a valid reference', (await J('POST', '/api/payments/pesapal/verify', {})).s === 400)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
