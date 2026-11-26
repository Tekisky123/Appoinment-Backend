import { Appointment } from '../models/Appointment.js';
import { AppointmentHistory } from '../models/AppointmentHistory.js';
import { OfficeSetting } from '../models/OfficeSetting.js';
import { Counter } from '../models/Counter.js';
import { getTodayDateIST, calculateSlotTimes } from '../utils/timeUtils.js';
import { generateTrackingToken } from '../utils/tokenUtils.js';
import {
  broadcastToAdmin,
  broadcastQueueUpdated,
  broadcastAppointmentUpdated
} from './socketService.js';

// Concurrency serialization lock for atomic FIFO queue mutations
let queueLock = Promise.resolve();
const withQueueLock = (fn) => {
  const next = queueLock.then(fn, fn);
  queueLock = next.catch(() => {});
  return next;
};

/**
 * Gets or creates the default office settings
 */
export const getOfficeSettings = async (officeCode = 'zp-ceo-nanded') => {
  let settings = await OfficeSetting.findOne({ officeCode });
  if (!settings) {
    settings = await OfficeSetting.create({
      officeCode,
      officeName: 'Zilla Parishad Nanded - CEO Office',
      officeNameMr: 'जिल्हा परिषद नांदेड - मुख्य कार्यकारी अधिकारी कार्यालय',
      availabilityStatus: 'ONLINE',
      appointmentDurationMinutes: 20,
      openingTime: '14:00',
      closingTime: '17:30'
    });
  }
  return settings;
};

/**
 * Recalculates live FIFO queue positions and estimated times for all active appointments
 */
export const recalculateActiveQueue = async (officeCode = 'zp-ceo-nanded') => {
  const settings = await getOfficeSettings(officeCode);
  const queueDate = getTodayDateIST();

  // Find all active appointments sorted by queue sequence (FIFO)
  const activeAppointments = await Appointment.find({
    officeCode,
    status: 'ACTIVE'
  }).sort({ queueSequence: 1, submittedAt: 1 });

  if (activeAppointments.length === 0) {
    broadcastQueueUpdated({ activeQueue: [], stats: await getDashboardStats(officeCode) });
    return [];
  }

  const bulkOps = [];
  const updatedQueue = [];

  for (let i = 0; i < activeAppointments.length; i++) {
    const app = activeAppointments[i];
    const newPosition = i + 1;
    const { startTime, endTime } = calculateSlotTimes(
      newPosition,
      settings.openingTime,
      settings.appointmentDurationMinutes
    );

    bulkOps.push({
      updateOne: {
        filter: { _id: app._id },
        update: {
          $set: {
            currentQueuePosition: newPosition,
            estimatedStartTime: startTime,
            estimatedEndTime: endTime
          }
        }
      }
    });

    const updatedApp = {
      ...app.toObject(),
      id: app.appointmentId,
      location: app.sourceLocation,
      details: app.issueDetails,
      currentQueuePosition: newPosition,
      queuePosition: newPosition,
      estimatedStartTime: startTime,
      estimatedEndTime: endTime,
      estimatedTimeFormatted: `${startTime} – ${endTime}`
    };
    updatedQueue.push(updatedApp);

    // Notify public client for this specific appointment
    broadcastAppointmentUpdated(app.appointmentId, {
      appointmentId: app.appointmentId,
      queuePosition: newPosition,
      estimatedStartTime: startTime,
      estimatedEndTime: endTime
    });
  }

  if (bulkOps.length > 0) {
    await Appointment.bulkWrite(bulkOps);
  }

  // Broadcast refreshed queue and stats to admins and public subscribers
  const stats = await getDashboardStats(officeCode);
  broadcastQueueUpdated({ activeQueue: updatedQueue, stats });

  return updatedQueue;
};

/**
 * Registers a new citizen appointment atomically with guaranteed FIFO ordering
 */
export const createAppointment = async ({
  applicantName,
  mobileNumber,
  reason,
  category = 'general',
  issueDetails,
  sourceLocation,
  district = 'नांदेड (Nanded)',
  taluka = '',
  village = '',
  preferredDate = '',
  submissionLanguage = 'mr',
  officeCode = 'zp-ceo-nanded'
}) => {
  return withQueueLock(async () => {
    // 1. Verify Office Availability Status
    const settings = await getOfficeSettings(officeCode);
    if (settings.availabilityStatus !== 'ONLINE') {
      const error = new Error('Office is currently offline. Appointments cannot be registered.');
      error.statusCode = 403;
      error.code = 'OFFICE_OFFLINE';
      throw error;
    }

    const queueDate = getTodayDateIST();
    const currentYear = new Date().getFullYear();

    // 2. Atomic counter increment for the day's queue sequence (ensures NO duplicate IDs or race conditions)
    const counterId = `seq_${officeCode}_${queueDate}`;
    const seqNumber = await Counter.getNextSequence(counterId);

    // 3. Format permanent unique appointment ID e.g. ZP-2026-0001
    const paddedSeq = String(seqNumber).padStart(4, '0');
    const appointmentId = `ZP-${currentYear}-${paddedSeq}`;

    // 4. Generate secure unguessable tracking token
    const trackingToken = generateTrackingToken();

    // 5. Determine new queue position & estimated times based on existing active appointments
    const activeCount = await Appointment.countDocuments({
      officeCode,
      status: 'ACTIVE'
    });
    const newQueuePosition = activeCount + 1;

    const { startTime, endTime } = calculateSlotTimes(
      newQueuePosition,
      settings.openingTime,
      settings.appointmentDurationMinutes
    );

    // 6. Save appointment to MongoDB
    const newAppointment = await Appointment.create({
      appointmentId,
      trackingToken,
      officeCode,
      applicantName: applicantName.trim(),
      mobileNumber: mobileNumber.trim(),
      reason: reason.trim(),
      category,
      issueDetails: issueDetails.trim(),
      sourceLocation: sourceLocation.trim(),
      district,
      taluka,
      village,
      preferredDate,
      submissionLanguage,
      queueDate,
      queueSequence: seqNumber,
      currentQueuePosition: newQueuePosition,
      originalQueuePosition: newQueuePosition,
      estimatedStartTime: startTime,
      estimatedEndTime: endTime,
      status: 'ACTIVE'
    });

    // 7. Trigger real-time updates via Socket.IO
    const activeQueue = await recalculateActiveQueue(officeCode);
    const stats = await getDashboardStats(officeCode);

    broadcastToAdmin('appointment:new', {
      appointment: newAppointment,
      activeQueue,
      stats
    });

    return {
      appointment: newAppointment,
      trackingToken
    };
  });
};

/**
 * Completes an appointment, moves record to history, and advances the FIFO queue
 */
export const completeAppointmentById = async (appointmentId, adminUser = {}, remarks = '') => {
  return withQueueLock(async () => {
    const appointment = await Appointment.findOne({ appointmentId, status: 'ACTIVE' });
    if (!appointment) {
      const error = new Error(`Active appointment ${appointmentId} not found.`);
      error.statusCode = 404;
      throw error;
    }

    const previousPosition = appointment.currentQueuePosition;
    const now = new Date();

    // Update appointment status to COMPLETED
    appointment.status = 'COMPLETED';
    appointment.completedAt = now;
    appointment.completedBy = adminUser.name || 'CEO Office';
    appointment.currentQueuePosition = null;
    if (remarks) {
      appointment.internalRemarks.push({
        text: remarks,
        author: adminUser.name || 'CEO Office',
        timestamp: now
      });
    }
    await appointment.save();

    // Save immutable history entry
    await AppointmentHistory.create({
      appointmentId: appointment.appointmentId,
      appointmentRef: appointment._id,
      applicantName: appointment.applicantName,
      mobileNumber: appointment.mobileNumber,
      reason: appointment.reason,
      sourceLocation: appointment.sourceLocation,
      previousStatus: 'ACTIVE',
      newStatus: 'COMPLETED',
      originalQueuePosition: previousPosition,
      adminId: adminUser.id || 'admin',
      adminName: adminUser.name || 'CEO Office',
      remarks,
      actionTimestamp: now
    });

    // Recalculate remaining queue
    const updatedQueue = await recalculateActiveQueue(appointment.officeCode);
    const stats = await getDashboardStats(appointment.officeCode);

    broadcastToAdmin('appointment:completed', {
      appointmentId,
      appointment,
      activeQueue: updatedQueue,
      stats
    });

    return { appointment, updatedQueue };
  });
};

/**
 * Rejects an appointment with a documented reason, moves record to history, and advances FIFO queue
 */
export const rejectAppointmentById = async (appointmentId, adminUser = {}, reason = '', remarks = '') => {
  return withQueueLock(async () => {
    const appointment = await Appointment.findOne({ appointmentId, status: 'ACTIVE' });
    if (!appointment) {
      const error = new Error(`Active appointment ${appointmentId} not found.`);
      error.statusCode = 404;
      throw error;
    }

    const previousPosition = appointment.currentQueuePosition;
    const now = new Date();
    const rejectionReasonText = reason || 'Jurisdiction / Incomplete Documentation';

    // Update appointment status to REJECTED
    appointment.status = 'REJECTED';
    appointment.rejectedAt = now;
    appointment.rejectedBy = adminUser.name || 'CEO Office';
    appointment.rejectionReason = rejectionReasonText;
    appointment.currentQueuePosition = null;
    if (remarks) {
      appointment.internalRemarks.push({
        text: remarks,
        author: adminUser.name || 'CEO Office',
        timestamp: now
      });
    }
    await appointment.save();

    // Save immutable history entry
    await AppointmentHistory.create({
      appointmentId: appointment.appointmentId,
      appointmentRef: appointment._id,
      applicantName: appointment.applicantName,
      mobileNumber: appointment.mobileNumber,
      reason: appointment.reason,
      sourceLocation: appointment.sourceLocation,
      previousStatus: 'ACTIVE',
      newStatus: 'REJECTED',
      originalQueuePosition: previousPosition,
      adminId: adminUser.id || 'admin',
      adminName: adminUser.name || 'CEO Office',
      rejectionReason: rejectionReasonText,
      remarks,
      actionTimestamp: now
    });

    // Recalculate remaining queue
    const updatedQueue = await recalculateActiveQueue(appointment.officeCode);
    const stats = await getDashboardStats(appointment.officeCode);

    broadcastToAdmin('appointment:rejected', {
      appointmentId,
      appointment,
      activeQueue: updatedQueue,
      stats
    });

    return { appointment, updatedQueue };
  });
};

/**
 * Calculates current real-time dashboard statistics from MongoDB
 */
export const getDashboardStats = async (officeCode = 'zp-ceo-nanded') => {
  const today = getTodayDateIST();

  const [activeCount, completedCount, rejectedCount, totalToday] = await Promise.all([
    Appointment.countDocuments({ officeCode, status: 'ACTIVE' }),
    Appointment.countDocuments({ officeCode, status: 'COMPLETED' }),
    Appointment.countDocuments({ officeCode, status: 'REJECTED' }),
    Appointment.countDocuments({ officeCode, queueDate: today })
  ]);

  return {
    todayTotal: totalToday,
    activeQueue: activeCount,
    completed: completedCount,
    rejected: rejectedCount,
    nextPosition: activeCount + 1
  };
};
