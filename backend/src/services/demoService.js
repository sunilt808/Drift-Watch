const fs = require('fs');
const path = require('path');
const Project = require('../models/Project');
const Snapshot = require('../models/Snapshot');
const { createProject, getLatestSnapshotMetaMap } = require('./projectService');
const { createSnapshot } = require('./snapshotService');

const SAMPLE_DIR = path.resolve(__dirname, '../../../sample-data');

/**
 * Idempotently seed the golden `payments-api` sample project across dev/staging/prod.
 *
 * @param {string} hashPepper
 */
async function seedDemoProject(hashPepper) {
  let project = await Project.findOne({ name: 'payments-api' });
  let created = false;

  if (!project) {
    project = await createProject({
      name: 'payments-api',
      description: 'Golden demo project comparing dev (.env), staging (.yaml), and prod (.json).',
      environments: ['dev', 'staging', 'prod']
    });
    created = true;
  }

  const sampleSpecs = [
    { env: 'dev', file: 'dev.env', format: 'env' },
    { env: 'staging', file: 'staging.yaml', format: 'yaml' },
    { env: 'prod', file: 'prod.json', format: 'json' }
  ];

  for (const spec of sampleSpecs) {
    const existingSnap = await Snapshot.findOne({
      projectId: project._id,
      environment: spec.env
    })
      .select('_id')
      .lean();

    if (!existingSnap) {
      const rawContent = fs.readFileSync(path.join(SAMPLE_DIR, spec.file), 'utf8');
      await createSnapshot({
        projectId: String(project._id),
        environment: spec.env,
        format: spec.format,
        rawContent,
        hashPepper
      });
      created = true;
    }
  }

  const latestSnapshots = await getLatestSnapshotMetaMap(project._id, project.environments);
  return {
    project,
    latestSnapshots,
    seeded: true,
    created
  };
}

module.exports = {
  seedDemoProject
};
