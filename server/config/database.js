import dotenv from 'dotenv'
import fs from 'node:fs'
import pg from 'pg'
import { fileURLToPath } from 'node:url'

// Local development only: read the project's root .env (and the old server/.env if you still have one).
// dotenv never overrides variables that already exist, so on Vercel the dashboard values always win.
dotenv.config({
  path: [
    fileURLToPath(new URL('../../.env', import.meta.url)),
    fileURLToPath(new URL('../.env', import.meta.url)),
  ],
  quiet: true,
})

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL must be configured before the API can start.')
}

// A serverless function can run in many copies at once, so each copy keeps only a few, short-lived connections.
const onVercel = Boolean(process.env.VERCEL)

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.DATABASE_POOL_MAX) || (onVercel ? 3 : 10),
  ...(onVercel ? { idleTimeoutMillis: 5000 } : {}),
  ssl: process.env.DATABASE_SSL_CA
    ? { ca: fs.readFileSync(process.env.DATABASE_SSL_CA, 'utf8'), rejectUnauthorized: true }
    : { rejectUnauthorized: false },
})

pool.on('error', (error) => {
  console.error('Unexpected PostgreSQL pool error:', error.code || 'unknown')
})

export function getDatabaseMode() {
  return 'postgresql'
}
