const YAML = require('yaml');
const { normalizeFormat } = require('../parsers/detectFormat');
const { compareEntries } = require('./diff');

/**
 * Set a nested dot/bracket key path inside an object for structured JSON/YAML patches.
 *
 * @param {object} root
 * @param {string} pathStr
 * @param {unknown} value
 */
function setNestedPath(root, pathStr, value) {
  if (/\.length$/.test(pathStr)) {
    return;
  }
  const cleanSegments = pathStr
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean);

  let curr = root;
  for (let i = 0; i < cleanSegments.length - 1; i += 1) {
    const seg = cleanSegments[i];
    if (typeof curr[seg] !== 'object' || curr[seg] === null) {
      curr[seg] = {};
    }
    curr = curr[seg];
  }
  curr[cleanSegments[cleanSegments.length - 1]] = value;
}

/**
 * Generate a safe remediation patch for targetEnv based on baselineEnv.
 * Secrets are ALWAYS emitted as <REPLACE_ME> placeholders; conflicts are never auto-overwritten.
 *
 * @param {{ targetEnv: string, baselineEnv: string, targetEntries: Array<object>, baselineEntries: Array<object>, format?: string }} params
 * @returns {{ target: string, baseline: string, format: 'env'|'json'|'yaml', patch: string, placeholders: string[], proposals: string[], conflicts: string[] }}
 */
function generateFixPatch({ targetEnv, baselineEnv, targetEntries, baselineEntries, format = 'env' }) {
  const canonicalFormat = normalizeFormat(format);
  const targetMap = new Map((targetEntries || []).map((e) => [e.path, e]));
  const baselineSorted = [...(baselineEntries || [])].sort((a, b) => a.path.localeCompare(b.path));

  const placeholders = [];
  const proposals = [];
  const conflicts = [];
  const missingItems = [];

  for (const baseEntry of baselineSorted) {
    if (/\.length$/.test(baseEntry.path)) {
      continue;
    }

    const targetEntry = targetMap.get(baseEntry.path);
    if (!targetEntry) {
      if (baseEntry.classification === 'secret') {
        placeholders.push(baseEntry.path);
        missingItems.push({
          key: baseEntry.path,
          isSecret: true,
          value: '<REPLACE_ME>',
          comment: `SECRET placeholder (baseline preview: ${baseEntry.preview || '••••'})`
        });
      } else {
        proposals.push(baseEntry.path);
        missingItems.push({
          key: baseEntry.path,
          isSecret: false,
          value: baseEntry.value,
          comment: `PROPOSAL from ${baselineEnv} (${baseEntry.type})`
        });
      }
      continue;
    }

    const cmp = compareEntries(targetEntry, baseEntry);
    if (!cmp.compatible || !cmp.equal) {
      conflicts.push(baseEntry.path);
    }
  }

  let patch = '';
  if (canonicalFormat === 'env') {
    const lines = [
      `# DriftWatch remediation patch for "${targetEnv}" (baseline: "${baselineEnv}")`,
      '# Secret values are intentionally omitted (<REPLACE_ME>).'
    ];
    for (const item of missingItems) {
      const formattedVal = item.value === null ? '' : String(item.value);
      lines.push(`${item.key}=${formattedVal} # ${item.comment}`);
    }
    for (const key of conflicts) {
      lines.push(`# CONFLICT ${key}: differs between ${targetEnv} and ${baselineEnv} (review manually)`);
    }
    patch = lines.join('\n');
  } else if (canonicalFormat === 'yaml') {
    const obj = {};
    for (const item of missingItems) {
      setNestedPath(obj, item.key, item.value);
    }
    const header = [
      `# DriftWatch remediation patch for "${targetEnv}" (baseline: "${baselineEnv}")`,
      '# Secret values are intentionally omitted (<REPLACE_ME>).'
    ];
    const body = Object.keys(obj).length > 0 ? YAML.stringify(obj).trimEnd() : '# No missing keys to add.';
    const conflictLines = conflicts.map(
      (key) => `# CONFLICT ${key}: differs between ${targetEnv} and ${baselineEnv} (review manually)`
    );
    patch = [...header, body, ...conflictLines].join('\n');
  } else {
    const obj = {};
    for (const item of missingItems) {
      setNestedPath(obj, item.key, item.value);
    }
    patch = JSON.stringify(obj, null, 2);
  }

  return {
    target: targetEnv,
    baseline: baselineEnv,
    format: canonicalFormat,
    patch,
    placeholders,
    proposals,
    conflicts
  };
}

module.exports = {
  generateFixPatch
};
