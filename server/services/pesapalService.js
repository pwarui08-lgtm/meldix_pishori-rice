// Pesapal API 3.0 client. Docs: https://developer.pesapal.com (API 3.0 - JSON)
// Sandbox base:    https://cybqa.pesapal.com/pesapalv3
// Production base: https://pay.pesapal.com/v3
const DEFAULT_API_URL = 'https://cybqa.pesapal.com/pesapalv3'
export const CURRENCY = 'KES'

export class PesapalError extends Error {
  constructor(message, code) {
    super(message)
    this.name = 'PesapalError'
    this.code = code
  }
}

let cachedToken = null // { token, expiresAt }
let pendingToken = null

function apiUrl(path) {
  const base = (process.env.PESAPAL_API_URL || DEFAULT_API_URL).replace(/\/+$/, '')
  return `${base}/api/${path}`
}

async function request(path, { method = 'GET', body, token } = {}) {
  let response
  try {
    response = await fetch(apiUrl(path), {
      method,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    })
  } catch {
    throw new PesapalError('Could not reach Pesapal', 'network')
  }

  let data = null
  try {
    data = await response.json()
  } catch {
    data = null
  }
  if (!response.ok || !data || typeof data !== 'object') {
    throw new PesapalError(`Pesapal request failed (${response.status})`, `http_${response.status}`)
  }

  // Success responses can contain an "error" object whose fields are all null, so inspect its contents.
  const err = data.error
  if (err && (typeof err !== 'object' || err.code || err.error_type || err.message)) {
    const code = typeof err === 'object' ? (err.code || err.error_type || 'api_error') : 'api_error'
    throw new PesapalError('Pesapal rejected the request', String(code))
  }
  if (data.status !== undefined && String(data.status) !== '200') {
    throw new PesapalError('Pesapal returned an error status', `status_${data.status}`)
  }
  return data
}

async function getToken() {
  if (cachedToken && cachedToken.expiresAt - Date.now() > 30_000) return cachedToken.token
  if (!pendingToken) {
    pendingToken = (async () => {
      try {
        const data = await request('Auth/RequestToken', {
          method: 'POST',
          body: {
            consumer_key: process.env.PESAPAL_CONSUMER_KEY,
            consumer_secret: process.env.PESAPAL_CONSUMER_SECRET,
          },
        })
        if (!data.token) throw new PesapalError('Pesapal authentication failed', 'auth')
        // Tokens last about 5 minutes; never trust a longer expiry than that.
        const parsed = Date.parse(data.expiryDate)
        const cap = Date.now() + 4.5 * 60_000
        cachedToken = { token: data.token, expiresAt: Number.isFinite(parsed) ? Math.min(parsed, cap) : cap }
        return cachedToken.token
      } finally {
        pendingToken = null
      }
    })()
  }
  return pendingToken
}

export const pesapalService = {
  /** True when everything needed to start a payment is configured. */
  configured() {
    return Boolean(
      process.env.PESAPAL_CONSUMER_KEY &&
      process.env.PESAPAL_CONSUMER_SECRET &&
      process.env.PESAPAL_IPN_ID &&
      process.env.PESAPAL_CALLBACK_URL
    )
  },

  /** One-time setup: registers an IPN URL and returns Pesapal's ipn_id (notification_id). */
  async registerIpn(url, type = 'GET') {
    const token = await getToken()
    const data = await request('URLSetup/RegisterIPN', {
      method: 'POST',
      token,
      body: { url, ipn_notification_type: type },
    })
    if (!data.ipn_id) throw new PesapalError('Pesapal did not return an IPN id', 'no_ipn_id')
    return data.ipn_id
  },

  /** Creates a hosted checkout and returns { orderTrackingId, redirectUrl }. */
  async submitOrder({ merchantReference, amount, description, billing, callbackUrl, cancellationUrl }) {
    const token = await getToken()
    const data = await request('Transactions/SubmitOrderRequest', {
      method: 'POST',
      token,
      body: {
        id: merchantReference,
        currency: CURRENCY,
        amount,
        description,
        callback_url: callbackUrl,
        ...(cancellationUrl ? { cancellation_url: cancellationUrl } : {}),
        notification_id: process.env.PESAPAL_IPN_ID,
        billing_address: billing,
      },
    })
    if (!data.order_tracking_id || !data.redirect_url) {
      throw new PesapalError('Pesapal did not return a checkout link', 'no_redirect')
    }
    return { orderTrackingId: data.order_tracking_id, redirectUrl: data.redirect_url }
  },

  /** Asks Pesapal for the real payment status. This is the only source of truth for "paid". */
  async getTransactionStatus(orderTrackingId) {
    const token = await getToken()
    return request(`Transactions/GetTransactionStatus?orderTrackingId=${encodeURIComponent(orderTrackingId)}`, { token })
  },
}
