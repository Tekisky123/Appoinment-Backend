import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { loginAdmin } from '../controllers/authController.js';
import { validateAppointmentInput } from '../validators/appointmentValidator.js';
import {
  getAdminOfficeStatus,
  updateOfficeStatus,
  updateOfficeSettings
} from '../controllers/officeController.js';
import {
  getActiveQueueAppointments,
  getAppointmentById,
  createAdminWalkInAppointment,
  completeAppointment,
  rejectAppointment,
  rescheduleAppointment,
  extendAppointmentTime,
  addAppointmentRemarks,
  getDashboardOverview
} from '../controllers/appointmentController.js';
import { getHistory, getHistoryById } from '../controllers/historyController.js';
import { handleDailyMaintenanceCron, fetchCronLogs } from '../controllers/cronController.js';

const router = Router();

// Allow admin login at /api/admin/login as well as /api/auth/login
router.post('/login', loginAdmin);

// Apply auth middleware to all protected admin routes below
router.use(requireAuth);

// Dashboard
router.get('/dashboard', getDashboardOverview);

// Office Status & Settings
router.get('/office-status', getAdminOfficeStatus);
router.patch('/office-status', updateOfficeStatus);
router.patch('/settings', updateOfficeSettings);

// Cron & Maintenance Controls
router.get('/cron/logs', fetchCronLogs);
router.post('/cron/run', handleDailyMaintenanceCron);

// FIFO Active Queue & Appointments
router.get('/appointments', getActiveQueueAppointments);
router.get('/appointments/active', getActiveQueueAppointments);
router.post('/appointments', validateAppointmentInput, createAdminWalkInAppointment);
router.get('/appointments/:id', getAppointmentById);

// Appointment Actions (FIFO Transition)
router.patch('/appointments/:id/complete', completeAppointment);
router.patch('/appointments/:id/reject', rejectAppointment);
router.patch('/appointments/:id/reschedule', rescheduleAppointment);
router.patch('/appointments/:id/remarks', addAppointmentRemarks);
router.patch('/appointments/:id/extend-time', extendAppointmentTime);

// Appointment History
router.get('/history', getHistory);
router.get('/history/:id', getHistoryById);

export default router;
