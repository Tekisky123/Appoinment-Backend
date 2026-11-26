import mongoose from 'mongoose';

const counterSchema = new mongoose.Schema(
  {
    _id: {
      type: String, // e.g. "queue_seq_2026-11-26" or "global_appointment_id"
      required: true
    },
    seq: {
      type: Number,
      default: 0
    }
  },
  {
    timestamps: true
  }
);

// Atomic sequence incrementer
counterSchema.statics.getNextSequence = async function (counterId) {
  const result = await this.findByIdAndUpdate(
    counterId,
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  );
  return result.seq;
};

export const Counter = mongoose.model('Counter', counterSchema);
