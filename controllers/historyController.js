import { Appointment } from '../models/Appointment.js';
import { AppointmentHistory } from '../models/AppointmentHistory.js';

export const getHistory = async (req, res) => {
  try {
    const officeCode = req.query.officeCode || 'zp-ceo-nanded';
    const { status, search, startDate, endDate, limit = 100 } = req.query;

    const query = {
      officeCode,
      status: { $in: ['COMPLETED', 'REJECTED', 'RESCHEDULED'] }
    };

    if (status && status !== 'ALL') {
      query.status = status.toUpperCase();
    }

    if (search) {
      const searchRegex = new RegExp(search.trim(), 'i');
      query.$or = [
        { appointmentId: searchRegex },
        { applicantName: searchRegex },
        { mobileNumber: searchRegex },
        { schoolName: searchRegex },
        { designation: searchRegex },
        { sourceLocation: searchRegex }
      ];
    }

    if (startDate || endDate) {
      query.submittedAt = {};
      if (startDate) query.submittedAt.$gte = new Date(startDate);
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        query.submittedAt.$lte = end;
      }
    }

    const historyItems = await Appointment.find(query)
      .sort({ updatedAt: -1, submittedAt: -1 })
      .limit(Number(limit));

    const formatted = historyItems.map(app => ({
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
      originalQueuePosition: app.originalQueuePosition,
      status: app.status,
      bookingTime: app.bookingTime || '',
      appointmentTime: app.appointmentTime || app.bookingTime || '',
      submittedAt: app.submittedAt,
      createdAt: app.createdAt || app.submittedAt,
      completedAt: app.completedAt,
      rejectedAt: app.rejectedAt,
      rejectionReason: app.rejectionReason,
      rescheduledAt: app.rescheduledAt,
      rescheduledBy: app.rescheduledBy || '',
      rescheduledToDate: app.rescheduledToDate || '',
      rescheduleMessage: app.rescheduleMessage || '',
      internalRemarks: app.internalRemarks
    }));

    return res.status(200).json({
      success: true,
      count: formatted.length,
      history: formatted
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

export const getHistoryById = async (req, res) => {
  try {
    const { id } = req.params;
    const appointment = await Appointment.findOne({ appointmentId: id });
    if (!appointment) {
      return res.status(404).json({
        success: false,
        message: 'History record not found.'
      });
    }

    const auditTrail = await AppointmentHistory.find({ appointmentId: id }).sort({
      actionTimestamp: -1
    });

    return res.status(200).json({
      success: true,
      appointment,
      auditTrail
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
};
