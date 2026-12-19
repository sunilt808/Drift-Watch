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
}, 60000);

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

  test('T1: Kubernetes Secret uploaded as secret.yaml (data + stringData + binaryData) never leaks CANARY across DB, API, or patches', async () => {
    const { body } = await request(app)
      .post('/api/projects')
      .send({ name: 'k8s-secret-upload-proj', environments: ['staging', 'prod'] });
    const projectId = body.project.id;

    // Staging ConfigMap (plain text)
    const stagingCm = [
      'apiVersion: v1',
      'kind: ConfigMap',
      'metadata:',
      '  name: app-cfg',
      'data:',
      '  APP_MODE: staging',
      'binaryData:',
      `  BIN_LABEL: ${Buffer.from('plain_bin_label', 'utf8').toString('base64')}`
    ].join('\n');
    const cmRes = await request(app)
      .post(`/api/projects/${projectId}/snapshots`)
      .field('environment', 'staging')
      .attach('file', Buffer.from(stagingCm, 'utf8'), 'configmap.yaml');
    expect(cmRes.status).toBe(201);

    // Prod Secret uploaded as ordinary .yaml filename with innocent non-secret key names
    const secretB64 = Buffer.from('k8s_CANARY_data_secret_9911', 'utf8').toString('base64');
    const binSecretB64 = Buffer.from('k8s_CANARY_bin_secret_7733', 'utf8').toString('base64');
    const prodSecretYaml = [
      'apiVersion: v1',
      'kind: Secret',
      'metadata:',
      '  name: app-secrets',
      'data:',
      `  CUSTOM_FIELD: ${secretB64}`,
      'stringData:',
      '  PLAIN_NAME_SECRET_CFG: k8s_CANARY_stringdata_5522',
      'binaryData:',
      `  CERT_BUNDLE_ALIAS: ${binSecretB64}`
    ].join('\n');

    const secretUpload = await request(app)
      .post(`/api/projects/${projectId}/snapshots`)
      .field('environment', 'prod')
      .attach('file', Buffer.from(prodSecretYaml, 'utf8'), 'secret.yaml');
    expect(secretUpload.status).toBe(201);
    expect(secretUpload.body.snapshot.format).toBe('k8s');

    const driftRes = await request(app).get(`/api/projects/${projectId}/drift`);
    expect(driftRes.status).toBe(200);
    const fixRes = await request(app).get(
      `/api/projects/${projectId}/fix?target=staging&baseline=prod&format=yaml`
    );
    const reportRes = await request(app).get(`/api/projects/${projectId}/report`);

    // Assert ConfigMap binaryData remained plain while Secret fields never appear anywhere
    const stagingRows = driftRes.body.matrix.rows;
    const binRow = stagingRows.find((r) => r.key === 'BIN_LABEL');
    expect(binRow?.cells?.staging?.value).toBe('plain_bin_label');

    for (const k of ['CUSTOM_FIELD', 'PLAIN_NAME_SECRET_CFG', 'CERT_BUNDLE_ALIAS']) {
      const row = stagingRows.find((r) => r.key === k);
      expect(row?.isSecret).toBe(true);
      expect(row?.cells?.prod?.classification).toBe('secret');
    }

    const dump = JSON.stringify([secretUpload.body, driftRes.body, fixRes.body, reportRes.body]);
    expect(dump).not.toMatch(/canary/i);

    const rawSnapshots = await mongoose.connection.db.collection('snapshots').find({ projectId: new mongoose.Types.ObjectId(projectId) }).toArray();
    expect(JSON.stringify(rawSnapshots)).not.toMatch(/canary/i);

    // Malformed kind: Secret manifest fails closed with 422 and zero echo
    const malformedSecret = [
      'kind: Secret',
      'data:',
      '  BROKEN_KEY: !!!CANARY_NOT_BASE64!!!'
    ].join('\n');
    const badRes = await request(app)
      .post(`/api/projects/${projectId}/snapshots`)
      .field('environment', 'prod')
      .attach('file', Buffer.from(malformedSecret, 'utf8'), 'secret.yaml');
    expect(badRes.status).toBe(422);
    expect(JSON.stringify(badRes.body)).not.toMatch(/canary/i);
  });
});
