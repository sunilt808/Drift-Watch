const { computePairSyncScore, computeAllPairScores } = require('./score');
const { isProdEnv, evaluateFindings } = require('./rules');
const { buildDriftMatrix } = require('./diff');
const { applyKeyAliases, evaluateContractRules, evaluateBannedRules } = require('./contracts');

/**
 * Evaluate a pre-deployment promotion gate from baseline -> target environment
 * against configurable DevOps policy thresholds.
 *
 * @param {{
 *   targetEnv: string,
 *   baselineEnv: string,
 *   targetEntries: Array<object>,
 *   baselineEntries: Array<object>,
 *   findings: Array<object>,
 *   policy?: {
 *     minSyncScore?: number,
 *     blockOnHigh?: boolean,
 *     blockOnMediumInTarget?: boolean,
 *     blockOnSecretReuse?: boolean,
 *     requiredKeys?: string[]
 *   }
 * }} params
 * @returns {{ status: 'PASSED'|'BLOCKED', targetEnv: string, baselineEnv: string, syncScore: number, policy: object, checks: Array<object>, summary: object }}
 */
function evaluatePromotionGate({
  targetEnv,
  baselineEnv,
  targetEntries,
  baselineEntries,
  findings,
  policy = {}
}) {
  const effectivePolicy = {
    minSyncScore: typeof policy.minSyncScore === 'number' ? policy.minSyncScore : 80,
    blockOnHigh: policy.blockOnHigh !== false,
    blockOnMediumInTarget: Boolean(policy.blockOnMediumInTarget),
    blockOnSecretReuse: policy.blockOnSecretReuse !== false,
    requiredKeys: Array.isArray(policy.requiredKeys) ? policy.requiredKeys : []
  };

  const scoreMetrics = computePairSyncScore(targetEntries, baselineEntries);
  const targetFindings = (findings || []).filter((f) =>
    f.environments.includes(targetEnv)
  );
  const highFindings = targetFindings.filter((f) => f.severity === 'HIGH');
  const mediumFindings = targetFindings.filter((f) => f.severity === 'MEDIUM');
  const reuseFindings = (findings || []).filter(
    (f) => f.ruleId === 'SECRET_REUSE_ACROSS_ENVS' && f.environments.includes(targetEnv)
  );

  const targetKeys = new Set((targetEntries || []).map((e) => e.path));
  const missingRequired = effectivePolicy.requiredKeys.filter((k) => !targetKeys.has(k));

  const checks = [
    {
      id: 'MIN_SYNC_SCORE',
      label: `Sync Score (${targetEnv} vs ${baselineEnv}) >= ${effectivePolicy.minSyncScore}%`,
      passed: scoreMetrics.score >= effectivePolicy.minSyncScore,
      actual: `${scoreMetrics.score.toFixed(1)}%`
    },
    {
      id: 'NO_HIGH_FINDINGS',
      label: `Zero HIGH risk findings affecting ${targetEnv}`,
      passed: !effectivePolicy.blockOnHigh || highFindings.length === 0,
      actual: `${highFindings.length} HIGH finding(s)`
    },
    {
      id: 'NO_SECRET_REUSE',
      label: `No secret reuse between ${targetEnv} and non-${targetEnv} environments`,
      passed: !effectivePolicy.blockOnSecretReuse || reuseFindings.length === 0,
      actual: `${reuseFindings.length} reused secret(s)`
    }
  ];

  if (effectivePolicy.blockOnMediumInTarget) {
    checks.push({
      id: 'NO_MEDIUM_FINDINGS',
      label: `Zero MEDIUM risk findings affecting ${targetEnv}`,
      passed: mediumFindings.length === 0,
      actual: `${mediumFindings.length} MEDIUM finding(s)`
    });
  }

  if (effectivePolicy.requiredKeys.length > 0) {
    checks.push({
      id: 'REQUIRED_KEYS',
      label: `Required release keys present in ${targetEnv}`,
      passed: missingRequired.length === 0,
      actual:
        missingRequired.length === 0
          ? 'All present'
          : `Missing: ${missingRequired.join(', ')}`
    });
  }

  const allPassed = checks.every((c) => c.passed);

  return {
    status: allPassed ? 'PASSED' : 'BLOCKED',
    targetEnv,
    baselineEnv,
    isTargetProd: isProdEnv(targetEnv),
    syncScore: scoreMetrics.score,
    policy: effectivePolicy,
    checks,
    summary: {
      totalChecks: checks.length,
      failedChecks: checks.filter((c) => !c.passed).length,
      highCount: highFindings.length,
      mediumCount: mediumFindings.length
    }
  };
}

function normalizeEntriesByEnv(snapMap, environments, aliases = [], ignoredKeys = []) {
  const ignoredSet = new Set((ignoredKeys || []).map((k) => String(k).trim()).filter(Boolean));
  const entriesByEnv = {};
  const aliasWarnings = [];

  for (const env of environments) {
    const rawEntries = (snapMap[env]?.entries || []).filter((e) => !ignoredSet.has(e.path));
    const { entries, aliasWarnings: warns } = applyKeyAliases(rawEntries, aliases);
    entriesByEnv[env] = entries.filter((e) => !ignoredSet.has(e.path));
    for (const w of warns) {
      aliasWarnings.push(`[${env}] ${w}`);
    }
  }

  return { entriesByEnv, aliasWarnings };
}

function attachFindingStatesToFindings(findings = [], findingStates = [], nowMs = Date.now()) {
  const stateMap = new Map((findingStates || []).map((s) => [`${s.ruleId}::${s.key}`, s]));
  return findings.map((f) => {
    const state = stateMap.get(`${f.ruleId}::${f.key}`);
    const expiresAtIso = state?.expiresAt ? new Date(state.expiresAt).toISOString() : null;
    const isExpiredMute =
      state?.status === 'muted' &&
      Boolean(state?.expiresAt) &&
      new Date(state.expiresAt).getTime() <= nowMs;
    return {
      ...f,
      ackStatus: isExpiredMute ? 'open' : state?.status || 'open',
      owner: state?.owner || '',
      ackReason: state?.reason || '',
      expiresAt: expiresAtIso,
      expiredMute: Boolean(isExpiredMute)
    };
  });
}

/**
 * Shared pure drift + policy evaluation pipeline used across /drift, /snapshots gate previews,
 * and ScoreSample time-series recording so gate verdicts never drift between endpoints.
 */
function evaluateSnapshotPolicyBundle({
  snapMap,
  environments,
  aliases = [],
  ignoredKeys = [],
  contractRules = [],
  bannedRules = [],
  extraFindings = [],
  findingStates = [],
  nowMs = Date.now()
}) {
  const { entriesByEnv, aliasWarnings } = normalizeEntriesByEnv(
    snapMap,
    environments,
    aliases,
    ignoredKeys
  );
  const matrix = buildDriftMatrix(entriesByEnv, environments);
  const scores = computeAllPairScores(entriesByEnv, environments);
  const contractFindings = evaluateContractRules(entriesByEnv, environments, contractRules);
  const bannedFindings = evaluateBannedRules(entriesByEnv, environments, bannedRules);

  const { findings: rawFindings, severityCounts } = evaluateFindings({
    rows: matrix.rows,
    entriesByEnv,
    environments,
    extraFindings: [...contractFindings, ...bannedFindings, ...extraFindings]
  });

  const findings = attachFindingStatesToFindings(rawFindings, findingStates, nowMs);
  const activeFindings = findings.filter((f) => f.ackStatus !== 'muted');

  return {
    entriesByEnv,
    aliasWarnings,
    matrix,
    scores,
    findings,
    activeFindings,
    severityCounts
  };
}

module.exports = {
  evaluatePromotionGate,
  normalizeEntriesByEnv,
  attachFindingStatesToFindings,
  evaluateSnapshotPolicyBundle
};
