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
const { AppError } = require('./utils/errors');

/**
 * Construct an Express app without opening a network listener (testable with Supertest).
 *
 * @param {{ nodeEnv: string, hashPepper: string, corsOrigins: string[] }} config
 * @returns {import('express').Express}
 */
function createApp(config) {
  const app = express();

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
  app.use(createActorContextMiddleware(config.apiTokens || []));
  app.use('/api', createApiRateLimiter(config.nodeEnv));
  app.use(express.json({ limit: '250kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      db: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
      authMode: (config.apiTokens || []).length > 0 ? 'token' : 'local-demo',
      timestamp: new Date().toISOString()
    });
  });

  app.get('/api/ready', (_req, res) => {
    const dbReady = mongoose.connection.readyState === 1;
    res.status(dbReady ? 200 : 503).json({
      ready: dbReady,
      db: dbReady ? 'connected' : 'disconnected'
    });
  });

  app.get('/api/metrics', async (_req, res, next) => {
    try {
      const dbReady = mongoose.connection.readyState === 1;
      const [
        projectsCount,
        snapshotsCount,
        auditEventsCount,
        gateBlockedCount,
        gatePassedCount,
        healEvents
      ] = dbReady
        ? await Promise.all([
            Project.countDocuments(),
            Snapshot.countDocuments(),
            AuditEvent.countDocuments(),
            AuditEvent.countDocuments({ eventType: 'GATE_BLOCKED' }),
            AuditEvent.countDocuments({ eventType: 'GATE_PASSED' }),
            AuditEvent.find({ eventType: 'CI_HEAL_ANALYZED' }).select('metadata').lean()
          ])
        : [0, 0, 0, 0, 0, []];

      const ciHealMetrics = {
        totalRuns: healEvents.length,
        autoRerunFlake: 0,
        safeAutofixPr: 0,
        commentTicketOnly: 0,
        geminiRuns: 0,
        fallbackRuns: 0,
        estimatedCostUsd: 0,
        outcomes: {
          accurateCount: 0,
          falsePositiveCount: 0,
          prMergedCount: 0,
          rerunResolvedCount: 0,
          feedbackTotal: 0
        },
        rcaAccuracyRate: null,
        falseFixRate: null,
        rerunResolveRate: null
      };
      for (const ev of healEvents) {
        const m = ev.metadata || {};
        if (m.decision === 'AUTO_RERUN_FLAKE') ciHealMetrics.autoRerunFlake += 1;
        else if (m.decision === 'SAFE_AUTOFIX_PR') ciHealMetrics.safeAutofixPr += 1;
        else ciHealMetrics.commentTicketOnly += 1;
        if (m.mode === 'gemini-api') ciHealMetrics.geminiRuns += 1;
        else ciHealMetrics.fallbackRuns += 1;
        ciHealMetrics.estimatedCostUsd += Number(m.estimatedCostUsd || 0);

        if (m.outcome === 'accurate') {
          ciHealMetrics.outcomes.accurateCount += 1;
          ciHealMetrics.outcomes.feedbackTotal += 1;
        } else if (m.outcome === 'false_positive') {
          ciHealMetrics.outcomes.falsePositiveCount += 1;
          ciHealMetrics.outcomes.feedbackTotal += 1;
        } else if (m.outcome === 'pr_merged') {
          ciHealMetrics.outcomes.prMergedCount += 1;
          ciHealMetrics.outcomes.feedbackTotal += 1;
        } else if (m.outcome === 'rerun_resolved') {
          ciHealMetrics.outcomes.rerunResolvedCount += 1;
          ciHealMetrics.outcomes.feedbackTotal += 1;
        }
      }
      ciHealMetrics.estimatedCostUsd = Number(ciHealMetrics.estimatedCostUsd.toFixed(6));
      if (ciHealMetrics.outcomes.feedbackTotal > 0) {
        const positive =
          ciHealMetrics.outcomes.accurateCount +
          ciHealMetrics.outcomes.prMergedCount +
          ciHealMetrics.outcomes.rerunResolvedCount;
        ciHealMetrics.rcaAccuracyRate = Number(
          (positive / ciHealMetrics.outcomes.feedbackTotal).toFixed(3)
        );
        ciHealMetrics.falseFixRate = Number(
          (ciHealMetrics.outcomes.falsePositiveCount / ciHealMetrics.outcomes.feedbackTotal).toFixed(3)
        );
      }
      if (ciHealMetrics.autoRerunFlake > 0) {
        ciHealMetrics.rerunResolveRate = Number(
          (ciHealMetrics.outcomes.rerunResolvedCount / ciHealMetrics.autoRerunFlake).toFixed(3)
        );
      }

      res.json({
        ...getRuntimeMetrics(),
        db: dbReady ? 'connected' : 'disconnected',
        authMode: (config.apiTokens || []).length > 0 ? 'token' : 'local-demo',
        projectsCount,
        snapshotsCount,
        auditEventsCount,
        gateBlockedCount,
        gatePassedCount,
        ciHealMetrics
      });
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
      geminiModel: config.geminiModel || 'gemini-2.5-flash'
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
