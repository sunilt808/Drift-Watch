const snapshotService = require('../services/snapshotService');
const projectService = require('../services/projectService');
const driftService = require('../services/driftService');
const trendsService = require('../services/trendsService');
const { publishProjectEvent } = require('../services/eventBus');
const { computePairSyncScore } = require('../engine/score');
const {
  evaluatePromotionGate,
  evaluateSnapshotPolicyBundle
} = require('../engine/gate');
const Snapshot = require('../models/Snapshot');
const { detectFormatFromFilename } = require('../parsers/detectFormat');
const {
  objectIdSchema,
  pasteSnapshotSchema,
  snapshotListQuerySchema
} = require('../validators/schemas');
const { serializeSnapshotSummary } = require('../serializers');
const { AppError } = require('../utils/errors');

function createSnapshotController(hashPepper) {
  async function uploadSnapshot(req, res, next) {
    try {
      const projectId = objectIdSchema.parse(req.params.id);

      let environment;
      let format;
      let rawContent;

      if (req.is('multipart/form-data')) {
        if (!req.file) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Configuration file is required.');
        }
        environment = String(req.body?.environment || '').trim();
        if (!environment) {
          req.file.buffer = null;
          throw new AppError(400, 'VALIDATION_ERROR', 'Target environment is required.');
        }
        format = detectFormatFromFilename(req.file.originalname);
        rawContent = req.file.buffer.toString('utf8');
        req.file.buffer = null;
      } else {
        const body = pasteSnapshotSchema.parse(req.body);
        environment = body.environment;
        format = body.format;
        rawContent = body.content;
      }

      const dedupeQuery = String(req.query.dedupe || req.body?.dedupe || '').toLowerCase() === 'true';

      const snapshot = await snapshotService.createSnapshot({
        projectId,
        environment,
        format,
        rawContent,
        hashPepper,
        actor: req.actorName,
        dedupe: dedupeQuery
      });
      const deduplicated = Boolean(snapshot._deduplicated);
      const httpStatus = deduplicated ? 200 : 201;

      const enforceQuery = String(req.query.enforce || '').toLowerCase() === 'true';
      const { project, latestSnapshots } = await projectService.getProjectById(projectId);
      const shouldEnforce = enforceQuery || Boolean(project.gatePolicy?.enforceOnUpload);

      const baselineCandidate =
        String(req.query.baseline || req.body?.baseline || '').trim() ||
        project.environments.find((env) => env !== environment && Boolean(latestSnapshots[env]));

      // Compute pairwise score vs baseline and update trend samples safely
      let baselineScore = null;
      let gateVerdict = null;
      let latestFullMap = null;

      if (baselineCandidate && baselineCandidate !== environment && latestSnapshots[baselineCandidate]) {
        const activeEnvs = project.environments.filter((env) => Boolean(latestSnapshots[env]));
        const snaps = await Promise.all(
          activeEnvs.map(async (env) => [
            env,
            env === environment && snapshot.entries
              ? snapshot
              : await Snapshot.findOne({ projectId: project._id, environment: env })
                  .sort({ version: -1 })
                  .lean()
          ])
        );
        latestFullMap = Object.fromEntries(snaps);

        if (latestFullMap[environment] && latestFullMap[baselineCandidate]) {
          const policyBundle = evaluateSnapshotPolicyBundle({
            snapMap: latestFullMap,
            environments: activeEnvs,
            aliases: project.aliases,
            ignoredKeys: project.ignoredKeys,
            contractRules: project.contractRules,
            bannedRules: project.bannedRules,
            findingStates: project.findingStates
          });
          const pairMetrics = computePairSyncScore(
            policyBundle.entriesByEnv[environment],
            policyBundle.entriesByEnv[baselineCandidate]
          );
          baselineScore = {
            pair: `${environment} vs ${baselineCandidate}`,
            target: environment,
            baseline: baselineCandidate,
            ...pairMetrics
          };
          const previewGate = evaluatePromotionGate({
            targetEnv: environment,
            baselineEnv: baselineCandidate,
            targetEntries: policyBundle.entriesByEnv[environment],
            baselineEntries: policyBundle.entriesByEnv[baselineCandidate],
            findings: policyBundle.activeFindings,
            policy: project.gatePolicy || {}
          });
          gateVerdict = {
            status: previewGate.status,
            syncScore: previewGate.syncScore,
            failedChecks: previewGate.summary.failedChecks
          };
        }
      }

      if (shouldEnforce) {
        if (baselineCandidate && baselineCandidate !== environment && latestSnapshots[baselineCandidate]) {
          const gate = await driftService.runPromotionGate({
            projectId,
            target: environment,
            baseline: baselineCandidate,
            actor: req.actorName
          });
          gateVerdict = {
            status: gate.status,
            syncScore: gate.syncScore,
            failedChecks: gate.summary.failedChecks
          };
          if (latestFullMap) {
            await trendsService.recordScoreSamplesForSnapshot({
              project,
              latestMap: latestFullMap,
              activeSnapshot: snapshot,
              gateStatus: gate.status
            });
          }
          if (gate.status === 'BLOCKED') {
            throw new AppError(
              422,
              'GATE_BLOCKED',
              `Snapshot saved as v${snapshot.version}, but promotion gate against "${baselineCandidate}" is BLOCKED.`,
              { snapshot: serializeSnapshotSummary(snapshot), gate, gateVerdict, score: baselineScore, deduplicated }
            );
          }
          if (baselineScore) {
            publishProjectEvent(project._id, 'drift.changed', {
              environment,
              baseline: baselineCandidate,
              target: environment,
              score: baselineScore.score,
              status: gateVerdict.status
            });
          }
          return res.status(httpStatus).json({
            snapshot: serializeSnapshotSummary(snapshot),
            gate,
            gateVerdict,
            score: baselineScore,
            deduplicated
          });
        }
      }

      if (latestFullMap) {
        await trendsService.recordScoreSamplesForSnapshot({
          project,
          latestMap: latestFullMap,
          activeSnapshot: snapshot,
          gateStatus: gateVerdict?.status || 'UNKNOWN'
        });
      }

      if (baselineScore) {
        publishProjectEvent(project._id, 'drift.changed', {
          environment,
          baseline: baselineCandidate,
          target: environment,
          score: baselineScore.score,
          status: gateVerdict?.status || 'UNKNOWN'
        });
      }

      res.status(httpStatus).json({
        snapshot: serializeSnapshotSummary(snapshot),
        deduplicated,
        score: baselineScore,
        gateVerdict
      });
    } catch (err) {
      if (req.file) {
        req.file.buffer = null;
      }
      next(err);
    }
  }

  async function listSnapshots(req, res, next) {
    try {
      const projectId = objectIdSchema.parse(req.params.id);
      const query = snapshotListQuerySchema.parse(req.query);
      const { items, pagination } = await snapshotService.listSnapshots({
        projectId,
        environment: query.environment,
        page: query.page,
        limit: query.limit
      });
      res.json({ snapshots: items.map(serializeSnapshotSummary), pagination });
    } catch (err) {
      next(err);
    }
  }

  return {
    uploadSnapshot,
    listSnapshots
  };
}

module.exports = {
  createSnapshotController
};
