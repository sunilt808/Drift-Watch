const driftService = require('../services/driftService');
const demoService = require('../services/demoService');
const trendsService = require('../services/trendsService');
const Project = require('../models/Project');
const {
  MAX_STREAMS_PER_PROJECT,
  subscribeProjectEvents,
  getProjectSubscriberCount
} = require('../services/eventBus');
const { AppError } = require('../utils/errors');
const {
  objectIdSchema,
  fixQuerySchema,
  compareVersionsQuerySchema,
  runGateSchema,
  simulateFixSchema,
  codeScanSchema,
  liveCompareSchema,
  ciHealSchema,
  ciHealOutcomeSchema,
  trendsQuerySchema,
  keyParamSchema,
  keyHistoryQuerySchema,
  rollbackQuerySchema
} = require('../validators/schemas');
const {
  serializeDriftResponse,
  serializeFixResponse,
  serializeProject,
  serializeVersionCompareResponse,
  serializeAuditEvent,
  serializeKeyHistoryResponse,
  serializeRollbackResponse
} = require('../serializers');

async function getProjectDrift(req, res, next) {
  try {
    const projectId = objectIdSchema.parse(req.params.id);
    const drift = await driftService.computeProjectDrift(projectId);
    res.json(serializeDriftResponse(drift));
  } catch (err) {
    next(err);
  }
}

async function getFixPatch(req, res, next) {
  try {
    const projectId = objectIdSchema.parse(req.params.id);
    const query = fixQuerySchema.parse(req.query);
    const fix = await driftService.computeFixPatch({
      projectId,
      target: query.target,
      baseline: query.baseline,
      format: query.format
    });
    res.json(serializeFixResponse(fix));
  } catch (err) {
    next(err);
  }
}

async function compareVersions(req, res, next) {
  try {
    const projectId = objectIdSchema.parse(req.params.id);
    const query = compareVersionsQuerySchema.parse(req.query);
    const result = await driftService.compareProjectSnapshotVersions({
      projectId,
      environment: query.environment,
      from: query.from,
      to: query.to
    });
    res.json(serializeVersionCompareResponse(result));
  } catch (err) {
    next(err);
  }
}

async function getAuditReport(req, res, next) {
  try {
    const projectId = objectIdSchema.parse(req.params.id);
    const report = await driftService.buildAuditReportMarkdown(projectId);
    res.json(report);
  } catch (err) {
    next(err);
  }
}

async function runGate(req, res, next) {
  try {
    const projectId = objectIdSchema.parse(req.params.id);
    const body = runGateSchema.parse(req.body);
    const result = await driftService.runPromotionGate({
      projectId,
      target: body.target,
      baseline: body.baseline,
      policy: body.policy,
      actor: req.actorName
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
}

async function simulateFix(req, res, next) {
  try {
    const projectId = objectIdSchema.parse(req.params.id);
    const body = simulateFixSchema.parse(req.body);
    const result = await driftService.simulateRemediation({
      projectId,
      target: body.target,
      baseline: body.baseline,
      adoptKeys: body.adoptKeys,
      alignKeys: body.alignKeys
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
}

async function codeScan(req, res, next) {
  try {
    const projectId = objectIdSchema.parse(req.params.id);
    const body = codeScanSchema.parse(req.body);
    const result = await driftService.runCodeCoverageScan({
      projectId,
      mode: body.mode,
      dir: body.dir,
      snippets: body.snippets
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
}

function createMonitorController(hashPepper) {
  async function runMonitor(req, res, next) {
    try {
      const projectId = objectIdSchema.parse(req.params.id);
      const result = await driftService.runMonitorCheck({
        projectId,
        hashPepper,
        actor: req.actorName
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  }

  async function liveCompare(req, res, next) {
    try {
      const projectId = objectIdSchema.parse(req.params.id);
      const body = liveCompareSchema.parse(req.body);
      const result = await driftService.compareLiveRuntime({
        projectId,
        environment: body.environment,
        runtimeValues: body.runtimeValues,
        runtimeFingerprints: body.runtimeFingerprints,
        hashPepper,
        actor: req.actorName
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  }

  return { runMonitor, liveCompare };
}

function createCiHealController({ geminiApiKey, geminiModel }) {
  async function healGateFailure(req, res, next) {
    try {
      const projectId = objectIdSchema.parse(req.params.id);
      const body = ciHealSchema.parse(req.body);
      const result = await driftService.runCiHealDiagnosis({
        projectId,
        target: body.target,
        baseline: body.baseline,
        rawFailureLog: body.rawFailureLog,
        geminiApiKey,
        geminiModel,
        actor: req.actorName
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  }

  async function recordOutcome(req, res, next) {
    try {
      const projectId = objectIdSchema.parse(req.params.id);
      const eventId = objectIdSchema.parse(req.params.eventId);
      const body = ciHealOutcomeSchema.parse(req.body);
      const event = await driftService.recordCiHealOutcome({
        projectId,
        eventId,
        outcome: body.outcome,
        note: body.note,
        actor: req.actorName
      });
      res.json({ auditEvent: serializeAuditEvent(event) });
    } catch (err) {
      next(err);
    }
  }

  return { healGateFailure, recordOutcome };
}

function createDemoController(hashPepper) {
  async function listDatasets(_req, res, next) {
    try {
      res.json({ datasets: demoService.listDemoDatasets() });
    } catch (err) {
      next(err);
    }
  }

  async function seedDemo(req, res, next) {
    try {
      const dataset = String(req.body?.dataset || req.query?.dataset || 'payments-api').trim();
      const exclude = String(req.body?.exclude || req.query?.exclude || '').trim();
      const result = await demoService.seedDemoProject(hashPepper, {
        dataset,
        exclude,
        actor: req.actorName
      });
      const status = result.created ? 201 : 200;
      res.status(status).json({
        seeded: true,
        created: result.created,
        datasetKey: result.datasetKey,
        availableDatasets: result.availableDatasets,
        project: serializeProject(result.project, result.latestSnapshots)
      });
    } catch (err) {
      next(err);
    }
  }

  return { seedDemo, listDatasets };
}

async function getTrends(req, res, next) {
  try {
    const projectId = objectIdSchema.parse(req.params.id);
    const query = trendsQuerySchema.parse(req.query);
    const result = await trendsService.getProjectTrends(projectId, {
      pair: query.pair,
      limit: query.limit
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
}

async function getKpis(req, res, next) {
  try {
    const projectId = objectIdSchema.parse(req.params.id);
    const result = await trendsService.getProjectKpis(projectId, driftService.computeProjectDrift);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

async function getKeyHistory(req, res, next) {
  try {
    const projectId = objectIdSchema.parse(req.params.id);
    const key = keyParamSchema.parse(decodeURIComponent(req.params.key || ''));
    const query = keyHistoryQuerySchema.parse(req.query);
    const result = await driftService.getKeyHistory({
      projectId,
      key,
      environment: query.environment,
      limit: query.limit
    });
    res.json(serializeKeyHistoryResponse(result));
  } catch (err) {
    next(err);
  }
}

async function getRollbackPatch(req, res, next) {
  try {
    const projectId = objectIdSchema.parse(req.params.id);
    const query = rollbackQuerySchema.parse(req.query);
    const result = await driftService.computeRollbackPatch({
      projectId,
      environment: query.environment,
      toVersion: query.toVersion,
      format: query.format
    });
    res.json(serializeRollbackResponse(result));
  } catch (err) {
    next(err);
  }
}

async function streamProjectEvents(req, res, next) {
  try {
    const projectId = objectIdSchema.parse(req.params.id);
    const exists = await Project.exists({ _id: projectId });
    if (!exists) {
      throw new AppError(404, 'NOT_FOUND', 'Project not found.');
    }
    if (getProjectSubscriberCount(projectId) >= MAX_STREAMS_PER_PROJECT) {
      throw new AppError(
        429,
        'STREAM_LIMIT_EXCEEDED',
        `Concurrent SSE stream cap (${MAX_STREAMS_PER_PROJECT}) reached for this project.`
      );
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(': connected\n\n');

    const unsubscribe = subscribeProjectEvents(projectId, (event) => {
      try {
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      } catch {
        // Ignore broken pipe; close listener handles cleanup
      }
    });

    const heartbeat = setInterval(() => {
      try {
        res.write(': heartbeat\n\n');
      } catch {
        // Ignore broken pipe
      }
    }, 25000);
    heartbeat.unref?.();

    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
    };

    req.on('close', cleanup);
    res.on('close', cleanup);
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getProjectDrift,
  getFixPatch,
  compareVersions,
  getAuditReport,
  runGate,
  simulateFix,
  codeScan,
  getTrends,
  getKpis,
  getKeyHistory,
  getRollbackPatch,
  streamProjectEvents,
  createMonitorController,
  createCiHealController,
  createDemoController
};
