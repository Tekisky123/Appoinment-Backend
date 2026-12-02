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
export const withQueueLock = (fn) => {
  const next = queueLock.then(fn, fn);
  queueLock = next.catch(() => {});
  return next;
};

/**
 * Normalizes a Mongoose Appointment document or plain object into a consistent API DTO
 */
export const formatAppointmentDTO = (app) => {
  if (!app) return null;
  const obj = typeof app.toObject === 'function' ? app.toObject() : app;
  const latestRemark =
    Array.isArray(obj.internalRemarks) && obj.internalRemarks.length > 0
      ? obj.internalRemarks[obj.internalRemarks.length - 1].text
      : '';

  const estimatedTimeFormatted =
    obj.estimatedStartTime && obj.estimatedEndTime
      ? `${obj.estimatedStartTime} – ${obj.estimatedEndTime}`
      : obj.appointmentTime || obj.estimatedTimeFormatted || '';

  return {
    id: obj.appointmentId,
    appointmentId: obj.appointmentId,
    applicantName: obj.applicantName,
    mobileNumber: obj.mobileNumber,
    schoolName: obj.schoolName || '',
    designation: obj.designation || '',
    reason: obj.reason,
    category: obj.category || 'general',
    details: obj.issueDetails,
    issueDetails: obj.issueDetails,
    location: obj.sourceLocation,
    sourceLocation: obj.sourceLocation,
    district: obj.district,
    taluka: obj.taluka,
    isWalkIn: Boolean(obj.isWalkIn),
    queueDate: obj.queueDate,
    queuePosition: obj.currentQueuePosition,
    currentQueuePosition: obj.currentQueuePosition,
    originalQueuePosition: obj.originalQueuePosition,
    bookingTime: obj.bookingTime || '',
    appointmentTime: obj.appointmentTime || estimatedTimeFormatted,
    estimatedStartTime: obj.estimatedStartTime || '',
    estimatedEndTime: obj.estimatedEndTime || '',
    estimatedTimeFormatted,
    extraExtensionMinutes: Number(obj.extraExtensionMinutes || 0),
    status: obj.status,
    submittedAt: obj.submittedAt,
    createdAt: obj.createdAt || obj.submittedAt,
    completedAt: obj.completedAt,
    rejectedAt: obj.rejectedAt,
    rescheduledAt: obj.rescheduledAt,
    expiredAt: obj.expiredAt,
    completedBy: obj.completedBy,
    rejectedBy: obj.rejectedBy,
    rejectionReason: obj.rejectionReason || '',
    rescheduledBy: obj.rescheduledBy || '',
    rescheduledToDate: obj.rescheduledToDate || '',
    rescheduleMessage: obj.rescheduleMessage || '',
    adminRemarks: latestRemark,
    remarks: latestRemark,
    internalRemarks: obj.internalRemarks || []
  };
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
 * Generates a guaranteed unique annual appointmentId (ZP-YYYY-XXXX) without daily collisions
 */
const getNextUniqueAppointmentId = async (officeCode, currentYear) => {
  const annualCounterId = `annual_${officeCode}_${currentYear}`;

  const counterDoc = await Counter.findById(annualCounterId);
  if (!counterDoc) {
    const prefix = `ZP-${currentYear}-`;
    const latest = await Appointment.find({
      appointmentId: { $regex: `^${prefix}\\d+$` }
    })
      .select('appointmentId')
      .sort({ appointmentId: -1 })
      .limit(20);

    let maxSeq = 0;
    for (const item of latest) {
      const numPart = parseInt(item.appointmentId.replace(prefix, ''), 10);
      if (!Number.isNaN(numPart) && numPart < 9000 && numPart > maxSeq) {
        maxSeq = numPart;
      }
    }

    try {
      await Counter.create({ _id: annualCounterId, seq: maxSeq });
    } catch (_) {
      // Ignore duplicate race on creation
    }
  }

  let seq = await Counter.getNextSequence(annualCounterId);
  let appointmentId = `ZP-${currentYear}-${String(seq).padStart(4, '0')}`;

  while (await Appointment.exists({ appointmentId })) {
    seq = await Counter.getNextSequence(annualCounterId);
    appointmentId = `ZP-${currentYear}-${String(seq).padStart(4, '0')}`;
  }

  return appointmentId;
};

/**
 * Recalculates live FIFO queue positions and estimated times for all active appointments
 */
export const recalculateActiveQueue = async (officeCode = 'zp-ceo-nanded', options = {}) => {
  const { justAdvancedAt = null } = options;
  const settings = await getOfficeSettings(officeCode);

  const activeAppointments = await Appointment.find({
    officeCode,
    status: 'ACTIVE'
  }).sort({ queueDate: 1, queueSequence: 1, submittedAt: 1, createdAt: 1 });

  if (activeAppointments.length === 0) {
    const stats = await getDashboardStats(officeCode);
    broadcastQueueUpdated({ activeQueue: [], stats });
    return [];
  }

  const bulkOps = [];
  const updatedQueue = [];
  const slotDuration = settings.appointmentDurationMinutes || 20;

  const now = new Date();
  const nowParts = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: 'numeric',
    hour12: false
  }).formatToParts(now);

  const h = parseInt(nowParts.find((p) => p.type === 'hour')?.value || '15', 10) % 24;
  const m = parseInt(nowParts.find((p) => p.type === 'minute')?.value || '25', 10);
  const currentISTMinutes = h * 60 + m;

  for (let i = 0; i < activeAppointments.length; i++) {
    const app = activeAppointments[i];
    const newPosition = i + 1;

    const originalTime = app.submittedAt || app.createdAt || new Date();
    const fallbackBookingTime = formatTimeIST(originalTime);
    const bookingTime = app.bookingTime || fallbackBookingTime;
    let extraMins = Number(app.extraExtensionMinutes || 0);

    let finalStartTime;
    let finalEndTime;

    if (i === 0) {
      if (justAdvancedAt) {
        finalStartTime = formatTimeIST(justAdvancedAt);
      } else if (app.estimatedStartTime) {
        finalStartTime = app.estimatedStartTime;
      } else {
        const { startTime } = formatTimeRangeFromDate(originalTime, slotDuration);
        finalStartTime = startTime;
      }

      const startMin = parseTimeToMinutes(finalStartTime);
      let endMin = startMin + slotDuration + extraMins;

      if (currentISTMinutes >= endMin) {
        const neededBuffer = Math.max(endMin + 5, currentISTMinutes + 5);
        extraMins += neededBuffer - endMin;
        endMin = neededBuffer;
      } else if (endMin - currentISTMinutes <= 1 && endMin > currentISTMinutes) {
        extraMins += 5;
        endMin += 5;
      }

      finalEndTime = formatMinutesTo12h(endMin);
    } else {
      const previousApp = updatedQueue[i - 1];
      finalStartTime = previousApp.estimatedEndTime;
      const startMin = parseTimeToMinutes(finalStartTime);
      const endMin = startMin + slotDuration + extraMins;
      finalEndTime = formatMinutesTo12h(endMin);
    }

    const formattedWindow = `${finalStartTime} – ${finalEndTime}`;

    bulkOps.push({
      updateOne: {
        filter: { _id: app._id },
        update: {
          $set: {
            currentQueuePosition: newPosition,
            bookingTime,
            appointmentTime: formattedWindow,
            estimatedStartTime: finalStartTime,
            estimatedEndTime: finalEndTime,
            extraExtensionMinutes: extraMins
          }
        }
      }
    });

    const dto = formatAppointmentDTO({
      ...app.toObject(),
      currentQueuePosition: newPosition,
      bookingTime,
      appointmentTime: formattedWindow,
      estimatedStartTime: finalStartTime,
      estimatedEndTime: finalEndTime,
      extraExtensionMinutes: extraMins
    });
    updatedQueue.push(dto);

    broadcastAppointmentUpdated(app.appointmentId, {
      appointmentId: app.appointmentId,
      queuePosition: newPosition,
      bookingTime,
      appointmentTime: formattedWindow,
      estimatedStartTime: finalStartTime,
      estimatedEndTime: finalEndTime,
      estimatedTimeFormatted: formattedWindow
    });
  }

  if (bulkOps.length > 0) {
    await Appointment.bulkWrite(bulkOps);
  }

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
  officeCode = 'zp-ceo-nanded',
  isWalkIn = false,
  allowWhenOffline = false,
  pushSubscription = null
}) => {
  return withQueueLock(async () => {
    const settings = await getOfficeSettings(officeCode);
    if (!allowWhenOffline && settings.availabilityStatus !== 'ONLINE') {
      const error = new Error('Office is currently offline. Appointments cannot be registered.');
      error.statusCode = 403;
      error.code = 'OFFICE_OFFLINE';
      throw error;
    }

    const queueDate = getTodayDateIST();
    const currentYear = parseInt(queueDate.slice(0, 4), 10) || new Date().getFullYear();

    const activeCount = await Appointment.countDocuments({
      officeCode,
      status: 'ACTIVE'
    });

    if (settings.maxDailyQueue && activeCount >= settings.maxDailyQueue) {
      const error = new Error(
        `Daily queue limit (${settings.maxDailyQueue}) reached. Please try again tomorrow.`
      );
      error.statusCode = 429;
      error.code = 'QUEUE_FULL';
      throw error;
    }

    const dailyCounterId = `seq_${officeCode}_${queueDate}`;
    const [seqNumber, appointmentId] = await Promise.all([
      Counter.getNextSequence(dailyCounterId),
      getNextUniqueAppointmentId(officeCode, currentYear)
    ]);

    const trackingToken = generateTrackingToken();
    const newQueuePosition = activeCount + 1;

    const now = new Date();
    const slotDuration = settings.appointmentDurationMinutes || 20;
    const { startTime, endTime } = formatTimeRangeFromDate(now, slotDuration);
    const bookingTime = startTime;
    const appointmentTime = startTime;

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
      isWalkIn,
      queueDate,
      queueSequence: seqNumber,
      currentQueuePosition: newQueuePosition,
      originalQueuePosition: newQueuePosition,
      bookingTime,
      appointmentTime,
      estimatedStartTime: startTime,
      estimatedEndTime: endTime,
      submittedAt: now,
      status: 'ACTIVE',
      ...(pushSubscription && pushSubscription.endpoint
        ? { pushSubscription }
        : {})
    });

    const activeQueue = await recalculateActiveQueue(officeCode);
    const stats = await getDashboardStats(officeCode);
    const dto =
      activeQueue.find((a) => a.appointmentId === appointmentId) ||
      formatAppointmentDTO(newAppointment);

    // If citizen landed directly at Token #1, trigger immediate turn notification
    if (dto.queuePosition === 1) {
      await notifyFirstInQueueTurn(activeQueue, true);
    }

    broadcastToAdmin('appointment:new', {
      appointment: dto,
      activeQueue,
      stats
    });

    return {
      appointment: dto,
      trackingToken,
      bookingTime: dto.bookingTime,
      appointmentTime: dto.appointmentTime,
      estimatedStartTime: dto.estimatedStartTime,
      estimatedEndTime: dto.estimatedEndTime,
      estimatedTimeFormatted: dto.estimatedTimeFormatted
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
    const cleanRemarks = (remarks || '').trim();

    appointment.status = 'COMPLETED';
    appointment.completedAt = now;
    appointment.completedBy = adminUser.name || 'CEO Office';
    appointment.currentQueuePosition = null;
    if (cleanRemarks) {
      appointment.internalRemarks.push({
        text: cleanRemarks,
        author: adminUser.name || 'CEO Office',
        timestamp: now
      });
    }
    await appointment.save();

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
      newStatus: 'COMPLETED',
      originalQueuePosition: previousPosition,
      adminId: adminUser.id || adminUser._id?.toString() || 'admin',
      adminName: adminUser.name || 'CEO Office',
      remarks: cleanRemarks,
      actionTimestamp: now
    });

    const updatedQueue = await recalculateActiveQueue(appointment.officeCode, { justAdvancedAt: now });
    const stats = await getDashboardStats(appointment.officeCode);
    const dto = formatAppointmentDTO(appointment);

    await sendPushToAppointment(appointment, {
      type: 'COMPLETED',
      title: 'जिल्हा परिषद नांदेड | भेट पूर्ण झाली आहे',
      body: `${appointment.applicantName} (${appointment.appointmentId}) — आपली सीईओ कार्यालयातील भेट पूर्ण झाली आहे. धन्यवाद.`,
      requireInteraction: false
    });

    await notifyFirstInQueueTurn(updatedQueue, true);

    broadcastToAdmin('appointment:completed', {
      appointmentId,
      appointment: dto,
      activeQueue: updatedQueue,
      stats
    });

    return { appointment: dto, updatedQueue, stats };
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
    const rejectionReasonText = (reason || '').trim() || 'Jurisdiction / Incomplete Documentation';
    const cleanRemarks = (remarks || '').trim();

    appointment.status = 'REJECTED';
    appointment.rejectedAt = now;
    appointment.rejectedBy = adminUser.name || 'CEO Office';
    appointment.rejectionReason = rejectionReasonText;
    appointment.currentQueuePosition = null;
    if (cleanRemarks) {
      appointment.internalRemarks.push({
        text: cleanRemarks,
        author: adminUser.name || 'CEO Office',
        timestamp: now
      });
    }
    await appointment.save();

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
      newStatus: 'REJECTED',
      originalQueuePosition: previousPosition,
      adminId: adminUser.id || adminUser._id?.toString() || 'admin',
      adminName: adminUser.name || 'CEO Office',
      rejectionReason: rejectionReasonText,
      remarks: cleanRemarks,
      actionTimestamp: now
    });

    const updatedQueue = await recalculateActiveQueue(appointment.officeCode, { justAdvancedAt: now });
    const stats = await getDashboardStats(appointment.officeCode);
    const dto = formatAppointmentDTO(appointment);

    await sendPushToAppointment(appointment, {
      type: 'REJECTED',
      title: 'जिल्हा परिषद नांदेड | भेट स्थिती अद्ययावत',
      body: `${appointment.appointmentId} — आपली भेट विनंती नाकारण्यात आली आहे. कारण: ${rejectionReasonText}`,
      requireInteraction: false
    });

    await notifyFirstInQueueTurn(updatedQueue, true);

    broadcastToAdmin('appointment:rejected', {
      appointmentId,
      appointment: dto,
      activeQueue: updatedQueue,
      stats
    });

    return { appointment: dto, updatedQueue, stats };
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
    const cleanRemarks = (remarks || '').trim();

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
      (rescheduleMessage || '').trim() ||
      'आज आपली भेट होऊ शकली नाही. कृपया उद्या भेटण्यासाठी यावे. धन्यवाद. / Your appointment could not be completed today. Kindly visit tomorrow. Thank you.';

    appointment.status = 'RESCHEDULED';
    appointment.rescheduledAt = now;
    appointment.rescheduledBy = adminUser.name || 'CEO Office';
    appointment.rescheduledToDate = targetDate;
    appointment.rescheduleMessage = defaultMsg;
    appointment.currentQueuePosition = null;

    if (cleanRemarks) {
      appointment.internalRemarks.push({
        text: cleanRemarks,
        author: adminUser.name || 'CEO Office',
        timestamp: now
      });
    }
    await appointment.save();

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
      adminId: adminUser.id || adminUser._id?.toString() || 'admin',
      adminName: adminUser.name || 'CEO Office',
      rescheduledToDate: targetDate,
      rescheduleMessage: defaultMsg,
      remarks: cleanRemarks,
      actionTimestamp: now
    });

    const updatedQueue = await recalculateActiveQueue(appointment.officeCode, { justAdvancedAt: now });
    const stats = await getDashboardStats(appointment.officeCode);
    const dto = formatAppointmentDTO(appointment);

    await sendPushToAppointment(appointment, {
      type: 'RESCHEDULED',
      title: 'जिल्हा परिषद नांदेड | भेट उद्यासाठी पुनर्नियोजित',
      body: `आज आपली भेट होऊ शकली नाही. कृपया ${targetDate} रोजी भेटण्यासाठी यावे. धन्यवाद.`
    });

    await notifyFirstInQueueTurn(updatedQueue, true);

    broadcastToAdmin('appointment:rescheduled', {
      appointmentId,
      appointment: dto,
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

    return { appointment: dto, updatedQueue, stats };
  });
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
    const dto = activeQueue.find((a) => a.appointmentId === appointmentId) || formatAppointmentDTO(appointment);

    broadcastAppointmentUpdated(appointmentId, {
      appointmentId,
      queuePosition: dto.currentQueuePosition,
      bookingTime: dto.bookingTime,
      appointmentTime: dto.appointmentTime,
      estimatedStartTime: dto.estimatedStartTime,
      estimatedEndTime: dto.estimatedEndTime,
      estimatedTimeFormatted: dto.estimatedTimeFormatted
    });

    return { appointment: dto, updatedQueue: activeQueue, stats };
  });
};

/**
 * Notifies Token #1 via Socket.IO + Web Push when turn time arrives or queue advances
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
    const h = parseInt(nowParts.find((p) => p.type === 'hour')?.value || '0', 10) % 24;
    const m = parseInt(nowParts.find((p) => p.type === 'minute')?.value || '0', 10);
    const currentISTMinutes = h * 60 + m;
    const startMin = parseTimeToMinutes(first.estimatedStartTime);

    const timeReached = !Number.isNaN(startMin) && currentISTMinutes >= startMin;
    if (!forceTrigger && !timeReached) return;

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
      type: 'YOUR_TURN',
      title: 'आपला भेट क्रमांक आला आहे! (Your Turn Has Arrived)',
      body: `${doc.applicantName} (${doc.appointmentId}) — आपली भेटीची वेळ (${first.estimatedStartTime}) आली आहे. कृपया सीईओ कार्यालयात यावे.`,
      requireInteraction: true
    });

    doc.lastTurnAlertSentAt = now;
    await doc.save();
  } catch (err) {
    console.error('[Turn Notification Error]', err.message);
  }
};

/**
 * 1-Minute Queue Cron Job: recalculates active slots/overtime and sends turn alerts
 */
export const runOneMinuteQueueCron = async (officeCode = 'zp-ceo-nanded') => {
  return withQueueLock(async () => {
    const updatedQueue = await recalculateActiveQueue(officeCode);
    await notifyFirstInQueueTurn(updatedQueue, false);
    return updatedQueue;
  });
};

/**
 * Calculates current real-time dashboard statistics from MongoDB
 */
export const getDashboardStats = async (officeCode = 'zp-ceo-nanded') => {
  const today = getTodayDateIST();

  const [activeCount, completedCount, rejectedCount, rescheduledCount, expiredCount, totalToday] =
    await Promise.all([
      Appointment.countDocuments({ officeCode, status: 'ACTIVE' }),
      Appointment.countDocuments({ officeCode, status: 'COMPLETED' }),
      Appointment.countDocuments({ officeCode, status: 'REJECTED' }),
      Appointment.countDocuments({ officeCode, status: 'RESCHEDULED' }),
      Appointment.countDocuments({ officeCode, status: 'EXPIRED' }),
      Appointment.countDocuments({ officeCode, queueDate: today })
    ]);

  return {
    todayTotal: totalToday,
    activeQueue: activeCount,
    completed: completedCount,
    rejected: rejectedCount,
    rescheduled: rescheduledCount,
    expired: expiredCount,
    nextPosition: activeCount + 1
  };
};
