import { Appointment } from '../models/Appointment.js';
import {
  createAppointment,
  completeAppointmentById,
  rejectAppointmentById,
  rescheduleAppointmentById,
  extendAppointmentTimeById,
  computeQueueWaitInfo,
  getDashboardStats,
  getOfficeSettings,
  formatAppointmentDTO
} from '../services/queueService.js';
import { ensureDailyRolloverIfNeeded } from '../services/cronService.js';
import { getVapidPublicKey } from '../services/pushService.js';

/**
 * Public Citizen Appointment Registration (QR Code Entry)
 */
export const submitPublicAppointment = async (req, res) => {
  try {
    const {
      applicantName,
      mobileNumber,
      schoolName,
      designation,
      reason,
      category,
      details,
      issueDetails,
      sourceLocation,
      location,
      district,
      taluka,
      village,
      preferredDate,
      submissionLanguage,
      officeCode,
      pushSubscription,
      clientRequestId
    } = req.body;

    const targetOffice = officeCode || 'zp-ceo-nanded';
    await ensureDailyRolloverIfNeeded(targetOffice);

    const result = await createAppointment({
      applicantName,
      mobileNumber,
      schoolName,
      designation,
      reason,
      category: category || 'general',
      issueDetails: issueDetails || details || reason,
      sourceLocation: sourceLocation || location || 'Nanded',
      district,
      taluka,
      village,
      preferredDate,
      submissionLanguage: submissionLanguage || 'mr',
      officeCode: targetOffice,
      pushSubscription: pushSubscription || null,
      clientRequestId: clientRequestId || ''
    });

    return res.status(201).json({
      success: true,
      message: 'Appointment request registered successfully.',
      appointment: result.appointment,
      trackingToken: result.trackingToken
    });
  } catch (error) {
    if (error.code === 'OFFICE_OFFLINE') {
      return res.status(403).json({
        success: false,
        code: 'OFFICE_OFFLINE',
        message: 'The CEO Office is currently not accepting new appointments. Please try again later.'
      });
    }

    if (error.code === 'QUEUE_FULL') {
      return res.status(429).json({
        success: false,
        code: 'QUEUE_FULL',
        message: error.message
      });
    }

    console.error('[Public Submission Error]', error);
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Failed to submit appointment request.'
    });
  }
};

/**
 * Admin: Register Walk-In Citizen Appointment directly from Queue Desk
 */
export const createAdminWalkInAppointment = async (req, res) => {
  try {
    const {
      applicantName,
      mobileNumber,
      schoolName,
      designation,
      reason,
      category,
      details,
      issueDetails,
      sourceLocation,
      location,
      taluka,
      officeCode
    } = req.body;

    const targetOffice = officeCode || 'zp-ceo-nanded';
    await ensureDailyRolloverIfNeeded(targetOffice);

    const result = await createAppointment({
      applicantName,
      mobileNumber,
      schoolName,
      designation,
      reason,
      category: category || 'general',
      issueDetails: issueDetails || details || reason,
      sourceLocation: sourceLocation || location || 'Nanded',
      taluka: taluka || 'Nanded',
      submissionLanguage: 'mr',
      officeCode: targetOffice,
      isWalkIn: true,
      allowWhenOffline: true
    });

    return res.status(201).json({
      success: true,
      message: `Walk-in appointment ${result.appointment.appointmentId} registered.`,
      appointment: result.appointment
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Failed to register walk-in appointment.'
    });
  }
};

/**
 * Public Citizen Status Lookup (Safe & Private)
 */
export const getPublicAppointmentStatus = async (req, res) => {
  try {
    const appointmentId = String(req.params.appointmentId || '').trim().toUpperCase();
    const { token } = req.query;

    const appointment = await Appointment.findOne({ appointmentId }).lean();
    if (!appointment) {
      return res.status(404).json({
        success: false,
        message: 'Appointment not found. Please verify the Appointment ID.'
      });
    }

    await ensureDailyRolloverIfNeeded(appointment.officeCode);
    const target = (await Appointment.findOne({ appointmentId }).lean()) || appointment;

    const [settings, totalActiveInQueue, token1Doc] = await Promise.all([
      getOfficeSettings(target.officeCode),
      Appointment.countDocuments({ officeCode: target.officeCode, status: 'ACTIVE' }),
      Appointment.findOne({ officeCode: target.officeCode, status: 'ACTIVE' })
        .sort({ queueDate: 1, queueSequence: 1, submittedAt: 1, createdAt: 1 })
        .select('servingStartedAt submittedAt createdAt')
        .lean()
    ]);

    const now = new Date();
    const slotDurationMinutes = Number(settings.appointmentDurationMinutes) || 15;
    const servingStartedAt = token1Doc
      ? token1Doc.servingStartedAt || token1Doc.submittedAt || token1Doc.createdAt || now
      : null;

    const waitInfo =
      target.status === 'ACTIVE'
        ? computeQueueWaitInfo(
            target.currentQueuePosition,
            servingStartedAt,
            slotDurationMinutes,
            now
          )
        : { waitSeconds: 0, sessionRemainingSeconds: 0, overtimeMinutes: 0 };

    const isOwner = Boolean(token && token === target.trackingToken);

    return res.status(200).json({
      success: true,
      id: target.appointmentId,
      appointmentId: target.appointmentId,
      queuePosition: target.currentQueuePosition,
      currentQueuePosition: target.currentQueuePosition,
      originalQueuePosition: target.originalQueuePosition,
      slotDurationMinutes,
      servingStartedAt: servingStartedAt ? new Date(servingStartedAt).toISOString() : null,
      waitSeconds: waitInfo.waitSeconds,
      sessionRemainingSeconds: waitInfo.sessionRemainingSeconds,
      overtimeMinutes: waitInfo.overtimeMinutes,
      serverTime: now.toISOString(),
      status: target.status,
      reason: target.reason,
      location: target.sourceLocation,
      submittedAt: target.submittedAt,
      completedAt: target.completedAt,
      rejectedAt: target.rejectedAt,
      rescheduledAt: target.rescheduledAt,
      rescheduledToDate: target.rescheduledToDate || '',
      rescheduleMessage: target.rescheduleMessage || '',
      expiredAt: target.expiredAt,
      rejectionReason:
        target.status === 'REJECTED' || target.status === 'EXPIRED'
          ? target.rejectionReason
          : undefined,
      officeStatus: settings.availabilityStatus,
      isOnline: settings.availabilityStatus === 'ONLINE',
      totalActiveInQueue,
      applicantName: isOwner
        ? target.applicantName
        : `${target.applicantName.split(' ')[0]} ***`,
      ...(isOwner
        ? {
            mobileNumber: target.mobileNumber,
            schoolName: target.schoolName || '',
            designation: target.designation || ''
          }
        : {})
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

/**
 * Public: Get VAPID public key for Web Push alerts
 */
export const getVapidKey = async (req, res) => {
  try {
    const publicKey = await getVapidPublicKey();
    return res.status(200).json({
      success: true,
      publicKey
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

/**
 * Public: Save Web Push subscription for an appointment
 */
export const subscribeAppointmentPush = async (req, res) => {
  try {
    const { appointmentId } = req.params;
    const { subscription } = req.body;

    if (!subscription || !subscription.endpoint) {
      return res.status(400).json({
        success: false,
        message: 'Valid Push subscription is required.'
      });
    }

    const updated = await Appointment.findOneAndUpdate(
      { appointmentId },
      { $set: { pushSubscription: subscription } },
      { new: true }
    );

    if (!updated) {
      return res.status(404).json({
        success: false,
        message: 'Appointment not found.'
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Mobile turn alerts enabled successfully.'
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

/**
 * Admin: Get Active FIFO Queue Only
 */
export const getActiveQueueAppointments = async (req, res) => {
  try {
    const officeCode = req.query.officeCode || 'zp-ceo-nanded';
    await ensureDailyRolloverIfNeeded(officeCode);

    const [activeQueue, stats] = await Promise.all([
      Appointment.find({
        officeCode,
        status: 'ACTIVE'
      })
        .select('-pushSubscription')
        .sort({ queueDate: 1, queueSequence: 1, submittedAt: 1 })
        .lean(),
      getDashboardStats(officeCode)
    ]);

    return res.status(200).json({
      success: true,
      count: activeQueue.length,
      activeQueue: activeQueue.map(formatAppointmentDTO),
      stats
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

/**
 * Admin: Complete Appointment
 */
export const completeAppointment = async (req, res) => {
  try {
    const { id } = req.params;
    const { remarks } = req.body;

    const result = await completeAppointmentById(id, req.user, remarks);

    return res.status(200).json({
      success: true,
      message: `Appointment ${id} completed successfully. Queue recalculated.`,
      appointment: result.appointment,
      activeQueue: result.updatedQueue,
      stats: result.stats
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message
    });
  }
};

/**
 * Admin: Reject Appointment
 */
export const rejectAppointment = async (req, res) => {
  try {
    const { id } = req.params;
    const { reason, remarks } = req.body;

    const result = await rejectAppointmentById(id, req.user, reason, remarks);

    return res.status(200).json({
      success: true,
      message: `Appointment ${id} rejected. Queue recalculated.`,
      appointment: result.appointment,
      activeQueue: result.updatedQueue,
      stats: result.stats
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message
    });
  }
};

/**
 * Admin: Reschedule Appointment / Come Tomorrow
 */
export const rescheduleAppointment = async (req, res) => {
  try {
    const { id } = req.params;
    const { rescheduledToDate, rescheduleMessage, remarks } = req.body;

    const result = await rescheduleAppointmentById(id, req.user, {
      rescheduledToDate,
      rescheduleMessage,
      remarks
    });

    return res.status(200).json({
      success: true,
      message: `Appointment ${id} rescheduled. User notified and queue recalculated.`,
      appointment: result.appointment,
      activeQueue: result.updatedQueue,
      stats: result.stats
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message
    });
  }
};

/**
 * Admin: Extend/Increase Appointment Time by +5 minutes
 */
export const extendAppointmentTime = async (req, res) => {
  try {
    const { id } = req.params;
    const { minutes = 5 } = req.body;

    const result = await extendAppointmentTimeById(id, Number(minutes) || 5);

    return res.status(200).json({
      success: true,
      message: `Appointment ${id} time extended by ${minutes} minutes.`,
      appointment: result.appointment,
      activeQueue: result.updatedQueue,
      stats: result.stats
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message
    });
  }
};

/**
 * Admin: Add Internal Remarks
 */
export const addAppointmentRemarks = async (req, res) => {
  try {
    const { id } = req.params;
    const { text } = req.body;

    if (!text || !text.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Remark text cannot be empty.'
      });
    }

    const appointment = await Appointment.findOne({ appointmentId: id });
    if (!appointment) {
      return res.status(404).json({
        success: false,
        message: 'Appointment not found.'
      });
    }

    appointment.internalRemarks.push({
      text: text.trim(),
      author: req.user ? req.user.name : 'CEO Office',
      timestamp: new Date()
    });

    await appointment.save();

    return res.status(200).json({
      success: true,
      message: 'Internal remark saved successfully.',
      internalRemarks: appointment.internalRemarks,
      appointment: formatAppointmentDTO(appointment)
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

/**
 * Admin: Get Dashboard Overview (Real-time stats and spotlight)
 */
export const getDashboardOverview = async (req, res) => {
  try {
    const officeCode = req.query.officeCode || 'zp-ceo-nanded';
    await ensureDailyRolloverIfNeeded(officeCode);

    const [stats, activeQueue] = await Promise.all([
      getDashboardStats(officeCode),
      Appointment.find({
        officeCode,
        status: 'ACTIVE'
      })
        .select('-pushSubscription')
        .sort({ queueDate: 1, queueSequence: 1, submittedAt: 1 })
        .limit(2)
        .lean()
    ]);

    const currentServing = activeQueue.length > 0 ? formatAppointmentDTO(activeQueue[0]) : null;
    const nextUp = activeQueue.length > 1 ? formatAppointmentDTO(activeQueue[1]) : null;

    return res.status(200).json({
      success: true,
      stats,
      currentServing,
      nextUp,
      activeCount: activeQueue.length
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

/**
 * Admin: Get Single Appointment Details
 */
export const getAppointmentById = async (req, res) => {
  try {
    const { id } = req.params;
    const appointment = await Appointment.findOne({
      $or: [{ appointmentId: id }, { _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : null }]
    });

    if (!appointment) {
      return res.status(404).json({
        success: false,
        message: 'Appointment not found.'
      });
    }

    return res.status(200).json({
      success: true,
      appointment: formatAppointmentDTO(appointment)
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
};
