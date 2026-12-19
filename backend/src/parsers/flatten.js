const { ParseError } = require('../utils/errors');
const { MAX_KEYS, MAX_DEPTH } = require('../utils/constants');

/**
 * Determine canonical primitive type for a leaf value.
 *
 * @param {unknown} value
 * @returns {'string'|'number'|'boolean'|'null'}
 */
function detectPrimitiveType(value) {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value === 'boolean') {
    return 'boolean';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? 'number' : 'string';
  }
  return 'string';
}

/**
 * Recursively flatten nested objects and arrays into canonical dot/bracket paths.
 * Preserves null, empty string "", boolean, and number types.
 *
 * @param {Record<string, unknown>} rootObj
 * @param {{ typeInferred?: boolean, maxKeys?: number, maxDepth?: number }} [options]
 * @returns {{ entries: Array<{ path: string, type: string, typeInferred: boolean, value: unknown }>, warnings: string[] }}
 */
function flattenConfig(rootObj, options = {}) {
  const typeInferred = Boolean(options.typeInferred);
  const maxKeys = options.maxKeys || MAX_KEYS;
  const maxDepth = options.maxDepth || MAX_DEPTH;

  const entries = [];
  const warnings = [];
  const lowerPathOwners = new Map();

  function recordLeaf(pathStr, value) {
    if (entries.length >= maxKeys) {
      throw new ParseError(`Flattened configuration exceeds maximum of ${maxKeys} keys.`);
    }
    const lower = pathStr.toLowerCase();
    const existing = lowerPathOwners.get(lower);
    if (existing && existing !== pathStr) {
      warnings.push(`Case-only key collision detected between "${existing}" and "${pathStr}".`);
    } else if (!existing) {
      lowerPathOwners.set(lower, pathStr);
    }

    const type = typeInferred ? 'string' : detectPrimitiveType(value);
    const normalizedValue = type === 'null' ? null : typeInferred ? String(value ?? '') : value;

    entries.push({
      path: pathStr,
      type,
      typeInferred,
      value: normalizedValue
    });
  }

  function walk(node, currentPath, depth) {
    if (depth > maxDepth) {
      throw new ParseError(`Configuration nesting exceeds maximum depth of ${maxDepth}.`);
    }

    if (Array.isArray(node)) {
      recordLeaf(`${currentPath}.length`, node.length);
      for (let i = 0; i < node.length; i += 1) {
        walk(node[i], `${currentPath}[${i}]`, depth + 1);
      }
      return;
    }

    if (node !== null && typeof node === 'object') {
      const keys = Object.keys(node).sort();
      if (keys.length === 0 && currentPath) {
        warnings.push(`Empty object "{}" at "${currentPath}" omitted during flattening.`);
        return;
      }
      for (const key of keys) {
        const nextPath = currentPath ? `${currentPath}.${key}` : key;
        walk(node[key], nextPath, depth + 1);
      }
      return;
    }

    if (currentPath) {
      recordLeaf(currentPath, node);
    }
  }

  walk(rootObj || {}, '', 0);
  entries.sort((a, b) => a.path.localeCompare(b.path));

  return { entries, warnings };
}

module.exports = {
  flattenConfig,
  detectPrimitiveType
};
