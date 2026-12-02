import http from 'http';
import { Server } from 'socket.io';
import { execSync } from 'child_process';

import app from './app.js';
import { ensureDatabaseSeeded } from './scripts/seed.js';
import { setupSocketHandlers } from './sockets/socketHandler.js';
import { ensureDailyRolloverIfNeeded } from './services/cronService.js';
import { runOneMinuteQueueCron } from './services/queueService.js';

const PORT = parseInt(process.env.PORT || '5000', 10);

const freePortIfInUse = (port) => {
  try {
    if (process.platform === 'win32') {
      const output = execSync(`netstat -ano -p tcp | findstr :${port}`, {
        stdio: ['pipe', 'pipe', 'ignore']
      }).toString();
      const lines = output.trim().split('\n');
      for (const line of lines) {
        if (/LISTENING|Listen/i.test(line)) {
          const parts = line.trim().split(/\s+/);
          const pid = parts[parts.length - 1];
          if (pid && pid !== String(process.pid) && pid !== '0') {
            try {
              execSync(`taskkill /F /PID ${pid}`, { stdio: 'ignore' });
            } catch {
              // Ignore failed taskkill
            }
          }
        }
      }
    } else {
      execSync(`lsof -ti :${port} | xargs kill -9 2>/dev/null || true`, { stdio: 'ignore' });
    }
  } catch {
    // Port already free
  }
};

// Only start HTTP server, Socket.IO & local cron interval when NOT running inside Vercel Serverless
if (!process.env.VERCEL) {
  const server = http.createServer(app);

  const io = new Server(server, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
      credentials: true
    }
  });

  setupSocketHandlers(io);

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.warn(`[Port Collision] Port ${PORT} busy. Attempting automatic release...`);
      freePortIfInUse(PORT);
      setTimeout(() => {
        server.listen(PORT, () => {
          console.log(`[ZP CEO Queue Backend] Running on http://localhost:${PORT}`);
        });
      }, 800);
    } else {
      console.error('[Server Error]', err);
      process.exit(1);
    }
  });

  const startLocalServer = async () => {
    try {
      freePortIfInUse(PORT);
      await ensureDatabaseSeeded();

      const officeCode = process.env.OFFICE_CODE || 'zp-ceo-nanded';
      await ensureDailyRolloverIfNeeded(officeCode).catch((e) =>
        console.warn('[Local Cron Init Notice]', e.message)
      );

      // 1-Minute Local Cron: Daily rollover/auto-schedule check + overtime queue tick & turn alerts
      setInterval(() => {
        ensureDailyRolloverIfNeeded(officeCode).catch((e) =>
          console.warn('[Local Rollover Tick Notice]', e.message)
        );
        runOneMinuteQueueCron(officeCode).catch((e) =>
          console.warn('[Local Queue Tick Notice]', e.message)
        );
      }, 60 * 1000);

      server.listen(PORT, () => {
        console.log('=======================================================');
        console.log(`[ZP CEO Queue Backend] Running on http://localhost:${PORT}`);
        console.log('[Socket.IO] Real-time gateway active');
        console.log('[Scheduler] Local 60s IST maintenance & queue tick active');
        console.log('[Timezone] Asia/Kolkata (IST)');
        console.log('=======================================================');
      });
    } catch (error) {
      console.error('[Server Start Failure]', error);
      process.exit(1);
    }
  };

  startLocalServer();
}

export default app;
