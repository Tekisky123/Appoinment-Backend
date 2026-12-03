import { Router } from 'express';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { adminLoginLimiter } from '../middleware/rateLimiter.js';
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

// Rate-limited admin login
router.post('/login', adminLoginLimiter, loginAdmin);

// Apply auth middleware to all protected admin routes below
router.use(requireAuth);

// Dashboard
router.get('/dashboard', requirePermission('view_queue'), getDashboardOverview);

// Office Status & Settings
router.get('/office-status', requirePermission('view_queue'), getAdminOfficeStatus);
router.patch('/office-status', requirePermission('manage_office_status'), updateOfficeStatus);
router.patch('/settings', requirePermission('manage_settings'), updateOfficeSettings);

// Maintenance & Rollover Controls
router.get('/cron/logs', requirePermission('manage_settings'), fetchCronLogs);
router.post('/cron/run', requirePermission('manage_settings'), handleDailyMaintenanceCron);

// FIFO Active Queue & Appointments
router.get('/appointments', requirePermission('view_queue'), getActiveQueueAppointments);
router.get('/appointments/active', requirePermission('view_queue'), getActiveQueueAppointments);
router.post('/appointments', requirePermission('view_queue'), validateAppointmentInput, createAdminWalkInAppointment);
router.get('/appointments/:id', requirePermission('view_queue'), getAppointmentById);

// Appointment Actions
router.patch('/appointments/:id/complete', requirePermission('complete_appointment'), completeAppointment);
router.patch('/appointments/:id/reject', requirePermission('reject_appointment'), rejectAppointment);
router.patch('/appointments/:id/reschedule', requirePermission('reject_appointment'), rescheduleAppointment);
router.patch('/appointments/:id/remarks', requirePermission('view_queue'), addAppointmentRemarks);
router.patch('/appointments/:id/extend-time', requirePermission('view_queue'), extendAppointmentTime);

// Appointment History
router.get('/history', requirePermission('view_history'), getHistory);
router.get('/history/:id', requirePermission('view_history'), getHistoryById);

export default router;
