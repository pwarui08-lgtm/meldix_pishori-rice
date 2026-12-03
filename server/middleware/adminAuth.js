import { createHmac, timingSafeEqual } from 'node:crypto'

const TOKEN_LIFETIME_SECONDS = 8 * 60 * 60

function configuredCredentials() {
  const { ADMIN_PASSWORD, JWT_SECRET } = process.env
  if (!ADMIN_PASSWORD || !JWT_SECRET || JWT_SECRET.length < 32) return null
  return { password: ADMIN_PASSWORD, secret: JWT_SECRET }
}

function sign(payload, secret) {
  return createHmac('sha256', secret).update(payload).digest('base64url')
}

export function loginAdmin(request, response) {
  const credentials = configuredCredentials()
  if (!credentials) {
    return response.status(503).json({ error: 'Admin authentication is not configured on the server' })
  }

  const supplied = request.body?.password
  if (typeof supplied !== 'string') {
    return response.status(400).json({ error: 'Password is required' })
  }

  const suppliedHash = createHmac('sha256', credentials.secret).update(supplied).digest()
  const expectedHash = createHmac('sha256', credentials.secret).update(credentials.password).digest()
  if (!timingSafeEqual(suppliedHash, expectedHash)) {
    return response.status(401).json({ error: 'Invalid admin credentials' })
  }

  const payload = Buffer.from(JSON.stringify({
    sub: 'admin',
    exp: Math.floor(Date.now() / 1000) + TOKEN_LIFETIME_SECONDS,
  })).toString('base64url')
  const token = `${payload}.${sign(payload, credentials.secret)}`
  return response.json({ token, expiresIn: TOKEN_LIFETIME_SECONDS })
}

export function requireAdmin(request, response, next) {
  const credentials = configuredCredentials()
  if (!credentials) {
    return response.status(503).json({ error: 'Admin authentication is not configured on the server' })
  }

  const authorization = request.get('authorization') || ''
  const [scheme, token] = authorization.split(' ')
  if (scheme !== 'Bearer' || !token) {
    return response.status(401).json({ error: 'Admin authentication required' })
  }

  const [payload, signature, extra] = token.split('.')
  if (!payload || !signature || extra) {
    return response.status(401).json({ error: 'Invalid or expired admin token' })
  }

  const expectedSignature = sign(payload, credentials.secret)
  const received = Buffer.from(signature)
  const expected = Buffer.from(expectedSignature)
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    return response.status(401).json({ error: 'Invalid or expired admin token' })
  }

  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    if (claims.sub !== 'admin' || !Number.isInteger(claims.exp) || claims.exp <= Date.now() / 1000) {
      return response.status(401).json({ error: 'Invalid or expired admin token' })
    }
  } catch {
    return response.status(401).json({ error: 'Invalid or expired admin token' })
  }

  return next()
}
