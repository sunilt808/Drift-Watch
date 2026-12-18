const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createApp } = require('../../src/app');
const Project = require('../../src/models/Project');
const Snapshot = require('../../src/models/Snapshot');
const AuditEvent = require('../../src/models/AuditEvent');
const { pickAllowedFields } = require('../../src/serializers');

const TEST_CONFIG = {
  nodeEnv: 'test',
  hashPepper: 'security-canary-pepper-at-least-32-chars',
  corsOrigins: ['http://127.0.0.1:5173']
};

const samplePath = (name) => path.join(__dirname, '../../../sample-data', name);
const fixturePath = (name) => path.join(__dirname, '../fixtures', name);

let mongod;
let app;

beforeAll(async () => {
  const localMongod = 'C:\\Program Files\\MongoDB\\Server\\8.0\\bin\\mongod.exe';
  const createOpts = process.env.MONGOMS_SYSTEM_BINARY
    ? { binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY } }
    : process.platform === 'win32' && fs.existsSync(localMongod)
      ? { binary: { systemBinary: localMongod } }
      : undefined;
  mongod = await MongoMemoryServer.create(createOpts);
  await mongoose.connect(mongod.getUri(), { runtimeAdapters: { os } });
  await Project.syncIndexes();
  await Snapshot.syncIndexes();
  app = createApp(TEST_CONFIG);
});

afterEach(async () => {
  await AuditEvent.deleteMany({});
  await Snapshot.deleteMany({});
  await Project.deleteMany({});
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) {
    await mongod.stop();
  }
});

describe('Security & zero-canary leak verification', () => {
  test('never leaks CANARY secrets across MongoDB collections, API responses, fix patches, or stdout/stderr', async () => {
    const capturedOutput = [];
    const origStdoutWrite = process.stdout.write.bind(process.stdout);
    const origStderrWrite = process.stderr.write.bind(process.stderr);

    process.stdout.write = (chunk, ...args) => {
      capturedOutput.push(String(chunk));
      return origStdoutWrite(chunk, ...args);
    };
    process.stderr.write = (chunk, ...args) => {
      capturedOutput.push(String(chunk));
      return origStderrWrite(chunk, ...args);
    };

    try {
      const seedRes = await request(app).post('/api/demo/seed');
      const projectId = seedRes.body.project.id;

      // Upload custom short + high-entropy + malformed canary payloads
      const customUpload = await request(app)
        .post(`/api/projects/${projectId}/snapshots`)
        .send({
          environment: 'dev',
          format: 'env',
          content: [
            'JWT_SECRET=CANARY_SHORT_TOKEN',
            'CUSTOM_OPAQUE_CFG=xQ9!kL2#mP8$zW4@bR7^vN1&cD5CANARY'
          ].join('\n')
        });
      expect(customUpload.status).toBe(201);

      const malformedRes = await request(app)
        .post(`/api/projects/${projectId}/snapshots`)
        .field('environment', 'prod')
        .attach('file', samplePath('malformed.json'));
      expect(malformedRes.status).toBe(422);
      expect(JSON.stringify(malformedRes.body)).not.toContain('CANARY');
      expect(JSON.stringify(malformedRes.body)).not.toContain('canary');

      const projectsRes = await request(app).get('/api/projects');
      const projectDetailRes = await request(app).get(`/api/projects/${projectId}`);
      const snapshotsRes = await request(app).get(`/api/projects/${projectId}/snapshots`);
      const driftRes = await request(app).get(`/api/projects/${projectId}/drift`);
      const fixRes = await request(app).get(
        `/api/projects/${projectId}/fix?target=prod&baseline=staging&format=env`
      );

      // Verify helmet security header is set
      expect(driftRes.headers['x-content-type-options']).toBe('nosniff');

      const responses = [
        seedRes.body,
        customUpload.body,
        malformedRes.body,
        projectsRes.body,
        projectDetailRes.body,
        snapshotsRes.body,
        driftRes.body,
        fixRes.body
      ];
      const allResponsesText = JSON.stringify(responses);

      expect(allResponsesText).not.toMatch(/canary/i);
      expect(allResponsesText).not.toContain('"hashKey":');
      expect(allResponsesText).not.toContain('"fingerprint":');

      const containsForbiddenKey = (node) => {
        if (!node || typeof node !== 'object') return false;
        if (Array.isArray(node)) return node.some(containsForbiddenKey);
        if ('hashKey' in node || 'fingerprint' in node) return true;
        return Object.values(node).some(containsForbiddenKey);
      };
      expect(containsForbiddenKey(responses)).toBe(false);

      // Dump raw MongoDB collections directly to prove no raw secret was persisted
      const rawProjects = await mongoose.connection.db.collection('projects').find({}).toArray();
      const rawSnapshots = await mongoose.connection.db.collection('snapshots').find({}).toArray();
      const rawAudits = await mongoose.connection.db.collection('auditevents').find({}).toArray();
      const rawDbDump = JSON.stringify({ rawProjects, rawSnapshots, rawAudits });
      expect(rawDbDump).not.toMatch(/canary/i);

      // Verify logs captured zero canary strings
      const logsText = capturedOutput.join('\n');
      expect(logsText).not.toMatch(/canary/i);
    } finally {
      process.stdout.write = origStdoutWrite;
      process.stderr.write = origStderrWrite;
    }
  });

  test('rejects YAML alias bomb under 1 second with 422', async () => {
    const { body } = await request(app)
      .post('/api/projects')
      .send({ name: 'yaml-bomb-test', environments: ['dev', 'prod'] });
    const projectId = body.project.id;

    const start = Date.now();
    const res = await request(app)
      .post(`/api/projects/${projectId}/snapshots`)
      .field('environment', 'dev')
      .attach('file', fixturePath('alias-bomb.yaml'));
    expect(res.status).toBe(422);
    expect(Date.now() - start).toBeLessThan(1000);
  });

  test('serializer allow-list fails closed by dropping unknown sensitive properties', () => {
    const dirty = {
      id: '123',
      name: 'demo',
      hashKey: 'secret-internal-key',
      fingerprint: 'hmac-digest',
      rawSecret: 'should-never-serialize'
    };
    const serialized = pickAllowedFields(dirty, ['id', 'name']);
    expect(serialized).toEqual({ id: '123', name: 'demo' });
    expect(serialized.hashKey).toBeUndefined();
    expect(serialized.fingerprint).toBeUndefined();
    expect(serialized.rawSecret).toBeUndefined();
  });
});
