import jwt from 'jsonwebtoken';
import { AdminUser } from '../models/AdminUser.js';

export const requireAuth = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        message: 'Authentication token missing or invalid.'
      });
    }

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(
      token,
      process.env.JWT_SECRET || 'zp_nanded_ceo_super_secret_jwt_key_2026_secure'
    );

    const user = await AdminUser.findById(decoded.id).select('-password');
    if (!user || !user.isActive) {
      return res.status(401).json({
        success: false,
        message: 'User account is inactive or no longer exists.'
      });
    }

    req.user = user;
    next();
  } catch {
    return res.status(401).json({
      success: false,
      message: 'Authentication session expired or invalid. Please log in again.'
    });
  }
};

export const requirePermission = (permission) => (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required.'
    });
  }

  const perms = Array.isArray(req.user.permissions) ? req.user.permissions : [];
  if (req.user.role === 'CEO / Super Admin' || perms.includes(permission)) {
    return next();
  }

  return res.status(403).json({
    success: false,
    message: 'Insufficient permissions for this operation.'
  });
};
