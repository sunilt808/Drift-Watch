const mongoose = require('mongoose');

const auditEventSchema = new mongoose.Schema(
  {
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Project',
      required: true,
      index: true
    },
    eventType: {
      type: String,
      enum: [
        'SNAPSHOT_INGESTED',
        'GATE_PASSED',
        'GATE_BLOCKED',
        'POLICY_UPDATED',
        'CONTRACT_IMPORTED',
        'FINDING_UPDATED',
        'MONITOR_ALERT',
        'MONITOR_OK',
        'LIVE_COMPARE',
        'CI_HEAL_ANALYZED',
        'DEMO_SEEDED'
      ],
      required: true
    },
    status: {
      type: String,
      enum: ['ok', 'warn', 'blocked'],
      default: 'ok'
    },
    actor: {
      type: String,
      default: 'local-operator'
    },
    environment: {
      type: String,
      default: ''
    },
    summary: {
      type: String,
      required: true
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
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

auditEventSchema.index({ projectId: 1, createdAt: -1 });
auditEventSchema.index({ eventType: 1, createdAt: -1 });

module.exports = mongoose.model('AuditEvent', auditEventSchema);
