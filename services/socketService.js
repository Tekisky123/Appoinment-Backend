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
    ioInstance.to('admin_room').emit(event, data);
    // Also emit globally for any connected admin tab
    ioInstance.emit(event, data);
  }
};

export const broadcastOfficeStatus = (officeStatusData) => {
  if (ioInstance) {
    ioInstance.emit('office:statusUpdated', officeStatusData);
    ioInstance.emit('office:availabilityUpdated', officeStatusData);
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
