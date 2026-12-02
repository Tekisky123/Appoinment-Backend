import { OfficeSetting } from '../models/OfficeSetting.js';
import { Appointment } from '../models/Appointment.js';
import { getOfficeSettings, getDashboardStats, recalculateActiveQueue } from '../services/queueService.js';
import { ensureDailyRolloverIfNeeded } from '../services/cronService.js';
import { broadcastOfficeStatus } from '../services/socketService.js';

/**
 * Public Office Status Check
 * The backend is the single source of truth for online/offline status
 */
export const getPublicOfficeStatus = async (req, res) => {
  try {
    const officeCode = req.query.officeCode || 'zp-ceo-nanded';
    await ensureDailyRolloverIfNeeded(officeCode);

    const [settings, activeCount] = await Promise.all([
      getOfficeSettings(officeCode),
      Appointment.countDocuments({
        officeCode,
        status: 'ACTIVE'
      })
    ]);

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
      helpline: settings.helpline,
      maxDailyQueue: settings.maxDailyQueue,
      activeQueueCount: activeCount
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
    await ensureDailyRolloverIfNeeded(officeCode);

    const [settings, stats] = await Promise.all([
      getOfficeSettings(officeCode),
      getDashboardStats(officeCode)
    ]);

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
 * Admin Updates Office Settings (slot duration, hours, cron preferences)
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
      helpline,
      maxDailyQueue,
      autoRolloverEnabled,
      autoCloseAtClosingTime,
      autoOpenAtOpeningTime
    } = req.body;

    const updateFields = {};
    if (appointmentDurationMinutes !== undefined) {
      updateFields.appointmentDurationMinutes = Math.min(60, Math.max(5, Number(appointmentDurationMinutes)));
    }
    if (openingTime !== undefined) updateFields.openingTime = openingTime;
    if (closingTime !== undefined) updateFields.closingTime = closingTime;
    if (officeName !== undefined) updateFields.officeName = officeName;
    if (officeNameMr !== undefined) updateFields.officeNameMr = officeNameMr;
    if (helpline !== undefined) updateFields.helpline = helpline;
    if (maxDailyQueue !== undefined) {
      updateFields.maxDailyQueue = Math.min(500, Math.max(1, Number(maxDailyQueue)));
    }
    if (typeof autoRolloverEnabled === 'boolean') {
      updateFields.autoRolloverEnabled = autoRolloverEnabled;
    }
    if (typeof autoCloseAtClosingTime === 'boolean') {
      updateFields.autoCloseAtClosingTime = autoCloseAtClosingTime;
    }
    if (typeof autoOpenAtOpeningTime === 'boolean') {
      updateFields.autoOpenAtOpeningTime = autoOpenAtOpeningTime;
    }

    const settings = await OfficeSetting.findOneAndUpdate(
      { officeCode },
      { $set: updateFields },
      { new: true, upsert: true }
    );

    if (appointmentDurationMinutes !== undefined || openingTime !== undefined) {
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
