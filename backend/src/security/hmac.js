const crypto = require('crypto');

/**
 * Generate a random 32-byte hex project HMAC key.
 *
 * @returns {string}
 */
function generateProjectHashKey() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Compute deterministic keyed HMAC-SHA256 fingerprint for a secret entry.
 *
 * @param {string} projectKey
 * @param {string} pepper
 * @param {string} pathStr
 * @param {unknown} rawValue
 * @returns {string}
 */
function computeFingerprint(projectKey, pepper, pathStr, rawValue) {
  if (!projectKey || !pepper) {
    throw new Error('Both projectKey and pepper are required to compute HMAC fingerprint.');
  }
  const hmacKey = `${projectKey}:${pepper}`;
  const payload = `${pathStr}:${rawValue === null || rawValue === undefined ? '' : String(rawValue)}`;
  return crypto.createHmac('sha256', hmacKey).update(payload, 'utf8').digest('hex');
}

/**
 * Constant-time comparison of two hex HMAC fingerprints.
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function compareFingerprints(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

module.exports = {
  generateProjectHashKey,
  computeFingerprint,
  compareFingerprints
};
