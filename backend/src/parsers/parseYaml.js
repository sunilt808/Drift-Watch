const YAML = require('yaml');
const { ParseError } = require('../utils/errors');
const { YAML_MAX_ALIAS_COUNT } = require('../utils/constants');
const { stripBom } = require('./parseEnv');

/**
 * Parse a single YAML 1.2 document with alias limits, duplicate-key rejection,
 * and no custom tags. Never echoes raw config content in errors.
 *
 * @param {string} rawText
 * @returns {{ data: Record<string, unknown>, warnings: string[], format: 'yaml', typeInferred: false }}
 */
function parseYaml(rawText) {
  if (typeof rawText !== 'string') {
    throw new ParseError('YAML configuration must be text.', 1, 1);
  }

  const clean = stripBom(rawText);
  if (!clean.trim()) {
    return {
      data: {},
      warnings: ['Empty YAML document parsed as 0 keys.'],
      format: 'yaml',
      typeInferred: false
    };
  }

  const docs = YAML.parseAllDocuments(clean, {
    uniqueKeys: true,
    customTags: [],
    strict: true,
    prettyErrors: false
  });

  if (docs.length > 1) {
    throw new ParseError('Multiple YAML documents are not supported.');
  }

  const doc = docs[0];
  if (doc.errors && doc.errors.length > 0) {
    const first = doc.errors[0];
    const pos = first.linePos && first.linePos[0];
    const safeMsg =
      first.code === 'DUPLICATE_KEY'
        ? 'Duplicate key detected in YAML document.'
        : 'Invalid YAML syntax.';
    throw new ParseError(safeMsg, pos ? pos.line : null, pos ? pos.col : null);
  }

  let data;
  try {
    data = doc.toJS({ maxAliasCount: YAML_MAX_ALIAS_COUNT });
  } catch {
    throw new ParseError(
      `YAML alias expansion exceeded maximum allowed count (${YAML_MAX_ALIAS_COUNT}).`
    );
  }

  if (data === null || data === undefined) {
    return {
      data: {},
      warnings: ['Empty YAML document parsed as 0 keys.'],
      format: 'yaml',
      typeInferred: false
    };
  }

  if (typeof data !== 'object' || Array.isArray(data)) {
    throw new ParseError('YAML root must be a mapping of configuration keys.', 1, 1);
  }

  return {
    data,
    warnings: [],
    format: 'yaml',
    typeInferred: false
  };
}

module.exports = {
  parseYaml
};
