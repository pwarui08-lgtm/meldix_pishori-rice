import { randomBytes } from 'node:crypto'
import { pool } from '../config/database.js'
import { CURRENCY, pesapalService } from '../services/pesapalService.js'

const ORDER_ID_PATTERN = /^MPR-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TRACKING_ID_PATTERN = /^[A-Za-z0-9-]{10,64}$/

function withParams(url, params) {
  const result = new URL(url)
  for (const [key, value] of Object.entries(params)) result.searchParams.set(key, value)
  return result.toString()
}

function billingAddress(customer) {
  const [firstName = '', ...rest] = String(customer.name || '').trim().split(/\s+/)
  return {
    email_address: customer.email || '',
    phone_number: customer.phone || '',
    country_code: 'KE',
    first_name: firstName,
    last_name: rest.join(' '),
    line_1: customer.area || '',
    line_2: customer.location || '',
    city: customer.town || '',
  }
}

/**
 * Asks Pesapal for the real status of a payment and records it.
 * Only a COMPLETED status from Pesapal, for the right reference, amount and currency, marks an order paid.
 * Safe to call repeatedly and from the callback and IPN at the same time.
 */
export async function syncPaymentByTrackingId(trackingId) {
  const existing = await pool.query('SELECT * FROM payments WHERE tracking_id = $1', [trackingId])
  if (!existing.rows.length) return { found: false }

  const remote = await pesapalService.getTransactionStatus(trackingId)

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const locked = await client.query('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [existing.rows[0].id])
    const payment = locked.rows[0]
    const previousStatus = payment.status

    let nextStatus = previousStatus
    if (String(remote.merchant_reference || '') !== payment.merchant_reference) {
      console.error('Pesapal reference mismatch for a payment record')
    } else {
      const code = Number(remote.status_code)
      if (code === 1) {
        const amountOk = Math.abs(Number(remote.amount) - Number(payment.amount)) < 0.01
        const currencyOk = !remote.currency || String(remote.currency).toUpperCase() === payment.currency
        if (amountOk && currencyOk) {
          nextStatus = 'paid'
        } else {
          nextStatus = 'amount_mismatch'
          console.error('Pesapal amount or currency mismatch; order not marked paid')
        }
      } else if (code === 2) {
        if (previousStatus !== 'paid') nextStatus = 'failed'
      } else if (code === 3) {
        nextStatus = 'reversed'
      }
      // code 0 (INVALID / not yet paid) or anything unknown leaves the status unchanged.
    }

    if (nextStatus !== previousStatus || remote.payment_method || remote.confirmation_code) {
      await client.query(
        `UPDATE payments
            SET status = $1, payment_method = $2, confirmation_code = $3,
                paid_at = COALESCE(paid_at, $4), updated_at = $5
          WHERE id = $6`,
        [
          nextStatus,
          remote.payment_method || payment.payment_method,
          remote.confirmation_code || payment.confirmation_code,
          nextStatus === 'paid' ? new Date().toISOString() : null,
          new Date().toISOString(),
          payment.id,
        ]
      )
    }

    if (nextStatus !== previousStatus) {
      if (nextStatus === 'paid') {
        await client.query("UPDATE orders SET payment_status = 'paid' WHERE id = $1 AND payment_status <> 'paid'", [payment.order_id])
      } else if (nextStatus === 'failed') {
        await client.query("UPDATE orders SET payment_status = 'failed' WHERE id = $1 AND payment_status = 'pending'", [payment.order_id])
      } else if (nextStatus === 'reversed') {
        const others = await client.query(
          "SELECT 1 FROM payments WHERE order_id = $1 AND status = 'paid' AND id <> $2",
          [payment.order_id, payment.id]
        )
        if (!others.rows.length) {
          await client.query("UPDATE orders SET payment_status = 'reversed' WHERE id = $1 AND payment_status = 'paid'", [payment.order_id])
        }
      }
    }

    const order = await client.query('SELECT id, payment_status, total FROM orders WHERE id = $1', [payment.order_id])
    await client.query('COMMIT')
    return {
      found: true,
      orderId: payment.order_id,
      paymentStatus: nextStatus,
      orderPaymentStatus: order.rows[0]?.payment_status,
      amount: Number(payment.amount),
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

export async function createPesapalPayment(request, response) {
  const orderId = request.body?.orderId
  if (typeof orderId !== 'string' || !ORDER_ID_PATTERN.test(orderId)) {
    return response.status(400).json({ error: 'A valid order reference is required' })
  }
  if (!pesapalService.configured()) {
    return response.status(503).json({ error: 'Online payment is not available yet. Our team will contact you about payment.' })
  }

  let paymentId
  try {
    const found = await pool.query('SELECT * FROM orders WHERE id = $1', [orderId])
    if (!found.rows.length) return response.status(404).json({ error: 'Order not found' })
    const order = found.rows[0]
    if (order.payment_status === 'paid') return response.status(409).json({ error: 'This order has already been paid' })
    if (order.order_status === 'cancelled') return response.status(409).json({ error: 'This order was cancelled' })

    // Pesapal needs a new unique reference for every payment attempt (max 50 chars).
    const merchantReference = `${order.id}-${randomBytes(4).toString('hex')}`
    const amount = Number(order.total)
    const inserted = await pool.query(
      `INSERT INTO payments (order_id, merchant_reference, amount, currency, status)
       VALUES ($1, $2, $3, $4, 'pending') RETURNING id`,
      [order.id, merchantReference, amount, CURRENCY]
    )
    paymentId = inserted.rows[0].id

    const callbackUrl = process.env.PESAPAL_CALLBACK_URL
    const cancellationUrl = process.env.PESAPAL_CANCELLATION_URL || withParams(callbackUrl, { cancelled: '1' })
    const { orderTrackingId, redirectUrl } = await pesapalService.submitOrder({
      merchantReference,
      amount,
      description: `Meldix Pishori Rice order ${order.id.slice(4, 12)}`,
      billing: billingAddress(order.customer),
      callbackUrl,
      cancellationUrl,
    })

    await pool.query('UPDATE payments SET tracking_id = $1, updated_at = $2 WHERE id = $3', [
      orderTrackingId,
      new Date().toISOString(),
      paymentId,
    ])
    return response.json({ redirectUrl })
  } catch (error) {
    console.error('Create Pesapal payment failed:', error.code || error.name || 'unknown')
    if (paymentId) {
      await pool.query("UPDATE payments SET status = 'failed', updated_at = $1 WHERE id = $2", [new Date().toISOString(), paymentId]).catch(() => {})
    }
    return response.status(502).json({ error: 'Could not start online payment right now. Please try again shortly.' })
  }
}

/** Called by our payment-return page after Pesapal redirects the customer back. */
export async function verifyPesapalPayment(request, response) {
  const trackingId = request.body?.orderTrackingId
  if (typeof trackingId !== 'string' || !TRACKING_ID_PATTERN.test(trackingId)) {
    return response.status(400).json({ error: 'A valid payment reference is required' })
  }
  try {
    const result = await syncPaymentByTrackingId(trackingId)
    if (!result.found) return response.status(404).json({ error: 'Payment not found' })
    return response.json({
      orderId: result.orderId,
      paymentStatus: result.paymentStatus,
      orderPaymentStatus: result.orderPaymentStatus,
      amount: result.amount,
    })
  } catch (error) {
    console.error('Verify Pesapal payment failed:', error.code || error.name || 'unknown')
    return response.status(502).json({ error: 'We could not confirm your payment yet. If you paid, we will confirm it shortly.' })
  }
}

/** Pesapal Instant Payment Notification (GET or POST). Always re-checks the status with Pesapal. */
export async function handlePesapalIpn(request, response) {
  const params = { ...request.query, ...(request.body && typeof request.body === 'object' ? request.body : {}) }
  const trackingId = params.OrderTrackingId
  const merchantReference = params.OrderMerchantReference
  const notificationType = params.OrderNotificationType || 'IPNCHANGE'
  if (typeof trackingId !== 'string' || !TRACKING_ID_PATTERN.test(trackingId)) {
    return response.status(400).json({ error: 'OrderTrackingId is required' })
  }

  const reply = (status) => ({
    orderNotificationType: notificationType,
    orderTrackingId: trackingId,
    orderMerchantReference: typeof merchantReference === 'string' ? merchantReference : '',
    status,
  })

  try {
    const result = await syncPaymentByTrackingId(trackingId)
    if (!result.found) return response.status(404).json(reply(500))
    return response.json(reply(200))
  } catch (error) {
    console.error('Pesapal IPN processing failed:', error.code || error.name || 'unknown')
    return response.status(500).json(reply(500))
  }
}
