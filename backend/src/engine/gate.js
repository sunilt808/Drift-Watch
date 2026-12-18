const { computePairSyncScore } = require('./score');
const { isProdEnv } = require('./rules');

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

module.exports = {
  evaluatePromotionGate
};
