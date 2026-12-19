const YAML = require('yaml');

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_PATH_RE = /^[A-Za-z0-9_-]+(?:\[\d+\])*(?:\.[A-Za-z0-9_-]+(?:\[\d+\])*)*$/;

function parsePathSegments(keyPath) {
  if (typeof keyPath !== 'string' || !VALID_PATH_RE.test(keyPath)) {
    throw new Error(`Invalid key path syntax "${keyPath}".`);
  }
  const segments = [];
  const tokenRe = /([^.[\]]+)|\[(\d+)\]/g;
  let match;
  while ((match = tokenRe.exec(keyPath)) !== null) {
    if (match[1] !== undefined) {
      if (FORBIDDEN_PATH_SEGMENTS.has(match[1])) {
        throw new Error(`Unsafe path segment "${match[1]}" rejected.`);
      }
      segments.push(match[1]);
    } else if (match[2] !== undefined) {
      segments.push(Number(match[2]));
    }
  }
  return segments;
}

function setNestedValue(rootObj, keyPath, value) {
  const segments = parsePathSegments(keyPath);
  let cursor = rootObj;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    const nextSeg = segments[i + 1];
    if (typeof seg === 'number') {
      if (!Array.isArray(cursor)) {
        throw new Error(`Expected array before index [${seg}] in "${keyPath}".`);
      }
      if (cursor[seg] === null || cursor[seg] === undefined || typeof cursor[seg] !== 'object') {
        cursor[seg] = typeof nextSeg === 'number' ? [] : {};
      }
      cursor = cursor[seg];
    } else {
      if (
        !Object.prototype.hasOwnProperty.call(cursor, seg) ||
        cursor[seg] === null ||
        cursor[seg] === undefined ||
        typeof cursor[seg] !== 'object'
      ) {
        cursor[seg] = typeof nextSeg === 'number' ? [] : {};
      }
      cursor = cursor[seg];
    }
  }
  const leaf = segments[segments.length - 1];
  cursor[leaf] = value;
}

const ENV_KEY_STRICT_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

function formatEnvScalar(value, quoteStyle = '') {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[\r\n]/.test(str)) {
    throw new Error('Multiline values are rejected in .env patches to prevent line injection.');
  }
  if (quoteStyle === '"' || /[\s#]/.test(str)) {
    return `"${str.replace(/"/g, '\\"')}"`;
  }
  if (quoteStyle === "'") {
    return `'${str.replace(/'/g, "\\'")}'`;
  }
  return str;
}

/**
 * Update or append keys in a .env file while preserving existing comments, blank lines,
 * key ordering, export prefixes, and inline formatting.
 * Aligns key grammar ([A-Za-z0-9_.-]) with parseEnv and rejects multiline or unsafe keys.
 *
 * @param {string} rawText
 * @param {Record<string, unknown>} updates
 * @returns {string}
 */
function patchEnvPreservingComments(rawText, updates) {
  const eol = rawText && rawText.includes('\r\n') ? '\r\n' : '\n';
  const lines = rawText ? rawText.split(/\r?\n/) : [];
  // Remove a single trailing empty entry from trailing newline so appending stays neat
  const hadTrailingNewline = rawText.endsWith('\n');
  if (hadTrailingNewline && lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  for (const key of Object.keys(updates || {})) {
    if (!ENV_KEY_STRICT_RE.test(key) || FORBIDDEN_PATH_SEGMENTS.has(key)) {
      throw new Error(`Unsafe or invalid .env key "${key}" rejected.`);
    }
  }

  const remaining = new Map(Object.entries(updates || {}));
  const outLines = lines.map((line) => {
    const match = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
    if (!match) return line;
    const [, prefix, key, rhs] = match;
    if (!remaining.has(key)) return line;

    const nextVal = remaining.get(key);
    remaining.delete(key);

    let quoteStyle = '';
    const trimmedRhs = rhs.trim();
    if (trimmedRhs.startsWith('"')) quoteStyle = '"';
    else if (trimmedRhs.startsWith("'")) quoteStyle = "'";

    return `${prefix}${key}=${formatEnvScalar(nextVal, quoteStyle)}`;
  });

  for (const [key, val] of remaining.entries()) {
    outLines.push(`${key}=${formatEnvScalar(val)}`);
  }

  return outLines.length > 0 ? `${outLines.join(eol)}${eol}` : '';
}

/**
 * Update nested keys in YAML via eemeli/yaml AST document so comments and untouched keys persist.
 *
 * @param {string} rawText
 * @param {Array<{ key: string, value: unknown }>} updates
 * @returns {string}
 */
function patchYamlPreservingComments(rawText, updates) {
  const doc = YAML.parseDocument(rawText || '');
  for (const { key, value } of updates) {
    const segments = parsePathSegments(key);
    doc.setIn(segments, value);
  }
  return doc.toString();
}

module.exports = {
  parsePathSegments,
  setNestedValue,
  patchEnvPreservingComments,
  patchYamlPreservingComments
};
