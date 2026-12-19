const EventEmitter = require('events');

const MAX_STREAMS_PER_PROJECT = 20;

const ALLOWED_PAYLOAD_FIELDS = [
  'environment',
  'version',
  'deduplicated',
  'score',
  'baseline',
  'target',
  'status',
  'failedChecks',
  'ruleId',
  'key',
  'ackStatus',
  'decision',
  'mode',
  'highCount',
  'driftCount',
  'counts',
  'actor'
];

const channels = new Map();

function sanitizeEventPayload(payload = {}) {
  const safe = {};
  for (const field of ALLOWED_PAYLOAD_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(payload, field) && payload[field] !== undefined) {
      if (field === 'counts' && payload.counts && typeof payload.counts === 'object') {
        safe.counts = {
          totalKeys: Number(payload.counts.totalKeys || 0),
          consistent: Number(payload.counts.consistent || 0),
          valueDiff: Number(payload.counts.valueDiff || 0),
          typeMismatch: Number(payload.counts.typeMismatch || 0),
          missing: Number(payload.counts.missing || 0)
        };
      } else {
        safe[field] = payload[field];
      }
    }
  }
  return safe;
}

function getOrCreateChannel(projectId) {
  const key = String(projectId);
  let ch = channels.get(key);
  if (!ch) {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(MAX_STREAMS_PER_PROJECT + 10);
    ch = { emitter, listeners: new Set() };
    channels.set(key, ch);
  }
  return ch;
}

/**
 * Publish a typed allow-listed lifecycle event for a project's live SSE subscribers.
 * Never carries raw secret values or HMAC fingerprints.
 *
 * @param {string} projectId
 * @param {string} type
 * @param {Record<string, unknown>} [payload]
 */
function publishProjectEvent(projectId, type, payload = {}) {
  const key = String(projectId);
  const ch = channels.get(key);
  if (!ch || ch.listeners.size === 0) {
    return null;
  }

  const event = {
    type: String(type),
    projectId: key,
    ts: new Date().toISOString(),
    ...sanitizeEventPayload(payload)
  };
  ch.emitter.emit('message', event);
  return event;
}

/**
 * Subscribe to typed allow-listed lifecycle events for a project.
 * Caller must invoke the returned unsubscribe function on disconnect.
 *
 * @param {string} projectId
 * @param {(event: object) => void} handler
 * @returns {() => void}
 */
function subscribeProjectEvents(projectId, handler) {
  const key = String(projectId);
  const ch = getOrCreateChannel(key);
  ch.listeners.add(handler);
  ch.emitter.on('message', handler);

  return () => {
    ch.emitter.removeListener('message', handler);
    ch.listeners.delete(handler);
    if (ch.listeners.size === 0) {
      channels.delete(key);
    }
  };
}

function getProjectSubscriberCount(projectId) {
  const ch = channels.get(String(projectId));
  return ch ? ch.listeners.size : 0;
}

module.exports = {
  MAX_STREAMS_PER_PROJECT,
  publishProjectEvent,
  subscribeProjectEvents,
  getProjectSubscriberCount
};

