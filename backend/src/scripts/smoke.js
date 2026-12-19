const fs = require('fs');
const os = require('os');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createApp } = require('../app');
const Project = require('../models/Project');
const Snapshot = require('../models/Snapshot');

async function runSmoke() {
  let mongod = null;
  let mongoUri = process.env.MONGO_URI || '';

  if (!mongoUri) {
    const localMongod = 'C:\\Program Files\\MongoDB\\Server\\8.0\\bin\\mongod.exe';
    const createOpts = process.env.MONGOMS_SYSTEM_BINARY
      ? { binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY } }
      : process.platform === 'win32' && fs.existsSync(localMongod)
        ? { binary: { systemBinary: localMongod } }
        : undefined;
    mongod = await MongoMemoryServer.create(createOpts);
    mongoUri = mongod.getUri();
  }

  await mongoose.connect(mongoUri, { runtimeAdapters: { os } });
  await Project.syncIndexes();
  await Snapshot.syncIndexes();

  const app = createApp({
    nodeEnv: 'test',
    hashPepper: 'smoke-test-pepper-at-least-32-characters',
    corsOrigins: ['http://127.0.0.1:5173'],
    apiTokens: []
  });

  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
    if (health.status !== 'ok' || health.db !== 'connected') {
      throw new Error(`Health check failed: ${JSON.stringify(health)}`);
    }

    const seeded = await fetch(`${baseUrl}/api/demo/seed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataset: 'payments-api' })
    }).then((r) => r.json());
    const pid = seeded.project.id;

    const drift = await fetch(`${baseUrl}/api/projects/${pid}/drift`).then((r) => r.json());
    const pair = drift.scores.find((s) => s.pair === 'prod vs staging');
    if (!pair || pair.score !== 42.9) {
      throw new Error(`Expected 42.9% Sync Score, got ${pair?.score}`);
    }

    const gate = await fetch(`${baseUrl}/api/projects/${pid}/gate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'prod', baseline: 'staging' })
    }).then((r) => r.json());
    if (gate.status !== 'BLOCKED') {
      throw new Error(`Expected BLOCKED gate, got ${gate.status}`);
    }

    const fix = await fetch(
      `${baseUrl}/api/projects/${pid}/fix?target=prod&baseline=staging&format=env`
    ).then((r) => r.json());
    if (!fix.patch.includes('<REPLACE_ME>') || /PRODCANARY/i.test(fix.patch)) {
      throw new Error('Fix patch validation failed');
    }

    const report = await fetch(`${baseUrl}/api/projects/${pid}/report`).then((r) => r.json());
    if (!report.markdown.includes('# DriftWatch')) {
      throw new Error('Audit report markdown validation failed');
    }

    console.log(
      `Smoke test passed: seeded=${seeded.project.name}, sync=${pair.score}%, gate=${gate.status}`
    );
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    if (mongod) await mongod.stop();
  }
}

runSmoke().catch((err) => {
  console.error(`Smoke test failed: ${err.message}`);
  process.exit(1);
});
