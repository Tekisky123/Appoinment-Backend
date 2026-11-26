import { setIO } from '../services/socketService.js';

export const setupSocketHandlers = (io) => {
  setIO(io);

  io.on('connection', (socket) => {
    // Client joins admin room
    socket.on('join:admin', () => {
      socket.join('admin_room');
    });

    // Public user subscribes to updates for their specific appointment
    socket.on('subscribe:appointment', ({ appointmentId }) => {
      if (appointmentId) {
        socket.join(`appointment_${appointmentId}`);
      }
    });

    socket.on('disconnect', () => {
      // Disconnected gracefully
    });
  });
};
