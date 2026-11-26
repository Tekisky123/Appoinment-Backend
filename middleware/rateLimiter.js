import rateLimit from 'express-rate-limit';

// Public appointment submission rate limiter: max 15 requests per 10 minutes per IP
export const publicSubmissionLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many appointment requests from this IP. Please wait a few minutes before trying again.'
  }
});
