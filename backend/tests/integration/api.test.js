const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createApp } = require('../../src/app');
const { runMonitorCheck } = require('../../src/services/driftService');
const { runDueMonitorsOnce } = require('../../src/services/monitorScheduler');
const Project = require('../../src/models/Project');
const Snapshot = require('../../src/models/Snapshot');
const AuditEvent = require('../../src/models/AuditEvent');

const TEST_CONFIG = {
  nodeEnv: 'test',
  hashPepper: 'integration-test-pepper-at-least-32-chars',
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

describe('API integration & MongoDB persistence', () => {
  test('GET /api/health returns connected status and Snapshot compound index exists', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.db).toBe('connected');

    const indexes = await Snapshot.collection.listIndexes().toArray();
    const hasUniqueVersionIndex = indexes.some(
      (idx) =>
        idx.unique === true &&
        idx.key?.projectId === 1 &&
        idx.key?.environment === 1 &&
        idx.key?.version === -1
    );
    expect(hasUniqueVersionIndex).toBe(true);
  });

  test('full project lifecycle: create -> upload 3 formats -> drift -> fix -> delete cascade', async () => {
    const createRes = await request(app)
      .post('/api/projects')
      .send({ name: 'checkout-svc', environments: ['dev', 'staging', 'prod'] });
    expect(createRes.status).toBe(201);
    const projectId = createRes.body.project.id;

    // Duplicate project name returns 409
    const dupRes = await request(app)
      .post('/api/projects')
      .send({ name: 'checkout-svc', environments: ['dev', 'prod'] });
    expect(dupRes.status).toBe(409);

    // Upload dev (.env), staging (.yaml), prod (.json)
    const devRes = await request(app)
      .post(`/api/projects/${projectId}/snapshots`)
      .field('environment', 'dev')
      .attach('file', samplePath('dev.env'));
    expect(devRes.status).toBe(201);
    expect(devRes.body.snapshot.version).toBe(1);

    // Drift with <2 environments returns 409
    const tooEarlyDrift = await request(app).get(`/api/projects/${projectId}/drift`);
    expect(tooEarlyDrift.status).toBe(409);

    const stgRes = await request(app)
      .post(`/api/projects/${projectId}/snapshots`)
      .field('environment', 'staging')
      .attach('file', samplePath('staging.yaml'));
    expect(stgRes.status).toBe(201);

    const prodRes = await request(app)
      .post(`/api/projects/${projectId}/snapshots`)
      .field('environment', 'prod')
      .attach('file', samplePath('prod.json'));
    expect(prodRes.status).toBe(201);

    // Drift endpoint matches golden 42.9%
    const driftRes = await request(app).get(`/api/projects/${projectId}/drift`);
    expect(driftRes.status).toBe(200);
    expect(driftRes.body.matrix.counts.totalKeys).toBe(14);
    const prodVsStg = driftRes.body.scores.find((s) => s.pair === 'prod vs staging');
    expect(prodVsStg.score).toBe(42.9);

    // Fix endpoint produces placeholders + proposals
    const fixRes = await request(app).get(
      `/api/projects/${projectId}/fix?target=prod&baseline=staging&format=env`
    );
    expect(fixRes.status).toBe(200);
    expect(fixRes.body.placeholders).toEqual(['STRIPE_WEBHOOK_SECRET']);
    expect(fixRes.body.patch).toContain('<REPLACE_ME>');

    // Delete cascades snapshots
    const delRes = await request(app).delete(`/api/projects/${projectId}`);
    expect(delRes.status).toBe(200);
    expect(await Snapshot.countDocuments({ projectId })).toBe(0);
    expect((await request(app).get(`/api/projects/${projectId}`)).status).toBe(404);
  });

  test('concurrent uploads produce sequential unique versions via duplicate-key retry', async () => {
    const createRes = await request(app)
      .post('/api/projects')
      .send({ name: 'concurrent-svc', environments: ['dev', 'prod'] });
    const projectId = createRes.body.project.id;

    const uploads = await Promise.all([
      request(app)
        .post(`/api/projects/${projectId}/snapshots`)
        .send({ environment: 'dev', format: 'env', content: 'PORT=3001\n' }),
      request(app)
        .post(`/api/projects/${projectId}/snapshots`)
        .send({ environment: 'dev', format: 'env', content: 'PORT=3002\n' }),
      request(app)
        .post(`/api/projects/${projectId}/snapshots`)
        .send({ environment: 'dev', format: 'env', content: 'PORT=3003\n' })
    ]);

    const versions = uploads.map((r) => r.body.snapshot.version).sort((a, b) => a - b);
    expect(uploads.every((r) => r.status === 201)).toBe(true);
    expect(versions).toEqual([1, 2, 3]);
  });

  test('validates all error status codes: 400, 404, 413, 415, 422', async () => {
    // 400 invalid ObjectId & validation
    expect((await request(app).get('/api/projects/not-an-id')).status).toBe(400);
    expect((await request(app).post('/api/projects').send({ name: 'x', environments: ['onlyone'] })).status).toBe(400);

    // 404 unknown project and route
    const fakeId = new mongoose.Types.ObjectId().toString();
    expect((await request(app).get(`/api/projects/${fakeId}`)).status).toBe(404);
    expect((await request(app).get('/api/unknown-route')).status).toBe(404);

    const { body: created } = await request(app)
      .post('/api/projects')
      .send({ name: 'errors-svc', environments: ['dev', 'prod'] });
    const projectId = created.project.id;

    // 415 unsupported extension (.exe) & unsupported paste format
    const exeRes = await request(app)
      .post(`/api/projects/${projectId}/snapshots`)
      .field('environment', 'dev')
      .attach('file', fixturePath('binary.exe'));
    expect(exeRes.status).toBe(415);

    const badFmt = await request(app)
      .post(`/api/projects/${projectId}/snapshots`)
      .send({ environment: 'dev', format: 'toml', content: 'a = 1' });
    expect(badFmt.status).toBe(415);

    // 413 oversized file (>200 KB) & oversized pasted payload
    const bigBuffer = Buffer.from(`KEY=${'a'.repeat(210 * 1024)}`);
    const bigFileRes = await request(app)
      .post(`/api/projects/${projectId}/snapshots`)
      .field('environment', 'dev')
      .attach('file', bigBuffer, 'big.env');
    expect(bigFileRes.status).toBe(413);

    const bigPasteRes = await request(app)
      .post(`/api/projects/${projectId}/snapshots`)
      .send({ environment: 'dev', format: 'env', content: `KEY=${'a'.repeat(210 * 1024)}` });
    expect(bigPasteRes.status).toBe(413);

    // 422 malformed JSON
    const malformedRes = await request(app)
      .post(`/api/projects/${projectId}/snapshots`)
      .field('environment', 'prod')
      .attach('file', samplePath('malformed.json'));
    expect(malformedRes.status).toBe(422);
  });

  test('POST /api/demo/seed seeds payments-api idempotently and matches 42.9% Sync Score', async () => {
    const first = await request(app).post('/api/demo/seed');
    expect(first.status).toBe(201);
    expect(first.body.created).toBe(true);
    const projectId = first.body.project.id;

    const second = await request(app).post('/api/demo/seed');
    expect(second.status).toBe(200);
    expect(second.body.created).toBe(false);
    expect(second.body.project.id).toBe(projectId);

    const drift = await request(app).get(`/api/projects/${projectId}/drift`);
    expect(drift.status).toBe(200);
    expect(drift.body.scores.find((s) => s.pair === 'prod vs staging').score).toBe(42.9);
    expect(fs.existsSync(samplePath('EXPECTED_RESULTS.md'))).toBe(true);

    // Upload v2 for prod and test version comparison + audit report export
    const v2Prod = await request(app)
      .post(`/api/projects/${projectId}/snapshots`)
      .send({
        environment: 'prod',
        format: 'json',
        content: JSON.stringify({
          NODE_ENV: 'production',
          PORT: 3000,
          DEBUG: false,
          LOG_LEVEL: 'info',
          DB_HOST: 'db.prod.internal',
          DB_PORT: 27017,
          DB_POOL_MAX: 20,
          REDIS_URL: 'redis://redis.prod.internal:6379',
          REDIS_TIMEOUT_MS: 500,
          JWT_SECRET: 'prod-jwt-v2-CANARY',
          STRIPE_API_KEY: 'sk_live_PRODV2_CANARY',
          STRIPE_WEBHOOK_SECRET: 'whsec_PRODV2_CANARY',
          FEATURE_NEW_CHECKOUT: true,
          API_BASE_URL: 'https://api.example.com'
        })
      });
    expect(v2Prod.status).toBe(201);
    expect(v2Prod.body.snapshot.version).toBe(2);

    const cmpRes = await request(app).get(
      `/api/projects/${projectId}/snapshots/compare?environment=prod&from=1&to=2`
    );
    expect(cmpRes.status).toBe(200);
    expect(cmpRes.body.counts.added).toBe(3);
    expect(cmpRes.body.counts.modified).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(cmpRes.body)).not.toContain('CANARY');

    const reportRes = await request(app).get(`/api/projects/${projectId}/report`);
    expect(reportRes.status).toBe(200);
    expect(reportRes.body.filename).toBe('payments-api-audit-report.md');
    expect(reportRes.body.markdown).toContain('# DriftWatch Pre-Deployment Audit Report');
    expect(reportRes.body.markdown).not.toContain('CANARY');

    // Update policies (aliases, contract rules, gate policy) & run promotion gate + simulation + audit log
    const policyRes = await request(app)
      .put(`/api/projects/${projectId}/policies`)
      .send({
        aliases: [{ alias: 'db.host', canonical: 'DB_HOST' }],
        contractRules: [{ key: 'PORT', required: true, expectedType: 'number', minNumber: 1, maxNumber: 65535 }],
        gatePolicy: { minSyncScore: 70, blockOnHigh: true, blockOnSecretReuse: true }
      });
    expect(policyRes.status).toBe(200);
    expect(policyRes.body.project.aliases).toHaveLength(1);
    expect(policyRes.body.project.contractRules).toHaveLength(1);

    const gateRes = await request(app)
      .post(`/api/projects/${projectId}/gate`)
      .send({ target: 'prod', baseline: 'staging' });
    expect(gateRes.status).toBe(200);
    expect(['PASSED', 'BLOCKED']).toContain(gateRes.body.status);

    const simRes = await request(app)
      .post(`/api/projects/${projectId}/simulate`)
      .send({ target: 'prod', baseline: 'staging', adoptKeys: [], alignKeys: [] });
    expect(simRes.status).toBe(200);
    expect(typeof simRes.body.projectedScore).toBe('number');

    const healRes = await request(app)
      .post(`/api/projects/${projectId}/ci-heal`)
      .send({ target: 'prod', baseline: 'staging', rawFailureLog: 'Gate blocked with sk_live_SHOULDSCRUB123' });
    expect(healRes.status).toBe(200);
    expect(healRes.body.rootCause).toBeTruthy();
    expect(JSON.stringify(healRes.body)).not.toContain('CANARY');
    expect(JSON.stringify(healRes.body)).not.toContain('SHOULDSCRUB123');

    const auditRes = await request(app).get(`/api/projects/${projectId}/audit-events`);
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.events.length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(auditRes.body)).not.toContain('CANARY');

    // P1-P3 endpoints: ready, metrics, X-Request-Id, contract import, finding ack, code scan, monitor, live compare, K8s Secret, RBAC viewer
    expect((await request(app).get('/api/ready')).status).toBe(200);
    const metricsRes = await request(app).get('/api/metrics');
    expect(metricsRes.status).toBe(200);
    expect(metricsRes.headers['x-request-id']).toBeTruthy();

    const importRes = await request(app)
      .post(`/api/projects/${projectId}/contracts/import`)
      .send({
        kind: 'schema',
        content: fs.readFileSync(samplePath('driftwatch.schema.json'), 'utf8')
      });
    expect(importRes.status).toBe(200);
    expect(importRes.body.project.bannedRules.length).toBeGreaterThanOrEqual(1);

    const ackRes = await request(app)
      .put(`/api/projects/${projectId}/findings/state`)
      .send({
        key: 'REDIS_URL',
        ruleId: 'LOCALHOST_IN_PROD',
        status: 'acknowledged',
        owner: 'sunil',
        reason: 'Migrating to managed Redis next sprint'
      });
    expect(ackRes.status).toBe(200);

    const codeScanRes = await request(app)
      .post(`/api/projects/${projectId}/code-scan`)
      .send({
        mode: 'snippets',
        snippets: [{ filename: 'checkout.js', content: 'const x = process.env.UNDECLARED_IN_PROD;' }]
      });
    expect(codeScanRes.status).toBe(200);
    expect(codeScanRes.body.findings.some((f) => f.key === 'UNDECLARED_IN_PROD')).toBe(true);

    const monitorRes = await request(app).post(`/api/projects/${projectId}/monitor/run`);
    expect(monitorRes.status).toBe(200);
    expect(['ALERT', 'OK']).toContain(monitorRes.body.status);
    expect(monitorRes.body.signature).toBeTruthy();

    const liveRes = await request(app)
      .post(`/api/projects/${projectId}/live-compare`)
      .send({
        environment: 'prod',
        runtimeValues: { NODE_ENV: 'production', PORT: 3000, EXTRA_RUNTIME_VAR: '1' }
      });
    expect(liveRes.status).toBe(200);
    expect(liveRes.body.inSync).toBe(false);

    // K8s Secret manifest ingestion never stores raw decoded CANARY secret
    const k8sRes = await request(app)
      .post(`/api/projects/${projectId}/snapshots`)
      .send({
        environment: 'staging',
        format: 'k8s',
        content: `kind: Secret\napiVersion: v1\nmetadata:\n  name: s\ndata:\n  CUSTOM_K8S_VAR: ${Buffer.from('K8S_CANARY_VAL').toString('base64')}\n`
      });
    expect(k8sRes.status).toBe(201);
    expect(JSON.stringify(k8sRes.body)).not.toContain('CANARY');

    // RBAC viewer role blocks mutations with 403
    const viewerForbidden = await request(app)
      .post(`/api/projects/${projectId}/gate`)
      .set('X-DriftWatch-Role', 'viewer')
      .send({ target: 'prod', baseline: 'staging' });
    expect(viewerForbidden.status).toBe(403);
  });

  test('QA matrix: RBAC deny/read, ignoredKeys, alias normalization, optional upload gate block, webhook HMAC, pagination, and markdown escaping', async () => {
    const createRes = await request(app)
      .post('/api/projects')
      .send({ name: 'qa-matrix-| [x]<script>', environments: ['staging', 'prod'] });
    expect(createRes.status).toBe(201);
    const projectId = createRes.body.project.id;

    // Upload staging and prod with array noise and cross-format alias
    await request(app)
      .post(`/api/projects/${projectId}/snapshots`)
      .send({
        environment: 'staging',
        format: 'json',
        content: JSON.stringify({ db: { host: 'rds.internal' }, servers: ['a'], DEBUG: 'false' })
      });
    await request(app)
      .post(`/api/projects/${projectId}/snapshots`)
      .send({
        environment: 'prod',
        format: 'env',
        content: 'DB_HOST=rds.internal\nDEBUG=true\n'
      });

    // Enforce on upload returns 422 GATE_BLOCKED when DEBUG=true blocks gate
    const enforcedRes = await request(app)
      .post(`/api/projects/${projectId}/snapshots?enforce=true&baseline=staging`)
      .send({
        environment: 'prod',
        format: 'env',
        content: 'DB_HOST=rds.internal\nDEBUG=true\n'
      });
    expect(enforcedRes.status).toBe(422);
    expect(enforcedRes.body.error.code).toBe('GATE_BLOCKED');

    // Pagination bounds on /snapshots & filtered /audit-events?eventType=GATE
    const pagedSnaps = await request(app).get(`/api/projects/${projectId}/snapshots?page=1&limit=1`);
    expect(pagedSnaps.status).toBe(200);
    expect(pagedSnaps.body.snapshots).toHaveLength(1);
    expect(pagedSnaps.body.pagination.total).toBeGreaterThanOrEqual(2);
    expect(pagedSnaps.body.pagination.totalPages).toBeGreaterThanOrEqual(2);

    const filteredAudits = await request(app).get(
      `/api/projects/${projectId}/audit-events?eventType=GATE&page=1&limit=10`
    );
    expect(filteredAudits.status).toBe(200);
    expect(filteredAudits.body.events.length).toBeGreaterThanOrEqual(1);
    expect(filteredAudits.body.events.every((e) => e.eventType.startsWith('GATE'))).toBe(true);

    // Apply alias (db.host -> DB_HOST) + ignoredKeys (servers[0]) -> matrix hides servers[0] and unifies DB_HOST
    const policyRes = await request(app)
      .put(`/api/projects/${projectId}/policies`)
      .send({
        aliases: [{ alias: 'db.host', canonical: 'DB_HOST' }],
        ignoredKeys: ['servers[0]']
      });
    expect(policyRes.status).toBe(200);
    expect(policyRes.body.project.ignoredKeys).toEqual(['servers[0]']);

    const driftRes = await request(app).get(`/api/projects/${projectId}/drift`);
    expect(driftRes.status).toBe(200);
    const keys = driftRes.body.matrix.rows.map((r) => r.key);
    expect(keys).toContain('DB_HOST');
    expect(keys).not.toContain('servers[0]');
    expect(keys).not.toContain('db.host');

    // Markdown report injection escaping
    const reportRes = await request(app).get(`/api/projects/${projectId}/report`);
    expect(reportRes.status).toBe(200);
    expect(reportRes.body.markdown).toContain('qa-matrix-\\| \\[x\\]&lt;script&gt;');
    expect(reportRes.body.markdown).not.toContain('<script>');

    // Viewer role allowed on GET but blocked (403) across all mutating endpoints
    expect((await request(app).get(`/api/projects/${projectId}/drift`).set('X-DriftWatch-Role', 'viewer')).status).toBe(200);
    for (const reqCall of [
      request(app).post('/api/projects').set('X-DriftWatch-Role', 'viewer').send({ name: 'x', environments: ['a', 'b'] }),
      request(app).put(`/api/projects/${projectId}/policies`).set('X-DriftWatch-Role', 'viewer').send({}),
      request(app).post(`/api/projects/${projectId}/contracts/import`).set('X-DriftWatch-Role', 'viewer').send({ kind: 'env-example', content: 'A=1' }),
      request(app).put(`/api/projects/${projectId}/findings/state`).set('X-DriftWatch-Role', 'viewer').send({ key: 'DEBUG', ruleId: 'R', status: 'acknowledged' }),
      request(app).put(`/api/projects/${projectId}/monitor`).set('X-DriftWatch-Role', 'viewer').send({ enabled: true }),
      request(app).post(`/api/projects/${projectId}/ci-heal`).set('X-DriftWatch-Role', 'viewer').send({ target: 'prod', baseline: 'staging' }),
      request(app).post(`/api/projects/${projectId}/monitor/run`).set('X-DriftWatch-Role', 'viewer'),
      request(app).delete(`/api/projects/${projectId}`).set('X-DriftWatch-Role', 'viewer')
    ]) {
      const res = await reqCall;
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }

    // Webhook signed delivery check against ephemeral 127.0.0.1 server
    let receivedSig = '';
    let receivedBody = '';
    const srv = http.createServer((req, res) => {
      receivedSig = req.headers['x-driftwatch-signature'] || '';
      req.on('data', (chunk) => {
        receivedBody += chunk.toString('utf8');
      });
      req.on('end', () => {
        res.statusCode = 200;
        res.end('ok');
      });
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const { port } = srv.address();

    try {
      // Trigger a HIGH finding (missing required contract key in prod) so monitor fires webhook alert
      await request(app)
        .put(`/api/projects/${projectId}/policies`)
        .send({
          aliases: [{ alias: 'db.host', canonical: 'DB_HOST' }],
          ignoredKeys: ['servers[0]'],
          contractRules: [{ key: 'STRIPE_WEBHOOK_SECRET', required: true, environments: ['prod'] }]
        });

      await request(app)
        .put(`/api/projects/${projectId}/monitor`)
        .send({ enabled: true, intervalMinutes: 5, webhookUrl: `http://127.0.0.1:${port}/hook` });

      const monOk = await request(app).post(`/api/projects/${projectId}/monitor/run`);
      expect(monOk.status).toBe(200);
      expect(monOk.body.status).toBe('ALERT');
      expect(monOk.body.webhookDelivery.attempted).toBe(true);
      expect(monOk.body.webhookDelivery.ok).toBe(true);
      expect(monOk.body.webhookDelivery.statusCode).toBe(200);
      expect(receivedSig).toBe(`sha256=${monOk.body.signature}`);
      expect(receivedBody).toContain('driftwatch.high_drift_detected');
    } finally {
      srv.closeAllConnections?.();
      await new Promise((resolve) => srv.close(resolve));
    }

    // Webhook HTTP 500 failure is handled gracefully without crashing API
    const failSrv = http.createServer((_req, res) => {
      res.statusCode = 500;
      res.end('err');
    });
    await new Promise((resolve) => failSrv.listen(0, '127.0.0.1', resolve));
    const failPort = failSrv.address().port;
    try {
      await request(app)
        .put(`/api/projects/${projectId}/monitor`)
        .send({ enabled: true, intervalMinutes: 5, webhookUrl: `http://127.0.0.1:${failPort}/fail` });
      const monFail = await request(app).post(`/api/projects/${projectId}/monitor/run`);
      expect(monFail.status).toBe(200);
      expect(monFail.body.webhookDelivery.attempted).toBe(true);
      expect(monFail.body.webhookDelivery.ok).toBe(false);
      expect(monFail.body.webhookDelivery.statusCode).toBe(500);
    } finally {
      failSrv.closeAllConnections?.();
      await new Promise((resolve) => failSrv.close(resolve));
    }

    // Validator regex errors + driftService 400 edges + ciHealMetrics observability
    const invalidRegex = await request(app)
      .put(`/api/projects/${projectId}/policies`)
      .send({ contractRules: [{ key: 'A', pattern: '[unclosed(' }] });
    expect(invalidRegex.status).toBe(400);

    const invalidBanRegex = await request(app)
      .put(`/api/projects/${projectId}/policies`)
      .send({ bannedRules: [{ key: 'A', valuePattern: '[unclosed(' }] });
    expect(invalidBanRegex.status).toBe(400);

    const redosContract = await request(app)
      .put(`/api/projects/${projectId}/policies`)
      .send({ contractRules: [{ key: 'A', pattern: '(a+)+$' }] });
    expect(redosContract.status).toBe(400);

    const redosBanned = await request(app)
      .put(`/api/projects/${projectId}/policies`)
      .send({ bannedRules: [{ key: 'A', valuePattern: '(.*)*' }] });
    expect(redosBanned.status).toBe(400);

    const ssrfImds = await request(app)
      .put(`/api/projects/${projectId}/monitor`)
      .send({ enabled: true, intervalMinutes: 5, webhookUrl: 'https://169.254.169.254/latest/meta-data' });
    expect(ssrfImds.status).toBe(400);

    const ssrfPrivate = await request(app)
      .put(`/api/projects/${projectId}/monitor`)
      .send({ enabled: true, intervalMinutes: 5, webhookUrl: 'https://10.0.0.5/hook' });
    expect(ssrfPrivate.status).toBe(400);

    const sameEnvFix = await request(app).get(`/api/projects/${projectId}/fix?target=prod&baseline=prod`);
    expect(sameEnvFix.status).toBe(400);

    const sameEnvGate = await request(app)
      .post(`/api/projects/${projectId}/gate`)
      .send({ target: 'prod', baseline: 'prod' });
    expect(sameEnvGate.status).toBe(400);

    const badEnvCompare = await request(app).get(
      `/api/projects/${projectId}/snapshots/compare?environment=nonexistent&from=1&to=2`
    );
    expect(badEnvCompare.status).toBe(400);

    await request(app)
      .post(`/api/projects/${projectId}/ci-heal`)
      .send({ target: 'prod', baseline: 'staging', rawFailureLog: 'password=CanarySecret123 ETIMEDOUT' });

    const finalMetrics = await request(app).get('/api/metrics');
    expect(finalMetrics.status).toBe(200);
    expect(finalMetrics.body.ciHealMetrics.totalRuns).toBeGreaterThanOrEqual(1);
    expect(finalMetrics.body.ciHealMetrics.autoRerunFlake).toBeGreaterThanOrEqual(1);
  });

  test('supports multi-dataset demo catalog, ?dedupe=true, expiring mutes, Bearer token auth, retry backoff, and CI outcome tracking', async () => {
    // 1. Multi-dataset demo catalog & viewer access on /datasets
    const datasetsRes = await request(app)
      .get('/api/demo/datasets')
      .set('X-DriftWatch-Role', 'viewer');
    expect(datasetsRes.status).toBe(200);
    expect(datasetsRes.body.datasets.map((d) => d.key)).toEqual([
      'payments-api',
      'auth-gateway',
      'ml-inference-worker'
    ]);

    const authSeed = await request(app).post('/api/demo/seed').send({ dataset: 'auth-gateway' });
    expect(authSeed.status).toBe(201);
    expect(authSeed.body.datasetKey).toBe('auth-gateway');
    expect(authSeed.body.project.name).toBe('auth-gateway');

    const mlSeed = await request(app).post('/api/demo/seed').send({ dataset: 'ml-inference-worker' });
    expect(mlSeed.status).toBe(201);
    expect(mlSeed.body.datasetKey).toBe('ml-inference-worker');

    const randomSeed = await request(app)
      .post('/api/demo/seed')
      .send({ dataset: 'random', exclude: 'payments-api' });
    expect(['auth-gateway', 'ml-inference-worker']).toContain(randomSeed.body.datasetKey);

    // 2. Opt-in snapshot deduplication (?dedupe=true)
    const projRes = await request(app)
      .post('/api/projects')
      .send({ name: 'dedupe-exp-service', environments: ['staging', 'prod'] });
    const pid = projRes.body.project.id;

    const up1 = await request(app)
      .post(`/api/projects/${pid}/snapshots?dedupe=true`)
      .send({ environment: 'staging', format: 'env', content: 'PORT=3000\nDEBUG=false\n' });
    expect(up1.status).toBe(201);
    expect(up1.body.deduplicated).toBe(false);
    expect(up1.body.snapshot.version).toBe(1);

    const upDup = await request(app)
      .post(`/api/projects/${pid}/snapshots?dedupe=true`)
      .send({ environment: 'staging', format: 'env', content: 'DEBUG=false\nPORT=3000\n' });
    expect(upDup.status).toBe(200);
    expect(upDup.body.deduplicated).toBe(true);
    expect(upDup.body.snapshot.version).toBe(1);

    await request(app)
      .post(`/api/projects/${pid}/snapshots`)
      .send({
        environment: 'prod',
        format: 'env',
        content: 'PORT=3000\nDEBUG=true\nLIVE_CFG=sk_live_abcdefgh1234\n'
      });

    // 3. Expiring mutes automatically reopen when past expiresAt
    await request(app)
      .put(`/api/projects/${pid}/findings/state`)
      .send({
        key: 'DEBUG',
        ruleId: 'DEBUG_IN_PROD',
        status: 'muted',
        owner: 'sunil',
        reason: 'Expired window',
        expiresAt: '2020-01-01T00:00:00.000Z'
      });

    const driftExpired = await request(app).get(`/api/projects/${pid}/drift`);
    expect(driftExpired.status).toBe(200);
    const dbgFinding = driftExpired.body.findings.find(
      (f) => f.ruleId === 'DEBUG_IN_PROD' && f.key === 'DEBUG'
    );
    expect(dbgFinding.ackStatus).toBe('open');
    expect(dbgFinding.expiredMute).toBe(true);

    // Future mute stays muted
    await request(app)
      .put(`/api/projects/${pid}/findings/state`)
      .send({
        key: 'DEBUG',
        ruleId: 'DEBUG_IN_PROD',
        status: 'muted',
        owner: 'sunil',
        reason: 'Active mute',
        expiresAt: '2035-01-01T00:00:00.000Z'
      });
    const driftActiveMute = await request(app).get(`/api/projects/${pid}/drift`);
    const dbgMuted = driftActiveMute.body.findings.find(
      (f) => f.ruleId === 'DEBUG_IN_PROD' && f.key === 'DEBUG'
    );
    expect(dbgMuted.ackStatus).toBe('muted');
    expect(dbgMuted.expiredMute).toBe(false);

    // 4. Optional Bearer token auth mode
    const tokenApp = createApp({
      ...TEST_CONFIG,
      apiTokens: [
        { token: 'dw-devops-token', role: 'devops', actor: 'ci-bot' },
        { token: 'dw-viewer-token', role: 'viewer', actor: 'auditor' }
      ]
    });
    const healthRes = await request(tokenApp).get('/api/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.authMode).toBe('token');

    const unauthProj = await request(tokenApp).get('/api/projects');
    expect(unauthProj.status).toBe(401);

    const badToken = await request(tokenApp)
      .get('/api/metrics')
      .set('Authorization', 'Bearer wrong-token');
    expect(badToken.status).toBe(401);

    const viewerWrite = await request(tokenApp)
      .post('/api/projects')
      .set('Authorization', 'Bearer dw-viewer-token')
      .send({ name: 'blocked-create', environments: ['a', 'b'] });
    expect(viewerWrite.status).toBe(403);

    const authedMetrics = await request(tokenApp)
      .get('/api/metrics')
      .set('Authorization', 'Bearer dw-devops-token');
    expect(authedMetrics.status).toBe(200);
    expect(authedMetrics.body.authMode).toBe('token');

    // 5. Webhook retry backoff (503 on 1st try, 200 on 2nd) + Monitor Scheduler
    let webhookHits = 0;
    const flakySrv = http.createServer((_req, res) => {
      webhookHits += 1;
      if (webhookHits === 1) {
        res.writeHead(503);
        res.end('temporary outage');
      } else {
        res.writeHead(200);
        res.end('ok');
      }
    });
    await new Promise((resolve) => flakySrv.listen(0, '127.0.0.1', resolve));
    const flakyPort = flakySrv.address().port;
    try {
      await request(app)
        .put(`/api/projects/${pid}/monitor`)
        .send({
          enabled: true,
          intervalMinutes: 15,
          webhookUrl: `http://127.0.0.1:${flakyPort}/hook`
        });

      const retryRes = await runMonitorCheck({
        projectId: pid,
        hashPepper: TEST_CONFIG.hashPepper,
        retryBaseMs: 2
      });
      expect(retryRes.webhookDelivery.attempted).toBe(true);
      expect(retryRes.webhookDelivery.attempts).toBe(2);
      expect(retryRes.webhookDelivery.ok).toBe(true);

      // Fresh check -> scheduler skips it on same tick; backdate lastCheckedAt -> scheduler runs it
      const skipTick = await runDueMonitorsOnce({ hashPepper: TEST_CONFIG.hashPepper });
      expect(skipTick.skipped).toBeGreaterThanOrEqual(1);

      await Project.updateOne(
        { _id: pid },
        { $set: { 'monitorConfig.lastCheckedAt': new Date(Date.now() - 20 * 60 * 1000) } }
      );
      const dueTick = await runDueMonitorsOnce({ hashPepper: TEST_CONFIG.hashPepper });
      expect(dueTick.checked).toBeGreaterThanOrEqual(1);
    } finally {
      flakySrv.closeAllConnections?.();
      await new Promise((resolve) => flakySrv.close(resolve));
    }

    // 6. CI Healer Outcome Feedback -> RCA Accuracy metrics
    const healRes = await request(app)
      .post(`/api/projects/${pid}/ci-heal`)
      .send({ target: 'prod', baseline: 'staging', rawFailureLog: 'ETIMEDOUT network timeout' });
    expect(healRes.status).toBe(200);
    expect(healRes.body.auditEventId).toBeTruthy();

    const outcomeRes = await request(app)
      .patch(`/api/projects/${pid}/ci-heal/${healRes.body.auditEventId}/outcome`)
      .send({ outcome: 'rerun_resolved', note: 'Auto rerun passed' });
    expect(outcomeRes.status).toBe(200);
    expect(outcomeRes.body.auditEvent.metadata.outcome).toBe('rerun_resolved');

    const accMetrics = await request(app).get('/api/metrics');
    expect(accMetrics.status).toBe(200);
    expect(accMetrics.body.ciHealMetrics.outcomes.rerunResolvedCount).toBe(1);
    expect(accMetrics.body.ciHealMetrics.rcaAccuracyRate).toBe(1);
    expect(accMetrics.body.ciHealMetrics.falseFixRate).toBe(0);
  });

  test('T3: enforces 403 for viewer on every write route and 401 without valid Bearer scheme in token mode', async () => {
    const seeded = await request(app).post('/api/demo/seed').send({ dataset: 'payments-api' });
    const pid = seeded.body.project.id;

    const writeRequests = [
      { method: 'post', path: '/api/projects', body: { name: 'v-denied', environments: ['a', 'b'] } },
      { method: 'put', path: `/api/projects/${pid}/policies`, body: { ignoredKeys: ['FOO'] } },
      { method: 'post', path: `/api/projects/${pid}/contracts/import`, body: { kind: 'env-example', content: 'A=1' } },
      { method: 'put', path: `/api/projects/${pid}/findings/state`, body: { key: 'DEBUG', ruleId: 'DEBUG_IN_PROD', status: 'muted' } },
      { method: 'put', path: `/api/projects/${pid}/monitor`, body: { enabled: false, intervalMinutes: 15 } },
      { method: 'post', path: `/api/projects/${pid}/snapshots`, body: { environment: 'dev', format: 'env', content: 'A=1' } },
      { method: 'post', path: `/api/projects/${pid}/gate`, body: { target: 'prod', baseline: 'staging' } },
      { method: 'post', path: `/api/projects/${pid}/ci-heal`, body: { target: 'prod', baseline: 'staging' } },
      { method: 'post', path: `/api/projects/${pid}/monitor/run`, body: {} },
      { method: 'post', path: `/api/projects/${pid}/live-compare`, body: { environment: 'prod', runtimeValues: {} } },
      { method: 'post', path: '/api/demo/seed', body: { dataset: 'payments-api' } },
      { method: 'delete', path: `/api/projects/${pid}` }
    ];

    for (const reqSpec of writeRequests) {
      let builder = request(app)[reqSpec.method](reqSpec.path).set('X-DriftWatch-Role', 'viewer');
      if (reqSpec.body) builder = builder.send(reqSpec.body);
      const res = await builder;
      expect(res.status).toBe(403);
    }

    const tokenApp = createApp({
      ...TEST_CONFIG,
      apiTokens: [{ token: 'valid-tok', role: 'devops', actor: 'ci' }]
    });
    expect((await request(tokenApp).get('/api/health')).status).toBe(200);
    expect((await request(tokenApp).get('/api/ready')).status).toBe(200);
    expect((await request(tokenApp).get('/api/projects').set('Authorization', 'Basic dXNlcjpwYXNz')).status).toBe(401);
    expect((await request(tokenApp).get('/api/metrics')).status).toBe(401);
  });

  test('T7: /api/metrics scales via Mongo aggregation with ?days window and supports ?format=prometheus', async () => {
    const pid = new mongoose.Types.ObjectId();
    const now = Date.now();
    const bulk = Array.from({ length: 1000 }, (_, idx) => ({
      projectId: pid,
      eventType: 'CI_HEAL_ANALYZED',
      status: 'warn',
      actor: 'ci-bot',
      summary: `Synthetic CI heal ${idx}`,
      metadata: {
        decision: idx % 2 === 0 ? 'SAFE_AUTOFIX_PR' : 'COMMENT_TICKET_ONLY',
        mode: idx % 5 === 0 ? 'gemini-api' : 'deterministic-fallback',
        estimatedCostUsd: idx % 5 === 0 ? 0.0005 : 0,
        outcome: idx % 10 === 0 ? 'accurate' : undefined
      },
      // Put half within last 3 days, half 20 days ago
      createdAt: new Date(now - (idx < 500 ? 2 : 20) * 86400 * 1000)
    }));
    await AuditEvent.insertMany(bulk);

    const t0 = Date.now();
    const m7 = await request(app).get('/api/metrics?days=7');
    expect(m7.status).toBe(200);
    expect(m7.body.windowDays).toBe(7);
    expect(m7.body.ciHealMetrics.totalRuns).toBe(500);
    expect(m7.body.ciHealMetrics.safeAutofixPr).toBe(250);
    expect(m7.body.ciHealMetrics.outcomes.accurateCount).toBe(50);
    expect(Date.now() - t0).toBeLessThan(1000);

    const m30 = await request(app).get('/api/metrics?days=30');
    expect(m30.status).toBe(200);
    expect(m30.body.ciHealMetrics.totalRuns).toBe(1000);

    const prom = await request(app).get('/api/metrics?format=prometheus');
    expect(prom.status).toBe(200);
    expect(prom.headers['content-type']).toContain('text/plain');
    expect(prom.text).toContain('driftwatch_ci_heal_runs_total{window_days="30"} 1000');

    // Middleware negative checks: CORS denial 403 and malformed JSON body 400
    const corsDenied = await request(app)
      .get('/api/health')
      .set('Origin', 'https://evil-untrusted.example.com');
    expect(corsDenied.status).toBe(403);

    const badJson = await request(app)
      .post('/api/projects')
      .set('Content-Type', 'application/json')
      .send('{"name": "broken"');
    expect(badJson.status).toBe(400);
    expect(badJson.body.error.code).toBe('INVALID_JSON');
  });
});
