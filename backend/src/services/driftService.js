const path = require('path');
const crypto = require('crypto');
const Project = require('../models/Project');
const Snapshot = require('../models/Snapshot');
const AuditEvent = require('../models/AuditEvent');
const { buildDriftMatrix, compareSnapshotVersions } = require('../engine/diff');
const { computeAllPairScores, simulateFixImpact } = require('../engine/score');
const { evaluateFindings } = require('../engine/rules');
const { generateFixPatch } = require('../engine/patch');
const { applyKeyAliases, evaluateContractRules, evaluateBannedRules } = require('../engine/contracts');
const { evaluatePromotionGate } = require('../engine/gate');
const { analyzeCodeCoverage, scanCodeDirectory } = require('../engine/codeScan');
const { diagnoseAndHealWithGemini } = require('./ciHealService');
const { computeFingerprint, compareFingerprints } = require('../security/hmac');
const { classifyEntry } = require('../security/classify');
const { AppError } = require('../utils/errors');

const WORKSPACE_ROOT = path.resolve(__dirname, '../../..');

async function loadLatestSnapshotsFull(projectId, environments) {
  const pairs = await Promise.all(
    environments.map(async (env) => {
      const snap = await Snapshot.findOne({ projectId, environment: env })
        .sort({ version: -1 })
        .lean();
      return [env, snap || null];
    })
  );
  const map = {};
  for (const [env, snap] of pairs) {
    map[env] = snap;
  }
  return map;
}

function escapeMdCell(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\r\n]+/g, ' ');
}

function normalizeWithAliases(latestMap, environments, aliases, ignoredKeys = []) {
  const ignoredSet = new Set((ignoredKeys || []).map((k) => String(k).trim()).filter(Boolean));
  const entriesByEnv = {};
  const aliasWarnings = [];
  for (const env of environments) {
    const rawEntries = (latestMap[env]?.entries || []).filter((e) => !ignoredSet.has(e.path));
    const { entries, aliasWarnings: warns } = applyKeyAliases(rawEntries, aliases);
    entriesByEnv[env] = entries.filter((e) => !ignoredSet.has(e.path));
    for (const w of warns) {
      aliasWarnings.push(`[${env}] ${w}`);
    }
  }
  return { entriesByEnv, aliasWarnings };
}

function attachFindingStates(findings, findingStates = []) {
  const nowMs = Date.now();
  const stateMap = new Map(
    (findingStates || []).map((s) => [`${s.ruleId}::${s.key}`, s])
  );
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

async function computeProjectDrift(projectId) {
  const project = await Project.findById(projectId).lean();
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }

  const latestMap = await loadLatestSnapshotsFull(project._id, project.environments);
  const activeEnvs = project.environments.filter((env) => Boolean(latestMap[env]));

  if (activeEnvs.length < 2) {
    throw new AppError(
      409,
      'INSUFFICIENT_SNAPSHOTS',
      'Upload snapshots for at least 2 environments before comparing drift.'
    );
  }

  const { entriesByEnv, aliasWarnings } = normalizeWithAliases(
    latestMap,
    activeEnvs,
    project.aliases,
    project.ignoredKeys
  );
  const latestVersions = {};
  const ingestionWarnings = [];
  let totalWarnings = aliasWarnings.length;

  for (const aw of aliasWarnings) {
    ingestionWarnings.push({ environment: 'aliases', version: null, message: aw });
  }

  for (const env of activeEnvs) {
    const snap = latestMap[env];
    const snapWarnings = snap.warnings || [];
    latestVersions[env] = {
      version: snap.version,
      format: snap.format,
      createdAt: snap.createdAt,
      warningCount: snapWarnings.length,
      warnings: snapWarnings
    };
    totalWarnings += snapWarnings.length;
    for (const msg of snapWarnings) {
      ingestionWarnings.push({ environment: env, version: snap.version, message: msg });
    }
  }

  const matrix = buildDriftMatrix(entriesByEnv, activeEnvs);
  const scores = computeAllPairScores(entriesByEnv, activeEnvs);
  const contractFindings = evaluateContractRules(entriesByEnv, activeEnvs, project.contractRules);
  const bannedFindings = evaluateBannedRules(entriesByEnv, activeEnvs, project.bannedRules);

  const { findings: rawFindings, severityCounts } = evaluateFindings({
    rows: matrix.rows,
    entriesByEnv,
    environments: activeEnvs,
    extraFindings: [...contractFindings, ...bannedFindings]
  });

  const findings = attachFindingStates(rawFindings, project.findingStates);

  return {
    projectId: String(project._id),
    projectName: project.name,
    environments: activeEnvs,
    latestVersions,
    ingestionWarnings,
    matrix,
    scores,
    findings,
    summary: {
      ...matrix.counts,
      severityCounts,
      totalWarnings
    }
  };
}

async function computeFixPatch({ projectId, target, baseline, format }) {
  const project = await Project.findById(projectId).lean();
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }
  if (target === baseline) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Target and baseline environments must differ.');
  }
  if (!project.environments.includes(target) || !project.environments.includes(baseline)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Target and baseline must belong to project environments.');
  }

  const [targetSnap, baselineSnap] = await Promise.all([
    Snapshot.findOne({ projectId: project._id, environment: target }).sort({ version: -1 }).lean(),
    Snapshot.findOne({ projectId: project._id, environment: baseline }).sort({ version: -1 }).lean()
  ]);

  if (!targetSnap || !baselineSnap) {
    throw new AppError(
      409,
      'INSUFFICIENT_SNAPSHOTS',
      `Snapshots are required for both "${target}" and "${baseline}" to generate a fix patch.`
    );
  }

  const { entriesByEnv } = normalizeWithAliases(
    { [target]: targetSnap, [baseline]: baselineSnap },
    [target, baseline],
    project.aliases,
    project.ignoredKeys
  );

  return generateFixPatch({
    targetEnv: target,
    baselineEnv: baseline,
    targetEntries: entriesByEnv[target],
    baselineEntries: entriesByEnv[baseline],
    format
  });
}

async function runPromotionGate({ projectId, target, baseline, policy, actor = 'local-operator' }) {
  const project = await Project.findById(projectId).lean();
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }
  if (target === baseline) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Target and baseline environments must differ.');
  }
  if (!project.environments.includes(target) || !project.environments.includes(baseline)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Target and baseline must belong to project environments.');
  }

  const drift = await computeProjectDrift(projectId);
  const latestMap = await loadLatestSnapshotsFull(project._id, [target, baseline]);
  if (!latestMap[target] || !latestMap[baseline]) {
    throw new AppError(
      409,
      'INSUFFICIENT_SNAPSHOTS',
      `Snapshots are required for both "${target}" and "${baseline}" to evaluate the promotion gate.`
    );
  }

  const { entriesByEnv } = normalizeWithAliases(
    latestMap,
    [target, baseline],
    project.aliases,
    project.ignoredKeys
  );
  const mergedPolicy = { ...(project.gatePolicy || {}), ...(policy || {}) };
  const result = evaluatePromotionGate({
    targetEnv: target,
    baselineEnv: baseline,
    targetEntries: entriesByEnv[target],
    baselineEntries: entriesByEnv[baseline],
    findings: drift.findings,
    policy: mergedPolicy
  });

  await AuditEvent.create({
    projectId: project._id,
    eventType: result.status === 'PASSED' ? 'GATE_PASSED' : 'GATE_BLOCKED',
    status: result.status === 'PASSED' ? 'ok' : 'blocked',
    actor,
    environment: target,
    summary: `Promotion gate ${baseline} → ${target}: ${result.status} (Sync ${result.syncScore.toFixed(1)}%, ${result.summary.failedChecks} failed check(s)).`,
    metadata: {
      target,
      baseline,
      status: result.status,
      syncScore: result.syncScore,
      failedChecks: result.summary.failedChecks
    }
  });

  return result;
}

async function simulateRemediation({ projectId, target, baseline, adoptKeys = [], alignKeys = [] }) {
  const project = await Project.findById(projectId).lean();
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }
  if (!project.environments.includes(target) || !project.environments.includes(baseline)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid target or baseline environment.');
  }

  const latestMap = await loadLatestSnapshotsFull(project._id, [target, baseline]);
  if (!latestMap[target] || !latestMap[baseline]) {
    throw new AppError(409, 'INSUFFICIENT_SNAPSHOTS', 'Snapshots required for both environments.');
  }

  const { entriesByEnv } = normalizeWithAliases(
    latestMap,
    [target, baseline],
    project.aliases,
    project.ignoredKeys
  );
  return simulateFixImpact({
    targetEntries: entriesByEnv[target],
    baselineEntries: entriesByEnv[baseline],
    adoptKeys,
    alignKeys
  });
}

async function compareProjectSnapshotVersions({ projectId, environment, from, to }) {
  const project = await Project.findById(projectId).lean();
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }
  if (!project.environments.includes(environment)) {
    throw new AppError(400, 'VALIDATION_ERROR', `Unknown environment "${environment}".`);
  }
  if (from === to) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Choose two different version numbers to compare.');
  }

  const [fromSnap, toSnap] = await Promise.all([
    Snapshot.findOne({ projectId: project._id, environment, version: from }).lean(),
    Snapshot.findOne({ projectId: project._id, environment, version: to }).lean()
  ]);

  if (!fromSnap || !toSnap) {
    throw new AppError(404, 'NOT_FOUND', 'One or both requested snapshot versions were not found.');
  }

  return compareSnapshotVersions(fromSnap, toSnap);
}

async function runCodeCoverageScan({ projectId, mode, dir, snippets }) {
  const project = await Project.findById(projectId).lean();
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }

  const latestMap = await loadLatestSnapshotsFull(project._id, project.environments);
  const activeEnvs = project.environments.filter((env) => Boolean(latestMap[env]));
  const { entriesByEnv } = normalizeWithAliases(
    latestMap,
    activeEnvs,
    project.aliases,
    project.ignoredKeys
  );

  if (mode === 'workspace') {
    const resolved = path.resolve(WORKSPACE_ROOT, dir || 'backend/src');
    if (
      resolved !== WORKSPACE_ROOT &&
      !resolved.startsWith(`${WORKSPACE_ROOT}${path.sep}`)
    ) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Workspace scan path must remain inside project root.');
    }
    return scanCodeDirectory(resolved, entriesByEnv, activeEnvs);
  }

  return analyzeCodeCoverage(snippets, entriesByEnv, activeEnvs);
}

async function runMonitorCheck({ projectId, hashPepper, actor = 'monitor-cron', retryBaseMs }) {
  const project = await Project.findById(projectId).select('+hashKey');
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }

  const drift = await computeProjectDrift(projectId);
  const highFindings = drift.findings.filter((f) => f.severity === 'HIGH');
  const prevHigh = project.monitorConfig?.lastHighCount ?? 0;
  const alerted = highFindings.length > 0;

  const alertPayload = {
    event: alerted ? 'driftwatch.high_drift_detected' : 'driftwatch.healthy',
    projectId: String(project._id),
    projectName: project.name,
    checkedAt: new Date().toISOString(),
    highCount: highFindings.length,
    previousHighCount: prevHigh,
    scores: drift.scores.map((s) => ({ pair: s.pair, score: s.score })),
    highFindingKeys: highFindings.map((f) => ({ ruleId: f.ruleId, key: f.key, environments: f.environments }))
  };

  const payloadString = JSON.stringify(alertPayload);
  const signature = crypto
    .createHmac('sha256', `${project.hashKey}:${hashPepper}`)
    .update(payloadString)
    .digest('hex');

  const webhookDelivery = { attempted: false, ok: null, statusCode: null, attempts: 0 };
  const webhookUrl = project.monitorConfig?.webhookUrl;
  if (alerted && webhookUrl) {
    webhookDelivery.attempted = true;
    const baseDelay =
      typeof retryBaseMs === 'number'
        ? retryBaseMs
        : process.env.NODE_ENV === 'test'
          ? 5
          : 250;
    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      webhookDelivery.attempts = attempt;
      try {
        const resp = await fetch(webhookUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-DriftWatch-Signature': `sha256=${signature}`,
            'X-DriftWatch-Event': alertPayload.event,
            'X-DriftWatch-Attempt': String(attempt)
          },
          body: payloadString,
          signal: AbortSignal.timeout(3000)
        });
        webhookDelivery.ok = resp.ok;
        webhookDelivery.statusCode = resp.status;
        if (resp.ok || resp.status < 500) {
          break;
        }
      } catch {
        webhookDelivery.ok = false;
      }

      if (attempt < maxAttempts && baseDelay > 0) {
        const jitter = 0.8 + Math.random() * 0.4;
        const delayMs = Math.round(baseDelay * 2 ** (attempt - 1) * jitter);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  project.monitorConfig = {
    ...(project.monitorConfig?.toObject ? project.monitorConfig.toObject() : project.monitorConfig || {}),
    lastCheckedAt: new Date(),
    lastStatus: alerted ? 'ALERT' : 'OK',
    lastHighCount: highFindings.length
  };
  await project.save();

  await AuditEvent.create({
    projectId: project._id,
    eventType: alerted ? 'MONITOR_ALERT' : 'MONITOR_OK',
    status: alerted ? 'blocked' : 'ok',
    actor,
    summary: alerted
      ? `Monitor detected ${highFindings.length} HIGH finding(s) across ${drift.environments.join(', ')}.`
      : 'Monitor scan healthy (0 HIGH findings).',
    metadata: {
      highCount: highFindings.length,
      webhookAttempted: webhookDelivery.attempted,
      webhookOk: webhookDelivery.ok,
      webhookAttempts: webhookDelivery.attempts
    }
  });

  return {
    status: alerted ? 'ALERT' : 'OK',
    signature,
    payload: alertPayload,
    webhookDelivery
  };
}

async function compareLiveRuntime({
  projectId,
  environment,
  runtimeValues = {},
  runtimeFingerprints = {},
  hashPepper,
  actor = 'live-agent'
}) {
  const project = await Project.findById(projectId).select('+hashKey').lean();
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }
  if (!project.environments.includes(environment)) {
    throw new AppError(400, 'VALIDATION_ERROR', `Unknown environment "${environment}".`);
  }

  const snap = await Snapshot.findOne({ projectId: project._id, environment })
    .sort({ version: -1 })
    .lean();
  if (!snap) {
    throw new AppError(409, 'INSUFFICIENT_SNAPSHOTS', `No snapshot exists yet for "${environment}".`);
  }

  const snapMap = new Map((snap.entries || []).map((e) => [e.path, e]));
  const runtimeKeys = new Set([
    ...Object.keys(runtimeValues || {}),
    ...Object.keys(runtimeFingerprints || {})
  ]);
  const allKeys = [...new Set([...snapMap.keys(), ...runtimeKeys])].sort((a, b) => a.localeCompare(b));

  const diffs = [];
  let inSyncCount = 0;

  for (const key of allKeys) {
    const snapEntry = snapMap.get(key);
    const hasRuntime = runtimeKeys.has(key);

    if (!snapEntry && hasRuntime) {
      diffs.push({ key, status: 'ADDED_IN_RUNTIME', detail: 'Present in live runtime but missing in latest snapshot.' });
      continue;
    }
    if (snapEntry && !hasRuntime) {
      diffs.push({ key, status: 'MISSING_IN_RUNTIME', detail: 'Expected by snapshot but absent in live runtime.' });
      continue;
    }

    if (snapEntry.classification === 'secret') {
      const incomingFp = runtimeFingerprints[key]
        ? String(runtimeFingerprints[key])
        : computeFingerprint(project.hashKey, hashPepper, key, runtimeValues[key]);
      if (compareFingerprints(snapEntry.fingerprint, incomingFp)) {
        inSyncCount += 1;
      } else {
        diffs.push({ key, status: 'SECRET_DRIFT', detail: 'Runtime secret HMAC fingerprint differs from snapshot.' });
      }
      continue;
    }

    const runtimeVal = runtimeValues[key];
    const classified = classifyEntry(key, runtimeVal, typeof runtimeVal);
    if (classified.classification === 'secret') {
      diffs.push({ key, status: 'SECRET_DRIFT', detail: 'Runtime holds secret-like value where snapshot is plain.' });
      continue;
    }

    if (String(snapEntry.value ?? '') === String(runtimeVal ?? '')) {
      inSyncCount += 1;
    } else {
      diffs.push({
        key,
        status: 'VALUE_DRIFT',
        detail: `Snapshot=${String(snapEntry.value ?? '')} vs Runtime=${String(runtimeVal ?? '')}`
      });
    }
  }

  const inSync = diffs.length === 0;
  await AuditEvent.create({
    projectId: project._id,
    eventType: 'LIVE_COMPARE',
    status: inSync ? 'ok' : 'warn',
    actor,
    environment,
    summary: `Live runtime probe for ${environment} v${snap.version}: ${inSync ? 'IN SYNC' : `${diffs.length} drift item(s)`}.`,
    metadata: { environment, snapshotVersion: snap.version, driftCount: diffs.length }
  });

  return {
    environment,
    snapshotVersion: snap.version,
    inSync,
    totalKeys: allKeys.length,
    inSyncCount,
    driftCount: diffs.length,
    diffs
  };
}

async function buildAuditReportMarkdown(projectId) {
  const drift = await computeProjectDrift(projectId);
  const lines = [
    `# DriftWatch Pre-Deployment Audit Report — ${escapeMdCell(drift.projectName)}`,
    '',
    `Generated: ${new Date().toISOString()}`,
    `Environments: ${drift.environments.map(escapeMdCell).join(', ')}`,
    '',
    '## Pairwise Sync Scores',
    '| Pair | Sync Score | Identical | Diff | Type Mismatch | Missing | Total Keys |',
    '|---|---|---|---|---|---|---|',
    ...drift.scores.map(
      (s) =>
        `| ${escapeMdCell(s.pair)} | ${s.score.toFixed(1)}% | ${s.identicalCount} | ${s.diffCount} | ${s.mismatchCount} | ${s.missingCount} | ${s.unionCount} |`
    ),
    '',
    '## Risk Findings',
    ...(drift.findings.length === 0
      ? ['- Zero findings detected.']
      : drift.findings.map(
          (f) =>
            `- **[${escapeMdCell(f.severity)}] \`${escapeMdCell(f.key)}\`** (${f.environments.map(escapeMdCell).join(', ')}) [${escapeMdCell(f.ackStatus)}]: ${escapeMdCell(f.message)}`
        )),
    ...(drift.ingestionWarnings.length > 0
      ? [
          '',
          '## Ingestion Warnings',
          ...drift.ingestionWarnings.map(
            (w) => `- [${escapeMdCell(w.environment)}] ${escapeMdCell(w.message)}`
          )
        ]
      : []),
    '',
    '## Matrix Summary',
    `- Total keys: ${drift.summary.totalKeys}`,
    `- Consistent: ${drift.summary.consistent}`,
    `- Value differs: ${drift.summary.valueDiff}`,
    `- Type mismatch: ${drift.summary.typeMismatch}`,
    `- Missing in >=1 env: ${drift.summary.missing}`,
    '',
    '> Security notice: Raw secret values and HMAC fingerprints are excluded from all DriftWatch reports.'
  ];

  return {
    filename: `${drift.projectName}-audit-report.md`,
    markdown: lines.join('\n')
  };
}

async function runCiHealDiagnosis({
  projectId,
  target,
  baseline,
  rawFailureLog = '',
  geminiApiKey = '',
  geminiModel = 'gemini-2.5-flash',
  actor = 'local-operator'
}) {
  const project = await Project.findById(projectId).lean();
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }
  if (!project.environments.includes(target) || !project.environments.includes(baseline)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid target or baseline environment.');
  }

  const drift = await computeProjectDrift(projectId);
  const latestMap = await loadLatestSnapshotsFull(project._id, [target, baseline]);
  if (!latestMap[target] || !latestMap[baseline]) {
    throw new AppError(409, 'INSUFFICIENT_SNAPSHOTS', 'Snapshots required for both environments.');
  }

  const { entriesByEnv } = normalizeWithAliases(
    latestMap,
    [target, baseline],
    project.aliases,
    project.ignoredKeys
  );
  const gateResult = evaluatePromotionGate({
    targetEnv: target,
    baselineEnv: baseline,
    targetEntries: entriesByEnv[target],
    baselineEntries: entriesByEnv[baseline],
    findings: drift.findings,
    policy: project.gatePolicy || {}
  });

  const plan = await diagnoseAndHealWithGemini({
    targetEnv: target,
    baselineEnv: baseline,
    targetEntries: entriesByEnv[target],
    baselineEntries: entriesByEnv[baseline],
    findings: drift.findings,
    gateResult,
    rawFailureLog,
    geminiApiKey,
    geminiModel
  });

  const auditEvent = await AuditEvent.create({
    projectId: project._id,
    eventType: 'CI_HEAL_ANALYZED',
    status:
      plan.decision === 'SAFE_AUTOFIX_PR'
        ? 'warn'
        : plan.decision === 'AUTO_RERUN_FLAKE'
          ? 'ok'
          : 'blocked',
    actor,
    environment: target,
    summary: `CI Self-Healer [${plan.decision}] (${plan.mode}/${plan.category}) analyzed ${baseline} → ${target}: ${plan.proposedActions.length} action(s), projected Sync ${plan.verification.afterScore.toFixed(1)}%.`,
    metadata: {
      mode: plan.mode,
      decision: plan.decision,
      category: plan.category,
      canAutoFix: plan.canAutoFix,
      beforeScore: plan.verification.beforeScore,
      afterScore: plan.verification.afterScore,
      estimatedCostUsd: plan.usageMetadata?.estimatedCostUsd || 0,
      promptHash: plan.auditHashes?.promptHash || '',
      responseHash: plan.auditHashes?.responseHash || ''
    }
  });

  return {
    ...plan,
    auditEventId: String(auditEvent._id)
  };
}

async function recordCiHealOutcome({ projectId, eventId, outcome, note = '', actor = 'local-engineer' }) {
  const event = await AuditEvent.findOne({
    _id: eventId,
    projectId,
    eventType: 'CI_HEAL_ANALYZED'
  });
  if (!event) {
    throw new AppError(404, 'AUDIT_EVENT_NOT_FOUND', 'CI Heal audit event not found for this project.');
  }

  event.metadata = {
    ...(event.metadata || {}),
    outcome,
    outcomeNote: note,
    outcomeActor: actor,
    outcomeAt: new Date().toISOString()
  };
  event.markModified('metadata');
  await event.save();
  return event;
}

module.exports = {
  computeProjectDrift,
  computeFixPatch,
  runPromotionGate,
  simulateRemediation,
  compareProjectSnapshotVersions,
  runCodeCoverageScan,
  runMonitorCheck,
  compareLiveRuntime,
  runCiHealDiagnosis,
  recordCiHealOutcome,
  buildAuditReportMarkdown
};
