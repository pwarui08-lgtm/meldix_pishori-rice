import express from 'express'
import { getDatabaseMode, pool } from './config/database.js'
import orderRoutes from './routes/orderRoutes.js'
import paymentRoutes from './routes/paymentRoutes.js'
import adminRoutes from './routes/adminRoutes.js'
import catalogRoutes from './routes/catalogRoutes.js'
import imageRoutes from './routes/imageRoutes.js'
import { runMigrations } from './config/migrate.js'

const app = express()
const port = process.env.PORT || 5000
// On Vercel the app runs as a serverless function: it must not open its own port or exit the process.
const onVercel = Boolean(process.env.VERCEL)
// The website and the API are served from the same origin (one Vercel project), so no CORS headers are needed.
app.disable('x-powered-by')
app.use(express.json({ limit: '2mb' }))

// Nothing from the API (orders, customer details, admin data) may ever be stored by a CDN or browser cache.
// The one exception, uploaded pictures, sets its own long-lived cache header in its route.
app.use('/api', (request, response, next) => {
  response.set('Cache-Control', 'no-store')
  next()
})

app.get('/api/health', async (request, response) => {
  try {
    await pool.query('SELECT 1')
    return response.json({ ok: true, database: getDatabaseMode() })
  } catch (error) {
    console.error('Database health check failed:', error.code || 'unknown')
    return response.status(503).json({ ok: false, error: 'Database is unavailable' })
  }
})

// Serverless only: create or check the database tables once per running instance, before the first real request.
// Concurrent requests share one attempt; a failed attempt is retried by the next request.
let setup
function ensureSetup() {
  if (!setup) {
    setup = runMigrations().catch((error) => {
      setup = undefined
      throw error
    })
  }
  return setup
}
if (onVercel) {
  app.use('/api', async (request, response, next) => {
    try {
      await ensureSetup()
      next()
    } catch (error) {
      console.error('Database setup failed:', error.code || error.name || 'unknown', '-', error.message)
      response.status(503).json({ error: 'The shop is temporarily unavailable. Please try again shortly.' })
    }
  })
}

app.use('/api', adminRoutes)
app.use('/api', catalogRoutes)
app.use('/api', imageRoutes)
app.use('/api', orderRoutes)
app.use('/api', paymentRoutes)

// Any /api path that matched no route above: a JSON 404 instead of Express's HTML page.
app.use('/api', (request, response) => {
  response.status(404).json({ error: 'Not found' })
})

app.use((error, request, response, next) => {
  if (error?.type === 'entity.parse.failed') {
    return response.status(400).json({ error: 'Request body must contain valid JSON' })
  }
  if (error?.type === 'entity.too.large') {
    return response.status(413).json({ error: 'Picture is too large (the limit is 2 MB)' })
  }
  console.error('Unhandled API error:', error.code || error.name || 'unknown')
  return response.status(500).json({ error: 'Internal server error' })
})

async function startServer() {
  try {
    await pool.query('SELECT 1')
  } catch (error) {
    console.error('PostgreSQL connection failed:', error.code || error.name || 'unknown')
    await pool.end()
    process.exitCode = 1
    return
  }

  try {
    await runMigrations()
  } catch (error) {
    console.error('Database setup (products, pictures and stock tables) failed:', error.code || error.name || 'unknown', '-', error.message)
    await pool.end()
    process.exitCode = 1
    return
  }

  const server = app.listen(port, () => {
    console.log(`Meldix API listening on port ${port}; PostgreSQL connected`)
  })

  server.on('error', async (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use. Another Meldix API (or app) is running; stop it and retry.`)
    } else {
      console.error('API server error:', error.code || error.name || 'unknown')
    }
    await pool.end().catch(() => {})
    process.exit(1)
  })

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      server.close(async () => {
        await pool.end()
        process.exitCode = 0
      })
    })
  }
}

// Vercel runs the exported app itself. Everywhere else (your computer, a normal server) we start it ourselves.
if (!onVercel) startServer()

export default app
