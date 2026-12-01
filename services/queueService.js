import { Appointment } from '../models/Appointment.js';
import { AppointmentHistory } from '../models/AppointmentHistory.js';
import { OfficeSetting } from '../models/OfficeSetting.js';
import { Counter } from '../models/Counter.js';
import {
  getTodayDateIST,
  formatTimeIST,
  formatTimeRangeFromDate,
  parseTimeToMinutes,
  formatMinutesTo12h,
  extendSlotTimeByMinutes
} from '../utils/timeUtils.js';
import { generateTrackingToken } from '../utils/tokenUtils.js';
import {
  broadcastToAdmin,
  broadcastQueueUpdated,
  broadcastAppointmentUpdated,
  broadcastTurnArrived
} from './socketService.js';
import { sendPushToAppointment } from './pushService.js';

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
export const recalculateActiveQueue = async (officeCode = 'zp-ceo-nanded', options = {}) => {
  const { justAdvancedAt = null } = options;
  const settings = await getOfficeSettings(officeCode);
  const queueDate = getTodayDateIST();

  // Find all active appointments sorted by queue sequence (strict FIFO: oldest arrival first)
  const activeAppointments = await Appointment.find({
    officeCode,
    status: 'ACTIVE'
  }).sort({ queueSequence: 1, submittedAt: 1, createdAt: 1 });

  if (activeAppointments.length === 0) {
    const stats = await getDashboardStats(officeCode);
    broadcastQueueUpdated({ activeQueue: [], stats });
    return [];
  }

  const bulkOps = [];
  const updatedQueue = [];
  const slotDuration = settings.appointmentDurationMinutes || 20;

  // Real-time IST clock
  const now = new Date();
  const nowParts = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: 'numeric',
    hour12: false
  }).formatToParts(now);

  const h = parseInt(nowParts.find(p => p.type === 'hour')?.value || '15', 10);
  const m = parseInt(nowParts.find(p => p.type === 'minute')?.value || '25', 10);
  const currentISTMinutes = h * 60 + m;

  for (let i = 0; i < activeAppointments.length; i++) {
    const app = activeAppointments[i];
    const newPosition = i + 1;

    // Preserve the original booking/arrival timestamp permanently! Never overwrite with hardcoded opening hours.
    const originalTime = app.submittedAt || app.createdAt || new Date();
    const fallbackBookingTime = formatTimeIST(originalTime);
    const bookingTime = app.bookingTime || fallbackBookingTime;
    let extraMins = Number(app.extraExtensionMinutes || 0);

    let finalStartTime;
    let finalEndTime;

    if (i === 0) {
      // Token #1 (Currently Serving in CEO Cabin)
      if (justAdvancedAt) {
        // Requirement 2: Previous appointment was completed early or on time (e.g. at 2:20 PM).
        // The newly promoted appointment starts RIGHT NOW at 2:20 PM!
        finalStartTime = formatTimeIST(justAdvancedAt);
      } else if (app.estimatedStartTime) {
        finalStartTime = app.estimatedStartTime;
      } else {
        const { startTime } = formatTimeRangeFromDate(originalTime, slotDuration);
        finalStartTime = startTime;
      }

      let startMin = parseTimeToMinutes(finalStartTime);
      let endMin = startMin + slotDuration + extraMins;

      // Requirement 1: If currently serving appointment is still active and time has reached/exceeded end time
      // (or is within 1 minute of ending), add 5 minutes to its time! (e.g., 2:30 + 5 = 2:35)
      if (currentISTMinutes >= endMin) {
        const neededBuffer = Math.max(endMin + 5, currentISTMinutes + 5);
        extraMins += (neededBuffer - endMin);
        endMin = neededBuffer;
      } else if (endMin - currentISTMinutes <= 1 && endMin > currentISTMinutes) {
        extraMins += 5;
        endMin += 5;
      }

      finalEndTime = formatMinutesTo12h(endMin);
    } else {
      // Token #2, Token #3, etc. (Waiting in queue)
      // Chain start time directly from preceding appointment's end time!
      const previousApp = updatedQueue[i - 1];
      finalStartTime = previousApp.estimatedEndTime;
      const startMin = parseTimeToMinutes(finalStartTime);
      const endMin = startMin + slotDuration + extraMins;
      finalEndTime = formatMinutesTo12h(endMin);
    }

    const formattedWindow = `${finalStartTime} – ${finalEndTime}`;

    // Update the FIFO queue position & adjusted slot in DB.
    bulkOps.push({
      updateOne: {
        filter: { _id: app._id },
        update: {
          $set: {
            currentQueuePosition: newPosition,
            bookingTime: bookingTime,
            appointmentTime: formattedWindow,
            estimatedStartTime: finalStartTime,
            estimatedEndTime: finalEndTime,
            extraExtensionMinutes: extraMins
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
      bookingTime: bookingTime,
      appointmentTime: formattedWindow,
      estimatedStartTime: finalStartTime,
      estimatedEndTime: finalEndTime,
      estimatedTimeFormatted: formattedWindow,
      extraExtensionMinutes: extraMins,
      submittedAt: app.submittedAt,
      createdAt: app.createdAt || app.submittedAt
    };
    updatedQueue.push(updatedApp);

    // Notify public client for this specific appointment
    broadcastAppointmentUpdated(app.appointmentId, {
      appointmentId: app.appointmentId,
      queuePosition: newPosition,
      bookingTime: bookingTime,
      appointmentTime: formattedWindow,
      estimatedStartTime: finalStartTime,
      estimatedEndTime: finalEndTime,
      estimatedTimeFormatted: formattedWindow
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
  schoolName = '',
  designation = '',
  reason,
  category = 'general',
  issueDetails = '',
  sourceLocation = '',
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

    // 5. Determine new queue position
    const activeCount = await Appointment.countDocuments({
      officeCode,
      status: 'ACTIVE'
    });
    const newQueuePosition = activeCount + 1;

    // 6. Record the actual real-time booking/arrival timestamp in IST!
    const now = new Date();
    const slotDuration = settings.appointmentDurationMinutes || 20;
    const { startTime, endTime, estimatedWindow } = formatTimeRangeFromDate(now, slotDuration);
    const bookingTime = startTime; // Actual real booking time e.g. "02:50 PM"
    const appointmentTime = startTime;

    // 7. Save appointment to MongoDB with permanent arrival/booking timestamps
    const newAppointment = await Appointment.create({
      appointmentId,
      trackingToken,
      officeCode,
      applicantName: applicantName.trim(),
      mobileNumber: mobileNumber.trim(),
      schoolName: (schoolName || '').trim(),
      designation: (designation || '').trim(),
      reason: reason.trim(),
      category,
      issueDetails: (issueDetails || reason || '').trim(),
      sourceLocation: (sourceLocation || village || 'Nanded').trim(),
      district,
      taluka,
      village,
      preferredDate,
      submissionLanguage,
      queueDate,
      queueSequence: seqNumber,
      currentQueuePosition: newQueuePosition,
      originalQueuePosition: newQueuePosition,
      bookingTime,
      appointmentTime,
      estimatedStartTime: startTime,
      estimatedEndTime: endTime,
      submittedAt: now,
      status: 'ACTIVE'
    });

    // 8. Trigger real-time updates via Socket.IO
    const activeQueue = await recalculateActiveQueue(officeCode);
    const stats = await getDashboardStats(officeCode);

    broadcastToAdmin('appointment:new', {
      appointment: {
        ...newAppointment.toObject(),
        id: newAppointment.appointmentId,
        schoolName: newAppointment.schoolName,
        designation: newAppointment.designation,
        location: newAppointment.sourceLocation,
        details: newAppointment.issueDetails,
        bookingTime,
        appointmentTime,
        estimatedStartTime: startTime,
        estimatedEndTime: endTime,
        estimatedTimeFormatted: `${startTime} – ${endTime}`
      },
      activeQueue,
      stats
    });

    return {
      appointment: newAppointment,
      trackingToken,
      bookingTime,
      appointmentTime,
      estimatedStartTime: startTime,
      estimatedEndTime: endTime,
      estimatedTimeFormatted: `${startTime} – ${endTime}`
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

    // Recalculate remaining queue with completion timestamp
    const updatedQueue = await recalculateActiveQueue(appointment.officeCode, { justAdvancedAt: now });
    const stats = await getDashboardStats(appointment.officeCode);

    // Automatically alert the newly promoted next citizen (Token #1)
    await notifyFirstInQueueTurn(updatedQueue, true);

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

    // Recalculate remaining queue with completion timestamp
    const updatedQueue = await recalculateActiveQueue(appointment.officeCode, { justAdvancedAt: now });
    const stats = await getDashboardStats(appointment.officeCode);

    // Automatically alert the newly promoted next citizen (Token #1)
    await notifyFirstInQueueTurn(updatedQueue, true);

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
 * Reschedules an appointment to tomorrow or a specified date, records in history,
 * notifies the user automatically, and advances the FIFO queue
 */
export const rescheduleAppointmentById = async (
  appointmentId,
  adminUser = {},
  { rescheduledToDate = '', rescheduleMessage = '', remarks = '' } = {}
) => {
  return withQueueLock(async () => {
    const appointment = await Appointment.findOne({ appointmentId, status: 'ACTIVE' });
    if (!appointment) {
      const error = new Error(`Active appointment ${appointmentId} not found.`);
      error.statusCode = 404;
      throw error;
    }

    const previousPosition = appointment.currentQueuePosition;
    const now = new Date();

    // Default visit date to tomorrow in IST if not explicitly supplied
    let targetDate = rescheduledToDate;
    if (!targetDate) {
      const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      });
      targetDate = formatter.format(tomorrow);
    }

    const defaultMsg =
      rescheduleMessage ||
      'आज आपली भेट होऊ शकली नाही. कृपया उद्या भेटण्यासाठी यावे. धन्यवाद. / Your appointment could not be completed today. Kindly visit tomorrow. Thank you.';

    // Update appointment status to RESCHEDULED
    appointment.status = 'RESCHEDULED';
    appointment.rescheduledAt = now;
    appointment.rescheduledBy = adminUser.name || 'CEO Office';
    appointment.rescheduledToDate = targetDate;
    appointment.rescheduleMessage = defaultMsg;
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
      schoolName: appointment.schoolName || '',
      designation: appointment.designation || '',
      reason: appointment.reason,
      sourceLocation: appointment.sourceLocation,
      previousStatus: 'ACTIVE',
      newStatus: 'RESCHEDULED',
      originalQueuePosition: previousPosition,
      adminId: adminUser.id || 'admin',
      adminName: adminUser.name || 'CEO Office',
      rescheduledToDate: targetDate,
      rescheduleMessage: defaultMsg,
      remarks,
      actionTimestamp: now
    });

    // Advance remaining queue
    const updatedQueue = await recalculateActiveQueue(appointment.officeCode, { justAdvancedAt: now });
    const stats = await getDashboardStats(appointment.officeCode);

    // Send Web Push reschedule notification to the rescheduled citizen's phone
    await sendPushToAppointment(appointment, {
      title: 'जिल्हा परिषद नांदेड | भेट उद्यासाठी पुनर्नियोजित',
      body: `आज आपली भेट होऊ शकली नाही. कृपया ${targetDate} रोजी भेटण्यासाठी यावे. धन्यवाद.`
    });

    // Automatically alert the newly promoted next citizen (Token #1)
    await notifyFirstInQueueTurn(updatedQueue, true);

    // Broadcast reschedule to Admin and Public client
    broadcastToAdmin('appointment:rescheduled', {
      appointmentId,
      appointment,
      rescheduledToDate: targetDate,
      rescheduleMessage: defaultMsg,
      activeQueue: updatedQueue,
      stats
    });

    broadcastAppointmentUpdated(appointmentId, {
      appointmentId,
      status: 'RESCHEDULED',
      rescheduledToDate: targetDate,
      rescheduleMessage: defaultMsg,
      queuePosition: null
    });

    return { appointment, updatedQueue, stats };
  });
};

/**
 * Calculates current real-time dashboard statistics from MongoDB
 */
export const getDashboardStats = async (officeCode = 'zp-ceo-nanded') => {
  const today = getTodayDateIST();

  const [activeCount, completedCount, rejectedCount, rescheduledCount, totalToday] = await Promise.all([
    Appointment.countDocuments({ officeCode, status: 'ACTIVE' }),
    Appointment.countDocuments({ officeCode, status: 'COMPLETED' }),
    Appointment.countDocuments({ officeCode, status: 'REJECTED' }),
    Appointment.countDocuments({ officeCode, status: 'RESCHEDULED' }),
    Appointment.countDocuments({ officeCode, queueDate: today })
  ]);

  return {
    todayTotal: totalToday,
    activeQueue: activeCount,
    completed: completedCount,
    rejected: rejectedCount,
    rescheduled: rescheduledCount,
    nextPosition: activeCount + 1
  };
};

/**
 * Extends the scheduled appointment time by specified minutes (e.g. +5 minutes)
 */
export const extendAppointmentTimeById = async (appointmentId, addMinutes = 5) => {
  return withQueueLock(async () => {
    const appointment = await Appointment.findOne({ appointmentId, status: 'ACTIVE' });
    if (!appointment) {
      const error = new Error(`Active appointment ${appointmentId} not found.`);
      error.statusCode = 404;
      throw error;
    }

    const currentExtra = Number(appointment.extraExtensionMinutes || 0) + Number(addMinutes);
    appointment.extraExtensionMinutes = currentExtra;

    const { startTime, endTime, estimatedWindow } = extendSlotTimeByMinutes(
      appointment.estimatedStartTime,
      appointment.estimatedEndTime,
      addMinutes
    );

    appointment.estimatedStartTime = startTime;
    appointment.estimatedEndTime = endTime;
    appointment.appointmentTime = estimatedWindow;
    await appointment.save();

    const activeQueue = await recalculateActiveQueue(appointment.officeCode);
    const stats = await getDashboardStats(appointment.officeCode);

    broadcastAppointmentUpdated(appointmentId, {
      appointmentId,
      queuePosition: appointment.currentQueuePosition,
      bookingTime: appointment.bookingTime,
      appointmentTime: estimatedWindow,
      estimatedStartTime: startTime,
      estimatedEndTime: endTime,
      estimatedTimeFormatted: estimatedWindow
    });

    return { appointment, updatedQueue: activeQueue, stats };
  });
};

/**
 * Helper: Notifies Token #1 via Socket.IO + Web Push (for locked screens / closed tabs)
 * Triggered immediately when admin finishes previous appointment, or by 1-minute cron when turn time arrives.
 */
export const notifyFirstInQueueTurn = async (updatedQueue = [], forceTrigger = false) => {
  try {
    if (!Array.isArray(updatedQueue) || updatedQueue.length === 0) return;
    const first = updatedQueue[0];
    if (!first || !first.appointmentId) return;

    const doc = await Appointment.findOne({ appointmentId: first.appointmentId, status: 'ACTIVE' });
    if (!doc) return;

    const now = new Date();
    const nowParts = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      minute: 'numeric',
      hour12: false
    }).formatToParts(now);
    const h = parseInt(nowParts.find(p => p.type === 'hour')?.value || '0', 10);
    const m = parseInt(nowParts.find(p => p.type === 'minute')?.value || '0', 10);
    const currentISTMinutes = h * 60 + m;
    const startMin = parseTimeToMinutes(first.estimatedStartTime);

    const timeReached = !isNaN(startMin) && currentISTMinutes >= startMin;
    if (!forceTrigger && !timeReached) return;

    // Prevent duplicate cron alerts within 10 minutes unless forced by admin completion
    if (!forceTrigger && doc.lastTurnAlertSentAt) {
      const elapsedMs = now.getTime() - new Date(doc.lastTurnAlertSentAt).getTime();
      if (elapsedMs < 10 * 60 * 1000) return;
    }

    const turnData = {
      appointmentId: doc.appointmentId,
      queuePosition: 1,
      estimatedStartTime: first.estimatedStartTime,
      estimatedEndTime: first.estimatedEndTime,
      estimatedTimeFormatted: first.estimatedTimeFormatted,
      message: 'आपला भेट क्रमांक आला आहे! कृपया सीईओ कार्यालयात यावे.'
    };

    broadcastTurnArrived(doc.appointmentId, turnData);

    await sendPushToAppointment(doc, {
      title: 'आपला भेट क्रमांक आला आहे! (Your Turn Has Arrived)',
      body: `${doc.applicantName} (${doc.appointmentId}) — आपली भेटीची वेळ (${first.estimatedStartTime}) आली आहे. कृपया सीईओ कार्यालयात यावे.`
    });

    doc.lastTurnAlertSentAt = now;
    await doc.save();
  } catch (err) {
    console.error('[Turn Notification Error]', err.message);
  }
};

/**
 * 1-Minute Queue Cron Job:
 * 1. Recalculates active queue slots & overtime extensions
 * 2. Sends live turn arrival alert to Token #1 if their scheduled meeting time has arrived
 */
export const runOneMinuteQueueCron = async (officeCode = 'zp-ceo-nanded') => {
  return withQueueLock(async () => {
    const updatedQueue = await recalculateActiveQueue(officeCode);
    await notifyFirstInQueueTurn(updatedQueue, false);
    return updatedQueue;
  });
};
