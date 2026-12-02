import jwt from 'jsonwebtoken';
import { AdminUser } from '../models/AdminUser.js';
import { runDailyMaintenance, getCronLogs } from '../services/cronService.js';
import { runOneMinuteQueueCron } from '../services/queueService.js';

const authorizeCronRequest = async (req) => {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = req.headers.authorization || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const querySecret = req.query.secret || req.headers['x-cron-secret'] || '';
  const isVercelCronHeader =
    req.headers['x-vercel-cron'] === '1' ||
    String(req.headers['user-agent'] || '').toLowerCase().includes('vercel-cron');

  if (cronSecret) {
    if (bearerToken === cronSecret || querySecret === cronSecret) {
      return { authorized: true, source: isVercelCronHeader ? 'VERCEL_CRON' : 'MANUAL_ADMIN' };
    }
  } else if (isVercelCronHeader) {
    return { authorized: true, source: 'VERCEL_CRON' };
  }

  if (bearerToken) {
    try {
      const decoded = jwt.verify(
        bearerToken,
        process.env.JWT_SECRET || 'zp_nanded_ceo_super_secret_jwt_key_2026_secure'
      );
      const user = await AdminUser.findById(decoded.id).select('-password');
      if (user && user.isActive) {
        return { authorized: true, source: 'MANUAL_ADMIN', user };
      }
    } catch (_) {
      // Invalid JWT
    }
  }

  return { authorized: false };
};

export const handleDailyMaintenanceCron = async (req, res) => {
  try {
    const auth = await authorizeCronRequest(req);
    if (!auth.authorized) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized cron execution attempt.'
      });
    }

    const officeCode =
      req.query.officeCode || req.body?.officeCode || process.env.OFFICE_CODE || 'zp-ceo-nanded';
    const forceRollover = req.query.force === 'true' || req.body?.force === true;

    const result = await runDailyMaintenance({
      officeCode,
      triggerSource: auth.source,
      forceRollover
    });

    return res.status(200).json(result);
  } catch (error) {
    console.error('[Cron Execution Error]', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Cron execution failed.'
    });
  }
};

export const handleQueueTickCron = async (req, res) => {
  try {
    const auth = await authorizeCronRequest(req);
    if (!auth.authorized) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized cron execution attempt.'
      });
    }

    const officeCode =
      req.query.officeCode || req.body?.officeCode || process.env.OFFICE_CODE || 'zp-ceo-nanded';
    const updatedQueue = await runOneMinuteQueueCron(officeCode);

    return res.status(200).json({
      success: true,
      activeCount: updatedQueue.length,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message || 'Queue tick failed.'
    });
  }
};

export const fetchCronLogs = async (req, res) => {
  try {
    const officeCode = req.query.officeCode || 'zp-ceo-nanded';
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit || '15', 10)));
    const logs = await getCronLogs(officeCode, limit);

    return res.status(200).json({
      success: true,
      count: logs.length,
      logs
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
};
