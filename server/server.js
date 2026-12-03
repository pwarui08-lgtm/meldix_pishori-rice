import express from 'express'
import cors from 'cors'
import { getDatabaseMode, pool } from './config/database.js'
import orderRoutes from './routes/orderRoutes.js'
import paymentRoutes from './routes/paymentRoutes.js'
import adminRoutes from './routes/adminRoutes.js'
import catalogRoutes from './routes/catalogRoutes.js'
import imageRoutes from './routes/imageRoutes.js'
import { runMigrations } from './config/migrate.js'

const app = express()
const port = process.env.PORT || 5000
app.use(cors({ origin: process.env.CLIENT_ORIGIN || 'http://localhost:5173' }))
app.use(express.json({ limit: '2mb' }))

app.get('/api/health', async (request, response) => {
  try {
    await pool.query('SELECT 1')
    return response.json({ ok: true, database: getDatabaseMode() })
  } catch (error) {
    console.error('Database health check failed:', error.code || 'unknown')
    return response.status(503).json({ ok: false, error: 'Database is unavailable' })
  }
})
app.use('/api', adminRoutes)
app.use('/api', catalogRoutes)
app.use('/api', imageRoutes)
app.use('/api', orderRoutes)
app.use('/api', paymentRoutes)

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

startServer()
