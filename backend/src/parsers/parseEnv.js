const dotenv = require('dotenv');
const { ParseError } = require('../utils/errors');
const { MAX_KEYS } = require('../utils/constants');

const ENV_KEY_LINE_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=/;

/**
 * Strip optional UTF-8 BOM from input text.
 *
 * @param {string} text
 * @returns {string}
 */
function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Parse .env configuration text without mutating process.env.
 * Emits detailed duplicate-key override warnings while preserving empty string values.
 *
 * @param {string} rawText
 * @returns {{ data: Record<string, string>, warnings: string[], format: 'env', typeInferred: true }}
 */
function parseEnv(rawText) {
  if (typeof rawText !== 'string') {
    throw new ParseError('Configuration content must be text.');
  }

  const clean = stripBom(rawText);
  const warnings = [];
  const lineHistory = new Map();
  const lines = clean.split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const match = line.match(ENV_KEY_LINE_RE);
    if (match) {
      const key = match[1];
      const lineNum = idx + 1;
      if (lineHistory.has(key)) {
        lineHistory.get(key).push(lineNum);
      } else {
        lineHistory.set(key, [lineNum]);
      }
    }
  }

  for (const [key, lineNums] of lineHistory.entries()) {
    if (lineNums.length > 1) {
      const winnerLine = lineNums[lineNums.length - 1];
      const overridden = lineNums.slice(0, -1).join(', ');
      warnings.push(
        `Duplicate key "${key}" in .env (${lineNums.length} definitions): line ${winnerLine} overrode line(s) ${overridden}.`
      );
    }
  }

  const data = dotenv.parse(clean);
  if (Object.keys(data).length > MAX_KEYS) {
    throw new ParseError(`Configuration exceeds maximum allowed key count (${MAX_KEYS}).`);
  }

  return {
    data,
    warnings,
    format: 'env',
    typeInferred: true
  };
}

module.exports = {
  parseEnv,
  stripBom
};
