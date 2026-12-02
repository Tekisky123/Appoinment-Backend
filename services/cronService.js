import { Appointment } from '../models/Appointment.js';
import { AppointmentHistory } from '../models/AppointmentHistory.js';
import { OfficeSetting } from '../models/OfficeSetting.js';
import { CronLog } from '../models/CronLog.js';
import {
  getTodayDateIST,
  getCurrentMinutesIST,
  parseTimeToMinutes
} from '../utils/timeUtils.js';
import {
  getOfficeSettings,
  recalculateActiveQueue,
  notifyFirstInQueueTurn,
  getDashboardStats,
  withQueueLock
} from './queueService.js';
import { broadcastOfficeStatus } from './socketService.js';

const lastLazyRolloverByOffice = new Map();
const lastQueueTickByOffice = new Map();

/**
 * Runs daily queue rollover, queue overtime/turn-alert tick, and scheduled office availability maintenance.
 */
export const runDailyMaintenance = async ({
  officeCode = 'zp-ceo-nanded',
  triggerSource = 'VERCEL_CRON',
  forceRollover = false
} = {}) => {
  const startedAt = Date.now();
  const todayIST = getTodayDateIST();

  return withQueueLock(async () => {
    let settings = await getOfficeSettings(officeCode);
    let expiredCount = 0;
    let recalculatedCount = 0;
    let officeStatusChanged = false;
    const previousOfficeStatus = settings.availabilityStatus;
    let newOfficeStatus = settings.availabilityStatus;

    try {
      // 1. Roll over stale ACTIVE appointments from previous IST dates
      if (settings.autoRolloverEnabled || forceRollover) {
        const staleAppointments = await Appointment.find({
          officeCode,
          status: 'ACTIVE',
          queueDate: { $lt: todayIST }
        });

        if (staleAppointments.length > 0) {
          const now = new Date();
          const reasonText = 'Auto-closed at end of day (Daily Queue Rollover)';

          const bulkAppointmentOps = staleAppointments.map((app) => ({
            updateOne: {
              filter: { _id: app._id },
              update: {
                $set: {
                  status: 'EXPIRED',
                  expiredAt: now,
                  currentQueuePosition: null,
                  rejectionReason: reasonText
                },
                $push: {
                  internalRemarks: {
                    text: `System Cron Rollover (${triggerSource}) for queue date ${app.queueDate}`,
                    author: 'System Cron',
                    timestamp: now
                  }
                }
              }
            }
          }));

          await Appointment.bulkWrite(bulkAppointmentOps);

          const historyDocs = staleAppointments.map((app) => ({
            appointmentId: app.appointmentId,
            appointmentRef: app._id,
            applicantName: app.applicantName,
            mobileNumber: app.mobileNumber,
            schoolName: app.schoolName || '',
            designation: app.designation || '',
            reason: app.reason,
            sourceLocation: app.sourceLocation,
            previousStatus: 'ACTIVE',
            newStatus: 'EXPIRED',
            originalQueuePosition: app.currentQueuePosition,
            adminId: 'system_cron',
            adminName: 'Automated Scheduler',
            rejectionReason: reasonText,
            remarks: `Automatically expired during rollover from ${app.queueDate} to ${todayIST}`,
            actionTimestamp: now
          }));

          await AppointmentHistory.insertMany(historyDocs);
          expiredCount = staleAppointments.length;
        }
      }

      // 2. Recalculate active queue slots (including overtime extensions) & send turn arrival alert
      const updatedQueue = await recalculateActiveQueue(officeCode);
      await notifyFirstInQueueTurn(updatedQueue, false);
      recalculatedCount = updatedQueue.length;

      // 3. Optional scheduled office auto-open / auto-close based on IST hours
      const currentMinutesIST = getCurrentMinutesIST();
      const openMinutes = parseTimeToMinutes(settings.openingTime);
      const closeMinutes = parseTimeToMinutes(settings.closingTime);

      if (
        settings.autoCloseAtClosingTime &&
        settings.availabilityStatus === 'ONLINE' &&
        currentMinutesIST >= closeMinutes
      ) {
        newOfficeStatus = 'OFFLINE';
        officeStatusChanged = true;
      } else if (
        settings.autoOpenAtOpeningTime &&
        settings.availabilityStatus === 'OFFLINE' &&
        currentMinutesIST >= openMinutes &&
        currentMinutesIST < closeMinutes
      ) {
        newOfficeStatus = 'ONLINE';
        officeStatusChanged = true;
      }

      const now = new Date();
      const updateDoc = {
        lastRolloverDate: todayIST,
        lastCronRunAt: now,
        lastCronStatus: 'SUCCESS'
      };

      if (officeStatusChanged) {
        updateDoc.availabilityStatus = newOfficeStatus;
        updateDoc.lastStatusUpdatedBy = `System Cron (${triggerSource})`;
        updateDoc.lastStatusUpdatedAt = now;
      }

      settings = await OfficeSetting.findOneAndUpdate(
        { officeCode },
        { $set: updateDoc },
        { new: true }
      );

      if (officeStatusChanged) {
        const stats = await getDashboardStats(officeCode);
        broadcastOfficeStatus({
          officeCode,
          isOnline: newOfficeStatus === 'ONLINE',
          availabilityStatus: newOfficeStatus,
          lastUpdated: now,
          updatedBy: updateDoc.lastStatusUpdatedBy,
          stats
        });
      }

      const durationMs = Date.now() - startedAt;
      const summaryParts = [
        `Rollover checked for ${todayIST}`,
        `${expiredCount} stale appointment(s) expired`,
        `${recalculatedCount} active slot(s) synced`
      ];
      if (officeStatusChanged) {
        summaryParts.push(`Office switched ${previousOfficeStatus} -> ${newOfficeStatus}`);
      }
      const message = summaryParts.join(' • ');

      const logEntry = await CronLog.create({
        jobName: 'daily-maintenance',
        officeCode,
        triggerSource,
        status: 'SUCCESS',
        expiredCount,
        recalculatedCount,
        officeStatusChanged,
        previousOfficeStatus,
        newOfficeStatus,
        durationMs,
        message,
        executedAt: now
      });

      lastLazyRolloverByOffice.set(officeCode, todayIST);
      lastQueueTickByOffice.set(officeCode, Date.now());

      return {
        success: true,
        todayIST,
        expiredCount,
        recalculatedCount,
        officeStatusChanged,
        previousOfficeStatus,
        newOfficeStatus,
        durationMs,
        message,
        log: logEntry
      };
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      await OfficeSetting.findOneAndUpdate(
        { officeCode },
        { $set: { lastCronRunAt: new Date(), lastCronStatus: 'ERROR' } }
      ).catch(() => {});

      await CronLog.create({
        jobName: 'daily-maintenance',
        officeCode,
        triggerSource,
        status: 'ERROR',
        durationMs,
        message: error.message || 'Cron maintenance failed',
        executedAt: new Date()
      }).catch(() => {});

      throw error;
    }
  });
};

/**
 * Serverless safety net: ensures daily rollover and 1-minute queue overtime/turn-alert tick
 * run automatically on Vercel Serverless without requiring a long-running background daemon.
 */
export const ensureDailyRolloverIfNeeded = async (officeCode = 'zp-ceo-nanded') => {
  const todayIST = getTodayDateIST();
  const rolloverFresh = lastLazyRolloverByOffice.get(officeCode) === todayIST;

  if (!rolloverFresh) {
    const settings = await getOfficeSettings(officeCode);
    const needsRollover = settings.autoRolloverEnabled && settings.lastRolloverDate !== todayIST;

    const currentMinutesIST = getCurrentMinutesIST();
    const openMinutes = parseTimeToMinutes(settings.openingTime);
    const closeMinutes = parseTimeToMinutes(settings.closingTime);
    const needsAutoClose =
      settings.autoCloseAtClosingTime &&
      settings.availabilityStatus === 'ONLINE' &&
      currentMinutesIST >= closeMinutes;
    const needsAutoOpen =
      settings.autoOpenAtOpeningTime &&
      settings.availabilityStatus === 'OFFLINE' &&
      currentMinutesIST >= openMinutes &&
      currentMinutesIST < closeMinutes;

    if (needsRollover || needsAutoClose || needsAutoOpen) {
      return runDailyMaintenance({
        officeCode,
        triggerSource: 'LAZY_ROLLOVER'
      });
    }

    lastLazyRolloverByOffice.set(officeCode, todayIST);
  }

  // Also run lightweight 45s-throttled queue overtime & turn-alert tick only if active appointments exist
  const lastTick = lastQueueTickByOffice.get(officeCode) || 0;
  if (Date.now() - lastTick >= 45 * 1000) {
    lastQueueTickByOffice.set(officeCode, Date.now());
    const hasActive = await Appointment.exists({ officeCode, status: 'ACTIVE' });
    if (hasActive) {
      await withQueueLock(async () => {
        const updatedQueue = await recalculateActiveQueue(officeCode);
        await notifyFirstInQueueTurn(updatedQueue, false);
      }).catch(() => {});
    }
  }

  return null;
};

/**
 * Fetches recent cron execution logs for the admin console
 */
export const getCronLogs = async (officeCode = 'zp-ceo-nanded', limit = 15) => {
  return CronLog.find({ officeCode })
    .sort({ executedAt: -1 })
    .limit(limit);
};
