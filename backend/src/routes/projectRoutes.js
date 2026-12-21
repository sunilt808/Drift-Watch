const express = require('express');
const projectController = require('../controllers/projectController');
const { createSnapshotController } = require('../controllers/snapshotController');
const {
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
  createCiHealController
} = require('../controllers/driftController');
const {
  uploadSingleSnapshot,
  createUploadRateLimiter,
  createComputeRateLimiter
} = require('../middleware/upload');
const { requireWriteAccess } = require('../middleware/rbac');

function createProjectRouter({ hashPepper, nodeEnv, geminiApiKey = '', geminiModel = 'gemini-3.5-flash-lite' }) {
  const router = express.Router();
  const snapshotController = createSnapshotController(hashPepper);
  const monitorController = createMonitorController(hashPepper);
  const ciHealController = createCiHealController({ geminiApiKey, geminiModel });
  const uploadRateLimiter = createUploadRateLimiter(nodeEnv);
  const computeRateLimiter = createComputeRateLimiter(nodeEnv);

  router.post('/', requireWriteAccess, projectController.createProject);
  router.get('/', projectController.listProjects);
  router.get('/:id', projectController.getProject);
  router.delete('/:id', requireWriteAccess, projectController.deleteProject);
  router.put('/:id/policies', requireWriteAccess, projectController.updatePolicies);
  router.post('/:id/contracts/import', requireWriteAccess, projectController.importContract);
  router.put('/:id/findings/state', requireWriteAccess, projectController.updateFindingState);
  router.put('/:id/monitor', requireWriteAccess, projectController.updateMonitorConfig);
  router.get('/:id/audit-events', projectController.listAuditEvents);

  router.post(
    '/:id/snapshots',
    requireWriteAccess,
    uploadRateLimiter,
    uploadSingleSnapshot,
    snapshotController.uploadSnapshot
  );
  router.get('/:id/snapshots', snapshotController.listSnapshots);
  router.get('/:id/snapshots/compare', computeRateLimiter, compareVersions);

  router.get('/:id/drift', computeRateLimiter, getProjectDrift);
  router.get('/:id/fix', computeRateLimiter, getFixPatch);
  router.get('/:id/fix/rollback', computeRateLimiter, getRollbackPatch);
  router.get('/:id/trends', computeRateLimiter, getTrends);
  router.get('/:id/kpis', computeRateLimiter, getKpis);
  router.get('/:id/keys/:key/history', computeRateLimiter, getKeyHistory);
  router.get('/:id/events', streamProjectEvents);
  router.post('/:id/gate', requireWriteAccess, computeRateLimiter, runGate);
  router.post('/:id/ci-heal', requireWriteAccess, computeRateLimiter, ciHealController.healGateFailure);
  router.patch(
    '/:id/ci-heal/:eventId/outcome',
    requireWriteAccess,
    computeRateLimiter,
    ciHealController.recordOutcome
  );
  router.post('/:id/simulate', computeRateLimiter, simulateFix);
  router.post('/:id/code-scan', computeRateLimiter, codeScan);
  router.post('/:id/monitor/run', requireWriteAccess, computeRateLimiter, monitorController.runMonitor);
  router.post('/:id/live-compare', requireWriteAccess, computeRateLimiter, monitorController.liveCompare);
  router.get('/:id/report', computeRateLimiter, getAuditReport);

  return router;
}

module.exports = {
  createProjectRouter
};
