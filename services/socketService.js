let ioInstance = null;

export const setIO = (io) => {
  ioInstance = io;
};

export const getIO = () => {
  return ioInstance;
};

// Real-time broadcast helpers
export const broadcastToAdmin = (event, data) => {
  if (ioInstance) {
    // Broadcast cleanly once to the dedicated admin room
    ioInstance.to('admin_room').emit(event, data);
  }
};

export const broadcastOfficeStatus = (officeStatusData) => {
  if (ioInstance) {
    // Broadcast single canonical event to all clients
    ioInstance.emit('office:statusUpdated', officeStatusData);
  }
};

export const broadcastQueueUpdated = (queueData) => {
  if (ioInstance) {
    ioInstance.emit('queue:updated', queueData);
  }
};

export const broadcastAppointmentUpdated = (appointmentId, updateData) => {
  if (ioInstance) {
    ioInstance.to(`appointment_${appointmentId}`).emit('appointment:positionUpdated', updateData);
    ioInstance.to(`appointment_${appointmentId}`).emit('appointment:timeUpdated', updateData);
  }
};

export const broadcastTurnArrived = (appointmentId, turnData) => {
  if (ioInstance) {
    ioInstance.to(`appointment_${appointmentId}`).emit('appointment:yourTurn', turnData);
  }
};
