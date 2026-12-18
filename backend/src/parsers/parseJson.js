const { ParseError } = require('../utils/errors');
const { stripBom } = require('./parseEnv');

/**
 * Compute 1-based line and column from a character offset.
 *
 * @param {string} text
 * @param {number} position
 * @returns {{ line: number, column: number }}
 */
function offsetToLineCol(text, position) {
  const slice = text.slice(0, Math.max(0, position));
  const lines = slice.split('\n');
  return {
    line: lines.length,
    column: lines[lines.length - 1].length + 1
  };
}

/**
 * Parse JSON config safely without ever echoing raw input or secrets in errors.
 *
 * @param {string} rawText
 * @returns {{ data: Record<string, unknown>, warnings: string[], format: 'json', typeInferred: false }}
 */
function parseJson(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new ParseError('JSON configuration cannot be empty.', 1, 1);
  }

  const clean = stripBom(rawText);
  let parsed;
  try {
    parsed = JSON.parse(clean);
  } catch (err) {
    const posMatch = err.message && err.message.match(/position\s+(\d+)/i);
    const lineColMatch = err.message && err.message.match(/line\s+(\d+)\s+column\s+(\d+)/i);

    let line = null;
    let column = null;
    if (lineColMatch) {
      line = Number(lineColMatch[1]);
      column = Number(lineColMatch[2]);
    } else if (posMatch) {
      const loc = offsetToLineCol(clean, Number(posMatch[1]));
      line = loc.line;
      column = loc.column;
    }

    throw new ParseError('Invalid JSON syntax.', line, column);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ParseError('JSON root must be an object of configuration keys.', 1, 1);
  }

  return {
    data: parsed,
    warnings: [],
    format: 'json',
    typeInferred: false
  };
}

module.exports = {
  parseJson
};
