const mongoose = require('mongoose');

const scoreSampleSchema = new mongoose.Schema(
  {
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Project',
      required: true,
      index: true
    },
    pair: {
      type: String,
      required: true,
      trim: true
    },
    target: {
      type: String,
      required: true,
      trim: true
    },
    baseline: {
      type: String,
      required: true,
      trim: true
    },
    score: {
      type: Number,
      required: true,
      min: 0,
      max: 100
    },
    counts: {
      high: { type: Number, default: 0 },
      medium: { type: Number, default: 0 },
      low: { type: Number, default: 0 },
      consistent: { type: Number, default: 0 },
      valueDiff: { type: Number, default: 0 },
      typeMismatch: { type: Number, default: 0 },
      missing: { type: Number, default: 0 }
    },
    snapshotVersion: {
      type: Number,
      required: true,
      min: 1
    },
    gateStatus: {
      type: String,
      enum: ['PASSED', 'BLOCKED', 'UNKNOWN'],
      default: 'UNKNOWN'
    },
    createdAt: {
      type: Date,
      default: Date.now
    }
  },
  {
    toJSON: {
      transform: (_doc, ret) => {
        delete ret.__v;
        return ret;
      }
    }
  }
);

scoreSampleSchema.index({ projectId: 1, pair: 1, createdAt: 1 });
scoreSampleSchema.index(
  { projectId: 1, pair: 1, snapshotVersion: 1 },
  { unique: true }
);

module.exports = mongoose.model('ScoreSample', scoreSampleSchema);

