import { Router } from 'express';
import { getPublicOfficeStatus } from '../controllers/officeController.js';
import {
  submitPublicAppointment,
  getPublicAppointmentStatus,
  getVapidKey,
  subscribeAppointmentPush
} from '../controllers/appointmentController.js';
import { publicSubmissionLimiter } from '../middleware/rateLimiter.js';
import { validateAppointmentInput } from '../validators/appointmentValidator.js';

const router = Router();

// Office status check for public form
router.get('/office-status', getPublicOfficeStatus);

// Web Push public VAPID key
router.get('/push/vapid-key', getVapidKey);

// Public citizen appointment submission (rate-limited and validated)
router.post('/appointments', publicSubmissionLimiter, validateAppointmentInput, submitPublicAppointment);

// Public appointment status tracking
router.get('/appointments/:appointmentId/status', getPublicAppointmentStatus);

// Save citizen device Web Push subscription for lock-screen / closed-tab alerts
router.post('/appointments/:appointmentId/subscribe-push', subscribeAppointmentPush);

export default router;
