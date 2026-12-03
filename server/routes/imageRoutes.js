import express, { Router } from 'express'
import { MAX_IMAGE_BYTES, UPLOAD_TYPES, serveImage, uploadImage } from '../controllers/imageController.js'
import { requireAdmin } from '../middleware/adminAuth.js'

const router = Router()

// requireAdmin runs first so nobody without a valid admin token gets their upload read at all.
router.post('/admin/images', requireAdmin, express.raw({ type: UPLOAD_TYPES, limit: MAX_IMAGE_BYTES }), uploadImage)
router.get('/images/:id', serveImage)

export default router
