const SEV_WEIGHT = { HIGH: 3, MEDIUM: 2, LOW: 1, INFO: 0 };

function pickPrimaryPair(scores = []) {
  if (!Array.isArray(scores) || scores.length === 0) return null;
  return (
    scores.find((s) => /^(?:prod|production)$/i.test(s.target) && /staging/i.test(s.baseline)) ||
    scores.find((s) => /^(?:prod|production)$/i.test(s.target)) ||
    scores[0]
  );
}

/**
 * Pure KPI computation helper (zero DB or Express imports).
 *
 * @param {{ scores?: Array<object>, findings?: Array<object>, samples?: Array<object>, gateEvents?: Array<object>, resolutionPairs?: Array<{ openedAt: string|Date, resolvedAt: string|Date }>, windowDays?: number, now?: Date|string|number }} params
 */
function computeProjectKpis({
  scores = [],
  findings = [],
  samples = [],
  gateEvents = [],
  resolutionPairs = [],
  windowDays = 7,
  now = new Date()
} = {}) {
  const nowMs = new Date(now).getTime();
  const primaryPair = pickPrimaryPair(scores);
  const currentScore = primaryPair ? Number(primaryPair.score.toFixed(1)) : null;

  const relevantSamples = primaryPair
    ? (samples || []).filter((s) => s.pair === primaryPair.pair)
    : [...(samples || [])];
  relevantSamples.sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));

  const cutoffMs = nowMs - windowDays * 86400 * 1000;
  const inWindow = relevantSamples.filter((s) => new Date(s.createdAt || 0).getTime() >= cutoffMs);
  let delta7d = 0;
  if (inWindow.length >= 2) {
    delta7d = Math.round((inWindow[inWindow.length - 1].score - inWindow[0].score) * 10) / 10;
  } else if (relevantSamples.length >= 2) {
    delta7d =
      Math.round(
        (relevantSamples[relevantSamples.length - 1].score - relevantSamples[0].score) * 10
      ) / 10;
  }

  const openFindings = (findings || []).filter((f) => (f.ackStatus || 'open') === 'open');
  const openBySeverity = { HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 };
  for (const f of openFindings) {
    openBySeverity[f.severity] = (openBySeverity[f.severity] || 0) + 1;
  }

  let passedCount = 0;
  let blockedCount = 0;
  for (const ev of gateEvents || []) {
    if (ev.eventType === 'GATE_PASSED') passedCount += 1;
    else if (ev.eventType === 'GATE_BLOCKED') blockedCount += 1;
  }
  const gateTotal = passedCount + blockedCount;
  const gatePassRate =
    gateTotal > 0 ? Math.round((passedCount / gateTotal) * 1000) / 10 : null;

  let mttrHours = null;
  if (Array.isArray(resolutionPairs) && resolutionPairs.length > 0) {
    const durations = resolutionPairs
      .map((p) => (new Date(p.resolvedAt).getTime() - new Date(p.openedAt).getTime()) / 3600000)
      .filter((h) => Number.isFinite(h) && h >= 0);
    if (durations.length > 0) {
      mttrHours = Math.round((durations.reduce((a, b) => a + b, 0) / durations.length) * 10) / 10;
    }
  }

  const driftFindingsCount = openFindings.filter((f) => f.severity !== 'INFO').length;
  const driftVelocityPerDay =
    Math.round((driftFindingsCount / Math.max(1, windowDays)) * 100) / 100;

  const keyStats = new Map();
  for (const f of findings || []) {
    const existing = keyStats.get(f.key) || {
      key: f.key,
      highestSeverity: 'INFO',
      findingCount: 0,
      environments: new Set()
    };
    existing.findingCount += 1;
    if ((SEV_WEIGHT[f.severity] || 0) > (SEV_WEIGHT[existing.highestSeverity] || 0)) {
      existing.highestSeverity = f.severity;
    }
    for (const env of f.environments || []) existing.environments.add(env);
    keyStats.set(f.key, existing);
  }

  const topRiskyKeys = [...keyStats.values()]
    .filter((item) => SEV_WEIGHT[item.highestSeverity] > 0)
    .sort(
      (a, b) =>
        (SEV_WEIGHT[b.highestSeverity] || 0) - (SEV_WEIGHT[a.highestSeverity] || 0) ||
        b.findingCount - a.findingCount ||
        a.key.localeCompare(b.key)
    )
    .slice(0, 5)
    .map((item) => ({
      key: item.key,
      highestSeverity: item.highestSeverity,
      findingCount: item.findingCount,
      environments: [...item.environments]
    }));

  return {
    primaryPair: primaryPair ? primaryPair.pair : null,
    currentScore,
    delta7d,
    openFindings: openFindings.length,
    openBySeverity,
    mttrHours,
    gatePassRate,
    gateEvaluations: gateTotal,
    driftVelocityPerDay,
    topRiskyKeys
  };
}

module.exports = {
  pickPrimaryPair,
  computeProjectKpis
};

