import 'dotenv/config'
import pg from 'pg'

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
})

try {
  const result = await pool.query('SELECT NOW()')
  console.log('PostgreSQL connected successfully!')
  console.log('Database time:', result.rows[0].now)
} catch (error) {
  console.log('Database connection failed:', error.message)
} finally {
  await pool.end()
}