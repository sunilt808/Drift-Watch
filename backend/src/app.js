const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const mongoose = require('mongoose');
const Project = require('./models/Project');
const Snapshot = require('./models/Snapshot');
const AuditEvent = require('./models/AuditEvent');
const { createProjectRouter } = require('./routes/projectRoutes');
const { createDemoRouter } = require('./routes/demoRoutes');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');
const { requestContextMiddleware, getRuntimeMetrics } = require('./middleware/requestContext');
const { createActorContextMiddleware } = require('./middleware/rbac');
const { createApiRateLimiter } = require('./middleware/upload');
const { buildOpenApiSpec, renderDocsHtml } = require('./openapi/spec');
const { AppError } = require('./utils/errors');

/**
 * Construct an Express app without opening a network listener (testable with Supertest).
 *
 * @param {{ nodeEnv: string, hashPepper: string, corsOrigins: string[] }} config
 * @returns {import('express').Express}
 */
function createApp(config) {
  const app = express();
  const trustProxy =
    typeof config.trustProxy === 'number'
      ? config.trustProxy
      : config.nodeEnv === 'production'
        ? 1
        : 0;
  app.set('trust proxy', trustProxy);

  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || config.corsOrigins.includes(origin)) {
          return callback(null, true);
        }
        return callback(new AppError(403, 'CORS_DENIED', 'CORS origin denied.'));
      }
    })
  );

  // Structured JSON logging with requestId — never logs request bodies or file buffers
  app.use(requestContextMiddleware(config.nodeEnv));
  app.use(
    createActorContextMiddleware(config.apiTokens || [], {
      nodeEnv: config.nodeEnv,
      ingestTokens: config.ingestTokens || []
    })
  );
  app.use('/api', createApiRateLimiter(config.nodeEnv));
  app.use(express.json({ limit: '250kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      db: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
      authMode:
        (config.apiTokens || []).length > 0 || (config.ingestTokens || []).length > 0
          ? 'token'
          : 'local-demo',
      timestamp: new Date().toISOString()
    });
  });

  app.get('/api/openapi.json', (_req, res) => {
    res.json(buildOpenApiSpec());
  });

  app.get('/api/docs', (_req, res) => {
    res.type('text/html; charset=utf-8').send(renderDocsHtml());
  });

  app.get('/api/ready', (_req, res) => {
    const dbReady = mongoose.connection.readyState === 1;
    res.status(dbReady ? 200 : 503).json({
      ready: dbReady,
      db: dbReady ? 'connected' : 'disconnected'
    });
  });

  app.get('/api/metrics', async (req, res, next) => {
    try {
      const dbReady = mongoose.connection.readyState === 1;
      const rawDays = Number.parseInt(String(req.query.days || '30'), 10);
      const windowDays = Number.isFinite(rawDays) ? Math.min(90, Math.max(1, rawDays)) : 30;
      const sinceDate = new Date(Date.now() - windowDays * 86400 * 1000);

      const [
        projectsCount,
        snapshotsCount,
        auditEventsCount,
        gateBlockedCount,
        gatePassedCount,
        healAggRows
      ] = dbReady
        ? await Promise.all([
            Project.countDocuments(),
            Snapshot.countDocuments(),
            AuditEvent.countDocuments(),
            AuditEvent.countDocuments({ eventType: 'GATE_BLOCKED' }),
            AuditEvent.countDocuments({ eventType: 'GATE_PASSED' }),
            AuditEvent.aggregate([
              {
                $match: {
                  eventType: 'CI_HEAL_ANALYZED',
                  createdAt: { $gte: sinceDate }
                }
              },
              {
                $group: {
                  _id: null,
                  totalRuns: { $sum: 1 },
                  autoRerunFlake: {
                    $sum: { $cond: [{ $eq: ['$metadata.decision', 'AUTO_RERUN_FLAKE'] }, 1, 0] }
                  },
                  safeAutofixPr: {
                    $sum: { $cond: [{ $eq: ['$metadata.decision', 'SAFE_AUTOFIX_PR'] }, 1, 0] }
                  },
                  geminiRuns: {
                    $sum: { $cond: [{ $eq: ['$metadata.mode', 'gemini-api'] }, 1, 0] }
                  },
                  estimatedCostUsd: {
                    $sum: { $ifNull: ['$metadata.estimatedCostUsd', 0] }
                  },
                  accurateCount: {
                    $sum: { $cond: [{ $eq: ['$metadata.outcome', 'accurate'] }, 1, 0] }
                  },
                  falsePositiveCount: {
                    $sum: { $cond: [{ $eq: ['$metadata.outcome', 'false_positive'] }, 1, 0] }
                  },
                  prMergedCount: {
                    $sum: { $cond: [{ $eq: ['$metadata.outcome', 'pr_merged'] }, 1, 0] }
                  },
                  rerunResolvedCount: {
                    $sum: { $cond: [{ $eq: ['$metadata.outcome', 'rerun_resolved'] }, 1, 0] }
                  }
                }
              }
            ])
          ])
        : [0, 0, 0, 0, 0, []];

      const agg = healAggRows[0] || {};
      const totalRuns = agg.totalRuns || 0;
      const autoRerunFlake = agg.autoRerunFlake || 0;
      const safeAutofixPr = agg.safeAutofixPr || 0;
      const geminiRuns = agg.geminiRuns || 0;
      const accurateCount = agg.accurateCount || 0;
      const falsePositiveCount = agg.falsePositiveCount || 0;
      const prMergedCount = agg.prMergedCount || 0;
      const rerunResolvedCount = agg.rerunResolvedCount || 0;
      const feedbackTotal =
        accurateCount + falsePositiveCount + prMergedCount + rerunResolvedCount;

      const ciHealMetrics = {
        windowDays,
        totalRuns,
        autoRerunFlake,
        safeAutofixPr,
        commentTicketOnly: Math.max(0, totalRuns - autoRerunFlake - safeAutofixPr),
        geminiRuns,
        fallbackRuns: Math.max(0, totalRuns - geminiRuns),
        estimatedCostUsd: Number(Number(agg.estimatedCostUsd || 0).toFixed(6)),
        outcomes: {
          accurateCount,
          falsePositiveCount,
          prMergedCount,
          rerunResolvedCount,
          feedbackTotal
        },
        rcaAccuracyRate:
          feedbackTotal > 0
            ? Number(((accurateCount + prMergedCount + rerunResolvedCount) / feedbackTotal).toFixed(3))
            : null,
        falseFixRate:
          feedbackTotal > 0 ? Number((falsePositiveCount / feedbackTotal).toFixed(3)) : null,
        rerunResolveRate:
          autoRerunFlake > 0 ? Number((rerunResolvedCount / autoRerunFlake).toFixed(3)) : null
      };

      const payload = {
        ...getRuntimeMetrics(),
        db: dbReady ? 'connected' : 'disconnected',
        authMode:
        (config.apiTokens || []).length > 0 || (config.ingestTokens || []).length > 0
          ? 'token'
          : 'local-demo',
        windowDays,
        projectsCount,
        snapshotsCount,
        auditEventsCount,
        gateBlockedCount,
        gatePassedCount,
        ciHealMetrics
      };

      if (String(req.query.format || '').toLowerCase() === 'prometheus') {
        const promLines = [
          '# HELP driftwatch_projects_total Total monitored projects',
          '# TYPE driftwatch_projects_total gauge',
          `driftwatch_projects_total ${projectsCount}`,
          '# HELP driftwatch_snapshots_total Total immutable config snapshots',
          '# TYPE driftwatch_snapshots_total gauge',
          `driftwatch_snapshots_total ${snapshotsCount}`,
          '# HELP driftwatch_gate_blocked_total Total blocked promotion gates',
          '# TYPE driftwatch_gate_blocked_total counter',
          `driftwatch_gate_blocked_total ${gateBlockedCount}`,
          '# HELP driftwatch_gate_passed_total Total passed promotion gates',
          '# TYPE driftwatch_gate_passed_total counter',
          `driftwatch_gate_passed_total ${gatePassedCount}`,
          '# HELP driftwatch_ci_heal_runs_total Bounded window CI healer runs',
          '# TYPE driftwatch_ci_heal_runs_total gauge',
          `driftwatch_ci_heal_runs_total{window_days="${windowDays}"} ${ciHealMetrics.totalRuns}`,
          '# HELP driftwatch_ci_heal_cost_usd Estimated CI healer Gemini spend in window',
          '# TYPE driftwatch_ci_heal_cost_usd gauge',
          `driftwatch_ci_heal_cost_usd{window_days="${windowDays}"} ${ciHealMetrics.estimatedCostUsd}`
        ];
        return res.type('text/plain; version=0.0.4; charset=utf-8').send(`${promLines.join('\n')}\n`);
      }

      res.json(payload);
    } catch (err) {
      next(err);
    }
  });

  app.use(
    '/api/projects',
    createProjectRouter({
      hashPepper: config.hashPepper,
      nodeEnv: config.nodeEnv,
      geminiApiKey: config.geminiApiKey || '',
      geminiModel: config.geminiModel || 'gemini-3.5-flash-lite'
    })
  );
  app.use('/api/demo', createDemoRouter({ hashPepper: config.hashPepper }));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

module.exports = {
  createApp
};
