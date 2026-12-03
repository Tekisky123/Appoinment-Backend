import rateLimit from 'express-rate-limit';

// Public appointment submission rate limiter: max 15 requests per 10 minutes per IP
export const publicSubmissionLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many appointment requests. Please wait a few minutes before trying again.'
  }
});

// Strict brute-force rate limiter for Admin Login: max 8 attempts per 15 minutes per IP
export const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 8,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: {
    success: false,
    message: 'Too many failed login attempts. Please wait 15 minutes and try again.'
  }
});
