/**
 * Bucket secret length without exposing exact size for short/medium secrets.
 *
 * @param {number} length
 * @returns {'empty'|'<8'|'8-16'|'>16'}
 */
function getLengthBucket(length) {
  if (!length) {
    return 'empty';
  }
  if (length < 8) {
    return '<8';
  }
  if (length <= 16) {
    return '8-16';
  }
  return '>16';
}

/**
 * Create a minimal masked preview for a secret value.
 * Reveals at most 4 trailing characters only when length >= 20;
 * shorter secrets always render as bullets without character exposure.
 *
 * @param {unknown} rawValue
 * @returns {{ preview: string, length: number, bucket: 'empty'|'<8'|'8-16'|'>16' }}
 */
function maskSecret(rawValue) {
  if (rawValue === null || rawValue === undefined || rawValue === '') {
    return {
      preview: '•••• (empty)',
      length: 0,
      bucket: 'empty'
    };
  }
  const str = String(rawValue);
  const length = str.length;
  const bucket = getLengthBucket(length);
  const preview = length >= 20 ? `••••${str.slice(-4)} (${bucket})` : `•••• (${bucket})`;

  return {
    preview,
    length,
    bucket
  };
}

module.exports = {
  maskSecret,
  getLengthBucket
};
