import { Router } from 'express'
import {
  createOrder,
  getOrder,
  getPaymentStatus,
  listOrders,
  updateOrderStatus,
} from '../controllers/orderController.js'
import { requireAdmin } from '../middleware/adminAuth.js'

const router = Router()

router.get('/orders', requireAdmin, listOrders)
router.post('/orders', createOrder)
router.get('/orders/:id', requireAdmin, getOrder)
router.patch('/orders/:id/status', requireAdmin, updateOrderStatus)
router.get('/payments/pesapal/status/:orderId', requireAdmin, getPaymentStatus)

export default router
