import { Appointment } from '../models/Appointment.js';
import { AppointmentHistory } from '../models/AppointmentHistory.js';
import { formatAppointmentDTO } from '../services/queueService.js';
import { ensureDailyRolloverIfNeeded } from '../services/cronService.js';

export const getHistory = async (req, res) => {
  try {
    const officeCode = req.query.officeCode || 'zp-ceo-nanded';
    await ensureDailyRolloverIfNeeded(officeCode);

    const { status, search, startDate, endDate, limit = 150 } = req.query;

    const query = {
      officeCode,
      status: { $in: ['COMPLETED', 'REJECTED', 'RESCHEDULED', 'EXPIRED'] }
    };

    if (status && status !== 'ALL') {
      query.status = status.toUpperCase();
    }

    if (search && search.trim()) {
      const escaped = search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const searchRegex = new RegExp(escaped, 'i');
      query.$or = [
        { appointmentId: searchRegex },
        { applicantName: searchRegex },
        { mobileNumber: searchRegex },
        { schoolName: searchRegex },
        { designation: searchRegex },
        { sourceLocation: searchRegex },
        { reason: searchRegex }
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
      .select('-pushSubscription')
      .sort({ updatedAt: -1, submittedAt: -1 })
      .limit(Math.min(500, Number(limit) || 150))
      .lean();

    const formatted = historyItems.map(formatAppointmentDTO);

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
      appointment: formatAppointmentDTO(appointment),
      auditTrail
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
};
