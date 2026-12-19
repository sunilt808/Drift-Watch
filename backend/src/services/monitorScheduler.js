const Project = require('../models/Project');
const driftService = require('./driftService');

/**
 * Evaluate all projects whose scheduled drift monitor interval is currently due.
 * Gracefully catches per-project errors (e.g., <2 snapshots) without interrupting others.
 *
 * @param {{ hashPepper: string, now?: number }} options
 * @returns {Promise<{ checked: number, skipped: number, errors: number }>}
 */
async function runDueMonitorsOnce({ hashPepper, now = Date.now() }) {
  const projects = await Project.find({ 'monitorConfig.enabled': true })
    .select('_id name monitorConfig')
    .lean();

  let checked = 0;
  let skipped = 0;
  let errors = 0;

  for (const project of projects) {
    const intervalMs = Math.max(1, Number(project.monitorConfig?.intervalMinutes || 60)) * 60 * 1000;
    const lastMs = project.monitorConfig?.lastCheckedAt
      ? new Date(project.monitorConfig.lastCheckedAt).getTime()
      : 0;

    if (now - lastMs < intervalMs) {
      skipped += 1;
      continue;
    }

    try {
      await driftService.runMonitorCheck({
        projectId: String(project._id),
        hashPepper,
        actor: 'monitor-scheduler'
      });
      checked += 1;
    } catch {
      errors += 1;
    }
  }

  return { checked, skipped, errors };
}

/**
 * Start a non-blocking (.unref) periodic interval checking scheduled monitors.
 *
 * @param {{ hashPepper: string, tickMs?: number }} options
 * @returns {() => void} stop function
 */
function startMonitorScheduler({ hashPepper, tickMs = 60000 }) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await runDueMonitorsOnce({ hashPepper });
    } catch (err) {
      console.error(`Monitor scheduler tick error: ${err.message}`);
    } finally {
      running = false;
    }
  }, tickMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return () => clearInterval(timer);
}

module.exports = {
  runDueMonitorsOnce,
  startMonitorScheduler
};
