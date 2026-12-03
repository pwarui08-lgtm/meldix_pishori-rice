import { Router } from 'express'
import {
  createPesapalPayment,
  handlePesapalIpn,
  verifyPesapalPayment,
} from '../controllers/paymentController.js'

const router = Router()

router.post('/payments/pesapal/create', createPesapalPayment)
router.post('/payments/pesapal/verify', verifyPesapalPayment)

// Pesapal calls this when a payment changes status. "/callback" is kept as an alias of the old path.
for (const path of ['/payments/pesapal/ipn', '/payments/pesapal/callback']) {
  router.get(path, handlePesapalIpn)
  router.post(path, handlePesapalIpn)
}

export default router
