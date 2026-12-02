import mongoose from 'mongoose';

const cronLogSchema = new mongoose.Schema(
  {
    jobName: {
      type: String,
      required: true,
      default: 'daily-maintenance'
    },
    officeCode: {
      type: String,
      required: true,
      default: 'zp-ceo-nanded',
      index: true
    },
    triggerSource: {
      type: String,
      enum: ['VERCEL_CRON', 'LOCAL_SCHEDULER', 'MANUAL_ADMIN', 'LAZY_ROLLOVER'],
      default: 'VERCEL_CRON'
    },
    status: {
      type: String,
      enum: ['SUCCESS', 'SKIPPED', 'ERROR'],
      default: 'SUCCESS'
    },
    expiredCount: {
      type: Number,
      default: 0
    },
    recalculatedCount: {
      type: Number,
      default: 0
    },
    officeStatusChanged: {
      type: Boolean,
      default: false
    },
    previousOfficeStatus: {
      type: String,
      default: ''
    },
    newOfficeStatus: {
      type: String,
      default: ''
    },
    durationMs: {
      type: Number,
      default: 0
    },
    message: {
      type: String,
      default: ''
    },
    executedAt: {
      type: Date,
      default: Date.now,
      index: true
    }
  },
  {
    timestamps: true
  }
);

cronLogSchema.index({ officeCode: 1, executedAt: -1 });

export const CronLog = mongoose.model('CronLog', cronLogSchema);
