const SECRET_KEY_RE =
  /(?:^|[._-])(secret|token|password|passwd|pwd|api[_-]?key|private[_-]?key|access[_-]?key|client[_-]?secret|signing[_-]?key|encryption[_-]?key|auth[_-]?token|auth[_-]?key|master[_-]?key|session[_-]?key|webhook[_-]?secret|jwt[_-]?secret|dsn|credentials?|passphrase|bearer|salt|pepper)(?:$|[._-])|(?:Secret|Token|Password|ApiKey|PrivateKey|AccessKey|ClientSecret|SigningKey|Credential)$/i;

const SECRET_VALUE_PATTERNS = [
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9_]{8,}\b/,
  /\bwhsec_[A-Za-z0-9_]{8,}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /^eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}$/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@[^/\s]+/i
];

const LIVE_KEY_PREFIX_RE = /^(?:sk_live_|rk_live_|AKIA|ghp_)/;
const PLAIN_URL_WITHOUT_CREDS_RE = /^[a-z][a-z0-9+.-]*:\/\/[^@\s]+$/i;
const FILE_PATH_RE = /^(?:\/|\.\/|\.\.\/|[A-Za-z]:\\)[A-Za-z0-9._/\\-]+$/;
const HOSTNAME_RE = /^(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}(?::\d+)?$/;
const LOCALHOST_RE = /(?:^|\/\/|@)(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::|\/|$)/i;
const NON_TLS_HTTP_RE = /^http:\/\//i;

/**
 * Compute Shannon entropy (bits per character) for a string.
 *
 * @param {string} value
 * @returns {number}
 */
function shannonEntropy(value) {
  if (!value || typeof value !== 'string') {
    return 0;
  }
  const counts = new Map();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) || 0) + 1);
  }
  let entropy = 0;
  const len = value.length;
  for (const count of counts.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/**
 * Check whether a string looks like a high-entropy random secret (excluding URLs/paths/hosts).
 *
 * @param {string} value
 * @returns {boolean}
 */
function isHighEntropySecret(value) {
  if (typeof value !== 'string' || value.length < 20 || /\s/.test(value)) {
    return false;
  }
  if (
    PLAIN_URL_WITHOUT_CREDS_RE.test(value) ||
    FILE_PATH_RE.test(value) ||
    HOSTNAME_RE.test(value)
  ) {
    return false;
  }
  return shannonEntropy(value) > 4.2;
}

/**
 * Extract the trailing segment of a canonical flattened path.
 *
 * @param {string} pathStr
 * @returns {string}
 */
function extractLeafKey(pathStr) {
  const withoutIndex = String(pathStr || '').replace(/\[\d+\]$/, '');
  const parts = withoutIndex.split('.');
  return parts[parts.length - 1] || '';
}

/**
 * Classify a flattened configuration entry and compute ingestion-time flags.
 * Fail-closed: secret-named keys, known secret token shapes, and ambiguous high-entropy strings
 * are classified as "secret".
 *
 * @param {string} pathStr
 * @param {unknown} rawValue
 * @param {string} type
 * @returns {{ classification: 'plain'|'secret', flags: object }}
 */
function classifyEntry(pathStr, rawValue, type) {
  const str = rawValue === null || rawValue === undefined ? '' : String(rawValue);
  const leafKey = extractLeafKey(pathStr);

  const isSecretNamed = SECRET_KEY_RE.test(pathStr) || SECRET_KEY_RE.test(leafKey);
  const hasSecretValuePattern =
    type === 'string' && SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(str));
  const isHighEntropy = type === 'string' && isHighEntropySecret(str);
  const hasLiveKeyPrefix = type === 'string' && LIVE_KEY_PREFIX_RE.test(str);

  const isSecret = isSecretNamed || hasSecretValuePattern || isHighEntropy;

  const flags = {
    isSecretNamed,
    hasSecretValuePattern,
    isHighEntropy,
    hasLiveKeyPrefix,
    isLocalhost: type === 'string' && LOCALHOST_RE.test(str),
    isNonTlsHttp: type === 'string' && NON_TLS_HTTP_RE.test(str),
    isDebugFlag: /^(?:debug|app_debug|enable_debug)$/i.test(leafKey) && /^(?:true|1|yes|on)$/i.test(str),
    isDevNodeEnv: /^node_env$/i.test(leafKey) && /^dev(?:elopment)?$/i.test(str.trim()),
    isDebugLogLevel: /^log_level$/i.test(leafKey) && /^debug$/i.test(str.trim()),
    isEmpty: type === 'string' && str === ''
  };

  return {
    classification: isSecret ? 'secret' : 'plain',
    flags
  };
}

module.exports = {
  classifyEntry,
  shannonEntropy,
  isHighEntropySecret,
  extractLeafKey
};
