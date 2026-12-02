import mongoose from 'mongoose';

const appointmentSchema = new mongoose.Schema(
  {
    appointmentId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true
    },
    trackingToken: {
      type: String,
      required: true,
      index: true
    },
    officeCode: {
      type: String,
      required: true,
      default: 'zp-ceo-nanded',
      index: true
    },
    applicantName: {
      type: String,
      required: true,
      trim: true,
      index: true
    },
    mobileNumber: {
      type: String,
      required: true,
      trim: true,
      index: true
    },
    schoolName: {
      type: String,
      default: '',
      trim: true
    },
    designation: {
      type: String,
      default: '',
      trim: true
    },
    reason: {
      type: String,
      required: true,
      trim: true
    },
    category: {
      type: String,
      default: 'general'
    },
    issueDetails: {
      type: String,
      required: true,
      trim: true
    },
    sourceLocation: {
      type: String,
      required: true,
      trim: true
    },
    district: {
      type: String,
      default: 'नांदेड (Nanded)'
    },
    taluka: {
      type: String,
      default: ''
    },
    village: {
      type: String,
      default: ''
    },
    preferredDate: {
      type: String,
      default: ''
    },
    submissionLanguage: {
      type: String,
      enum: ['mr', 'en'],
      default: 'mr'
    },
    isWalkIn: {
      type: Boolean,
      default: false
    },
    clientRequestId: {
      type: String,
      default: '',
      index: true
    },
    servingStartedAt: {
      type: Date,
      default: null
    },
    queueDate: {
      type: String,
      required: true,
      index: true
    },
    queueSequence: {
      type: Number,
      required: true,
      index: true
    },
    currentQueuePosition: {
      type: Number,
      default: null,
      index: true
    },
    originalQueuePosition: {
      type: Number,
      default: null
    },
    bookingTime: {
      type: String,
      default: ''
    },
    appointmentTime: {
      type: String,
      default: ''
    },
    estimatedStartTime: {
      type: String,
      default: ''
    },
    estimatedEndTime: {
      type: String,
      default: ''
    },
    extraExtensionMinutes: {
      type: Number,
      default: 0
    },
    status: {
      type: String,
      enum: ['ACTIVE', 'COMPLETED', 'REJECTED', 'RESCHEDULED', 'EXPIRED'],
      default: 'ACTIVE',
      index: true
    },
    submittedAt: {
      type: Date,
      default: Date.now,
      index: true
    },
    completedAt: {
      type: Date
    },
    rejectedAt: {
      type: Date
    },
    rescheduledAt: {
      type: Date
    },
    expiredAt: {
      type: Date
    },
    completedBy: {
      type: String
    },
    rejectedBy: {
      type: String
    },
    rejectionReason: {
      type: String,
      default: ''
    },
    rescheduledBy: {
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
    pushSubscription: {
      endpoint: { type: String, default: '' },
      expirationTime: { type: mongoose.Schema.Types.Mixed, default: null },
      keys: {
        p256dh: { type: String, default: '' },
        auth: { type: String, default: '' }
      }
    },
    lastTurnAlertSentAt: {
      type: Date,
      default: null
    },
    internalRemarks: [
      {
        text: String,
        author: String,
        timestamp: {
          type: Date,
          default: Date.now
        }
      }
    ]
  },
  {
    timestamps: true
  }
);

appointmentSchema.index({ officeCode: 1, queueDate: 1, status: 1, queueSequence: 1 });
appointmentSchema.index({ officeCode: 1, currentQueuePosition: 1 });
appointmentSchema.index({ officeCode: 1, clientRequestId: 1 });

export const Appointment = mongoose.model('Appointment', appointmentSchema);
