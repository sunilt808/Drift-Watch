const { compareFingerprints } = require('../security/hmac');

const ROW_STATUS_ORDER = {
  missing: 0,
  'type-mismatch': 1,
  'value-diff': 2,
  consistent: 3
};

/**
 * Derive normalized cell status from a stored snapshot entry.
 *
 * @param {object|null} entry
 * @returns {'missing'|'empty'|'null'|'present'}
 */
function getCellStatus(entry) {
  if (!entry) {
    return 'missing';
  }
  if (entry.type === 'null') {
    return 'null';
  }
  if (entry.flags?.isEmpty || (entry.classification === 'plain' && entry.value === '')) {
    return 'empty';
  }
  return 'present';
}

/**
 * Compare two stored snapshot entries for type compatibility and value/fingerprint equality.
 *
 * @param {object} a
 * @param {object} b
 * @returns {{ compatible: boolean, equal: boolean }}
 */
function compareEntries(a, b) {
  const bothTyped = !a.typeInferred && !b.typeInferred;
  if (bothTyped && a.type !== b.type) {
    return { compatible: false, equal: false };
  }

  if (a.classification === 'secret' || b.classification === 'secret') {
    if (a.classification !== b.classification) {
      return { compatible: true, equal: false };
    }
    const bothEmpty = Boolean(a.flags?.isEmpty) && Boolean(b.flags?.isEmpty);
    const simulatedMatch =
      a.classification === 'secret' &&
      b.classification === 'secret' &&
      (Boolean(a.simulatedEqual) || Boolean(b.simulatedEqual));
    const equal = bothEmpty || simulatedMatch || compareFingerprints(a.fingerprint, b.fingerprint);
    return { compatible: true, equal };
  }

  if (a.type === 'null' || b.type === 'null') {
    return { compatible: true, equal: a.type === 'null' && b.type === 'null' };
  }

  if (a.typeInferred || b.typeInferred) {
    return {
      compatible: true,
      equal: String(a.value ?? '') === String(b.value ?? '')
    };
  }

  return { compatible: true, equal: a.value === b.value };
}

/**
 * Convert an entry into a sanitized UI-safe cell object (never includes HMAC fingerprint).
 *
 * @param {object|null} entry
 * @param {boolean} isSecretRow
 * @returns {object}
 */
function toSafeCell(entry, isSecretRow) {
  if (!entry) {
    return {
      status: 'missing',
      type: null,
      typeInferred: false,
      classification: null,
      value: null,
      preview: null,
      flags: null
    };
  }

  const isSecret = entry.classification === 'secret' || isSecretRow;
  return {
    status: getCellStatus(entry),
    type: entry.type,
    typeInferred: Boolean(entry.typeInferred),
    classification: isSecret ? 'secret' : 'plain',
    value: isSecret ? null : entry.value,
    preview: entry.classification === 'secret' ? entry.preview : null,
    flags: entry.flags || {}
  };
}

/**
 * Compute union-of-keys drift matrix across multiple environments.
 *
 * @param {Record<string, Array<object>>} entriesByEnv
 * @param {string[]} environments
 * @returns {{ rows: Array<object>, counts: object }}
 */
function buildDriftMatrix(entriesByEnv, environments) {
  const envMaps = {};
  const allKeys = new Set();

  for (const env of environments) {
    const map = new Map();
    for (const entry of entriesByEnv[env] || []) {
      map.set(entry.path, entry);
      allKeys.add(entry.path);
    }
    envMaps[env] = map;
  }

  const rows = [];
  const counts = {
    totalKeys: allKeys.size,
    consistent: 0,
    valueDiff: 0,
    typeMismatch: 0,
    missing: 0
  };

  for (const key of allKeys) {
    const presentEntries = [];
    for (const env of environments) {
      const entry = envMaps[env].get(key);
      if (entry) {
        presentEntries.push({ env, entry });
      }
    }

    const isSecretRow = presentEntries.some((item) => item.entry.classification === 'secret');
    let hasTypeMismatch = false;
    let hasValueDiff = false;
    let hasSecretDiff = false;

    for (let i = 0; i < presentEntries.length; i += 1) {
      for (let j = i + 1; j < presentEntries.length; j += 1) {
        const cmp = compareEntries(presentEntries[i].entry, presentEntries[j].entry);
        if (!cmp.compatible) {
          hasTypeMismatch = true;
        } else if (!cmp.equal) {
          hasValueDiff = true;
          if (isSecretRow) {
            hasSecretDiff = true;
          }
        }
      }
    }

    let rowStatus = 'consistent';
    if (presentEntries.length < environments.length) {
      rowStatus = 'missing';
      counts.missing += 1;
    } else if (hasTypeMismatch) {
      rowStatus = 'type-mismatch';
      counts.typeMismatch += 1;
    } else if (hasValueDiff) {
      rowStatus = 'value-diff';
      counts.valueDiff += 1;
    } else {
      counts.consistent += 1;
    }

    const cells = {};
    for (const env of environments) {
      cells[env] = toSafeCell(envMaps[env].get(key) || null, isSecretRow);
    }

    rows.push({
      key,
      rowStatus,
      isSecret: isSecretRow,
      secretState: !isSecretRow
        ? null
        : presentEntries.length < 2
          ? 'single'
          : hasSecretDiff
            ? 'differs'
            : 'same',
      cells
    });
  }

  rows.sort((a, b) => {
    const orderDiff = ROW_STATUS_ORDER[a.rowStatus] - ROW_STATUS_ORDER[b.rowStatus];
    return orderDiff !== 0 ? orderDiff : a.key.localeCompare(b.key);
  });

  return { rows, counts };
}

/**
 * Compare two immutable snapshots of the same environment (e.g. v1 vs v2)
 * without exposing raw secrets or HMAC fingerprints.
 *
 * @param {object} fromSnapshot
 * @param {object} toSnapshot
 * @returns {{ environment: string, fromVersion: number, toVersion: number, counts: object, changes: Array<object> }}
 */
function compareSnapshotVersions(fromSnapshot, toSnapshot) {
  const fromMap = new Map((fromSnapshot.entries || []).map((e) => [e.path, e]));
  const toMap = new Map((toSnapshot.entries || []).map((e) => [e.path, e]));
  const allKeys = [...new Set([...fromMap.keys(), ...toMap.keys()])].sort((a, b) =>
    a.localeCompare(b)
  );

  const counts = { added: 0, removed: 0, modified: 0, unchanged: 0 };
  const changes = [];

  for (const key of allKeys) {
    const prev = fromMap.get(key) || null;
    const next = toMap.get(key) || null;

    let changeType = 'unchanged';
    if (!prev && next) {
      changeType = 'added';
      counts.added += 1;
    } else if (prev && !next) {
      changeType = 'removed';
      counts.removed += 1;
    } else {
      const cmp = compareEntries(prev, next);
      if (!cmp.compatible || !cmp.equal) {
        changeType = 'modified';
        counts.modified += 1;
      } else {
        counts.unchanged += 1;
      }
    }

    const isSecretRow =
      prev?.classification === 'secret' || next?.classification === 'secret';

    changes.push({
      key,
      changeType,
      isSecret: isSecretRow,
      before: toSafeCell(prev, isSecretRow),
      after: toSafeCell(next, isSecretRow)
    });
  }

  return {
    environment: toSnapshot.environment,
    fromVersion: fromSnapshot.version,
    toVersion: toSnapshot.version,
    counts,
    changes
  };
}

module.exports = {
  buildDriftMatrix,
  compareSnapshotVersions,
  compareEntries,
  getCellStatus
};
