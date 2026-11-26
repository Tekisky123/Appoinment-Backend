import { Router } from 'express';
import { getPublicOfficeStatus } from '../controllers/officeController.js';
import {
  submitPublicAppointment,
  getPublicAppointmentStatus
} from '../controllers/appointmentController.js';
import { publicSubmissionLimiter } from '../middleware/rateLimiter.js';
import { validateAppointmentInput } from '../validators/appointmentValidator.js';

const router = Router();

// Office status check for public form
router.get('/office-status', getPublicOfficeStatus);

// Public citizen appointment submission (rate-limited and validated)
router.post('/appointments', publicSubmissionLimiter, validateAppointmentInput, submitPublicAppointment);

// Public appointment status tracking
router.get('/appointments/:appointmentId/status', getPublicAppointmentStatus);

export default router;
