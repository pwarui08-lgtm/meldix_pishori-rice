import { useEffect, useRef, useState } from 'react'
import PictureField from './components/PictureField.jsx'
import './App.css'

const whatsappGroup = 'https://chat.whatsapp.com/ENi8qQ8mA8c7O9Zji9ybbL?mode=wwt'
const phone = '0723080065'
const imageOptions = [
  ['/images/grade1.svg', 'Grade 1 picture'],
  ['/images/grade2.svg', 'Grade 2 picture'],
  ['/images/grade3.svg', 'Grade 3 picture'],
  ['/images/dog-rice.svg', 'Dog rice picture'],
]
const deliveryLabels = [['mwea', 'Local — Mwea'], ['nearby', 'Nearby towns'], ['county', 'Other counties']]
const emptyProduct = { name: '', description: '', price: '', image: '/images/grade1.svg', badge: '', stockKg: '', active: true }
const priceText = /^\d+(\.\d{1,2})?$/
const kgText = /^\d+(\.\d{1,2})?$/

// A quantity in kg: at least 1, at most 5000 and never more than the kilograms in stock.
const clampKg = (value, available = 5000) => {
  const quantity = Number.isFinite(value) ? Math.round(value * 100) / 100 : 1
  return Math.max(1, Math.min(5000, available, quantity))
}

// Pesapal sends the customer back to /payment/status?OrderTrackingId=...; we verify the payment with our server.
const paymentReturnParams = typeof window !== 'undefined' && window.location.pathname === '/payment/status'
  ? new URLSearchParams(window.location.search)
  : null

// crypto.randomUUID only exists on https or localhost. This also works on plain http (for example when
// testing from a phone on your home network), and still makes a valid version-4 id the server accepts.
function newUuid() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

const format = (amount) => `KSh ${Number(amount).toLocaleString('en-KE')}`
const currentYear = new Date().getFullYear()

async function readApiResponse(response) {
  let data
  try {
    data = await response.json()
  } catch {
    throw new Error('The server returned an invalid response.')
  }
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`)
  return data
}

function App() {
  const [products, setProducts] = useState(null) // null until the shop catalog has loaded
  const [catalogError, setCatalogError] = useState('')
  const [deliveryFees, setDeliveryFees] = useState(null)
  const [paymentsEnabled, setPaymentsEnabled] = useState(false)
  const [adminProducts, setAdminProducts] = useState(null)
  const [adminFees, setAdminFees] = useState(null)
  const [productNotices, setProductNotices] = useState({})
  const [savingId, setSavingId] = useState('')
  const [newProduct, setNewProduct] = useState(emptyProduct)
  const [newProductMessage, setNewProductMessage] = useState(null)
  const [feesMessage, setFeesMessage] = useState(null)
  const [cart, setCart] = useState([])
  const [selected, setSelected] = useState(null)
  const [kg, setKg] = useState(5)
  const [view, setView] = useState(paymentReturnParams ? 'payment' : 'shop')
  const [paying, setPaying] = useState(false)
  const [payMessage, setPayMessage] = useState('')
  const [paymentResult, setPaymentResult] = useState(paymentReturnParams ? { state: 'checking' } : null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [adminToken, setAdminToken] = useState(() => sessionStorage.getItem('meldix-admin-token') || '')
  const [adminPassword, setAdminPassword] = useState('')
  const [adminMessage, setAdminMessage] = useState('')
  const [adminLoading, setAdminLoading] = useState(false)
  const [orders, setOrders] = useState([])
  const [submitting, setSubmitting] = useState(false)
  const submissionInProgress = useRef(false)
  const submissionKey = useRef(null)
  const [checkout, setCheckout] = useState({
    name: '', phone: '', email: '', county: '', town: '', area: '', location: '', instructions: ''
  })
  const [deliveryType, setDeliveryType] = useState('mwea')
  const [paymentMessage, setPaymentMessage] = useState('')
  const [lastOrder, setLastOrder] = useState(null)

  const cartSubtotal = Math.round(cart.reduce((sum, item) => sum + item.price * item.kg, 0) * 100) / 100
  const deliveryFee = deliveryFees?.[deliveryType] ?? 0
  const availabilityNote = (item) => {
    if (!products) return ''
    const fresh = products.find((product) => product.id === item.id)
    if (!fresh || !fresh.inStock) return 'Currently unavailable. Please remove it to continue.'
    if (item.kg > fresh.stockKg) return `Only ${fresh.stockKg} kg available. Please lower the quantity.`
    return ''
  }
  const isUnavailable = (item) => availabilityNote(item) !== ''
  const unavailableItems = cart.filter(isUnavailable)
  const cartTotal = cartSubtotal + deliveryFee

  // Stock for the product being viewed comes from the freshest catalog; the quantity can never exceed it.
  const selectedStock = selected ? (products?.find((product) => product.id === selected.id)?.stockKg ?? selected.stockKg) : 0
  const selectedInStock = selectedStock >= 1
  const selectedKg = clampKg(kg, selectedStock)
  const selectedTotal = selected ? selected.price * selectedKg : 0

  useEffect(() => {
    if (!adminToken) return
    let active = true
    fetch('/api/orders', {
      headers: { Authorization: `Bearer ${adminToken}` },
    })
      .then(readApiResponse)
      .then((savedOrders) => {
        if (active) setOrders(savedOrders)
      })
      .catch((error) => {
        if (active) setAdminMessage(error.message)
      })
    return () => { active = false }
  }, [adminToken])

  useEffect(() => {
    if (!paymentReturnParams) return
    const trackingId = paymentReturnParams.get('OrderTrackingId')
    const cancelled = Boolean(paymentReturnParams.get('cancelled'))
    if (!trackingId) {
      setPaymentResult(cancelled ? { state: 'cancelled' } : { state: 'error', message: 'This payment link is missing its reference.' })
      return
    }
    let active = true
    fetch('/api/payments/pesapal/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderTrackingId: trackingId }),
    })
      .then(readApiResponse)
      .then((data) => {
        if (!active) return
        let state = 'pending'
        if (data.paymentStatus === 'paid') state = 'paid'
        else if (cancelled) state = 'cancelled'
        else if (data.paymentStatus === 'failed' || data.paymentStatus === 'reversed') state = 'failed'
        else if (data.paymentStatus === 'amount_mismatch') state = 'review'
        setPaymentResult({ state, orderId: data.orderId, amount: data.amount })
      })
      .catch((error) => {
        if (active) setPaymentResult({ state: 'error', message: error.message })
      })
    return () => { active = false }
  }, [])

  async function startPayment(orderId) {
    if (paying) return
    setPaying(true)
    setPayMessage('')
    try {
      const response = await fetch('/api/payments/pesapal/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId }),
      })
      const data = await readApiResponse(response)
      if (typeof data.redirectUrl !== 'string' || !data.redirectUrl.startsWith('https://')) {
        throw new Error('Could not open the payment page. Please try again.')
      }
      window.location.assign(data.redirectUrl)
    } catch (error) {
      setPayMessage(error.message || 'Could not start online payment.')
      setPaying(false)
    }
  }

  function leavePaymentPage() {
    window.history.replaceState(null, '', '/')
    setPaymentResult(null)
    setView('shop')
  }

  async function loadCatalog() {
    try {
      const data = await readApiResponse(await fetch('/api/catalog'))
      setProducts(data.products)
      setDeliveryFees(data.deliveryFees)
      setPaymentsEnabled(Boolean(data.paymentsEnabled))
      setCatalogError('')
      // Keep prices in the cart in step with the shop. The server always charges its own current price.
      setCart((items) => items.map((item) => {
        const fresh = data.products.find((product) => product.id === item.id)
        return fresh ? { ...item, name: fresh.name, price: fresh.price, image: fresh.image } : item
      }))
      return data
    } catch (error) {
      setCatalogError(error.message || 'Could not load products.')
      return null
    }
  }

  async function proceedToCheckout() {
    // Re-check prices and stock first; if something sold out, stay on the cart where it is flagged.
    const data = await loadCatalog()
    const blocked = data && cart.some((item) => {
      const fresh = data.products.find((product) => product.id === item.id)
      return !fresh || !fresh.inStock || item.kg > fresh.stockKg
    })
    if (!blocked) setView('checkout')
  }

  useEffect(() => { loadCatalog() }, [])
  useEffect(() => { if (view === 'product' || view === 'cart' || view === 'checkout') loadCatalog() }, [view])

  function adminSignOut(message = '') {
    sessionStorage.removeItem('meldix-admin-token')
    setAdminToken('')
    setOrders([])
    setAdminProducts(null)
    setAdminFees(null)
    setAdminMessage(message)
  }

  async function adminRequest(path, method = 'GET', body) {
    const response = await fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (response.status === 401) {
      adminSignOut('Your admin session has expired. Please sign in again.')
      throw new Error('Your admin session has expired. Please sign in again.')
    }
    return readApiResponse(response)
  }

  async function adminUploadImage(blob) {
    const response = await fetch('/api/admin/images', {
      method: 'POST',
      headers: { 'Content-Type': blob.type, Authorization: `Bearer ${adminToken}` },
      body: blob,
    })
    if (response.status === 401) {
      adminSignOut('Your admin session has expired. Please sign in again.')
      throw new Error('Your admin session has expired. Please sign in again.')
    }
    return (await readApiResponse(response)).image
  }

  // loadedStockKg remembers the count the server last gave us, so we can tell whether you typed a new one.
  const toDraft = (product) => ({ ...product, price: String(product.price), stockKg: String(product.stockKg), loadedStockKg: String(product.stockKg) })
  const feeDrafts = (fees) => Object.fromEntries(Object.entries(fees).map(([key, value]) => [key, String(value)]))

  async function loadAdminCatalog() {
    try {
      const data = await adminRequest('/api/admin/catalog')
      setAdminProducts(data.products.map(toDraft))
      setAdminFees(feeDrafts(data.deliveryFees))
    } catch (error) {
      setAdminMessage(error.message)
    }
  }

  useEffect(() => { if (adminToken) loadAdminCatalog() }, [adminToken])

  function setNotice(id, type, text) {
    setProductNotices((notices) => ({ ...notices, [id]: text ? { type, text } : undefined }))
  }

  function editAdminProduct(id, field, value) {
    setAdminProducts((items) => items.map((item) => item.id === id ? { ...item, [field]: value } : item))
    setNotice(id, '', '')
  }

  function productPayload(draft, { isNew = false } = {}) {
    const price = String(draft.price).trim()
    if (!priceText.test(price) || Number(price) <= 0) return { error: 'Enter a price above 0 with at most 2 decimals.' }
    const payload = {
      name: draft.name,
      description: draft.description,
      price: Number(price),
      image: draft.image,
      badge: draft.badge,
      active: draft.active,
    }
    // Stock is only sent when you typed a new count. Customer orders lower it behind the scenes, so saving
    // a price or a picture must never put back kilograms that have already been sold.
    const stock = String(draft.stockKg).trim()
    if (isNew || stock !== draft.loadedStockKg) {
      if (!kgText.test(stock)) return { error: 'Enter the stock in kg (0 or more, up to 2 decimals).' }
      payload.stockKg = Number(stock)
    }
    return { payload }
  }

  async function saveAdminProduct(id) {
    const { payload, error } = productPayload(adminProducts.find((item) => item.id === id))
    if (error) {
      setNotice(id, 'error', error)
      return
    }
    setSavingId(id)
    try {
      const saved = await adminRequest(`/api/admin/products/${encodeURIComponent(id)}`, 'PUT', payload)
      setAdminProducts((items) => items.map((item) => item.id === id ? toDraft(saved) : item))
      setNotice(id, 'ok', 'Saved. The website now shows these details.')
      loadCatalog()
    } catch (error) {
      setNotice(id, 'error', error.message || 'Could not save this product.')
    } finally {
      setSavingId('')
    }
  }

  async function deleteAdminProduct(id) {
    const product = adminProducts.find((item) => item.id === id)
    if (!window.confirm(`Delete "${product.name}"? Customers will no longer see it. Past orders are not affected.`)) return
    setSavingId(id)
    try {
      await adminRequest(`/api/admin/products/${encodeURIComponent(id)}`, 'DELETE')
      setAdminProducts((items) => items.filter((item) => item.id !== id))
      loadCatalog()
    } catch (error) {
      setNotice(id, 'error', error.message || 'Could not delete this product.')
    } finally {
      setSavingId('')
    }
  }

  async function addAdminProduct(event) {
    event.preventDefault()
    const { payload, error } = productPayload(newProduct, { isNew: true })
    if (error) {
      setNewProductMessage({ type: 'error', text: error })
      return
    }
    setSavingId('new')
    setNewProductMessage(null)
    try {
      const created = await adminRequest('/api/admin/products', 'POST', payload)
      setAdminProducts((items) => [...items, toDraft(created)])
      setNewProduct(emptyProduct)
      setNewProductMessage({ type: 'ok', text: `Added "${created.name}". It is now on the website.` })
      loadCatalog()
    } catch (error) {
      setNewProductMessage({ type: 'error', text: error.message || 'Could not add this product.' })
    } finally {
      setSavingId('')
    }
  }

  async function saveDeliveryFees(event) {
    event.preventDefault()
    const fees = {}
    for (const [key] of deliveryLabels) {
      const text = String(adminFees[key]).trim()
      if (!priceText.test(text)) {
        setFeesMessage({ type: 'error', text: 'Each fee must be a number (0 or more) with at most 2 decimals.' })
        return
      }
      fees[key] = Number(text)
    }
    setSavingId('fees')
    setFeesMessage(null)
    try {
      const saved = await adminRequest('/api/admin/delivery-fees', 'PUT', fees)
      setAdminFees(feeDrafts(saved))
      setFeesMessage({ type: 'ok', text: 'Saved. Customers now see these delivery fees.' })
      loadCatalog()
    } catch (error) {
      setFeesMessage({ type: 'error', text: error.message || 'Could not save delivery fees.' })
    } finally {
      setSavingId('')
    }
  }

  function openProduct(product) {
    setSelected(product)
    setKg(5)
  }

  function addToCart(product, quantity = kg) {
    const available = products?.find((item) => item.id === product.id)?.stockKg ?? product.stockKg ?? 5000
    const safeQuantity = clampKg(Number(quantity), available)
    setCart((items) => {
      const existing = items.find((item) => item.id === product.id)
      if (existing) {
        return items.map((item) => item.id === product.id ? { ...item, kg: clampKg(item.kg + safeQuantity, available) } : item)
      }
      return [...items, { ...product, kg: safeQuantity }]
    })
  }

  function changeCartKg(id, nextKg) {
    const available = products?.find((item) => item.id === id)?.stockKg ?? 5000
    setCart((items) => items.map((item) => item.id === id ? { ...item, kg: clampKg(Number(nextKg), available) } : item))
  }

  function scrollTo(id) {
    setMenuOpen(false)
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' })
  }

  async function submitOrder(event) {
    event.preventDefault()
    if (submissionInProgress.current) return
    if (!checkout.name || !checkout.phone || !checkout.county || !checkout.town || !checkout.area) {
      setPaymentMessage('Please complete all required customer and delivery fields.')
      return
    }
    if (!cart.length) {
      setPaymentMessage('Your cart is empty.')
      return
    }
    if (unavailableItems.length) {
      setPaymentMessage('Some items in your cart are no longer available in the quantity you chose. Please go back to the cart and check them.')
      return
    }

    submissionInProgress.current = true
    setSubmitting(true)
    setPaymentMessage('')
    const orderPayload = {
      customer: checkout,
      items: cart.map(({ id, kg }) => ({ id, kg })),
      deliveryType,
    }
    const fingerprint = JSON.stringify(orderPayload)
    if (!submissionKey.current || submissionKey.current.fingerprint !== fingerprint) {
      submissionKey.current = { fingerprint, key: newUuid() }
    }
    try {
      const response = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...orderPayload, idempotencyKey: submissionKey.current.key }),
      })
      const saved = await readApiResponse(response)
      submissionKey.current = null
      setOrders((items) => [saved, ...items])
      setLastOrder(saved)
      setCart([])
      setPaymentMessage('')
      setView('confirmation')
    } catch (error) {
      setPaymentMessage(error.message || 'We could not save your order. Please try again.')
      loadCatalog() // prices or stock may have changed
    } finally {
      submissionInProgress.current = false
      setSubmitting(false)
    }
  }

  async function adminLogin(event) {
    event.preventDefault()
    setAdminLoading(true)
    setAdminMessage('')
    try {
      const response = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: adminPassword }),
      })
      const data = await readApiResponse(response)
      sessionStorage.setItem('meldix-admin-token', data.token)
      setAdminToken(data.token)
      setAdminPassword('')
    } catch (error) {
      setAdminMessage(error.message || 'Admin sign-in failed.')
    } finally {
      setAdminLoading(false)
    }
  }

  async function updateOrderStatus(orderId, orderStatus) {
    setAdminMessage('')
    try {
      const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ orderStatus }),
      })
      const savedOrder = await readApiResponse(response)
      setOrders((items) => items.map((item) => item.id === savedOrder.id ? savedOrder : item))
    } catch (error) {
      setAdminMessage(error.message || 'Could not update order status.')
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href="#" onClick={(event) => { event.preventDefault(); setView('shop') }}>
          <div className="brand-mark"><span>MP</span></div>
          <div><strong>MELDIX PISHORI</strong><small>YOUR FAVOURITE PISHORI SUPPLIER</small></div>
        </a>
        <button className="menu-button" onClick={() => setMenuOpen(!menuOpen)} aria-label="Toggle navigation">☰</button>
        <nav className={menuOpen ? 'nav open' : 'nav'}>
          <button onClick={() => { setView('shop'); scrollTo('home') }}>Home</button>
          <button onClick={() => { setView('shop'); scrollTo('products') }}>Products</button>
          <button onClick={() => { setView('shop'); scrollTo('delivery') }}>Delivery</button>
          <button onClick={() => { setView('shop'); scrollTo('contact') }}>Contact</button>
          <button onClick={() => setView('admin')}>Admin</button>
        </nav>
        <button className="cart-button" onClick={() => setView('cart')}><span>🛒</span> Cart <b>{cart.reduce((sum, item) => sum + item.kg, 0)}</b></button>
      </header>

      {view === 'shop' && (
        <main>
          <section className="hero" id="home">
            <div className="hero-content">
              <span className="eyebrow">FRESH FROM MWEA</span>
              <h1>Pure Pishori.<br /><em>Perfect for every table.</em></h1>
              <p>Premium quality rice sourced and packed with care. Get fresh Pishori delivered across Kenya.</p>
              <div className="hero-actions">
                <button className="primary" onClick={() => scrollTo('products')}>SHOP RICE</button>
                <a className="whatsapp" href={whatsappGroup} target="_blank" rel="noreferrer">JOIN OUR WHATSAPP GROUP</a>
              </div>
              <div className="delivery-ribbon">🇰🇪 COUNTRYWIDE DELIVERY AVAILABLE!</div>
            </div>
            <div className="hero-art">
              <div className="rice-bowl">
                <div className="bowl"><span /></div>
                <div className="grain grain-a">●</div><div className="grain grain-b">●</div><div className="grain grain-c">●</div>
              </div>
              <div className="quality-seal"><strong>100%</strong><span>PURE<br />PISHORI</span></div>
            </div>
          </section>

          <section className="trust-strip">
            <div><b>✓</b><span><strong>Premium Quality</strong><small>Clean & aromatic</small></span></div>
            <div><b>🚚</b><span><strong>Countrywide Delivery</strong><small>At an affordable fee</small></span></div>
            <div><b>💳</b><span><strong>Payment support</strong><small>{paymentsEnabled ? 'M-Pesa and cards via Pesapal' : 'Online payment coming soon'}</small></span></div>
          </section>

          <section className="products-section" id="products">
            <div className="section-heading">
              <div><span>OUR COLLECTION</span><h2>Choose your rice</h2></div>
              <p>Hand-selected Pishori varieties for every occasion and budget.</p>
            </div>
            {products === null ? (
              <p className="muted">
                {catalogError || 'Loading products…'}
                {catalogError && <> <button className="details" type="button" onClick={loadCatalog}>TRY AGAIN</button></>}
              </p>
            ) : products.length === 0 ? (
              <p className="muted">No products are available right now. Please call us on {phone}.</p>
            ) : (
              <div className="product-grid">
                {products.map((product) => (
                  <article className={`product-card${product.inStock ? '' : ' out-of-stock'}`} key={product.id}>
                    <div className="product-image">
                      {(product.inStock ? product.badge : 'Out of stock') && <span className="badge">{product.inStock ? product.badge : 'Out of stock'}</span>}
                      <img src={product.image} alt={product.name} />
                    </div>
                    <div className="product-info">
                      <h3>{product.name}</h3>
                      <p>{product.description}</p>
                      <div className="price"><strong>{format(product.price)}</strong><span>/ kg</span></div>
                      <div className="card-actions">
                        <button className="details" onClick={() => { openProduct(product); setView('product') }}>VIEW DETAILS</button>
                        <button className="buy" disabled={!product.inStock} onClick={() => { openProduct(product); setView('product') }}>{product.inStock ? 'BUY NOW' : 'OUT OF STOCK'}</button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className="delivery-section" id="delivery">
            <div>
              <span>WE DELIVER EVERYWHERE</span>
              <h2>From Mwea to every corner of Kenya</h2>
              <p>We arrange reliable delivery to your town or estate. Choose your destination at checkout and see the delivery fee clearly.</p>
            </div>
            <a className="call-link" href={`tel:${phone}`}>📞 Call {phone}</a>
          </section>
        </main>
      )}

      {(view === 'product' && selected) && (
        <main className="page-shell">
          <button className="back" onClick={() => setView('shop')}>← Back to products</button>
          <div className="product-detail">
            <div className="detail-image"><img src={selected.image} alt={selected.name} /></div>
            <div className="detail-copy">
              <span className="eyebrow">MWEA PISHORI</span>
              <h1>{selected.name}</h1>
              <p>{selected.description}</p>
              <div className="detail-price">{format(selected.price)} <small>per kg</small></div>
              <p className="stock-note">{selectedInStock ? `${selectedStock.toLocaleString('en-KE')} kg available` : 'Out of stock'}</p>
              <label>Choose quantity (kg)</label>
              <div className="kg-options">
                {[1, 2, 5, 10, 20, 25, 50].map((value) => (
                  <button key={value} className={selectedKg === value ? 'active' : ''} disabled={value > selectedStock} onClick={() => setKg(value)}>{value} kg</button>
                ))}
              </div>
              <label htmlFor="custom-kg">Custom quantity</label>
              <input id="custom-kg" type="number" min="1" max={Math.max(1, Math.min(5000, selectedStock))} step="0.01" value={selectedKg} onChange={(event) => setKg(clampKg(Number(event.target.value), selectedStock))} />
              <div className="detail-total"><span>Order total</span><strong>{format(selectedTotal)}</strong></div>
              <div className="detail-actions">
                <button className="details" disabled={!selectedInStock} onClick={() => { addToCart(selected, selectedKg); setView('cart') }}>{selectedInStock ? 'ADD TO CART' : 'OUT OF STOCK'}</button>
                <button className="buy" disabled={!selectedInStock} onClick={() => { addToCart(selected, selectedKg); setView('cart') }}>BUY NOW</button>
              </div>
            </div>
          </div>
        </main>
      )}

      {view === 'cart' && (
        <main className="page-shell">
          <div className="page-heading"><div><span>YOUR ORDER</span><h1>Shopping cart</h1></div></div>
          {cart.length ? (
            <div className="cart-layout">
              <div className="cart-items">
                {cart.map((item) => (
                  <div className="cart-item" key={item.id}>
                    <img src={item.image} alt={item.name} />
                    <div className="cart-item-name"><h3>{item.name}</h3><span>{format(item.price)} / kg</span>{isUnavailable(item) && <small className="unavailable-note">{availabilityNote(item)}</small>}</div>
                    <div className="qty">
                      <button onClick={() => changeCartKg(item.id, item.kg - 1)}>−</button>
                      <input type="number" min="1" value={item.kg} onChange={(event) => changeCartKg(item.id, Number(event.target.value))} />
                      <button onClick={() => changeCartKg(item.id, item.kg + 1)}>+</button>
                    </div>
                    <strong>{format(item.price * item.kg)}</strong>
                    <button className="remove" onClick={() => setCart((items) => items.filter((i) => i.id !== item.id))}>×</button>
                  </div>
                ))}
              </div>
              <aside className="summary">
                <h3>Order summary</h3>
                <div className="summary-row"><span>Subtotal</span><strong>{format(cartSubtotal)}</strong></div>
                <label>Delivery destination</label>
                <select value={deliveryType} onChange={(event) => setDeliveryType(event.target.value)}>
                  <option value="mwea">Local — Mwea</option>
                  <option value="nearby">Nearby towns</option>
                  <option value="county">Other counties</option>
                </select>
                <div className="summary-row"><span>Delivery fee</span><strong>{format(deliveryFee)}</strong></div>
                <div className="summary-total"><span>Total payable</span><strong>{format(cartTotal)}</strong></div>
                <button className="checkout-button" disabled={unavailableItems.length > 0} onClick={proceedToCheckout}>PROCEED TO CHECKOUT</button>
              </aside>
            </div>
          ) : (
            <div className="empty"><span>🛒</span><h2>Your cart is empty</h2><p>Add rice to continue with your order.</p><button className="primary" onClick={() => setView('shop')}>BROWSE PRODUCTS</button></div>
          )}
        </main>
      )}

      {view === 'checkout' && (
        <main className="page-shell">
          <div className="page-heading"><div><span>FINAL STEP</span><h1>Checkout</h1></div></div>
          <form className="checkout-layout" onSubmit={submitOrder}>
            <div className="checkout-form">
              <h3>Customer information</h3>
              <div className="form-grid">
                <label>Full name *<input required value={checkout.name} onChange={(e) => setCheckout({ ...checkout, name: e.target.value })} /></label>
                <label>Phone number *<input required value={checkout.phone} onChange={(e) => setCheckout({ ...checkout, phone: e.target.value })} /></label>
                <label>Email address<input type="email" value={checkout.email} onChange={(e) => setCheckout({ ...checkout, email: e.target.value })} /></label>
              </div>
              <h3>Delivery information</h3>
              <div className="form-grid">
                <label>County *<input required value={checkout.county} onChange={(e) => setCheckout({ ...checkout, county: e.target.value })} /></label>
                <label>Town *<input required value={checkout.town} onChange={(e) => setCheckout({ ...checkout, town: e.target.value })} /></label>
                <label>Area or estate *<input required value={checkout.area} onChange={(e) => setCheckout({ ...checkout, area: e.target.value })} /></label>
                <label>Specific location<input value={checkout.location} onChange={(e) => setCheckout({ ...checkout, location: e.target.value })} /></label>
                <label className="full">Additional instructions<textarea value={checkout.instructions} onChange={(e) => setCheckout({ ...checkout, instructions: e.target.value })} /></label>
              </div>
            </div>
            <aside className="summary">
              <h3>Confirm order</h3>
              {cart.map((item) => <div className="confirm-item" key={item.id}><span>{item.name} × {item.kg} kg</span><strong>{format(item.price * item.kg)}</strong></div>)}
              <div className="summary-row"><span>Subtotal</span><strong>{format(cartSubtotal)}</strong></div>
              <div className="summary-row"><span>Delivery</span><strong>{format(deliveryFee)}</strong></div>
              <div className="summary-total"><span>Total payable</span><strong>{format(cartTotal)}</strong></div>
              {paymentMessage && <p className="form-message" role="alert">{paymentMessage}</p>}
              <button className="pesapal" type="submit" disabled={submitting}>{submitting ? 'SAVING ORDER…' : 'SUBMIT ORDER'}</button>
              <small className="secure">{paymentsEnabled ? 'After you submit, you can pay securely with M-Pesa or card through Pesapal.' : 'Online payment is not available yet. Our team will contact you about payment.'}</small>
            </aside>
          </form>
        </main>
      )}

      {view === 'confirmation' && lastOrder && (
        <main className="page-shell confirmation">
          <div className="success-icon">✓</div>
          <span className="eyebrow">ORDER RECEIVED</span>
          <h1>Thank you, {lastOrder.customer.name}!</h1>
          <p>{paymentsEnabled ? 'Your order has been saved. Complete your payment below to confirm it.' : 'Your order has been saved. Online payment is not available yet; our team will contact you shortly.'}</p>
          <div className="confirmation-card">
            <div><span>Order reference</span><strong>{lastOrder.id}</strong></div>
            <div><span>Payment status</span><strong className="pending">{paymentsEnabled ? 'Awaiting payment' : 'Pending verification'}</strong></div>
            <div><span>Delivery to</span><strong>{lastOrder.customer.area}, {lastOrder.customer.town}</strong></div>
            <div><span>Amount payable</span><strong>{format(lastOrder.total)}</strong></div>
          </div>
          {paymentsEnabled && (<>
            <button className="primary" type="button" onClick={() => startPayment(lastOrder.id)} disabled={paying}>{paying ? 'OPENING PAYMENT…' : `PAY ${format(lastOrder.total)} NOW`}</button>
            {payMessage && <p className="form-message" role="alert">{payMessage}</p>}
            <p className="muted">Pay securely with M-Pesa or card through Pesapal. You can also pay later; our team will follow up.</p>
          </>)}
          <a className="whatsapp confirmation-whatsapp" href={`https://wa.me/254723080065?text=${encodeURIComponent(`Hello Meldix Pishori, my order reference is ${lastOrder.id}`)}`} target="_blank" rel="noreferrer">CONTACT US ON WHATSAPP</a>
        </main>
      )}

      {view === 'payment' && paymentResult && (
        <main className="page-shell confirmation">
          {paymentResult.state === 'checking' && (<>
            <span className="eyebrow">PLEASE WAIT</span>
            <h1>Confirming your payment…</h1>
            <p>We are checking with Pesapal. Please do not close this page.</p>
          </>)}
          {paymentResult.state === 'paid' && (<>
            <div className="success-icon">✓</div>
            <span className="eyebrow">PAYMENT RECEIVED</span>
            <h1>Thank you!</h1>
            <p>Your payment was confirmed and your order is being prepared.</p>
            <div className="confirmation-card">
              <div><span>Order reference</span><strong>{paymentResult.orderId}</strong></div>
              <div><span>Amount paid</span><strong>{format(paymentResult.amount)}</strong></div>
            </div>
          </>)}
          {paymentResult.state === 'pending' && (<>
            <span className="eyebrow">STILL PROCESSING</span>
            <h1>Payment not confirmed yet</h1>
            <p>If you have paid, it can take a minute to confirm. Check again shortly, or contact us with your order reference.</p>
            {paymentResult.orderId && <div className="confirmation-card"><div><span>Order reference</span><strong>{paymentResult.orderId}</strong></div></div>}
            <button className="primary" type="button" onClick={() => window.location.reload()}>CHECK AGAIN</button>
          </>)}
          {(paymentResult.state === 'failed' || paymentResult.state === 'cancelled') && (<>
            <span className="eyebrow">{paymentResult.state === 'cancelled' ? 'PAYMENT CANCELLED' : 'PAYMENT FAILED'}</span>
            <h1>{paymentResult.state === 'cancelled' ? 'Payment was cancelled' : 'Payment did not go through'}</h1>
            <p>Your order is saved and you have not been charged for a failed payment. You can try again.</p>
            {paymentResult.orderId && <button className="primary" type="button" onClick={() => startPayment(paymentResult.orderId)} disabled={paying}>{paying ? 'OPENING PAYMENT…' : 'TRY PAYMENT AGAIN'}</button>}
            {payMessage && <p className="form-message" role="alert">{payMessage}</p>}
          </>)}
          {paymentResult.state === 'review' && (<>
            <span className="eyebrow">WE ARE CHECKING</span>
            <h1>We need to verify your payment</h1>
            <p>The amount we received did not match your order. Please contact us with your order reference and we will sort it out.</p>
            {paymentResult.orderId && <div className="confirmation-card"><div><span>Order reference</span><strong>{paymentResult.orderId}</strong></div></div>}
          </>)}
          {paymentResult.state === 'error' && (<>
            <span className="eyebrow">COULD NOT CONFIRM</span>
            <h1>We could not confirm your payment</h1>
            <p>{paymentResult.message}</p>
            <button className="primary" type="button" onClick={() => window.location.reload()}>CHECK AGAIN</button>
          </>)}
          {paymentResult.state !== 'checking' && (
            <p style={{ marginTop: 24 }}><button className="details" type="button" onClick={leavePaymentPage}>BACK TO SHOP</button></p>
          )}
          {paymentResult.orderId && paymentResult.state !== 'checking' && (
            <a className="whatsapp confirmation-whatsapp" href={`https://wa.me/254723080065?text=${encodeURIComponent(`Hello Meldix Pishori, my order reference is ${paymentResult.orderId}`)}`} target="_blank" rel="noreferrer">CONTACT US ON WHATSAPP</a>
          )}
        </main>
      )}

      {view === 'admin' && (
        <main className="admin-shell">
          {!adminToken ? (
            <form className="admin-login" onSubmit={adminLogin}>
              <div className="brand-mark"><span>MP</span></div>
              <h1>Admin login</h1><p>Manage products, orders and website settings.</p>
              <input type="password" placeholder="Admin password" autoComplete="current-password" required value={adminPassword} onChange={(e) => setAdminPassword(e.target.value)} />
              {adminMessage && <p className="form-message" role="alert">{adminMessage}</p>}
              <button className="primary" type="submit" disabled={adminLoading}>{adminLoading ? 'SIGNING IN…' : 'SIGN IN'}</button>
            </form>
          ) : (
            <div className="admin-layout">
              <aside className="admin-sidebar"><div className="brand-mark"><span>MP</span></div><strong>Meldix Admin</strong><button className="active" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>Dashboard</button><button onClick={() => scrollTo('admin-products')}>Products</button><button onClick={() => scrollTo('admin-orders')}>Orders ({orders.length})</button><button onClick={() => adminSignOut()}>Sign out</button></aside>
              <section className="admin-main">
                <h1>Business dashboard</h1>
                {adminMessage && <p className="form-message" role="alert">{adminMessage}</p>}
                <div className="admin-stats"><div><span>Orders</span><strong>{orders.length}</strong></div><div><span>Products</span><strong>{adminProducts ? adminProducts.length : '–'}</strong></div><div><span>Out of stock</span><strong>{adminProducts ? adminProducts.filter((item) => !(Number(item.stockKg) >= 1)).length : '–'}</strong></div></div>

                <h2 id="admin-products">Products and prices</h2>
                <p className="muted">Change anything below and press Save on that product. The website updates straight away.</p>
                {adminProducts === null ? <p className="muted">Loading products…</p> : (
                  <div className="admin-products">
                    {adminProducts.map((product) => (
                      <div className={`admin-product${product.active ? '' : ' hidden-product'}`} key={product.id}>
                        <img src={product.image} alt="" />
                        <div className="admin-product-fields">
                          <label>Name<input value={product.name} maxLength={80} onChange={(e) => editAdminProduct(product.id, 'name', e.target.value)} /></label>
                          <label>Price per kg (KSh)<input type="number" min="0" step="0.01" inputMode="decimal" value={product.price} onChange={(e) => editAdminProduct(product.id, 'price', e.target.value)} /></label>
                          <label>Badge (optional)<input value={product.badge} maxLength={30} onChange={(e) => editAdminProduct(product.id, 'badge', e.target.value)} /></label>
                          <PictureField value={product.image} presets={imageOptions} upload={adminUploadImage} onChange={(path) => editAdminProduct(product.id, 'image', path)} />
                          <label className="wide">Description<textarea rows={2} maxLength={300} value={product.description} onChange={(e) => editAdminProduct(product.id, 'description', e.target.value)} /></label>
                          <label>Stock (kg)<input type="number" min="0" step="0.01" inputMode="decimal" value={product.stockKg} onChange={(e) => editAdminProduct(product.id, 'stockKg', e.target.value)} /><small className="field-hint">Goes down when customers order; a cancelled order puts it back.</small></label>
                          <label className="check"><input type="checkbox" checked={product.active} onChange={(e) => editAdminProduct(product.id, 'active', e.target.checked)} /> Show on website</label>
                        </div>
                        <div className="admin-product-actions">
                          <button className="primary" type="button" disabled={savingId === product.id} onClick={() => saveAdminProduct(product.id)}>{savingId === product.id ? 'SAVING…' : 'SAVE'}</button>
                          <button className="danger" type="button" disabled={savingId === product.id} onClick={() => deleteAdminProduct(product.id)}>DELETE</button>
                          {productNotices[product.id] && <span role="status" className={productNotices[product.id].type === 'ok' ? 'notice-ok' : 'notice-error'}>{productNotices[product.id].text}</span>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <h3>Add a new product</h3>
                <form className="admin-product new-product" onSubmit={addAdminProduct}>
                  <img src={newProduct.image} alt="" />
                  <div className="admin-product-fields">
                    <label>Name<input required value={newProduct.name} maxLength={80} onChange={(e) => setNewProduct({ ...newProduct, name: e.target.value })} /></label>
                    <label>Price per kg (KSh)<input required type="number" min="0" step="0.01" inputMode="decimal" value={newProduct.price} onChange={(e) => setNewProduct({ ...newProduct, price: e.target.value })} /></label>
                    <label>Badge (optional)<input value={newProduct.badge} maxLength={30} onChange={(e) => setNewProduct({ ...newProduct, badge: e.target.value })} /></label>
                    <PictureField value={newProduct.image} presets={imageOptions} upload={adminUploadImage} onChange={(path) => setNewProduct({ ...newProduct, image: path })} />
                    <label className="wide">Description<textarea rows={2} maxLength={300} value={newProduct.description} onChange={(e) => setNewProduct({ ...newProduct, description: e.target.value })} /></label>
                    <label>Stock (kg)<input required type="number" min="0" step="0.01" inputMode="decimal" value={newProduct.stockKg} onChange={(e) => setNewProduct({ ...newProduct, stockKg: e.target.value })} /></label>
                    <label className="check"><input type="checkbox" checked={newProduct.active} onChange={(e) => setNewProduct({ ...newProduct, active: e.target.checked })} /> Show on website</label>
                  </div>
                  <div className="admin-product-actions">
                    <button className="primary" type="submit" disabled={savingId === 'new'}>{savingId === 'new' ? 'ADDING…' : 'ADD PRODUCT'}</button>
                    {newProductMessage && <span role="status" className={newProductMessage.type === 'ok' ? 'notice-ok' : 'notice-error'}>{newProductMessage.text}</span>}
                  </div>
                </form>

                <h2 id="admin-delivery">Delivery fees</h2>
                {adminFees === null ? <p className="muted">Loading delivery fees…</p> : (
                  <form className="admin-fees" onSubmit={saveDeliveryFees}>
                    <div className="admin-fee-grid">
                      {deliveryLabels.map(([key, label]) => (
                        <label key={key}>{label} (KSh)<input required type="number" min="0" step="0.01" inputMode="decimal" value={adminFees[key]} onChange={(e) => setAdminFees({ ...adminFees, [key]: e.target.value })} /></label>
                      ))}
                    </div>
                    <button className="primary" type="submit" disabled={savingId === 'fees'}>{savingId === 'fees' ? 'SAVING…' : 'SAVE DELIVERY FEES'}</button>
                    {feesMessage && <span role="status" className={feesMessage.type === 'ok' ? 'notice-ok' : 'notice-error'}> {feesMessage.text}</span>}
                  </form>
                )}

                <h2 id="admin-orders">Recent orders</h2>
                {orders.length ? orders.map((order) => (
                  <div className="admin-order" key={order.id}>
                    <strong>{order.id}</strong>
                    <span>{order.customer.name}</span>
                    <span>{format(order.total)}</span>
                    <span>Payment: {order.paymentStatus}</span>
                    <select aria-label={`Order status for ${order.id}`} value={order.orderStatus} onChange={(event) => updateOrderStatus(order.id, event.target.value)}>
                      {['received', 'processing', 'shipped', 'delivered', 'cancelled'].map((status) => <option key={status} value={status}>{status}</option>)}
                    </select>
                  </div>
                )) : <p className="muted">No orders yet.</p>}
              </section>
            </div>
          )}
        </main>
      )}

      <footer id="contact">
        <div className="footer-brand"><div className="brand-mark"><span>MP</span></div><div><strong>MELDIX PISHORI RICE</strong><small>YOUR FAVOURITE PISHORI SUPPLIER</small></div></div>
        <div><h4>Contact us</h4><p>Mwea Town, Kenya</p><a href={`tel:${phone}`}>Call: {phone}</a><a href={`https://wa.me/254723080065`} target="_blank" rel="noreferrer">WhatsApp: {phone}</a></div>
        <div><h4>Delivery</h4><p>Countrywide delivery available at a fee.</p><a className="whatsapp footer-whatsapp" href={whatsappGroup} target="_blank" rel="noreferrer">JOIN OUR WHATSAPP GROUP</a></div>
      </footer>
      <div className="copyright">© {currentYear} Meldix Pishori Rice. All rights reserved.</div>
    </div>
  )
}

export default App
