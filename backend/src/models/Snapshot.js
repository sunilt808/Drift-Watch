const mongoose = require('mongoose');

const entryFlagsSchema = new mongoose.Schema(
  {
    isSecretNamed: { type: Boolean, default: false },
    hasSecretValuePattern: { type: Boolean, default: false },
    isHighEntropy: { type: Boolean, default: false },
    hasLiveKeyPrefix: { type: Boolean, default: false },
    isLocalhost: { type: Boolean, default: false },
    isNonTlsHttp: { type: Boolean, default: false },
    isDebugFlag: { type: Boolean, default: false },
    isDevNodeEnv: { type: Boolean, default: false },
    isDebugLogLevel: { type: Boolean, default: false },
    isEmpty: { type: Boolean, default: false }
  },
  { _id: false }
);

const snapshotEntrySchema = new mongoose.Schema(
  {
    path: { type: String, required: true },
    type: { type: String, enum: ['string', 'number', 'boolean', 'null'], required: true },
    typeInferred: { type: Boolean, default: false },
    classification: { type: String, enum: ['plain', 'secret'], required: true },
    value: { type: mongoose.Schema.Types.Mixed, required: false },
    fingerprint: { type: String, required: false },
    preview: { type: String, required: false },
    length: { type: Number, default: 0 },
    flags: { type: entryFlagsSchema, default: () => ({}) }
  },
  { _id: false }
);

const snapshotSchema = new mongoose.Schema(
  {
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Project',
      required: true,
      index: true
    },
    environment: {
      type: String,
      required: true,
      trim: true
    },
    version: {
      type: Number,
      required: true,
      min: 1
    },
    format: {
      type: String,
      enum: ['env', 'json', 'yaml', 'k8s'],
      required: true
    },
    entries: {
      type: [snapshotEntrySchema],
      default: []
    },
    warnings: {
      type: [String],
      default: []
    },
    summary: {
      totalKeys: { type: Number, default: 0 },
      secretCount: { type: Number, default: 0 },
      emptyCount: { type: Number, default: 0 },
      nullCount: { type: Number, default: 0 },
      warningCount: { type: Number, default: 0 },
      rulesVersion: { type: String, default: '1.0.0' }
    },
    contentDigest: {
      type: String,
      default: '',
      index: true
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

snapshotSchema.index({ projectId: 1, environment: 1, version: -1 }, { unique: true });

module.exports = mongoose.model('Snapshot', snapshotSchema);
