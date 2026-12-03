import { Router } from 'express'
import {
  createProduct,
  deleteProduct,
  getAdminCatalog,
  getCatalog,
  updateDeliveryFees,
  updateProduct,
} from '../controllers/catalogController.js'
import { requireAdmin } from '../middleware/adminAuth.js'

const router = Router()

router.get('/catalog', getCatalog)
router.get('/admin/catalog', requireAdmin, getAdminCatalog)
router.post('/admin/products', requireAdmin, createProduct)
router.put('/admin/products/:id', requireAdmin, updateProduct)
router.delete('/admin/products/:id', requireAdmin, deleteProduct)
router.put('/admin/delivery-fees', requireAdmin, updateDeliveryFees)

export default router
