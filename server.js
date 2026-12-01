import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { execSync } from 'child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load .env relative to backend directory regardless of where process was launched
dotenv.config({ path: path.join(__dirname, '.env') });

import { connectDB } from './config/db.js';
import { setupSocketHandlers } from './sockets/socketHandler.js';
import { seedDatabase } from './scripts/seed.js';
import { recalculateActiveQueue } from './services/queueService.js';

import authRoutes from './routes/authRoutes.js';
import publicRoutes from './routes/publicRoutes.js';
import adminRoutes from './routes/adminRoutes.js';

const app = express();
const server = http.createServer(app);

// Socket.IO configuration with CORS
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
    credentials: true
  }
});

// Setup socket event listeners and store io instance
setupSocketHandlers(io);

// Standard Middlewares
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Health Check Endpoint
app.get('/api/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'Zilla Parishad CEO Digital Queue Management API',
    office: 'ZP Nanded',
    timestamp: new Date().toISOString()
  });
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/public', publicRoutes);
app.use('/api/admin', adminRoutes);

// 404 Handler for undefined API routes
app.use('/api/*', (req, res) => {
  res.status(404).json({
    success: false,
    message: `API route ${req.originalUrl} not found.`
  });
});

// Global Error Handler
app.use((err, req, res, next) => {
  console.error('[Unhandled Error]', err);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'An internal server error occurred.'
  });
});

const PORT = parseInt(process.env.PORT || '5000', 10);

/**
 * Automatically detects and terminates any stale/lingering process occupying the target port
 */
const freePortIfInUse = (port) => {
  try {
    if (process.platform === 'win32') {
      const output = execSync(`netstat -ano -p tcp | findstr :${port}`, { stdio: ['pipe', 'pipe', 'ignore'] }).toString();
      const lines = output.trim().split('\n');
      for (const line of lines) {
        if (/LISTENING|Listen/i.test(line)) {
          const parts = line.trim().split(/\s+/);
          const pid = parts[parts.length - 1];
          if (pid && pid !== String(process.pid) && pid !== '0') {
            try {
              execSync(`taskkill /F /PID ${pid}`, { stdio: 'ignore' });
              console.log(`[Auto-Port] Released port ${port} by terminating stale process (PID: ${pid})`);
            } catch (_) {}
          }
        }
      }
    } else {
      execSync(`lsof -ti :${port} | xargs kill -9 2>/dev/null || true`, { stdio: 'ignore' });
    }
  } catch (_) {
    // Port is already free
  }
};

// Listen Error Handler for Port In-Use situations
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.warn(`[Port Collision] Port ${PORT} busy. Attempting automatic release...`);
    freePortIfInUse(PORT);
    setTimeout(() => {
      try {
        server.listen(PORT, () => {
          console.log(`[ZP CEO Queue Backend] Running on http://localhost:${PORT}`);
        });
      } catch (retryErr) {
        console.error(`\n[ERROR] Could not automatically bind to port ${PORT}.`);
        process.exit(1);
      }
    }, 800);
  } else {
    console.error('[Server Error]', err);
    process.exit(1);
  }
});

// Connect to MongoDB, seed initial data, and start server
const startServer = async () => {
  try {
    freePortIfInUse(PORT);
    await connectDB();
    await seedDatabase();

    server.listen(PORT, () => {
      console.log(`=======================================================`);
      console.log(`[ZP CEO Queue Backend] Running on http://localhost:${PORT}`);
      console.log(`[Socket.IO] Real-time gateway active`);
      console.log(`[Timezone] Asia/Kolkata (IST)`);
      console.log(`=======================================================`);

      // Periodic queue timer: automatically adds +5 min buffer if currently serving token reaches slot end time
      setInterval(() => {
        recalculateActiveQueue('zp-ceo-nanded').catch(() => {});
      }, 30000);
    });
  } catch (error) {
    console.error('[Server Start Failure]', error);
    process.exit(1);
  }
};

startServer();
