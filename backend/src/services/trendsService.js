const Project = require('../models/Project');
const Snapshot = require('../models/Snapshot');
const ScoreSample = require('../models/ScoreSample');
const AuditEvent = require('../models/AuditEvent');
const { evaluateSnapshotPolicyBundle } = require('../engine/gate');
const { computeProjectKpis } = require('../engine/kpis');
const { AppError } = require('../utils/errors');

/**
 * Record deterministic ScoreSample rows for all environment pairs after snapshot creation.
 * Includes contract and banned policy findings and computes pair-scoped severity counts.
 * Idempotent per (projectId, pair, snapshotVersion) using upsert.
 */
async function recordScoreSamplesForSnapshot({
  project,
  latestMap,
  activeSnapshot,
  gateStatus = 'UNKNOWN'
}) {
  const activeEnvs = (project.environments || []).filter((e) => Boolean(latestMap[e]));
  if (activeEnvs.length < 2) {
    return [];
  }

  const { scores, findings } = evaluateSnapshotPolicyBundle({
    snapMap: latestMap,
    environments: activeEnvs,
    aliases: project.aliases,
    ignoredKeys: project.ignoredKeys,
    contractRules: project.contractRules,
    bannedRules: project.bannedRules,
    findingStates: project.findingStates
  });

  const saved = [];
  const createdAt = activeSnapshot?.createdAt ? new Date(activeSnapshot.createdAt) : new Date();
  const maxVersion = Math.max(
    1,
    ...activeEnvs.map((e) => Number(latestMap[e]?.version || 1)),
    Number(activeSnapshot?.version || 1)
  );

  for (const s of scores) {
    const pairFindings = findings.filter(
      (f) =>
        f.ackStatus !== 'muted' &&
        (f.environments || []).some((env) => env === s.target || env === s.baseline)
    );
    const pairSev = { HIGH: 0, MEDIUM: 0, LOW: 0 };
    for (const f of pairFindings) {
      if (pairSev[f.severity] !== undefined) {
        pairSev[f.severity] += 1;
      }
    }

    const filter = {
      projectId: project._id,
      pair: s.pair,
      snapshotVersion: maxVersion
    };
    const doc = await ScoreSample.findOneAndUpdate(
      filter,
      {
        $setOnInsert: {
          projectId: project._id,
          pair: s.pair,
          target: s.target,
          baseline: s.baseline,
          score: s.score,
          counts: {
            high: pairSev.HIGH,
            medium: pairSev.MEDIUM,
            low: pairSev.LOW,
            consistent: s.identicalCount || 0,
            valueDiff: s.diffCount || 0,
            typeMismatch: s.mismatchCount || 0,
            missing: s.missingCount || 0
          },
          snapshotVersion: maxVersion,
          gateStatus,
          createdAt
        }
      },
      { upsert: true, returnDocument: 'after' }
    ).lean();
    if (doc) saved.push(doc);
  }

  return saved;
}

/**
 * Idempotent backfill across all existing projects and chronological snapshots.
 */
async function backfillAllScoreSamples() {
  const projects = await Project.find().lean();
  let projectsProcessed = 0;
  let samplesUpserted = 0;

  for (const project of projects) {
    projectsProcessed += 1;
    const snapshots = await Snapshot.find({ projectId: project._id })
      .sort({ createdAt: 1, version: 1 })
      .lean();
    if (snapshots.length === 0) continue;

    const rollingMap = {};
    for (const snap of snapshots) {
      rollingMap[snap.environment] = snap;
      const recorded = await recordScoreSamplesForSnapshot({
        project,
        latestMap: rollingMap,
        activeSnapshot: snap,
        gateStatus: 'UNKNOWN'
      });
      samplesUpserted += recorded.length;
    }
  }

  const totalCount = await ScoreSample.countDocuments();
  return { projectsProcessed, samplesUpserted, totalCount };
}

function parsePairFilter(rawPair = '') {
  const trimmed = String(rawPair || '').trim();
  if (!trimmed) return null;
  if (trimmed.includes(':')) {
    const [a, b] = trimmed.split(':').map((s) => s.trim());
    return `${a} vs ${b}`;
  }
  return trimmed;
}

async function getProjectTrends(projectId, { pair = '', limit = 30 } = {}) {
  const project = await Project.findById(projectId).lean();
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }

  const boundedLimit = Math.min(200, Math.max(1, Number(limit) || 30));
  const query = { projectId: project._id };
  const normalizedPair = parsePairFilter(pair);
  if (normalizedPair) {
    query.pair = normalizedPair;
  }

  const rows = await ScoreSample.find(query)
    .sort({ createdAt: -1, snapshotVersion: -1 })
    .limit(boundedLimit)
    .lean();

  rows.reverse();
  const availablePairs = await ScoreSample.distinct('pair', { projectId: project._id });

  return {
    projectId: String(project._id),
    pair: normalizedPair || 'ALL',
    availablePairs: availablePairs.sort(),
    points: rows.map((r) => ({
      id: String(r._id),
      pair: r.pair,
      target: r.target,
      baseline: r.baseline,
      score: r.score,
      counts: r.counts,
      snapshotVersion: r.snapshotVersion,
      gateStatus: r.gateStatus,
      createdAt: r.createdAt
    }))
  };
}

async function getProjectKpis(projectId, driftServiceCompute) {
  const project = await Project.findById(projectId).lean();
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }

  let drift = null;
  try {
    drift = await driftServiceCompute(projectId);
  } catch (err) {
    if (err.code !== 'INSUFFICIENT_SNAPSHOTS') throw err;
  }

  const [samples, gateEvents, firstSnap, findingStates] = await Promise.all([
    ScoreSample.find({ projectId: project._id }).sort({ createdAt: 1 }).limit(200).lean(),
    AuditEvent.find({
      projectId: project._id,
      eventType: { $in: ['GATE_PASSED', 'GATE_BLOCKED'] }
    })
      .select('eventType createdAt')
      .lean(),
    Snapshot.findOne({ projectId: project._id }).sort({ createdAt: 1 }).select('createdAt').lean(),
    Promise.resolve(project.findingStates || [])
  ]);

  const openedBaseline = firstSnap?.createdAt || project.createdAt;
  const resolutionPairs = (findingStates || [])
    .filter((s) => (s.status === 'acknowledged' || s.status === 'muted') && s.updatedAt)
    .map((s) => ({ openedAt: openedBaseline, resolvedAt: s.updatedAt }));

  const kpis = computeProjectKpis({
    scores: drift?.scores || [],
    findings: drift?.findings || [],
    samples,
    gateEvents,
    resolutionPairs
  });

  return {
    projectId: String(project._id),
    projectName: project.name,
    ...kpis
  };
}

module.exports = {
  recordScoreSamplesForSnapshot,
  backfillAllScoreSamples,
  getProjectTrends,
  getProjectKpis
};

