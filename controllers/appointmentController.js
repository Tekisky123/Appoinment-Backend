import { Appointment } from '../models/Appointment.js';
import {
  createAppointment,
  completeAppointmentById,
  rejectAppointmentById,
  rescheduleAppointmentById,
  recalculateActiveQueue,
  extendAppointmentTimeById,
  getDashboardStats,
  getOfficeSettings
} from '../services/queueService.js';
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
      officeCode
    } = req.body;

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
      officeCode: officeCode || 'zp-ceo-nanded'
    });

    const app = result.appointment;

    return res.status(201).json({
      success: true,
      message: 'Appointment request registered successfully.',
      appointment: {
        id: app.appointmentId,
        appointmentId: app.appointmentId,
        applicantName: app.applicantName,
        mobileNumber: app.mobileNumber,
        schoolName: app.schoolName || '',
        designation: app.designation || '',
        reason: app.reason,
        details: app.issueDetails,
        location: app.sourceLocation,
        taluka: app.taluka,
        queuePosition: app.currentQueuePosition,
        estimatedStartTime: app.estimatedStartTime,
        estimatedEndTime: app.estimatedEndTime,
        estimatedTimeFormatted: `${app.estimatedStartTime} – ${app.estimatedEndTime}`,
        submittedAt: app.submittedAt,
        status: app.status
      },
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

    console.error('[Public Submission Error]', error);
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Failed to submit appointment request.'
    });
  }
};

/**
 * Public Citizen Status Lookup (Safe & Private)
 */
export const getPublicAppointmentStatus = async (req, res) => {
  try {
    const { appointmentId } = req.params;
    const { token } = req.query;

    const appointment = await Appointment.findOne({ appointmentId });
    if (!appointment) {
      return res.status(404).json({
        success: false,
        message: 'Appointment not found. Please verify the Appointment ID.'
      });
    }

    // Optional token check: if token provided and matches, return full applicant confirmation,
    // otherwise return status & queue position only
    const isOwner = token && token === appointment.trackingToken;
    const settings = await getOfficeSettings(appointment.officeCode);

    return res.status(200).json({
      success: true,
      appointmentId: appointment.appointmentId,
      queuePosition: appointment.currentQueuePosition,
      estimatedStartTime: appointment.estimatedStartTime,
      estimatedEndTime: appointment.estimatedEndTime,
      estimatedTimeFormatted: `${appointment.estimatedStartTime} – ${appointment.estimatedEndTime}`,
      status: appointment.status,
      submittedAt: appointment.submittedAt,
      completedAt: appointment.completedAt,
      rejectedAt: appointment.rejectedAt,
      rejectionReason: appointment.status === 'REJECTED' ? appointment.rejectionReason : undefined,
      rescheduledAt: appointment.rescheduledAt,
      rescheduledToDate: appointment.rescheduledToDate,
      rescheduleMessage: appointment.rescheduleMessage,
      officeStatus: settings.availabilityStatus,
      isOnline: settings.availabilityStatus === 'ONLINE',
      // Always include safe display name/school/designation/reason if token verified or public receipt lookup
      ...(isOwner
        ? {
            applicantName: appointment.applicantName,
            schoolName: appointment.schoolName || '',
            designation: appointment.designation || '',
            reason: appointment.reason,
            location: appointment.sourceLocation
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
export const getVapidKey = (req, res) => {
  return res.status(200).json({
    success: true,
    publicKey: getVapidPublicKey()
  });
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
    const activeQueue = await Appointment.find({
      officeCode,
      status: 'ACTIVE'
    }).sort({ queueSequence: 1, submittedAt: 1 });

    const stats = await getDashboardStats(officeCode);

    return res.status(200).json({
      success: true,
      count: activeQueue.length,
      activeQueue: activeQueue.map(app => ({
        id: app.appointmentId,
        appointmentId: app.appointmentId,
        applicantName: app.applicantName,
        mobileNumber: app.mobileNumber,
        reason: app.reason,
        details: app.issueDetails,
        location: app.sourceLocation,
        taluka: app.taluka,
        queuePosition: app.currentQueuePosition,
        estimatedStartTime: app.estimatedStartTime,
        estimatedEndTime: app.estimatedEndTime,
        estimatedTimeFormatted: `${app.estimatedStartTime} – ${app.estimatedEndTime}`,
        submittedAt: app.submittedAt,
        status: app.status
      })),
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
      activeQueue: result.updatedQueue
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
      activeQueue: result.updatedQueue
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
      internalRemarks: appointment.internalRemarks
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
    const stats = await getDashboardStats(officeCode);
    const activeQueue = await Appointment.find({
      officeCode,
      status: 'ACTIVE'
    }).sort({ queueSequence: 1, submittedAt: 1 });

    const currentServing = activeQueue.length > 0 ? {
      id: activeQueue[0].appointmentId,
      appointmentId: activeQueue[0].appointmentId,
      applicantName: activeQueue[0].applicantName,
      mobileNumber: activeQueue[0].mobileNumber,
      reason: activeQueue[0].reason,
      details: activeQueue[0].issueDetails,
      location: activeQueue[0].sourceLocation,
      taluka: activeQueue[0].taluka,
      queuePosition: activeQueue[0].currentQueuePosition,
      estimatedStartTime: activeQueue[0].estimatedStartTime,
      estimatedEndTime: activeQueue[0].estimatedEndTime,
      estimatedTimeFormatted: `${activeQueue[0].estimatedStartTime} – ${activeQueue[0].estimatedEndTime}`,
      submittedAt: activeQueue[0].submittedAt,
      status: activeQueue[0].status
    } : null;

    const nextUp = activeQueue.length > 1 ? {
      id: activeQueue[1].appointmentId,
      appointmentId: activeQueue[1].appointmentId,
      applicantName: activeQueue[1].applicantName,
      mobileNumber: activeQueue[1].mobileNumber,
      reason: activeQueue[1].reason,
      details: activeQueue[1].issueDetails,
      location: activeQueue[1].sourceLocation,
      taluka: activeQueue[1].taluka,
      queuePosition: activeQueue[1].currentQueuePosition,
      estimatedStartTime: activeQueue[1].estimatedStartTime,
      estimatedEndTime: activeQueue[1].estimatedEndTime,
      estimatedTimeFormatted: `${activeQueue[1].estimatedStartTime} – ${activeQueue[1].estimatedEndTime}`,
      submittedAt: activeQueue[1].submittedAt,
      status: activeQueue[1].status
    } : null;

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
      appointment: {
        id: appointment.appointmentId,
        appointmentId: appointment.appointmentId,
        applicantName: appointment.applicantName,
        mobileNumber: appointment.mobileNumber,
        schoolName: appointment.schoolName || '',
        designation: appointment.designation || '',
        reason: appointment.reason,
        details: appointment.issueDetails,
        location: appointment.sourceLocation,
        taluka: appointment.taluka,
        queuePosition: appointment.currentQueuePosition,
        estimatedStartTime: appointment.estimatedStartTime,
        estimatedEndTime: appointment.estimatedEndTime,
        estimatedTimeFormatted: `${appointment.estimatedStartTime} – ${appointment.estimatedEndTime}`,
        submittedAt: appointment.submittedAt,
        completedAt: appointment.completedAt,
        rejectedAt: appointment.rejectedAt,
        rescheduledAt: appointment.rescheduledAt,
        rescheduledBy: appointment.rescheduledBy || '',
        rescheduledToDate: appointment.rescheduledToDate || '',
        rescheduleMessage: appointment.rescheduleMessage || '',
        status: appointment.status,
        internalRemarks: appointment.internalRemarks
      }
    });
  } catch (error) {
    return res.status(500).json({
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
