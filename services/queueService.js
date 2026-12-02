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
 * Computes reverse countdown seconds and automatic +5 min overtime extensions
 * based on Token #1's servingStartedAt timestamp and admin-configured slot duration.
 */
export const computeQueueWaitInfo = (
  position,
  servingStartedAt,
  slotDurationMinutes = 15,
  nowDate = new Date()
) => {
  const slotSec = Math.max(5, Number(slotDurationMinutes) || 15) * 60;
  if (!position || position < 1) {
    return {
      waitSeconds: 0,
      sessionRemainingSeconds: 0,
      overtimeMinutes: 0
    };
  }

  const startedMs = servingStartedAt ? new Date(servingStartedAt).getTime() : nowDate.getTime();
  const elapsedSec = Math.max(0, Math.floor((nowDate.getTime() - startedMs) / 1000));

  let token1RemainingSec;
  let overtimeMinutes = 0;

  if (elapsedSec < slotSec) {
    token1RemainingSec = slotSec - elapsedSec;
  } else {
    const overtimeBlocks = Math.floor((elapsedSec - slotSec) / 300) + 1;
    overtimeMinutes = overtimeBlocks * 5;
    token1RemainingSec = slotSec + overtimeBlocks * 300 - elapsedSec;
  }

  if (position === 1) {
    return {
      waitSeconds: 0,
      sessionRemainingSeconds: token1RemainingSec,
      overtimeMinutes
    };
  }

  return {
    waitSeconds: token1RemainingSec + (position - 2) * slotSec,
    sessionRemainingSeconds: token1RemainingSec,
    overtimeMinutes
  };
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
    servingStartedAt: obj.servingStartedAt || null,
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
  let settings = await OfficeSetting.findOne({ officeCode }).lean();
  if (!settings) {
    const created = await OfficeSetting.create({
      officeCode,
      officeName: 'Zilla Parishad Nanded - CEO Office',
      officeNameMr: 'जिल्हा परिषद नांदेड - मुख्य कार्यकारी अधिकारी कार्यालय',
      availabilityStatus: 'ONLINE',
      appointmentDurationMinutes: 15,
      openingTime: '14:00',
      closingTime: '17:30'
    });
    settings = created.toObject();
  }
  return settings;
};

/**
 * Generates a guaranteed unique annual appointmentId (ZP-YYYY-XXXX) without daily collisions
 */
const getNextUniqueAppointmentId = async (officeCode, currentYear) => {
  const annualCounterId = `annual_${officeCode}_${currentYear}`;

  const counterDoc = await Counter.findById(annualCounterId).lean();
  if (!counterDoc) {
    const prefix = `ZP-${currentYear}-`;
    const latest = await Appointment.find({
      appointmentId: { $regex: `^${prefix}\\d+$` }
    })
      .select('appointmentId')
      .sort({ appointmentId: -1 })
      .limit(20)
      .lean();

    let maxSeq = 0;
    for (const item of latest) {
      const numPart = parseInt(item.appointmentId.replace(prefix, ''), 10);
      if (!Number.isNaN(numPart) && numPart < 9000 && numPart > maxSeq) {
        maxSeq = numPart;
      }
    }

    try {
      await Counter.create({ _id: annualCounterId, seq: maxSeq });
    } catch {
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
 * Recalculates live FIFO queue positions, servingStartedAt, and wait windows
 */
export const recalculateActiveQueue = async (officeCode = 'zp-ceo-nanded', options = {}) => {
  const { justAdvancedAt = null } = options;
  const settings = await getOfficeSettings(officeCode);

  const activeAppointments = await Appointment.find({
    officeCode,
    status: 'ACTIVE'
  })
    .sort({ queueDate: 1, queueSequence: 1, submittedAt: 1, createdAt: 1 })
    .lean();

  if (activeAppointments.length === 0) {
    const stats = await getDashboardStats(officeCode);
    broadcastQueueUpdated({ activeQueue: [], stats });
    return [];
  }

  const bulkOps = [];
  const updatedQueue = [];
  const slotDuration = Number(settings.appointmentDurationMinutes) || 15;
  const now = new Date();

  const firstApp = activeAppointments[0];
  const token1Start = justAdvancedAt
    ? new Date(justAdvancedAt)
    : firstApp.servingStartedAt
    ? new Date(firstApp.servingStartedAt)
    : new Date(firstApp.submittedAt || firstApp.createdAt || now);

  for (let i = 0; i < activeAppointments.length; i++) {
    const app = activeAppointments[i];
    const newPosition = i + 1;
    const waitInfo = computeQueueWaitInfo(newPosition, token1Start, slotDuration, now);

    const targetServingStartedAt = i === 0 ? token1Start : null;
    const targetExtra = i === 0 ? waitInfo.overtimeMinutes : 0;

    // Keep lightweight formatted window strings synced for internal records
    const originalTime = app.submittedAt || app.createdAt || now;
    const bookingTime = app.bookingTime || formatTimeIST(originalTime);
    const estStart = formatMinutesTo12h(
      parseTimeToMinutes(formatTimeIST(now)) + Math.ceil(waitInfo.waitSeconds / 60)
    );
    const estEnd = formatMinutesTo12h(
      parseTimeToMinutes(estStart) + slotDuration + targetExtra
    );
    const formattedWindow = `${estStart} – ${estEnd}`;

    const positionChanged = app.currentQueuePosition !== newPosition;
    const startChanged =
      i === 0
        ? !app.servingStartedAt ||
          Math.abs(new Date(app.servingStartedAt).getTime() - token1Start.getTime()) > 500
        : Boolean(app.servingStartedAt);
    const extraChanged = Number(app.extraExtensionMinutes || 0) !== targetExtra;

    if (positionChanged || startChanged || extraChanged) {
      bulkOps.push({
        updateOne: {
          filter: { _id: app._id },
          update: {
            $set: {
              currentQueuePosition: newPosition,
              servingStartedAt: targetServingStartedAt,
              bookingTime,
              appointmentTime: formattedWindow,
              estimatedStartTime: estStart,
              estimatedEndTime: estEnd,
              extraExtensionMinutes: targetExtra
            }
          }
        }
      });
    }

    const dto = {
      ...formatAppointmentDTO({
        ...app,
        currentQueuePosition: newPosition,
        servingStartedAt: targetServingStartedAt,
        bookingTime,
        appointmentTime: formattedWindow,
        estimatedStartTime: estStart,
        estimatedEndTime: estEnd,
        extraExtensionMinutes: targetExtra
      }),
      slotDurationMinutes: slotDuration,
      waitSeconds: waitInfo.waitSeconds,
      overtimeMinutes: waitInfo.overtimeMinutes,
      servingStartedAt: token1Start.toISOString(),
      serverTime: now.toISOString()
    };
    updatedQueue.push(dto);

    if (positionChanged || startChanged || extraChanged) {
      broadcastAppointmentUpdated(app.appointmentId, {
        appointmentId: app.appointmentId,
        queuePosition: newPosition,
        servingStartedAt: token1Start.toISOString(),
        slotDurationMinutes: slotDuration,
        waitSeconds: waitInfo.waitSeconds,
        overtimeMinutes: waitInfo.overtimeMinutes,
        serverTime: now.toISOString()
      });
    }
  }

  if (bulkOps.length > 0) {
    await Appointment.bulkWrite(bulkOps);
  }

  const stats = await getDashboardStats(officeCode);
  broadcastQueueUpdated({ activeQueue: updatedQueue, stats });

  return updatedQueue;
};

/**
 * Registers a new citizen appointment atomically with idempotency protection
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
  pushSubscription = null,
  clientRequestId = ''
}) => {
  return withQueueLock(async () => {
    const cleanMobile = mobileNumber.trim();
    const cleanReqId = String(clientRequestId || '').trim();

    // 1. Idempotency & rapid double-submit protection
    if (cleanReqId) {
      const existingByReq = await Appointment.findOne({
        officeCode,
        clientRequestId: cleanReqId
      }).lean();
      if (existingByReq) {
        return {
          appointment: formatAppointmentDTO(existingByReq),
          trackingToken: existingByReq.trackingToken,
          duplicatePrevented: true
        };
      }
    }

    const recentDupCutoff = new Date(Date.now() - 10 * 1000);
    const recentSameMobile = await Appointment.findOne({
      officeCode,
      mobileNumber: cleanMobile,
      status: 'ACTIVE',
      submittedAt: { $gte: recentDupCutoff }
    }).lean();
    if (recentSameMobile) {
      return {
        appointment: formatAppointmentDTO(recentSameMobile),
        trackingToken: recentSameMobile.trackingToken,
        duplicatePrevented: true
      };
    }

    // 2. Verify Office Availability Status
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
    const slotDuration = Number(settings.appointmentDurationMinutes) || 15;
    const { startTime, endTime } = formatTimeRangeFromDate(now, slotDuration, 0);
    const bookingTime = formatTimeIST(now);

    const newAppointment = await Appointment.create({
      appointmentId,
      trackingToken,
      officeCode,
      applicantName: applicantName.trim(),
      mobileNumber: cleanMobile,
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
      clientRequestId: cleanReqId,
      servingStartedAt: newQueuePosition === 1 ? now : null,
      queueDate,
      queueSequence: seqNumber,
      currentQueuePosition: newQueuePosition,
      originalQueuePosition: newQueuePosition,
      bookingTime,
      appointmentTime: `${startTime} – ${endTime}`,
      estimatedStartTime: startTime,
      estimatedEndTime: endTime,
      submittedAt: now,
      status: 'ACTIVE',
      ...(pushSubscription && pushSubscription.endpoint ? { pushSubscription } : {})
    });

    const activeQueue = await recalculateActiveQueue(officeCode);
    const stats = await getDashboardStats(officeCode);
    const dto =
      activeQueue.find((a) => a.appointmentId === appointmentId) ||
      formatAppointmentDTO(newAppointment);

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
    const cleanRemarks = (remarks || '').trim();

    appointment.status = 'COMPLETED';
    appointment.completedAt = now;
    appointment.completedBy = adminUser.name || 'CEO Office';
    appointment.currentQueuePosition = null;
    appointment.servingStartedAt = null;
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
    appointment.servingStartedAt = null;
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
    appointment.servingStartedAt = null;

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
 * Legacy helper kept for API compatibility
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

    return { appointment: dto, updatedQueue: activeQueue, stats };
  });
};

/**
 * Notifies Token #1 via Socket.IO + Web Push when turn arrives or queue advances
 */
export const notifyFirstInQueueTurn = async (updatedQueue = [], forceTrigger = false) => {
  try {
    if (!Array.isArray(updatedQueue) || updatedQueue.length === 0) return;
    const first = updatedQueue[0];
    if (!first || !first.appointmentId) return;

    const doc = await Appointment.findOne({ appointmentId: first.appointmentId, status: 'ACTIVE' });
    if (!doc) return;

    const now = new Date();
    if (!forceTrigger && doc.lastTurnAlertSentAt) {
      const elapsedMs = now.getTime() - new Date(doc.lastTurnAlertSentAt).getTime();
      if (elapsedMs < 10 * 60 * 1000) return;
    }

    const turnData = {
      appointmentId: doc.appointmentId,
      queuePosition: 1,
      message: 'आपला भेट क्रमांक आला आहे! कृपया मुख्य कार्यकारी अधिकारी (CEO) कार्यालयात यावे.'
    };

    broadcastTurnArrived(doc.appointmentId, turnData);

    await sendPushToAppointment(doc, {
      type: 'YOUR_TURN',
      title: 'आपला भेट क्रमांक आला आहे! (Your Turn Has Arrived)',
      body: `${doc.applicantName} (${doc.appointmentId}) — आपला भेट क्रमांक आला आहे. कृपया मुख्य कार्यकारी अधिकारी (CEO) कार्यालयात यावे.`,
      requireInteraction: true
    });

    doc.lastTurnAlertSentAt = now;
    await doc.save();
  } catch (err) {
    console.error('[Turn Notification Error]', err.message);
  }
};

/**
 * 1-Minute Queue Cron Job: syncs active queue overtime extensions and sends turn alerts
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
