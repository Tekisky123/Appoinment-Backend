import mongoose from 'mongoose';

const officeSettingSchema = new mongoose.Schema(
  {
    officeName: {
      type: String,
      default: 'Zilla Parishad Nanded - CEO Office'
    },
    officeNameMr: {
      type: String,
      default: 'जिल्हा परिषद नांदेड - मुख्य कार्यकारी अधिकारी कार्यालय'
    },
    officeCode: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      default: 'zp-ceo-nanded',
      index: true
    },
    logo: {
      type: String,
      default: '/zp-logo.svg'
    },
    availabilityStatus: {
      type: String,
      enum: ['ONLINE', 'OFFLINE'],
      default: 'ONLINE',
      required: true
    },
    appointmentDurationMinutes: {
      type: Number,
      default: 15,
      min: 5,
      max: 60
    },
    openingTime: {
      type: String,
      default: '14:00' // 02:00 PM
    },
    closingTime: {
      type: String,
      default: '17:30' // 05:30 PM
    },
    timezone: {
      type: String,
      default: 'Asia/Kolkata'
    },
    helpline: {
      type: String,
      default: '02462-234567'
    },
    maxDailyQueue: {
      type: Number,
      default: 50
    },
    autoRolloverEnabled: {
      type: Boolean,
      default: true
    },
    autoCloseAtClosingTime: {
      type: Boolean,
      default: false
    },
    autoOpenAtOpeningTime: {
      type: Boolean,
      default: false
    },
    lastRolloverDate: {
      type: String,
      default: ''
    },
    lastCronRunAt: {
      type: Date,
      default: null
    },
    lastCronStatus: {
      type: String,
      default: ''
    },
    lastStatusUpdatedBy: {
      type: String,
      default: 'System'
    },
    lastStatusUpdatedAt: {
      type: Date,
      default: Date.now
    }
  },
  {
    timestamps: true
  }
);

export const OfficeSetting = mongoose.model('OfficeSetting', officeSettingSchema);
