const path = require('path');
const { AppError } = require('../utils/errors');
const { ALLOWED_FORMATS } = require('../utils/constants');

/**
 * Detect canonical config format solely from filename extension.
 * Ignores HTTP Content-Type headers by design.
 *
 * @param {string} filename
 * @returns {'env'|'json'|'yaml'}
 */
function detectFormatFromFilename(filename) {
  if (!filename || typeof filename !== 'string') {
    throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Missing filename for format detection.');
  }
  const base = path.basename(filename).toLowerCase();
  const ext = path.extname(base);

  if (base === '.env' || base.startsWith('.env.') || ext === '.env') {
    return 'env';
  }
  if (ext === '.json') {
    return 'json';
  }
  if (ext === '.yaml' || ext === '.yml') {
    return 'yaml';
  }

  throw new AppError(
    415,
    'UNSUPPORTED_MEDIA_TYPE',
    'Unsupported file extension. Allowed formats: .env, .json, .yaml, .yml.'
  );
}

/**
 * Normalize a format string (e.g. "yml" -> "yaml") and validate against allow-list.
 *
 * @param {string} format
 * @returns {'env'|'json'|'yaml'}
 */
function normalizeFormat(format) {
  const normalized = String(format || '')
    .trim()
    .toLowerCase()
    .replace(/^\./, '');
  const canonical = normalized === 'yml' ? 'yaml' : normalized;

  if (!ALLOWED_FORMATS.includes(canonical)) {
    throw new AppError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Unsupported config format. Allowed formats: env, json, yaml, k8s.'
    );
  }
  return canonical;
}

module.exports = {
  detectFormatFromFilename,
  normalizeFormat
};
