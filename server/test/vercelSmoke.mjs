// "Runs on Vercel" tests. The server file is loaded the way Vercel loads it: as a module that exports the app,
// with VERCEL set, without opening a port. REAL Express app + in-memory stand-in for PostgreSQL.
// Run from the server folder: node test/vercelSmoke.mjs
import http from 'node:http'
const S = new URL('../', import.meta.url).href
process.env.VERCEL = '1'
process.env.PORT = '5061'
process.env.DATABASE_URL = 'postgresql://x:y@localhost:5432/z'
process.env.ADMIN_PASSWORD = 'test-admin-pass'
process.env.JWT_SECRET = 'x'.repeat(40)

const { pool } = await import(new URL('config/database.js', S).href)
import { installFakeDb } from './fakeDb.mjs'
const db = installFakeDb(pool)

// Count (and optionally break) the startup database setup.
const realQuery = pool.query
let setupRuns = 0, failNextSetup = false
pool.query = async (sql, params) => {
  if (String(sql).includes('CREATE TABLE IF NOT EXISTS products')) {
    setupRuns++
    if (failNextSetup) { failNextSetup = false; throw Object.assign(new Error('secret internal detail'), { code: 'XX000' }) }
  }
  return realQuery(sql, params)
}

let pass = 0, fail = 0
const t = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (ok ? '' : '  ' + extra)) }
const serve = (app) => new Promise((resolve) => { const s = http.createServer(app).listen(0, () => resolve({ s, base: `http://localhost:${s.address().port}` })) })
const call = async (base, m, path, body, headers = {}) => {
  const r = await fetch(base + path, { method: m, headers: { ...(body && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body) })
  return { s: r.status, b: await r.clone().json().catch(() => null), h: r.headers, raw: r }
}

const mod = await import(new URL('server.js', S).href)
t('server.js exports the Express app as its default export', typeof mod.default === 'function' && typeof mod.default.use === 'function')
await new Promise((r) => setTimeout(r, 300))
const listening = await fetch('http://localhost:5061/api/health').then(() => true).catch(() => false)
t('on Vercel it does NOT open a port of its own', listening === false)

const { s: srv, base } = await serve(mod.default)

let r = await call(base, 'GET', '/api/health')
t('health works and does not wait for database setup', r.s === 200 && r.b.ok === true && setupRuns === 0, `${r.s} runs=${setupRuns}`)

// five visitors arrive at once on a fresh instance
const burst = await Promise.all(Array.from({ length: 5 }, () => call(base, 'GET', '/api/catalog')))
t('five simultaneous first requests all succeed', burst.every((x) => x.s === 200 && x.b.products.length === 4), burst.map((x) => x.s).join(','))
t('database setup ran exactly once for all of them', setupRuns === 1, String(setupRuns))
await call(base, 'GET', '/api/catalog')
t('later requests do not repeat the setup', setupRuns === 1)

// whole shop flow through the exported app
const customer = { name: 'Vercel Tester', phone: '0712345678', email: '', county: 'Kirinyaga', town: 'Mwea', area: 'Town', location: '', instructions: '' }
r = await call(base, 'POST', '/api/orders', { customer, items: [{ id: 'grade-1', kg: 5 }], deliveryType: 'mwea', idempotencyKey: crypto.randomUUID() })
t('customer can place an order', r.s === 201 && r.b.total === 5 * 180 + 150, JSON.stringify(r.b))
const login = await call(base, 'POST', '/api/admin/login', { password: 'test-admin-pass' })
t('admin can sign in', login.s === 200 && !!login.b.token)
const auth = { Authorization: 'Bearer ' + login.b.token }
r = await call(base, 'GET', '/api/orders', undefined, auth)
t('admin can list orders', r.s === 200 && r.b.length === 1)

// nothing private may be cached by a CDN or browser
t('catalog responses are never cached', (await call(base, 'GET', '/api/catalog')).h.get('cache-control') === 'no-store')
t('admin order list is never cached', r.h.get('cache-control') === 'no-store')
t('error responses are never cached', (await call(base, 'GET', '/api/orders')).h.get('cache-control') === 'no-store')
t('login responses are never cached', login.h.get('cache-control') === 'no-store')
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)])
const up = await call(base, 'POST', '/api/admin/images', jpeg, { ...auth, 'Content-Type': 'image/jpeg' })
t('picture upload still works', up.s === 201 || up.s === 200, JSON.stringify(up.b))
const imageUrl = up.b?.url || up.b?.image || up.b?.path
const img = await call(base, 'GET', imageUrl)
t('uploaded pictures keep their long-lived cache header (not overridden by no-store)', /immutable/.test(img.h.get('cache-control') || '') && /max-age=31536000/.test(img.h.get('cache-control') || ''), img.h.get('cache-control'))

// database not ready: friendly 503 that leaks nothing, then recovery on the next request
failNextSetup = true
const before = setupRuns
const fresh = await import(new URL('server.js?fresh-instance', S).href)
const { s: srv2, base: base2 } = await serve(fresh.default)
r = await call(base2, 'GET', '/api/catalog')
t('if database setup fails the visitor gets a friendly 503', r.s === 503 && /temporarily unavailable/i.test(r.b.error), JSON.stringify(r))
t('the 503 reveals no internal details', !JSON.stringify(r.b).includes('secret internal detail') && !JSON.stringify(r.b).includes('XX000'))
r = await call(base2, 'GET', '/api/catalog')
t('the next request retries the setup and succeeds', r.s === 200 && setupRuns === before + 2, `${r.s} runs=${setupRuns - before}`)
r = await call(base2, 'GET', '/api/catalog')
t('and then stays set up', r.s === 200 && setupRuns === before + 2)

srv.close(); srv2.close()
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
