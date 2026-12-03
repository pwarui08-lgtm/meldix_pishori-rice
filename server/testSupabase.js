
import 'dotenv/config'
import { createClient } from '@supabase/supabase-js'

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
)

async function testConnection() {
  const { data, error } = await supabase
    .from('orders')
    .select('id')
    .limit(1)

  if (error) {
    console.log('Connection test error:', error.message)
  } else {
    console.log('Supabase connected successfully!')
    console.log('Orders table is accessible.')
  }
}

testConnection()
