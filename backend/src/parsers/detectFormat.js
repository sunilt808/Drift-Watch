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

const K8S_YAML_KIND_RE = /^\s*kind\s*:\s*['"]?(?:ConfigMap|Secret)['"]?(?:\s*(?:#.*)?)?$/m;
const K8S_JSON_KIND_RE = /^\s*\{[\s\S]{0,2000}"kind"\s*:\s*"(?:ConfigMap|Secret)"/;

/**
 * Inspect raw config content to detect Kubernetes ConfigMap/Secret manifests.
 *
 * @param {string} rawText
 * @returns {boolean}
 */
function looksLikeK8sManifest(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return false;
  }
  const clean = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  return K8S_YAML_KIND_RE.test(clean) || K8S_JSON_KIND_RE.test(clean);
}

/**
 * Shared format resolver used by both CLI and HTTP API uploads:
 * upgrades YAML/JSON payloads containing Kubernetes ConfigMap/Secret manifests to "k8s".
 *
 * @param {string} baseFormatOrFilename
 * @param {string} rawText
 * @param {{ isFilename?: boolean }} [options]
 * @returns {'env'|'json'|'yaml'|'k8s'}
 */
function resolveCanonicalFormat(baseFormatOrFilename, rawText, { isFilename = false } = {}) {
  const base = isFilename
    ? detectFormatFromFilename(baseFormatOrFilename)
    : normalizeFormat(baseFormatOrFilename);
  if ((base === 'yaml' || base === 'json') && looksLikeK8sManifest(rawText)) {
    return 'k8s';
  }
  return base;
}

module.exports = {
  detectFormatFromFilename,
  normalizeFormat,
  looksLikeK8sManifest,
  resolveCanonicalFormat
};
