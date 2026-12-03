import express from 'express';
import cors from 'cors';
import compression from 'compression';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '.env') });

import { ensureDatabaseSeeded } from './scripts/seed.js';
import authRoutes from './routes/authRoutes.js';
import publicRoutes from './routes/publicRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import cronRoutes from './routes/cronRoutes.js';

const app = express();

// Hide framework signature
app.disable('x-powered-by');

// Trust Vercel / reverse proxy headers for accurate IP rate limiting
app.set('trust proxy', 1);

// Security response headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  next();
});

// Gzip/Deflate compression for fast API payloads
app.use(compression({ threshold: 512 }));

// Prevent stale caching of live queue & office status API responses
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  next();
});

const allowedOriginCheck = (origin, callback) => {
  if (!origin) return callback(null, true);
  const configured = (process.env.FRONTEND_URL || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  const isVercelPreview = /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin);
  if (isLocal || isVercelPreview || configured.includes(origin)) {
    return callback(null, true);
  }
  return callback(null, false);
};

// Standard Middlewares
app.use(
  cors({
    origin: allowedOriginCheck,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-cron-secret']
  })
);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Health Check Endpoint (does not block if DB is warming up)
app.get('/api/health', async (req, res) => {
  try {
    await ensureDatabaseSeeded();
    res.status(200).json({
      status: 'ok',
      service: 'Zilla Parishad CEO Digital Queue Management API',
      office: 'ZP Nanded',
      environment: process.env.VERCEL ? 'vercel-serverless' : 'node-server',
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(503).json({
      status: 'degraded',
      message: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

// Root route for quick verification on Vercel domain
app.get('/', (req, res) => {
  res.status(200).json({
    success: true,
    service: 'Zilla Parishad Nanded - CEO Office Queue Management API',
    health: '/api/health'
  });
});

// Ensure MongoDB connection & initial seed before handling API routes
app.use('/api', async (req, res, next) => {
  try {
    await ensureDatabaseSeeded();
    next();
  } catch (error) {
    console.error('[DB Middleware Error]', error);
    res.status(503).json({
      success: false,
      message: 'Database connection unavailable. Please try again shortly.'
    });
  }
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/public', publicRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/cron', cronRoutes);

// 404 Handler for undefined API routes
app.use('/api/*', (req, res) => {
  res.status(404).json({
    success: false,
    message: `API route ${req.originalUrl} not found.`
  });
});

// Global Error Handler
app.use((err, req, res, _next) => {
  console.error('[Unhandled Error]', err);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'An internal server error occurred.'
  });
});

export default app;
