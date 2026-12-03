// In-memory stand-in for PostgreSQL, used only by the tests. It is deliberately strict:
// it rejects non-JSON values for JSONB columns and returns NUMERIC columns as strings, like Postgres.
const SEED_PRODUCTS = [
  ['grade-1', 'Grade 1 Pishori Rice', 'Premium long-grain aromatic rice, carefully cleaned and polished.', 180, '/images/grade1.svg', 'Premium'],
  ['grade-2', 'Grade 2 Pishori Rice', 'Excellent quality Pishori rice with natural aroma and great taste.', 150, '/images/grade2.svg', 'Popular'],
  ['grade-3', 'Grade 3 Pishori Rice', 'Affordable everyday rice, wholesome and ideal for family meals.', 120, '/images/grade3.svg', 'Value'],
  ['dog-rice', 'Dog Rice', 'Nutritious rice for animal feeding at a budget-friendly price.', 130, '/images/dog-rice.svg', 'Economy'],
].map(([id, name, description, price, image, badge], i) => ({ id, name, description, price: price.toFixed(2), image, badge, stock_kg: '1000.00', active: true, sort_order: i + 1 }))

const jb = (v) => {
  if (typeof v !== 'string') throw Object.assign(new Error('invalid input syntax for type json'), { code: '22P02' })
  try { return JSON.parse(v) } catch { throw Object.assign(new Error('invalid input syntax for type json'), { code: '22P02' }) }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const copy = (r) => ({ ...r })

export function installFakeDb(pool) {
  const db = {
    orders: new Map(),
    payments: [],
    products: SEED_PRODUCTS.map(copy),
    settings: new Map([['delivery_fees', { mwea: 150, nearby: 300, county: 500 }]]),
    images: new Map(),
    holds: new Map(), // order id -> { active }
  }
  let paymentSeq = 0

  // `undo(fn)` records how to reverse a change, so ROLLBACK on a connection really undoes it (like Postgres).
  async function run(sql, p = [], undo = () => {}) {
    sql = sql.replace(/\s+/g, ' ').trim()
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rows: [] }
    if (sql === 'SELECT 1') return { rows: [{}] }
    if (sql.includes('CREATE TABLE IF NOT EXISTS products')) return { rows: [] } // startup migration
    if (sql.includes('CREATE TABLE IF NOT EXISTS product_images')) return { rows: [] } // startup migration
    if (sql.includes('CREATE TABLE IF NOT EXISTS stock_holds')) return { rows: [] } // startup migration

    // ---- catalog
    if (sql.startsWith('SELECT id, name, description, price, image, badge, stock_kg, active, sort_order FROM products')) {
      let rows = db.products.map(copy)
      if (sql.includes('WHERE active = true')) rows = rows.filter((r) => r.active)
      rows.sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name))
      return { rows }
    }
    if (sql.startsWith('INSERT INTO products')) {
      const [id, name, description, price, image, badge, stock_kg, active] = p
      if (db.products.some((r) => r.id === id)) throw Object.assign(new Error('duplicate'), { code: '23505' })
      if (!(Number(price) > 0) || !(Number(stock_kg) >= 0)) throw Object.assign(new Error('check violation'), { code: '23514' })
      const row = { id, name, description, price: Number(price).toFixed(2), image, badge, stock_kg: Number(stock_kg).toFixed(2), active, sort_order: Math.max(0, ...db.products.map((r) => r.sort_order)) + 1 }
      db.products.push(row); return { rows: [copy(row)] }
    }
    if (sql.startsWith('UPDATE products SET stock_kg = stock_kg - $2')) { // take stock: one atomic check-and-subtract
      const [id, kg] = p
      // The real query must check and subtract in ONE statement; this stand-in refuses a query that does not.
      if (!sql.includes('stock_kg >= $2') || !sql.includes('active = true')) throw new Error('fakeDb: take-stock UPDATE must check stock and visibility in the same statement')
      const row = db.products.find((r) => r.id === id)
      if (!row || !row.active || !(Number(row.stock_kg) >= Number(kg))) return { rows: [] }
      row.stock_kg = (Number(row.stock_kg) - Number(kg)).toFixed(2)
      undo(() => { row.stock_kg = (Number(row.stock_kg) + Number(kg)).toFixed(2) })
      return { rows: [{ stock_kg: row.stock_kg }] }
    }
    if (sql.startsWith('UPDATE products SET stock_kg = stock_kg + $2')) { // give stock back
      const [id, kg] = p
      const row = db.products.find((r) => r.id === id)
      if (row) { row.stock_kg = (Number(row.stock_kg) + Number(kg)).toFixed(2); undo(() => { row.stock_kg = (Number(row.stock_kg) - Number(kg)).toFixed(2) }) }
      return { rows: [] }
    }
    if (sql.startsWith('SELECT name, stock_kg, active FROM products WHERE id')) {
      const r = db.products.find((x) => x.id === p[0]); return { rows: r ? [{ name: r.name, stock_kg: r.stock_kg, active: r.active }] : [] }
    }
    if (sql.startsWith('UPDATE products SET name')) {
      const [id, name, description, price, image, badge, stock_kg, active] = p
      const row = db.products.find((r) => r.id === id)
      if (!row) return { rows: [] }
      if (!(Number(price) > 0)) throw Object.assign(new Error('check violation'), { code: '23514' })
      if (stock_kg !== null && !(Number(stock_kg) >= 0)) throw Object.assign(new Error('check violation'), { code: '23514' })
      Object.assign(row, { name, description, price: Number(price).toFixed(2), image, badge, active })
      if (stock_kg !== null) row.stock_kg = Number(stock_kg).toFixed(2) // COALESCE($7, stock_kg): null keeps the current count
      return { rows: [copy(row)] }
    }
    if (sql.startsWith('INSERT INTO stock_holds')) {
      if (db.holds.has(p[0])) throw Object.assign(new Error('duplicate'), { code: '23505' })
      db.holds.set(p[0], { active: true }); undo(() => db.holds.delete(p[0])); return { rows: [] }
    }
    if (sql.startsWith('UPDATE stock_holds SET active = false')) {
      const h = db.holds.get(p[0]); if (!h || !h.active) return { rows: [] }
      h.active = false; undo(() => { h.active = true }); return { rows: [{ order_id: p[0] }] }
    }
    if (sql.startsWith('UPDATE stock_holds SET active = true')) {
      const h = db.holds.get(p[0]); if (!h || h.active) return { rows: [] }
      h.active = true; undo(() => { h.active = false }); return { rows: [{ order_id: p[0] }] }
    }
    if (sql.startsWith('DELETE FROM products WHERE id')) {
      const before = db.products.length
      db.products = db.products.filter((r) => r.id !== p[0])
      return { rows: [], rowCount: before - db.products.length }
    }
    if (sql.startsWith("SELECT value FROM site_settings WHERE key = 'delivery_fees'")) {
      const v = db.settings.get('delivery_fees'); return { rows: v ? [{ value: v }] : [] }
    }
    if (sql.startsWith("INSERT INTO site_settings (key, value, updated_at) VALUES ('delivery_fees'")) {
      const v = jb(p[0]); db.settings.set('delivery_fees', v); return { rows: [{ value: v }] }
    }

    // ---- uploaded product pictures
    if (sql.startsWith('INSERT INTO product_images')) {
      const [id, content_type, data] = p
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(content_type)) throw Object.assign(new Error('check violation'), { code: '23514' })
      if (!Buffer.isBuffer(data)) throw Object.assign(new Error('bytea expected'), { code: '22P02' })
      if (!db.images.has(id)) db.images.set(id, { id, content_type, data })
      return { rows: [] }
    }
    if (sql.startsWith('SELECT content_type, data FROM product_images WHERE id')) {
      const r = db.images.get(p[0]); return { rows: r ? [{ content_type: r.content_type, data: r.data }] : [] }
    }

    // ---- orders
    if (sql.startsWith('INSERT INTO orders')) {
      const [id, c, i, sub, fee, tot, ps, os, at] = p
      if (db.orders.has(id)) return { rows: [] }
      const row = { id, customer: jb(c), items: jb(i), subtotal: String(sub), delivery_fee: String(fee), total: String(tot), payment_status: ps, order_status: os, created_at: new Date(at) }
      db.orders.set(id, row); undo(() => db.orders.delete(id)); return { rows: [copy(row)] }
    }
    if (sql.includes('WHERE id = $1 AND customer')) {
      const r = db.orders.get(p[0])
      const ok = r && same(r.customer, jb(p[1])) && same(r.items, jb(p[2])) && Number(r.subtotal) === Number(p[3]) && Number(r.delivery_fee) === Number(p[4]) && Number(r.total) === Number(p[5])
      return { rows: ok ? [copy(r)] : [] }
    }
    if (sql.startsWith('SELECT * FROM orders ORDER BY')) return { rows: [...db.orders.values()].reverse().map(copy) }
    if (sql.startsWith('SELECT * FROM orders WHERE id')) { const r = db.orders.get(p[0]); return { rows: r ? [copy(r)] : [] } }
    if (sql.startsWith('SELECT id, payment_status, total FROM orders')) { const r = db.orders.get(p[0]); return { rows: r ? [copy(r)] : [] } }
    if (sql.startsWith('SELECT id, payment_status FROM orders')) { const r = db.orders.get(p[0]); return { rows: r ? [{ id: r.id, payment_status: r.payment_status }] : [] } }
    if (sql.startsWith('UPDATE orders SET order_status')) { const r = db.orders.get(p[1]); if (r) { const before = r.order_status; r.order_status = p[0]; undo(() => { r.order_status = before }) } return { rows: r ? [copy(r)] : [] } }
    if (sql.startsWith("UPDATE orders SET payment_status = 'paid'")) { const r = db.orders.get(p[0]); if (r && r.payment_status !== 'paid') r.payment_status = 'paid'; return { rows: [] } }
    if (sql.startsWith("UPDATE orders SET payment_status = 'failed'")) { const r = db.orders.get(p[0]); if (r && r.payment_status === 'pending') r.payment_status = 'failed'; return { rows: [] } }
    if (sql.startsWith("UPDATE orders SET payment_status = 'reversed'")) { const r = db.orders.get(p[0]); if (r && r.payment_status === 'paid') r.payment_status = 'reversed'; return { rows: [] } }

    // ---- payments
    if (sql.startsWith('INSERT INTO payments')) {
      const [order_id, merchant_reference, amount, currency] = p
      if (db.payments.some((x) => x.merchant_reference === merchant_reference)) throw Object.assign(new Error('dup'), { code: '23505' })
      const row = { id: ++paymentSeq, order_id, merchant_reference, tracking_id: null, amount: String(amount), currency, status: 'pending', payment_method: null, confirmation_code: null, paid_at: null }
      db.payments.push(row); return { rows: [{ id: row.id }] }
    }
    if (sql.startsWith('SELECT * FROM payments WHERE tracking_id')) return { rows: db.payments.filter((x) => x.tracking_id === p[0]).map(copy) }
    if (sql.startsWith('SELECT * FROM payments WHERE id = $1 FOR UPDATE')) return { rows: db.payments.filter((x) => x.id === p[0]).map(copy) }
    if (sql.startsWith('SELECT 1 FROM payments WHERE order_id')) return { rows: db.payments.filter((x) => x.order_id === p[0] && x.status === 'paid' && x.id !== p[1]).map(() => ({})) }
    if (sql.startsWith('UPDATE payments SET tracking_id')) { const r = db.payments.find((x) => x.id === p[2]); r.tracking_id = p[0]; return { rows: [] } }
    if (sql.startsWith("UPDATE payments SET status = 'failed'")) { const r = db.payments.find((x) => x.id === p[1]); r.status = 'failed'; return { rows: [] } }
    if (sql.startsWith('UPDATE payments SET status = $1')) {
      const [status, method, code, paidAt, , id] = p
      const r = db.payments.find((x) => x.id === id); r.status = status; r.payment_method = method; r.confirmation_code = code; r.paid_at = r.paid_at || paidAt; return { rows: [] }
    }
    throw new Error('fakeDb: unhandled SQL ' + sql)
  }

  pool.query = (sql, p) => run(sql, p)
  pool.connect = async () => {
    let log = null // changes made since BEGIN on this connection
    return {
      async query(sql, p) {
        const text = sql.replace(/\s+/g, ' ').trim()
        if (text === 'BEGIN') { log = []; return { rows: [] } }
        if (text === 'COMMIT') { log = null; return { rows: [] } }
        if (text === 'ROLLBACK') { const undo = log || []; log = null; for (const f of undo.reverse()) f(); return { rows: [] } }
        return run(sql, p, log ? (f) => log.push(f) : () => {})
      },
      release() {},
    }
  }
  pool.end = async () => {}
  return db
}
