const YAML = require('yaml');
const { normalizeFormat } = require('../parsers/detectFormat');
const { compareEntries } = require('./diff');
const { setNestedValue } = require('./patchPreserve');

function toSafeDisplayValue(entry) {
  if (!entry || entry.classification === 'secret') return null;
  return entry.value;
}

/**
 * Derive chronological per-key change timeline across snapshot versions without
 * ever exposing secret values or HMAC fingerprints.
 *
 * @param {Array<{ environment: string, version: number, createdAt: string|Date, entries: Array<object> }>} snapshots
 * @param {string} targetKey
 * @param {string[]} [environments]
 */
function computeKeyHistory(snapshots = [], targetKey, environments = []) {
  const byEnv = new Map();
  for (const snap of snapshots || []) {
    if (!snap || !snap.environment) continue;
    if (environments.length > 0 && !environments.includes(snap.environment)) continue;
    if (!byEnv.has(snap.environment)) byEnv.set(snap.environment, []);
    byEnv.get(snap.environment).push(snap);
  }

  const events = [];

  for (const [env, list] of byEnv.entries()) {
    const ordered = [...list].sort(
      (a, b) => (a.version || 0) - (b.version || 0) || new Date(a.createdAt || 0) - new Date(b.createdAt || 0)
    );

    let prevEntry = null;
    for (const snap of ordered) {
      const currentEntry = (snap.entries || []).find((e) => e.path === targetKey) || null;
      const createdAt = snap.createdAt ? new Date(snap.createdAt).toISOString() : null;

      if (!prevEntry && currentEntry) {
        events.push({
          environment: env,
          version: snap.version,
          createdAt,
          eventType: 'added',
          classification: currentEntry.classification,
          type: currentEntry.type,
          secretRotated: currentEntry.classification === 'secret',
          previousValue: null,
          value: toSafeDisplayValue(currentEntry),
          preview: currentEntry.classification === 'secret' ? currentEntry.preview || null : null
        });
      } else if (prevEntry && !currentEntry) {
        events.push({
          environment: env,
          version: snap.version,
          createdAt,
          eventType: 'removed',
          classification: prevEntry.classification,
          type: prevEntry.type,
          secretRotated: false,
          previousValue: toSafeDisplayValue(prevEntry),
          value: null,
          preview: null
        });
      } else if (prevEntry && currentEntry) {
        const cmp = compareEntries(prevEntry, currentEntry);
        if (!cmp.compatible || !cmp.equal) {
          const isSecret = currentEntry.classification === 'secret' || prevEntry.classification === 'secret';
          events.push({
            environment: env,
            version: snap.version,
            createdAt,
            eventType: 'changed',
            classification: isSecret ? 'secret' : 'plain',
            type: currentEntry.type,
            secretRotated: isSecret,
            previousValue: toSafeDisplayValue(prevEntry),
            value: toSafeDisplayValue(currentEntry),
            preview: isSecret ? currentEntry.preview || null : null
          });
        }
      }

      prevEntry = currentEntry;
    }
  }

  events.sort(
    (a, b) =>
      new Date(a.createdAt || 0) - new Date(b.createdAt || 0) ||
      a.version - b.version ||
      a.environment.localeCompare(b.environment)
  );

  return { key: targetKey, events };
}

/**
 * Generate a safe rollback patch reverting an environment from currentEntries back to
 * historical toEntries (from toVersion). Secrets are ALWAYS emitted as <REPLACE_ME>.
 */
function generateRollbackPatch({
  environment,
  currentVersion,
  toVersion,
  currentEntries = [],
  toEntries = [],
  format = 'env'
}) {
  const canonicalFormat = normalizeFormat(format);
  const currentMap = new Map(currentEntries.map((e) => [e.path, e]));
  const toSorted = [...toEntries].sort((a, b) => a.path.localeCompare(b.path));
  const toKeys = new Set(toSorted.map((e) => e.path));

  const restoredKeys = [];
  const placeholders = [];
  const removedKeys = [];
  const patchItems = [];

  for (const oldEntry of toSorted) {
    if (/\.length$/.test(oldEntry.path)) continue;
    const currEntry = currentMap.get(oldEntry.path);
    const matchesCurrent =
      currEntry &&
      compareEntries(currEntry, oldEntry).compatible &&
      compareEntries(currEntry, oldEntry).equal;

    if (!matchesCurrent) {
      if (oldEntry.classification === 'secret') {
        placeholders.push(oldEntry.path);
        patchItems.push({
          key: oldEntry.path,
          value: '<REPLACE_ME>',
          isSecret: true,
          comment: `SECRET rollback placeholder (v${toVersion} preview: ${oldEntry.preview || '••••'})`
        });
      } else {
        restoredKeys.push(oldEntry.path);
        patchItems.push({
          key: oldEntry.path,
          value: oldEntry.value,
          isSecret: false,
          comment: `ROLLBACK to v${toVersion} (${oldEntry.type})`
        });
      }
    }
  }

  for (const curr of currentEntries) {
    if (!/\.length$/.test(curr.path) && !toKeys.has(curr.path)) {
      removedKeys.push(curr.path);
    }
  }
  removedKeys.sort((a, b) => a.localeCompare(b));

  let patch = '';
  if (canonicalFormat === 'env') {
    const lines = [
      `# DriftWatch rollback patch for "${environment}" (v${currentVersion} -> v${toVersion})`,
      '# Secret values are intentionally omitted (<REPLACE_ME>).'
    ];
    for (const item of patchItems) {
      const val = item.value === null ? '' : String(item.value);
      lines.push(`${item.key}=${val} # ${item.comment}`);
    }
    for (const rk of removedKeys) {
      lines.push(`# REMOVE ${rk}: added after v${toVersion}`);
    }
    patch = lines.join('\n');
  } else if (canonicalFormat === 'yaml') {
    const obj = {};
    for (const item of patchItems) {
      setNestedValue(obj, item.key, item.value);
    }
    const header = [
      `# DriftWatch rollback patch for "${environment}" (v${currentVersion} -> v${toVersion})`,
      '# Secret values are intentionally omitted (<REPLACE_ME>).'
    ];
    const body =
      Object.keys(obj).length > 0 ? YAML.stringify(obj).trimEnd() : '# No non-secret keys to restore.';
    const remLines = removedKeys.map((rk) => `# REMOVE ${rk}: added after v${toVersion}`);
    patch = [...header, body, ...remLines].join('\n');
  } else {
    const obj = {};
    for (const item of patchItems) {
      setNestedValue(obj, item.key, item.value);
    }
    patch = JSON.stringify(obj, null, 2);
  }

  return {
    environment,
    fromVersion: currentVersion,
    toVersion,
    format: canonicalFormat,
    patch,
    restoredKeys,
    placeholders,
    removedKeys
  };
}

module.exports = {
  computeKeyHistory,
  generateRollbackPatch
};

