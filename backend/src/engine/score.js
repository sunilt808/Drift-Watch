const { compareEntries } = require('./diff');

/**
 * Compute pairwise Sync Score between a target and baseline environment.
 * Weights: 1.0 identical, 0.5 compatible type with differing value/fingerprint,
 * 0.0 missing or explicit non-inferred type mismatch.
 *
 * @param {Array<object>} targetEntries
 * @param {Array<object>} baselineEntries
 * @returns {{ score: number, unionCount: number, identicalCount: number, diffCount: number, mismatchCount: number, missingCount: number }}
 */
function computePairSyncScore(targetEntries, baselineEntries) {
  const targetMap = new Map((targetEntries || []).map((e) => [e.path, e]));
  const baselineMap = new Map((baselineEntries || []).map((e) => [e.path, e]));
  const unionKeys = new Set([...targetMap.keys(), ...baselineMap.keys()]);

  if (unionKeys.size === 0) {
    return {
      score: 100,
      unionCount: 0,
      identicalCount: 0,
      diffCount: 0,
      mismatchCount: 0,
      missingCount: 0
    };
  }

  let weightSum = 0;
  let identicalCount = 0;
  let diffCount = 0;
  let mismatchCount = 0;
  let missingCount = 0;

  for (const key of unionKeys) {
    const t = targetMap.get(key);
    const b = baselineMap.get(key);

    if (!t || !b) {
      missingCount += 1;
      continue;
    }

    const cmp = compareEntries(t, b);
    if (!cmp.compatible) {
      mismatchCount += 1;
    } else if (cmp.equal) {
      weightSum += 1.0;
      identicalCount += 1;
    } else {
      weightSum += 0.5;
      diffCount += 1;
    }
  }

  const score = Math.round((weightSum / unionKeys.size) * 1000) / 10;

  return {
    score,
    unionCount: unionKeys.size,
    identicalCount,
    diffCount,
    mismatchCount,
    missingCount
  };
}

/**
 * Compute Sync Scores for every ordered environment pair.
 *
 * @param {Record<string, Array<object>>} entriesByEnv
 * @param {string[]} environments
 * @returns {Array<object>}
 */
function computeAllPairScores(entriesByEnv, environments) {
  const pairs = [];
  for (let i = 0; i < environments.length; i += 1) {
    for (let j = i + 1; j < environments.length; j += 1) {
      const envA = environments[i];
      const envB = environments[j];
      const isBProd = /^(?:prod|production)$/i.test(envB);
      const target = isBProd ? envB : envA;
      const baseline = isBProd ? envA : envB;
      const metrics = computePairSyncScore(entriesByEnv[target], entriesByEnv[baseline]);

      pairs.push({
        pair: `${target} vs ${baseline}`,
        target,
        baseline,
        ...metrics
      });
    }
  }
  return pairs;
}

/**
 * Simulate projected Sync Score if selected missing keys from baseline are adopted
 * and selected type-mismatched keys are aligned. Pure computation; never mutates DB.
 *
 * @param {{ targetEntries: Array<object>, baselineEntries: Array<object>, adoptKeys?: string[], alignKeys?: string[] }} params
 */
function simulateFixImpact({
  targetEntries,
  baselineEntries,
  adoptKeys = [],
  alignKeys = []
}) {
  const before = computePairSyncScore(targetEntries, baselineEntries);
  const adoptSet = new Set(adoptKeys);
  const alignSet = new Set(alignKeys);

  const baselineMap = new Map((baselineEntries || []).map((e) => [e.path, e]));
  const virtualMap = new Map((targetEntries || []).map((e) => [e.path, { ...e }]));

  for (const key of adoptSet) {
    const baseEntry = baselineMap.get(key);
    if (baseEntry && !virtualMap.has(key)) {
      virtualMap.set(
        key,
        baseEntry.classification === 'secret'
          ? { ...baseEntry, fingerprint: undefined, simulatedEqual: true }
          : { ...baseEntry }
      );
    }
  }

  for (const key of alignSet) {
    const baseEntry = baselineMap.get(key);
    const targetEntry = virtualMap.get(key);
    if (baseEntry && targetEntry) {
      virtualMap.set(key, {
        ...targetEntry,
        type: baseEntry.type,
        typeInferred: baseEntry.typeInferred,
        value:
          baseEntry.classification === 'secret'
            ? targetEntry.value
            : baseEntry.type === 'number'
              ? Number(targetEntry.value)
              : baseEntry.type === 'boolean'
                ? String(targetEntry.value) === 'true'
                : String(targetEntry.value ?? '')
      });
    }
  }

  const after = computePairSyncScore([...virtualMap.values()], baselineEntries);
  return {
    beforeScore: before.score,
    projectedScore: after.score,
    delta: Math.round((after.score - before.score) * 10) / 10,
    before,
    after
  };
}

module.exports = {
  computePairSyncScore,
  computeAllPairScores,
  simulateFixImpact
};
