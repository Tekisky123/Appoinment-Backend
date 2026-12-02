import mongoose from 'mongoose';

const appointmentHistorySchema = new mongoose.Schema(
  {
    appointmentId: {
      type: String,
      required: true,
      index: true
    },
    appointmentRef: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Appointment',
      required: true
    },
    applicantName: {
      type: String,
      required: true
    },
    mobileNumber: {
      type: String,
      required: true
    },
    schoolName: {
      type: String,
      default: ''
    },
    designation: {
      type: String,
      default: ''
    },
    reason: {
      type: String,
      required: true
    },
    sourceLocation: {
      type: String,
      required: true
    },
    previousStatus: {
      type: String,
      required: true
    },
    newStatus: {
      type: String,
      required: true,
      enum: ['COMPLETED', 'REJECTED', 'RESCHEDULED', 'EXPIRED']
    },
    originalQueuePosition: {
      type: Number
    },
    adminId: {
      type: String,
      default: 'admin'
    },
    adminName: {
      type: String,
      default: 'CEO Office'
    },
    remarks: {
      type: String,
      default: ''
    },
    rejectionReason: {
      type: String,
      default: ''
    },
    rescheduledToDate: {
      type: String,
      default: ''
    },
    rescheduleMessage: {
      type: String,
      default: ''
    },
    actionTimestamp: {
      type: Date,
      default: Date.now,
      index: true
    }
  },
  {
    timestamps: true
  }
);

appointmentHistorySchema.index({ appointmentId: 1, actionTimestamp: -1 });
appointmentHistorySchema.index({ newStatus: 1, actionTimestamp: -1 });

export const AppointmentHistory = mongoose.model('AppointmentHistory', appointmentHistorySchema);
