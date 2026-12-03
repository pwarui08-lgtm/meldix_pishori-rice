// Picture upload tests. REAL Express app + in-memory stand-in for PostgreSQL.
// Run from the server folder: node test/imageSmoke.mjs
const S = new URL('../', import.meta.url).href
process.env.DATABASE_URL = 'postgresql://x:y@localhost:5432/z'
process.env.PORT = '5059'
process.env.ADMIN_PASSWORD = 'test-admin-pass'
process.env.JWT_SECRET = 'x'.repeat(40)

const { pool } = await import(new URL('config/database.js', S).href)
import { installFakeDb } from './fakeDb.mjs'
const db = installFakeDb(pool)
await import(new URL('server.js', S).href)
await new Promise((r) => setTimeout(r, 300))

const base = 'http://localhost:5059'
let pass = 0, fail = 0
const t = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (ok ? '' : '  ' + extra)) }
const J = async (m, path, body, tok) => {
  const r = await fetch(base + path, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { s: r.status, b: await r.json().catch(() => null) }
}
const upload = async (bytes, type, tok) => {
  const r = await fetch(base + '/api/admin/images', { method: 'POST', headers: { 'Content-Type': type, ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: bytes })
  return { s: r.status, b: await r.json().catch(() => null) }
}

// Tiny but valid file headers (the server checks the first bytes, not the claimed type).
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from('JFIF\0rice-test-bytes')])
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rice-png-bytes')])
const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([20, 0, 0, 0]), Buffer.from('WEBPVP8 rice')])
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')

const tok = (await J('POST', '/api/admin/login', { password: 'test-admin-pass' })).b.token

// ---- who may upload
let r = await upload(jpeg, 'image/jpeg')
t('upload without admin token -> 401', r.s === 401, JSON.stringify(r))
r = await upload(jpeg, 'image/jpeg', 'not.a.token')
t('upload with a forged token -> 401', r.s === 401)
t('nothing stored by the rejected uploads', db.images.size === 0)

// ---- good uploads
r = await upload(jpeg, 'image/jpeg', tok)
t('admin uploads a JPEG -> 201 with a picture path', r.s === 201 && /^\/api\/images\/[a-f0-9]{64}$/.test(r.b.image), JSON.stringify(r))
const jpegPath = r.b?.image
const again = await upload(jpeg, 'image/jpeg', tok)
t('uploading the identical picture again gives the same path and stores one copy', again.b.image === jpegPath && db.images.size === 1)
r = await upload(png, 'image/png', tok); t('PNG accepted', r.s === 201)
r = await upload(webp, 'image/webp', tok); t('WebP accepted', r.s === 201)

// ---- bad uploads
r = await upload(svg, 'image/jpeg', tok); t('an SVG pretending to be a JPEG is rejected by its real bytes -> 415', r.s === 415, JSON.stringify(r))
r = await upload(Buffer.from('hello'), 'image/png', tok); t('random bytes labelled PNG -> 415', r.s === 415)
r = await upload(svg, 'image/svg+xml', tok); t('declared SVG type is not accepted -> 415', r.s === 415)
r = await upload(Buffer.alloc(0), 'image/jpeg', tok); t('empty upload -> 415', r.s === 415)
r = await upload(Buffer.concat([jpeg, Buffer.alloc(2 * 1024 * 1024)]), 'image/jpeg', tok); t('picture over 2 MB -> 413 with a clear message', r.s === 413 && /too large/i.test(r.b?.error || ''), JSON.stringify(r))
r = await J('POST', '/api/admin/images', { image: 'x' }, tok); t('JSON body instead of a picture -> 415', r.s === 415)
t('rejected uploads stored nothing extra', db.images.size === 3)

// ---- serving
const res = await fetch(base + jpegPath)
const body = Buffer.from(await res.arrayBuffer())
t('picture is served publicly with the right type', res.status === 200 && res.headers.get('content-type') === 'image/jpeg' && body.equals(jpeg))
t('picture is cached for a long time (its id is a hash of its bytes)', /immutable/.test(res.headers.get('cache-control') || ''))
t('picture is served with nosniff', res.headers.get('x-content-type-options') === 'nosniff')
r = await fetch(base + '/api/images/' + 'a'.repeat(64)); t('unknown picture -> 404', r.status === 404)
r = await fetch(base + '/api/images/..%2F..%2Fetc'); t('malformed picture id -> 404', r.status === 404)
r = await fetch(base + '/api/images/' + jpegPath.split('/').pop().toUpperCase()); t('upper-case id is not accepted -> 404', r.status === 404)

// ---- using an uploaded picture on a product
const ok = { name: 'Brown Rice', description: '', price: 250, image: jpegPath, badge: '', stockKg: 100, active: true }
r = await J('POST', '/api/admin/products', ok, tok); t('product can use an uploaded picture', r.s === 201 && r.b.image === jpegPath, JSON.stringify(r))
const pid = r.b?.id
r = await J('GET', '/api/catalog'); t('customers get the uploaded picture path', r.b.products.find((p) => p.id === pid)?.image === jpegPath)
r = await J('PUT', '/api/admin/products/grade-1', { ...ok, name: 'Grade 1 Pishori Rice', price: 180, image: jpegPath }, tok); t('existing product can switch to an uploaded picture', r.s === 200 && r.b.image === jpegPath)
r = await J('PUT', '/api/admin/products/grade-1', { ...ok, name: 'Grade 1 Pishori Rice', price: 180, image: '/images/grade1.svg' }, tok); t('and back to a built-in picture', r.s === 200 && r.b.image === '/images/grade1.svg')
for (const [label, image] of [['short hash', '/api/images/abc'], ['upper-case hash', '/api/images/' + 'A'.repeat(64)], ['path after hash', jpegPath + '/x'], ['other api path', '/api/admin/catalog']]) {
  r = await J('POST', '/api/admin/products', { ...ok, image }, tok); t(`product with ${label} as picture -> 400`, r.s === 400, JSON.stringify(r))
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
