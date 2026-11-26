import { OfficeSetting } from '../models/OfficeSetting.js';
import { getOfficeSettings, getDashboardStats, recalculateActiveQueue } from '../services/queueService.js';
import { broadcastOfficeStatus } from '../services/socketService.js';

/**
 * Public Office Status Check
 * The backend is the single source of truth for online/offline status
 */
export const getPublicOfficeStatus = async (req, res) => {
  try {
    const officeCode = req.query.officeCode || 'zp-ceo-nanded';
    const settings = await getOfficeSettings(officeCode);

    return res.status(200).json({
      success: true,
      officeCode: settings.officeCode,
      officeName: settings.officeName,
      officeNameMr: settings.officeNameMr,
      isOnline: settings.availabilityStatus === 'ONLINE',
      availabilityStatus: settings.availabilityStatus,
      openingTime: settings.openingTime,
      closingTime: settings.closingTime,
      appointmentDurationMinutes: settings.appointmentDurationMinutes,
      helpline: settings.helpline
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

/**
 * Admin Office Status & Statistics
 */
export const getAdminOfficeStatus = async (req, res) => {
  try {
    const officeCode = req.query.officeCode || 'zp-ceo-nanded';
    const settings = await getOfficeSettings(officeCode);
    const stats = await getDashboardStats(officeCode);

    return res.status(200).json({
      success: true,
      settings,
      isOnline: settings.availabilityStatus === 'ONLINE',
      availabilityStatus: settings.availabilityStatus,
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
 * Admin Toggles Office Online / Offline Status
 */
export const updateOfficeStatus = async (req, res) => {
  try {
    const officeCode = req.body.officeCode || 'zp-ceo-nanded';
    const { isOnline, availabilityStatus } = req.body;

    let targetStatus = availabilityStatus;
    if (targetStatus === undefined && isOnline !== undefined) {
      targetStatus = isOnline ? 'ONLINE' : 'OFFLINE';
    }

    if (!['ONLINE', 'OFFLINE'].includes(targetStatus)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid status. Must be ONLINE or OFFLINE.'
      });
    }

    const settings = await OfficeSetting.findOneAndUpdate(
      { officeCode },
      {
        $set: {
          availabilityStatus: targetStatus,
          lastStatusUpdatedBy: req.user ? req.user.name : 'CEO Office',
          lastStatusUpdatedAt: new Date()
        }
      },
      { new: true, upsert: true }
    );

    const stats = await getDashboardStats(officeCode);

    const payload = {
      officeCode,
      isOnline: targetStatus === 'ONLINE',
      availabilityStatus: targetStatus,
      lastUpdated: settings.lastStatusUpdatedAt,
      updatedBy: settings.lastStatusUpdatedBy,
      stats
    };

    // Broadcast status change immediately to all connected Admin and Public clients via Socket.IO
    broadcastOfficeStatus(payload);

    return res.status(200).json({
      success: true,
      message: `Office is now ${targetStatus}.`,
      isOnline: targetStatus === 'ONLINE',
      settings,
      stats
    });
  } catch (error) {
    console.error('[Update Office Status Error]', error);
    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

/**
 * Admin Updates Office Settings (e.g. slot duration, hours)
 */
export const updateOfficeSettings = async (req, res) => {
  try {
    const officeCode = req.body.officeCode || 'zp-ceo-nanded';
    const {
      appointmentDurationMinutes,
      openingTime,
      closingTime,
      officeName,
      officeNameMr,
      helpline
    } = req.body;

    const updateFields = {};
    if (appointmentDurationMinutes) updateFields.appointmentDurationMinutes = Number(appointmentDurationMinutes);
    if (openingTime) updateFields.openingTime = openingTime;
    if (closingTime) updateFields.closingTime = closingTime;
    if (officeName) updateFields.officeName = officeName;
    if (officeNameMr) updateFields.officeNameMr = officeNameMr;
    if (helpline) updateFields.helpline = helpline;

    const settings = await OfficeSetting.findOneAndUpdate(
      { officeCode },
      { $set: updateFields },
      { new: true, upsert: true }
    );

    // If slot duration or opening time changed, recalculate active queue times
    if (appointmentDurationMinutes || openingTime) {
      await recalculateActiveQueue(officeCode);
    }

    return res.status(200).json({
      success: true,
      message: 'Office settings updated successfully.',
      settings
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
};
