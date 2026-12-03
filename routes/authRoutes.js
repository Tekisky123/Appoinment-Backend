import { Router } from 'express';
import { loginAdmin, getMe } from '../controllers/authController.js';
import { requireAuth } from '../middleware/auth.js';
import { adminLoginLimiter } from '../middleware/rateLimiter.js';

const router = Router();

router.post('/login', adminLoginLimiter, loginAdmin);
router.get('/me', requireAuth, getMe);

export default router;
