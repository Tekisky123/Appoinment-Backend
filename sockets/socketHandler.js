import jwt from 'jsonwebtoken';
import { setIO } from '../services/socketService.js';

export const setupSocketHandlers = (io) => {
  setIO(io);

  io.on('connection', (socket) => {
    // Verify admin JWT before joining private admin room
    socket.on('join:admin', (payload = {}) => {
      try {
        const token = payload?.token || socket.handshake?.auth?.token;
        if (!token) return;
        jwt.verify(
          token,
          process.env.JWT_SECRET || 'zp_nanded_ceo_super_secret_jwt_key_2026_secure'
        );
        socket.join('admin_room');
      } catch {
        // Unauthorized socket cannot join admin room
      }
    });

    // Public user subscribes to updates for their specific appointment
    socket.on('subscribe:appointment', ({ appointmentId }) => {
      if (appointmentId && typeof appointmentId === 'string') {
        socket.join(`appointment_${appointmentId.trim().toUpperCase()}`);
      }
    });

    socket.on('disconnect', () => {
      // Disconnected gracefully
    });
  });
};
