import fs from 'node:fs'
import { pool } from './database.js'

// Idempotent schema files the server applies at startup. (sql/001_payments.sql is applied by hand later.)
const MIGRATIONS = ['002_catalog.sql', '003_product_images.sql', '004_stock_levels.sql']

export async function runMigrations() {
  for (const file of MIGRATIONS) {
    const sql = fs.readFileSync(new URL(`../sql/${file}`, import.meta.url), 'utf8')
    await pool.query(sql)
  }
}
