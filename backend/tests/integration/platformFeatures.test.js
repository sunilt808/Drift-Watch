const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createApp } = require('../../src/app');
const Project = require('../../src/models/Project');
const Snapshot = require('../../src/models/Snapshot');
const AuditEvent = require('../../src/models/AuditEvent');
const ScoreSample = require('../../src/models/ScoreSample');
const { getProjectSubscriberCount } = require('../../src/services/eventBus');
const { backfillAllScoreSamples } = require('../../src/services/trendsService');
const { runLiveDemoScenario, resetLiveDemoProjects } = require('../../src/scripts/demoLive');
const { runCliAsync } = require('../../bin/driftwatch');

const TEST_CONFIG = {
  nodeEnv: 'test',
  hashPepper: 'platform-integration-pepper-32chars!',
  corsOrigins: ['http://127.0.0.1:5173'],
  apiTokens: [],
  ingestTokens: []
};

let mongod;
let app;

function collectExpressRoutes(expressApp) {
  const routes = [];
  function walk(stack, prefix = '') {
    for (const layer of stack || []) {
      if (layer.route && layer.route.path) {
        const subPaths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
        for (const p of subPaths) {
          const full = `${prefix}${p}`.replace(/\/+/g, '/').replace(/\/$/, '').replace(/:([A-Za-z0-9_]+)/g, '{$1}') || '/';
          for (const [m, enabled] of Object.entries(layer.route.methods || {})) {
            if (enabled) routes.push(`${m.toUpperCase()} ${full}`);
          }
        }
      } else if (layer.name === 'router' && layer.handle?.stack) {
        let mount = '';
        if (layer.regexp && layer.regexp.source) {
          const raw = layer.regexp.source
            .replace('\\/?(?=\\/|$)', '')
            .replace('^', '')
            .replace(/\\\//g, '/');
          mount = raw.startsWith('/') ? raw : '';
        }
        walk(layer.handle.stack, `${prefix}${mount}`);
      }
    }
  }
  walk(expressApp._router?.stack || []);
  return [...new Set(routes)].filter((r) => r.includes(' /api/'));
}

beforeAll(async () => {
  const localMongod = 'C:\\Program Files\\MongoDB\\Server\\8.0\\bin\\mongod.exe';
  const createOpts = process.env.MONGOMS_SYSTEM_BINARY
    ? { binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY } }
    : process.platform === 'win32' && fs.existsSync(localMongod)
      ? { binary: { systemBinary: localMongod } }
      : undefined;
  mongod = await MongoMemoryServer.create(createOpts);
  await mongoose.connect(mongod.getUri(), { runtimeAdapters: { os } });
  await Promise.all([
    Project.syncIndexes(),
    Snapshot.syncIndexes(),
    ScoreSample.syncIndexes()
  ]);
  app = createApp(TEST_CONFIG);
}, 60000);

afterEach(async () => {
  await Promise.all([
    ScoreSample.deleteMany({}),
    AuditEvent.deleteMany({}),
    Snapshot.deleteMany({}),
    Project.deleteMany({})
  ]);
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

describe('Platform Features Integration (F1 SSE, F2 Ingest+Push, F3 Trends/KPIs, F4 Rotation, F5 Time Machine/Rollback, F7 OpenAPI, F9 Demo)', () => {
  test('F7: OpenAPI spec documents 100% of registered Express API routes and /api/docs renders HTML', async () => {
    const specRes = await request(app).get('/api/openapi.json');
    expect(specRes.status).toBe(200);
    expect(specRes.body.openapi).toBe('3.1.0');

    const docsRes = await request(app).get('/api/docs');
    expect(docsRes.status).toBe(200);
    expect(docsRes.headers['content-type']).toContain('text/html');
    expect(docsRes.text).toContain('DriftWatch OpenAPI 3.1 Reference');

    const registered = collectExpressRoutes(app);
    const specRoutes = [];
    for (const [p, methods] of Object.entries(specRes.body.paths || {})) {
      for (const m of Object.keys(methods)) {
        specRoutes.push(`${m.toUpperCase()} ${p}`);
      }
    }

    const undocumented = registered.filter((route) => !specRoutes.includes(route));
    expect(undocumented).toEqual([]);
  });

  test('F2: scoped ingest tokens enforce project/route isolation and CLI driftwatch push enforces dedupe & gates', async () => {
    const projA = (
      await request(app)
        .post('/api/projects')
        .send({ name: 'ingest-svc-a', environments: ['staging', 'prod'] })
    ).body.project.id;
    const projB = (
      await request(app)
        .post('/api/projects')
        .send({ name: 'ingest-svc-b', environments: ['staging', 'prod'] })
    ).body.project.id;

    const scopedApp = createApp({
      ...TEST_CONFIG,
      apiTokens: [
        { token: 'adm-tok-99', role: 'devops', actor: 'adm' },
        { token: 'view-tok-99', role: 'viewer', actor: 'auditor' }
      ],
      ingestTokens: [{ token: 'ing-tok-a', projectId: projA, actor: 'gh-push-a' }]
    });

    // Scoped ingest token rejected on non-upload endpoints and on project B
    expect((await request(scopedApp).get('/api/projects').set('Authorization', 'Bearer ing-tok-a')).status).toBe(403);
    expect((await request(scopedApp).get('/api/metrics').set('Authorization', 'Bearer ing-tok-a')).status).toBe(403);
    expect((await request(scopedApp).get(`/api/projects/${projA}/drift`).set('Authorization', 'Bearer ing-tok-a')).status).toBe(403);
    expect((await request(scopedApp).delete(`/api/projects/${projA}`).set('Authorization', 'Bearer ing-tok-a')).status).toBe(403);
    expect(
      (
        await request(scopedApp)
          .post(`/api/projects/${projB}/snapshots`)
          .set('Authorization', 'Bearer ing-tok-a')
          .send({ environment: 'staging', format: 'env', content: 'PORT=3000\n' })
      ).status
    ).toBe(403);

    const server = await new Promise((resolve) => {
      const srv = scopedApp.listen(0, '127.0.0.1', () => resolve(srv));
    });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-push-cli-'));
    const origEnv = process.env.DW_PUSH_TEST_TOK;

    try {
      const serverUrl = `http://127.0.0.1:${server.address().port}`;
      const canary = 'CANARY_PUSH_RAW_SECRET_994411';
      const stgPath = path.join(tmpDir, 'staging.env');
      const prodPath = path.join(tmpDir, 'prod.json');

      fs.writeFileSync(stgPath, `NODE_ENV=staging\nPORT=3000\nJWT_SECRET=${canary}\n`, 'utf8');
      fs.writeFileSync(
        prodPath,
        JSON.stringify({ NODE_ENV: 'production', PORT: 3000, DEBUG: true }),
        'utf8'
      );

      // Raw --token CLI flag is rejected cleanly with exit 2
      const errLines = [];
      const outLines = [];
      const forbiddenCode = await runCliAsync(
        [
          'node',
          'driftwatch',
          'push',
          '--project',
          projA,
          '--env',
          'staging',
          '--file',
          stgPath,
          '--server',
          serverUrl,
          '--token',
          'ing-tok-a'
        ],
        { out: (m) => outLines.push(m), err: (m) => errLines.push(m) }
      );
      expect(forbiddenCode).toBe(2);

      // Missing env token -> 401 -> exit 2 with no token printed
      delete process.env.DW_PUSH_TEST_TOK;
      const unauthCode = await runCliAsync(
        [
          'node',
          'driftwatch',
          'push',
          '--project',
          projA,
          '--env',
          'staging',
          '--file',
          stgPath,
          '--server',
          serverUrl,
          '--token-env',
          'DW_PUSH_TEST_TOK'
        ],
        { out: (m) => outLines.push(m), err: (m) => errLines.push(m) }
      );
      expect(unauthCode).toBe(2);

      // Valid scoped token pushes baseline staging cleanly (exit 0)
      process.env.DW_PUSH_TEST_TOK = 'ing-tok-a';
      outLines.length = 0;
      const code1 = await runCliAsync(
        [
          'node',
          'driftwatch',
          'push',
          '--project',
          projA,
          '--env',
          'staging',
          '--file',
          stgPath,
          '--server',
          serverUrl,
          '--token-env',
          'DW_PUSH_TEST_TOK',
          '--format',
          'json'
        ],
        { out: (m) => outLines.push(m), err: (m) => errLines.push(m) }
      );
      expect(code1).toBe(0);
      const push1 = JSON.parse(outLines[0]);
      expect(push1.version).toBe(1);
      expect(push1.deduplicated).toBe(false);
      expect(outLines.join('\n')).not.toContain(canary);
      expect(outLines.join('\n')).not.toContain('ing-tok-a');

      // Re-push identical staging -> deduplicated true, exit 0
      outLines.length = 0;
      const codeDup = await runCliAsync(
        [
          'node',
          'driftwatch',
          'push',
          '--project',
          projA,
          '--env',
          'staging',
          '--file',
          stgPath,
          '--server',
          serverUrl,
          '--token-env',
          'DW_PUSH_TEST_TOK',
          '--format',
          'json'
        ],
        { out: (m) => outLines.push(m), err: (m) => errLines.push(m) }
      );
      expect(codeDup).toBe(0);
      expect(JSON.parse(outLines[0]).deduplicated).toBe(true);

      // Push drifted prod with --enforce -> gate blocked exit 1
      outLines.length = 0;
      const codeBlocked = await runCliAsync(
        [
          'node',
          'driftwatch',
          'push',
          '--project',
          projA,
          '--env',
          'prod',
          '--file',
          prodPath,
          '--server',
          serverUrl,
          '--token-env',
          'DW_PUSH_TEST_TOK',
          '--enforce',
          '--format',
          'json'
        ],
        { out: (m) => outLines.push(m), err: (m) => errLines.push(m) }
      );
      expect(codeBlocked).toBe(1);
      expect(JSON.parse(outLines[0]).gateBlocked).toBe(true);
    } finally {
      if (origEnv === undefined) delete process.env.DW_PUSH_TEST_TOK;
      else process.env.DW_PUSH_TEST_TOK = origEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('F1: SSE /events streams snapshot & drift events cleanly, strips secrets, cleans up, and enforces 20-stream cap & auth', async () => {
    const pid = (
      await request(app)
        .post('/api/projects')
        .send({ name: 'sse-stream-svc', environments: ['staging', 'prod'] })
    ).body.project.id;

    const authApp = createApp({
      ...TEST_CONFIG,
      apiTokens: [{ token: 'viewer-sse-tok', role: 'viewer', actor: 'viewer' }],
      ingestTokens: [{ token: 'ingest-sse-tok', projectId: pid, actor: 'ci' }]
    });

    // Unauthenticated rejected 401; ingest token rejected 403
    expect((await request(authApp).get(`/api/projects/${pid}/events`)).status).toBe(401);
    expect(
      (await request(authApp).get(`/api/projects/${pid}/events`).set('Authorization', 'Bearer ingest-sse-tok')).status
    ).toBe(403);

    const server = await new Promise((resolve) => {
      const srv = authApp.listen(0, '127.0.0.1', () => resolve(srv));
    });
    const port = server.address().port;

    try {
      const canary = 'CANARY_SSE_NEVER_EMIT_7721';
      let chunkBuffer = '';

      const sseReq = await new Promise((resolve, reject) => {
        const req = http.get(
          {
            hostname: '127.0.0.1',
            port,
            path: `/api/projects/${pid}/events`,
            headers: { Authorization: 'Bearer viewer-sse-tok' }
          },
          (res) => {
            expect(res.statusCode).toBe(200);
            expect(res.headers['content-type']).toContain('text/event-stream');
            res.on('data', (chunk) => {
              chunkBuffer += chunk.toString('utf8');
            });
            resolve({ req, res });
          }
        );
        req.on('error', reject);
      });

      await new Promise((r) => setTimeout(r, 80));
      expect(getProjectSubscriberCount(pid)).toBe(1);

      await request(authApp)
        .post(`/api/projects/${pid}/snapshots`)
        .set('Authorization', 'Bearer ingest-sse-tok')
        .send({ environment: 'staging', format: 'env', content: `PORT=3000\nJWT_SECRET=${canary}\n` });

      await new Promise((r) => setTimeout(r, 150));
      expect(chunkBuffer).toContain('event: snapshot.created');
      expect(chunkBuffer).not.toContain(canary);
      expect(chunkBuffer).not.toContain('fingerprint');

      sseReq.req.destroy();
      await new Promise((r) => setTimeout(r, 80));
      expect(getProjectSubscriberCount(pid)).toBe(0);

      // Stream cap (20 concurrent -> 21st returns 429)
      const openReqs = [];
      try {
        for (let i = 0; i < 20; i += 1) {
          const item = await new Promise((resolve, reject) => {
            const r = http.get(
              {
                hostname: '127.0.0.1',
                port,
                path: `/api/projects/${pid}/events`,
                headers: { Authorization: 'Bearer viewer-sse-tok' }
              },
              (res) => {
                expect(res.statusCode).toBe(200);
                resolve(r);
              }
            );
            r.on('error', reject);
          });
          openReqs.push(item);
        }
        await new Promise((r) => setTimeout(r, 60));
        expect(getProjectSubscriberCount(pid)).toBe(20);

        const capRes = await request(authApp)
          .get(`/api/projects/${pid}/events`)
          .set('Authorization', 'Bearer viewer-sse-tok');
        expect(capRes.status).toBe(429);
        expect(capRes.body.error.code).toBe('STREAM_LIMIT_EXCEEDED');
      } finally {
        for (const r of openReqs) r.destroy();
        await new Promise((r) => setTimeout(r, 80));
      }
      expect(getProjectSubscriberCount(pid)).toBe(0);
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('F3, F4, F5: trends + backfill idempotency, KPIs, secret rotation records, key history & rollback patch without leaking canary secrets', async () => {
    const pid = (
      await request(app)
        .post('/api/projects')
        .send({ name: 'time-machine-svc', environments: ['staging', 'prod'] })
    ).body.project.id;

    const canaryV1 = 'CANARY_TM_SECRET_V1_AABB';
    const canaryV2 = 'CANARY_TM_SECRET_V2_CCDD';

    await request(app)
      .post(`/api/projects/${pid}/snapshots`)
      .send({
        environment: 'staging',
        format: 'env',
        content: `LOG_LEVEL=info\nPORT=3000\nJWT_SECRET=staging-key-1111\n`
      });

    await request(app)
      .post(`/api/projects/${pid}/snapshots`)
      .send({
        environment: 'prod',
        format: 'json',
        content: JSON.stringify({ LOG_LEVEL: 'info', PORT: 3000, JWT_SECRET: canaryV1 })
      });

    await request(app)
      .post(`/api/projects/${pid}/snapshots`)
      .send({
        environment: 'prod',
        format: 'json',
        content: JSON.stringify({ LOG_LEVEL: 'debug', PORT: 3000, JWT_SECRET: canaryV2, EXTRA_FLAG: 'yes' })
      });

    // F4: Drift includes rotation metadata (JWT_SECRET rotated once, no fingerprints/raw secrets)
    const driftRes = await request(app).get(`/api/projects/${pid}/drift`);
    expect(driftRes.status).toBe(200);
    const jwtRot = driftRes.body.secretRotation.records.find(
      (r) => r.key === 'JWT_SECRET' && r.environment === 'prod'
    );
    expect(jwtRot.rotationCount).toBe(1);
    expect(JSON.stringify(driftRes.body)).not.toContain(canaryV1);
    expect(JSON.stringify(driftRes.body)).not.toContain(canaryV2);
    expect(JSON.stringify(driftRes.body)).not.toContain('"fingerprint"');

    // F3: Trends + backfill idempotency + limit validation + KPIs
    const trendsRes = await request(app).get(`/api/projects/${pid}/trends?pair=prod:staging&limit=30`);
    expect(trendsRes.status).toBe(200);
    expect(trendsRes.body.points.length).toBeGreaterThanOrEqual(2);
    expect((await request(app).get(`/api/projects/${pid}/trends?limit=999`)).status).toBe(400);

    const bf1 = await backfillAllScoreSamples();
    const bf2 = await backfillAllScoreSamples();
    expect(bf2.totalCount).toBe(bf1.totalCount);

    const kpiRes = await request(app).get(`/api/projects/${pid}/kpis`);
    expect(kpiRes.status).toBe(200);
    expect(kpiRes.body.projectName).toBe('time-machine-svc');
    expect(typeof kpiRes.body.delta7d).toBe('number');

    // F5: Key Time Machine history & rollback patch
    const logHist = await request(app).get(`/api/projects/${pid}/keys/LOG_LEVEL/history?environment=prod`);
    expect(logHist.status).toBe(200);
    expect(logHist.body.events.map((e) => `${e.version}:${e.eventType}:${e.value}`)).toEqual([
      '1:added:info',
      '2:changed:debug'
    ]);

    const secHist = await request(app).get(`/api/projects/${pid}/keys/JWT_SECRET/history?environment=prod`);
    expect(secHist.status).toBe(200);
    expect(secHist.body.events).toHaveLength(2);
    expect(secHist.body.events[1].secretRotated).toBe(true);
    expect(JSON.stringify(secHist.body)).not.toContain(canaryV1);
    expect(JSON.stringify(secHist.body)).not.toContain(canaryV2);

    const rollbackRes = await request(app).get(
      `/api/projects/${pid}/fix/rollback?environment=prod&toVersion=1&format=json`
    );
    expect(rollbackRes.status).toBe(200);
    expect(rollbackRes.body.restoredKeys).toEqual(['LOG_LEVEL']);
    expect(rollbackRes.body.placeholders).toEqual(['JWT_SECRET']);
    expect(rollbackRes.body.removedKeys).toEqual(['EXTRA_FLAG']);
    const patchObj = JSON.parse(rollbackRes.body.patch);
    expect(patchObj).toEqual({ LOG_LEVEL: 'info', JWT_SECRET: '<REPLACE_ME>' });
    expect(rollbackRes.body.patch).not.toContain(canaryV1);
    const rollbackYaml = await request(app).get(
      `/api/projects/${pid}/fix/rollback?environment=prod&toVersion=1&format=yaml`
    );
    expect(rollbackYaml.status).toBe(200);
    expect(rollbackYaml.body.patch).toContain('LOG_LEVEL: info');
    expect(rollbackYaml.body.patch).toContain('<REPLACE_ME>');
  });

  test('F9: Live Demo Replay script executes full scenario cleanly against live API', async () => {
    const server = await new Promise((resolve) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    });
    try {
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      const result = await runLiveDemoScenario({ baseUrl, delayMs: 0, log: () => {} });
      expect(result.blockedStatus).toBe('BLOCKED');
      expect(result.finalGateStatus).toBe('PASSED');
      expect(result.finalScore).toBeGreaterThanOrEqual(80);
      expect(result.monitorStatus).toBe('OK');
      expect(result.openBySeverity.HIGH).toBe(0);
      expect(result.openBySeverity.MEDIUM).toBe(0);
      expect(result.openBySeverity.LOW).toBe(0);

      const resetRes = await resetLiveDemoProjects({ baseUrl });
      expect(resetRes.deleted).toBe(true);
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('F-02, F-07 & F-10: non-enforced snapshot gate preview evaluates banned/contract rules, ScoreSample scopes per-pair policy findings, and listProjects batches latestSnapshots', async () => {
    const p1 = (
      await request(app).post('/api/projects').send({
        name: 'gate-preview-svc',
        environments: ['dev', 'staging', 'prod']
      })
    ).body.project;
    const p2 = (
      await request(app).post('/api/projects').send({
        name: 'second-batch-svc',
        environments: ['staging', 'prod']
      })
    ).body.project;

    await request(app)
      .put(`/api/projects/${p1.id}/policies`)
      .send({
        bannedRules: [{ key: 'DEBUG', bannedValue: true, environments: ['prod'], reason: 'Debug banned in prod' }],
        gatePolicy: { minSyncScore: 50, blockOnHigh: true }
      });

    await request(app).post(`/api/projects/${p1.id}/snapshots`).send({
      environment: 'dev',
      format: 'env',
      content: 'PORT=3000\nLOG_LEVEL=info\nDEBUG=true\n'
    });
    await request(app).post(`/api/projects/${p1.id}/snapshots`).send({
      environment: 'staging',
      format: 'env',
      content: 'PORT=3000\nLOG_LEVEL=info\nDEBUG=false\n'
    });

    // Normal push WITHOUT ?enforce=true still computes true BLOCKED gateVerdict via banned rules
    const prodPush = await request(app).post(`/api/projects/${p1.id}/snapshots?baseline=staging`).send({
      environment: 'prod',
      format: 'env',
      content: 'PORT=3000\nLOG_LEVEL=info\nDEBUG=true\n'
    });
    expect(prodPush.status).toBe(201);
    expect(prodPush.body.score.score).toBeGreaterThanOrEqual(50);
    expect(prodPush.body.gateVerdict.status).toBe('BLOCKED');
    expect(prodPush.body.gateVerdict.failedChecks).toBeGreaterThanOrEqual(1);

    // Pair-scoped ScoreSamples: dev vs staging has 0 HIGH, prod vs staging includes banned DEBUG HIGH
    const samples = await ScoreSample.find({ projectId: p1.id }).lean();
    const devStg = samples.find((s) => s.pair === 'dev vs staging');
    const prodStg = samples.find((s) => s.pair === 'prod vs staging');
    expect(devStg).toBeTruthy();
    expect(prodStg).toBeTruthy();
    expect(prodStg.counts.high).toBeGreaterThan(devStg.counts.high);

    await request(app).post(`/api/projects/${p2.id}/snapshots`).send({
      environment: 'staging',
      format: 'env',
      content: 'PORT=4000\n'
    });

    const listRes = await request(app).get('/api/projects');
    expect(listRes.status).toBe(200);
    const listedP1 = listRes.body.projects.find((p) => p.id === p1.id);
    const listedP2 = listRes.body.projects.find((p) => p.id === p2.id);
    expect(listedP1.latestSnapshots.prod.version).toBe(1);
    expect(listedP2.latestSnapshots.staging.version).toBe(1);
    expect(listedP2.latestSnapshots.prod).toBeNull();
  });
});

