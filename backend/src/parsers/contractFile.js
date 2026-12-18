const { parseEnv } = require('./parseEnv');
const { ParseError } = require('../utils/errors');

/**
 * Parse a checked-in `driftwatch.schema.json` or `.env.example` contract file
 * into canonical contractRules + bannedRules.
 *
 * @param {string} rawText
 * @param {'schema'|'env-example'} kind
 * @returns {{ contractRules: Array<object>, bannedRules: Array<object> }}
 */
function parseContractFile(rawText, kind = 'schema') {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new ParseError('Contract file cannot be empty.');
  }

  if (kind === 'env-example') {
    const parsed = parseEnv(rawText);
    const contractRules = Object.keys(parsed.data).map((key) => ({
      key,
      required: true,
      allowedValues: [],
      environments: []
    }));
    return { contractRules, bannedRules: [], patchableKeys: [] };
  }

  let doc;
  try {
    doc = JSON.parse(rawText);
  } catch {
    throw new ParseError('Invalid driftwatch.schema.json syntax.');
  }

  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new ParseError('driftwatch.schema.json must be a JSON object.');
  }

  const keysObj = doc.keys && typeof doc.keys === 'object' ? doc.keys : doc;
  const contractRules = [];
  const bannedRules = [];

  for (const [key, spec] of Object.entries(keysObj)) {
    if (
      key === '$schema' ||
      key === 'banned' ||
      key === 'patchableKeys' ||
      !spec ||
      typeof spec !== 'object'
    ) {
      continue;
    }

    const baseRule = {
      key,
      required: Boolean(spec.required),
      ...(spec.type ? { expectedType: spec.type } : {}),
      ...(typeof spec.minLength === 'number' ? { minLength: spec.minLength } : {}),
      ...(typeof spec.min === 'number' ? { minNumber: spec.min } : {}),
      ...(typeof spec.max === 'number' ? { maxNumber: spec.max } : {}),
      ...(spec.pattern ? { pattern: String(spec.pattern) } : {}),
      allowedValues: Array.isArray(spec.allowedValues) ? spec.allowedValues.map(String) : [],
      environments: Array.isArray(spec.environments) ? spec.environments.map(String) : []
    };
    contractRules.push(baseRule);

    if (spec.perEnv && typeof spec.perEnv === 'object') {
      for (const [envName, envSpec] of Object.entries(spec.perEnv)) {
        if (!envSpec || typeof envSpec !== 'object') continue;
        contractRules.push({
          key,
          required: envSpec.required !== undefined ? Boolean(envSpec.required) : Boolean(spec.required),
          ...(envSpec.type ? { expectedType: envSpec.type } : {}),
          ...(typeof envSpec.minLength === 'number' ? { minLength: envSpec.minLength } : {}),
          ...(typeof envSpec.min === 'number' ? { minNumber: envSpec.min } : {}),
          ...(typeof envSpec.max === 'number' ? { maxNumber: envSpec.max } : {}),
          ...(envSpec.pattern ? { pattern: String(envSpec.pattern) } : {}),
          allowedValues: Array.isArray(envSpec.allowedValues) ? envSpec.allowedValues.map(String) : [],
          environments: [envName]
        });
      }
    }
  }

  if (Array.isArray(doc.banned)) {
    for (const item of doc.banned) {
      if (item && (item.key || item.valuePattern)) {
        bannedRules.push({
          key: item.key ? String(item.key) : '',
          valuePattern: item.valuePattern ? String(item.valuePattern) : '',
          environments: Array.isArray(item.environments) ? item.environments.map(String) : [],
          reason: item.reason ? String(item.reason) : 'Banned configuration value'
        });
      }
    }
  }

  const patchableKeys = Array.isArray(doc.patchableKeys) ? doc.patchableKeys.map(String) : [];
  return { contractRules, bannedRules, patchableKeys };
}

module.exports = {
  parseContractFile
};
