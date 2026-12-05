// "One deployment" tests: the Vercel function file, the routing rules in vercel.json and the package manifest.
// Loads api/index.js exactly as Vercel does (a default-exported (req, res) handler, VERCEL=1, no port opened).
// REAL Express app + in-memory stand-in for PostgreSQL. Run from the project root: node server/test/routingSmoke.mjs
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const S = new URL('../', import.meta.url).href
process.env.VERCEL = '1'
process.env.DATABASE_URL = 'postgresql://x:y@localhost:5432/z'
process.env.ADMIN_PASSWORD = 'test-admin-pass'
process.env.JWT_SECRET = 'x'.repeat(40)

const { pool } = await import(new URL('config/database.js', S).href)
import { installFakeDb } from './fakeDb.mjs'
installFakeDb(pool)

let pass = 0, fail = 0
const t = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (ok ? '' : '  ' + extra)) }
const call = async (base, m, p, body, headers = {}) => {
  const r = await fetch(base + p, { method: m, headers: { ...(body && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body) })
  return { s: r.status, b: await r.clone().json().catch(() => null), h: r.headers }
}

// ---------- 1. the function file ----------
const apiFile = path.join(ROOT, 'api', 'index.js')
t('the API function file exists', fs.existsSync(apiFile))
const mod = await import(new URL('file://' + apiFile).href)
t('it default-exports a (request, response) handler', typeof mod.default === 'function' && mod.default.length === 2)

// Simulate Vercel's rewrite exactly as written in vercel.json: /api/<path>?<query> -> /api?__path=<path>&<query>
const vercelConfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'))
const apiRewrite = vercelConfig.rewrites.find((x) => x.source === '/api/:path*')
const rewriteLikeVercel = (url) => {
  const [pathname, query = ''] = url.split('?')
  const m = pathname.match(/^\/api(?:\/(.*))?$/)
  if (!m || !apiRewrite) return url
  const [destPath, destQuery] = apiRewrite.destination.split('?')
  return `${destPath}?${destQuery.replace(':path*', m[1] ?? '')}${query ? '&' + query : ''}`
}
const server = http.createServer((req, res) => { req.url = rewriteLikeVercel(req.url); return mod.default(req, res) })
await new Promise((r) => server.listen(0, r))
const base = `http://localhost:${server.address().port}`

// ---------- 2. every API URL the website uses is served through that one function ----------
let r = await call(base, 'GET', '/api/health')
t('GET /api/health', r.s === 200 && r.b.ok === true, JSON.stringify(r))
r = await call(base, 'GET', '/api/catalog')
t('GET /api/catalog returns the products and fees', r.s === 200 && r.b.products.length === 4 && r.b.deliveryFees.mwea === 150, JSON.stringify(r.b))
const customer = { name: 'Route Tester', phone: '0712345678', email: '', county: 'Kirinyaga', town: 'Mwea', area: 'Town', location: '', instructions: '' }
const key = crypto.randomUUID()
// stock starts at 0 kg after migration 004; the admin sets it first, like the real shop
r = await call(base, 'POST', '/api/admin/login', { password: 'wrong' })
t('POST /api/admin/login rejects a wrong password', r.s === 401)
r = await call(base, 'POST', '/api/admin/login', { password: 'test-admin-pass' })
t('POST /api/admin/login accepts the right password', r.s === 200 && !!r.b.token)
const auth = { Authorization: 'Bearer ' + r.b.token }
r = await call(base, 'GET', '/api/admin/catalog', undefined, auth)
t('GET /api/admin/catalog (admin)', r.s === 200 && r.b.products.length === 4)
const grade1 = r.b.products.find((p) => p.id === 'grade-1')
r = await call(base, 'PUT', '/api/admin/products/grade-1', { name: grade1.name, description: grade1.description, price: grade1.price, image: grade1.image, badge: grade1.badge, active: true, stockKg: 100 }, auth)
t('PUT /api/admin/products/:id sets stock', r.s === 200 && r.b.stockKg === 100, JSON.stringify(r.b))
r = await call(base, 'POST', '/api/orders', { customer, items: [{ id: 'grade-1', kg: 5 }], deliveryType: 'mwea', idempotencyKey: key })
t('POST /api/orders places an order', r.s === 201 && r.b.total === 5 * 180 + 150, JSON.stringify(r.b))
const orderId = r.b.id
r = await call(base, 'GET', '/api/orders', undefined, auth)
t('GET /api/orders (admin) lists it', r.s === 200 && r.b.length === 1 && r.b[0].id === orderId)
r = await call(base, 'GET', `/api/orders/${orderId}`, undefined, auth)
t('GET /api/orders/:id (admin)', r.s === 200 && r.b.id === orderId)
r = await call(base, 'PATCH', `/api/orders/${orderId}/status`, { orderStatus: 'processing' }, auth)
t('PATCH /api/orders/:id/status', r.s === 200 && r.b.orderStatus === 'processing', JSON.stringify(r.b))
r = await call(base, 'GET', `/api/payments/pesapal/status/${orderId}`, undefined, auth)
t('GET /api/payments/pesapal/status/:orderId (admin)', r.s === 200 && r.b.status === 'pending', JSON.stringify(r.b))
r = await call(base, 'POST', '/api/payments/pesapal/create', { orderId })
t('POST /api/payments/pesapal/create answers (503 until Pesapal is configured)', r.s === 503, JSON.stringify(r))
r = await call(base, 'POST', '/api/payments/pesapal/verify', { orderTrackingId: 'not-a-real-id-123' })
t('POST /api/payments/pesapal/verify answers 404 for an unknown payment', r.s === 404, JSON.stringify(r))
for (const p of ['/api/payments/pesapal/ipn', '/api/payments/pesapal/callback']) {
  r = await call(base, 'GET', p)
  t(`GET ${p} is routed (400 without a tracking id)`, r.s === 400, JSON.stringify(r))
}
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300, 3)])
const up = await call(base, 'POST', '/api/admin/images', png, { ...auth, 'Content-Type': 'image/png' })
t('POST /api/admin/images uploads a picture', up.s === 201 && /^\/api\/images\/[a-f0-9]{64}$/.test(up.b.image), JSON.stringify(up))
const img = await fetch(base + up.b.image)
const got = Buffer.from(await img.arrayBuffer())
t('GET /api/images/:id serves the same bytes back with the right type', img.status === 200 && img.headers.get('content-type') === 'image/png' && got.equals(png))
t('uploaded pictures keep their one-year cache header', /immutable/.test(img.headers.get('cache-control') || ''))
r = await call(base, 'GET', '/api/orders')
t('admin routes still refuse a request with no token', r.s === 401)

// ---------- 3. routing details ----------
t('the rewrite sends multi-segment URLs to the one function', rewriteLikeVercel('/api/admin/login') === '/api?__path=admin/login' && rewriteLikeVercel('/api/payments/pesapal/ipn?OrderTrackingId=abc') === '/api?__path=payments/pesapal/ipn&OrderTrackingId=abc')
r = await call(base, 'GET', '/api/payments/pesapal/ipn?OrderTrackingId=abcdefghij1234&OrderMerchantReference=x')
t('query strings survive the rewrite (IPN reads them; unknown payment -> 404 from our code)', r.s === 404 && r.b?.status === 500, JSON.stringify(r))
r = await call(base, 'GET', '/api/does-not-exist')
t('an unknown /api path is a JSON 404, not an HTML page', r.s === 404 && r.b?.error === 'Not found', JSON.stringify(r))
t('the 404 is never cached', r.h.get('cache-control') === 'no-store')
const raw = await fetch(base + '/api/catalog')
t('responses do not advertise the framework (no X-Powered-By)', raw.headers.get('x-powered-by') === null)
const bad = await fetch(base + '/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not json' })
t('malformed JSON is a clean 400', bad.status === 400)
const crossOrigin = await fetch(base + '/api/catalog', { headers: { Origin: 'https://evil.example' } })
t('no CORS headers are sent (same-origin only)', crossOrigin.headers.get('access-control-allow-origin') === null)
server.close()
const plain = http.createServer(mod.default) // Vercel keeping the original URL instead of rewriting it
await new Promise((r) => plain.listen(0, r))
const plainBase = `http://localhost:${plain.address().port}`
r = await call(plainBase, 'GET', '/api/catalog')
t('also works when the request keeps its original URL (one segment)', r.s === 200 && r.b.products.length === 4)
r = await call(plainBase, 'POST', '/api/admin/login', { password: 'test-admin-pass' })
t('also works when the request keeps its original URL (two segments)', r.s === 200 && !!r.b.token)
plain.close()

// ---------- 4. missing configuration: friendly 503, nothing leaked, recovers when fixed ----------
const probe = spawnSync(process.execPath, ['--input-type=module', '-e', `
  const { default: handler } = await import(${JSON.stringify(new URL('file://' + apiFile).href)})
  const out = { headers: {} }
  const res = { statusCode: 200, setHeader: (k, v) => { out.headers[k.toLowerCase()] = v }, end: (b) => { out.status = res.statusCode; out.body = b } }
  await handler({ url: '/api/catalog', method: 'GET', headers: {} }, res)
  console.log(JSON.stringify(out))
`], { env: { PATH: process.env.PATH, VERCEL: '1', DATABASE_URL: '' }, encoding: 'utf8' })
let out = null
try { out = JSON.parse(probe.stdout.trim().split('\n').pop()) } catch { /* reported below */ }
t('with DATABASE_URL missing the function answers 503 JSON instead of crashing', out?.status === 503 && out.headers['content-type'] === 'application/json', probe.stdout + probe.stderr)
t('that 503 reveals nothing internal', out && !/DATABASE_URL|postgres|stack/i.test(out.body), out?.body)
t('and the reason is written to the logs for you', /DATABASE_URL must be configured/.test(probe.stderr), probe.stderr)

// ---------- 5. vercel.json ----------
const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'))
t('vercel.json builds the Vite app into dist', vercel.framework === 'vite' && vercel.outputDirectory === 'dist' && vercel.buildCommand === 'npm run build')
const fnKeys = Object.keys(vercel.functions || {})
// Vercel reads these keys as GLOBS ("[...path]" would mean "one of . p a t h"), so match them like a glob.
t('every configured function pattern really matches the API function file', fnKeys.length === 1 && path.matchesGlob('api/index.js', fnKeys[0]) && fs.existsSync(path.join(ROOT, 'api', 'index.js')), fnKeys.join(','))
const include = vercel.functions[fnKeys[0]].includeFiles
const migrations = (fs.readFileSync(path.join(ROOT, 'server/config/migrate.js'), 'utf8').match(/MIGRATIONS\s*=\s*\[([^\]]*)\]/)?.[1] || '').match(/\d{3}_[a-z_]+\.sql/g) || []
t('the SQL files the startup migration reads are bundled with the function', include === 'server/sql/**' && migrations.length === 3 && migrations.every((f) => fs.existsSync(path.join(ROOT, 'server/sql', f))), `${include} ${migrations}`)
const spa = vercel.rewrites.find((x) => x.destination === '/index.html')
for (const x of vercel.rewrites) if (x.destination === '/index.html') Object.assign(spa, x)
const spaRe = new RegExp('^' + spa.source.replace(/^\/\(/, '/(') + '$')
for (const p of ['/', '/admin', '/payment/status', '/product/grade-1', '/cart']) t(`site page ${p} falls back to index.html`, spaRe.test(p))
for (const p of ['/api/catalog', '/api/admin/login', '/api/payments/pesapal/ipn', '/api/images/' + 'a'.repeat(64)]) t(`API path ${p} is NOT swallowed by the page fallback`, !spaRe.test(p))
t('no rewrite points at an external backend any more', !JSON.stringify(vercel).includes('YOUR-BACKEND') && !/https?:\/\//.test(JSON.stringify(vercel.rewrites)))

// ---------- 6. package.json: everything the function imports is installed in production ----------
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const runtimeFiles = []
const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) { if (!['test', 'scripts', 'node_modules'].includes(e.name)) walk(f) } else if (/\.(js|mjs)$/.test(e.name) && !/^test(Postgres|Supabase)\.js$/.test(e.name)) runtimeFiles.push(f) } }
walk(path.join(ROOT, 'server')); runtimeFiles.push(apiFile)
const needed = new Set()
for (const f of runtimeFiles) for (const m of fs.readFileSync(f, 'utf8').matchAll(/(?:from\s+|import\()\s*['"]([^'"]+)['"]/g)) {
  const spec = m[1]
  if (spec.startsWith('.') || spec.startsWith('node:')) continue
  needed.add(spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0])
}
const missing = [...needed].filter((n) => !pkg.dependencies?.[n])
t(`server imports (${[...needed].join(', ')}) are all in "dependencies"`, missing.length === 0, missing.join(', '))
t('the old separate-backend packages are gone (cors)', !pkg.dependencies.cors && !pkg.devDependencies.cors)
t('package.json is ESM and pins Node 22', pkg.type === 'module' && /^22/.test(pkg.engines.node))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
