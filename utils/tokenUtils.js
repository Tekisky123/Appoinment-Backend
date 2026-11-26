import jwt from 'jsonwebtoken';
import crypto from 'crypto';

export const generateJWT = (user) => {
  return jwt.sign(
    {
      id: user._id,
      email: user.email,
      name: user.name,
      role: user.role,
      permissions: user.permissions
    },
    process.env.JWT_SECRET || 'zp_nanded_ceo_super_secret_jwt_key_2026_secure',
    {
      expiresIn: process.env.JWT_EXPIRES_IN || '7d'
    }
  );
};

export const generateTrackingToken = () => {
  return crypto.randomBytes(16).toString('hex');
};
