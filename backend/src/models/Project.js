const mongoose = require('mongoose');

const aliasSchema = new mongoose.Schema(
  {
    alias: { type: String, required: true, trim: true },
    canonical: { type: String, required: true, trim: true }
  },
  { _id: false }
);

const contractRuleSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, trim: true },
    required: { type: Boolean, default: false },
    expectedType: { type: String, enum: ['string', 'number', 'boolean', 'null'], required: false },
    minLength: { type: Number, required: false },
    minNumber: { type: Number, required: false },
    maxNumber: { type: Number, required: false },
    allowedValues: { type: [String], default: [] },
    pattern: { type: String, required: false, trim: true },
    environments: { type: [String], default: [] }
  },
  { _id: false }
);

const bannedRuleSchema = new mongoose.Schema(
  {
    key: { type: String, default: '', trim: true },
    valuePattern: { type: String, default: '', trim: true },
    environments: { type: [String], default: [] },
    reason: { type: String, default: 'Banned configuration value', trim: true }
  },
  { _id: false }
);

const findingStateSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, trim: true },
    ruleId: { type: String, required: true, trim: true },
    status: { type: String, enum: ['open', 'acknowledged', 'muted'], default: 'open' },
    owner: { type: String, default: '', trim: true },
    reason: { type: String, default: '', trim: true },
    expiresAt: { type: Date, default: null },
    updatedAt: { type: Date, default: Date.now }
  },
  { _id: false }
);

const gatePolicySchema = new mongoose.Schema(
  {
    minSyncScore: { type: Number, default: 80, min: 0, max: 100 },
    blockOnHigh: { type: Boolean, default: true },
    blockOnMediumInTarget: { type: Boolean, default: false },
    blockOnSecretReuse: { type: Boolean, default: true },
    enforceOnUpload: { type: Boolean, default: false },
    requiredKeys: { type: [String], default: [] },
    secretMaxAgeDays: { type: Number, default: 90, min: 1, max: 3650 }
  },
  { _id: false }
);

const monitorConfigSchema = new mongoose.Schema(
  {
    enabled: { type: Boolean, default: false },
    intervalMinutes: { type: Number, default: 15, min: 1, max: 1440 },
    webhookUrl: { type: String, default: '', trim: true },
    lastCheckedAt: { type: Date, default: null },
    lastStatus: { type: String, default: '' },
    lastHighCount: { type: Number, default: 0 }
  },
  { _id: false }
);

const projectSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      unique: true
    },
    description: {
      type: String,
      default: '',
      trim: true
    },
    environments: {
      type: [String],
      required: true,
      validate: {
        validator: (arr) => Array.isArray(arr) && arr.length >= 2,
        message: 'A project must define at least 2 environments.'
      }
    },
    aliases: {
      type: [aliasSchema],
      default: []
    },
    ignoredKeys: {
      type: [String],
      default: []
    },
    contractRules: {
      type: [contractRuleSchema],
      default: []
    },
    bannedRules: {
      type: [bannedRuleSchema],
      default: []
    },
    findingStates: {
      type: [findingStateSchema],
      default: []
    },
    gatePolicy: {
      type: gatePolicySchema,
      default: () => ({})
    },
    monitorConfig: {
      type: monitorConfigSchema,
      default: () => ({})
    },
    hashKey: {
      type: String,
      required: true,
      select: false
    }
  },
  {
    timestamps: true,
    toJSON: {
      transform: (_doc, ret) => {
        delete ret.hashKey;
        delete ret.__v;
        return ret;
      }
    },
    toObject: {
      transform: (_doc, ret) => {
        delete ret.hashKey;
        delete ret.__v;
        return ret;
      }
    }
  }
);

module.exports = mongoose.model('Project', projectSchema);
