// One-time setup. Usage (from the project root):
//   npm run pesapal:register-ipn -- https://your-domain/api/payments/pesapal/ipn
// Prints the IPN id to set as PESAPAL_IPN_ID (in .env locally and in the Vercel dashboard).
import dotenv from 'dotenv'
import { fileURLToPath } from 'node:url'
import { pesapalService } from '../services/pesapalService.js'

dotenv.config({
  path: [fileURLToPath(new URL('../../.env', import.meta.url)), fileURLToPath(new URL('../.env', import.meta.url))],
  quiet: true,
})

const url = process.argv[2] || process.env.PESAPAL_IPN_URL
const type = (process.argv[3] || 'GET').toUpperCase()

if (!process.env.PESAPAL_CONSUMER_KEY || !process.env.PESAPAL_CONSUMER_SECRET) {
  console.error('Set PESAPAL_CONSUMER_KEY and PESAPAL_CONSUMER_SECRET in .env first.')
  process.exit(1)
}
if (!url || !/^https:\/\//i.test(url)) {
  console.error('Give a public https URL, e.g. npm run pesapal:register-ipn -- https://example.com/api/payments/pesapal/ipn')
  process.exit(1)
}
if (!['GET', 'POST'].includes(type)) {
  console.error('Type must be GET or POST.')
  process.exit(1)
}

try {
  const ipnId = await pesapalService.registerIpn(url, type)
  console.log('IPN registered.')
  console.log(`Set this as an environment variable (.env locally, Vercel dashboard in production):\nPESAPAL_IPN_ID=${ipnId}`)
} catch (error) {
  console.error('IPN registration failed:', error.code || error.name || 'unknown')
  process.exit(1)
}
