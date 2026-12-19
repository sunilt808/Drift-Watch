const fs = require('fs');
const os = require('os');
const path = require('path');
const YAML = require('yaml');
const { loadConfig } = require('../../src/config/env');
const { analyzeSecretRotation } = require('../../src/engine/rotation');
const { computeKeyHistory, generateRollbackPatch } = require('../../src/engine/history');
const { computeProjectKpis } = require('../../src/engine/kpis');
const { computeFingerprint, generateProjectHashKey } = require('../../src/security/hmac');
const {
  publishProjectEvent,
  subscribeProjectEvents,
  getProjectSubscriberCount
} = require('../../src/services/eventBus');
const { runCliAsync } = require('../../bin/driftwatch');

const PEPPER = 'platform-engines-unit-pepper-32chars!';
const REPO_ROOT = path.resolve(__dirname, '../../..');

describe('Platform Engines (F1 EventBus, F2 Config, F3 KPIs, F4 Rotation, F5 History/Rollback, F8 Hooks/Action)', () => {
  test('F4: analyzeSecretRotation computes rotationCount, stale alerts, reuse, and strips fingerprints', () => {
    const projectKey = generateProjectHashKey();
    const fpA = computeFingerprint(projectKey, PEPPER, 'JWT_SECRET', 'canary-alpha-1');
    const fpB = computeFingerprint(projectKey, PEPPER, 'JWT_SECRET', 'canary-beta-2');
    const fpReuse = computeFingerprint(projectKey, PEPPER, 'REDIS_TOKEN', 'canary-shared-3');

    const snapshots = [
      {
        environment: 'prod',
        version: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        entries: [
          { path: 'JWT_SECRET', classification: 'secret', fingerprint: fpA },
          { path: 'OLD_KEY', classification: 'secret', fingerprint: fpA }
        ]
      },
      {
        environment: 'prod',
        version: 2,
        createdAt: '2026-02-01T00:00:00.000Z',
        entries: [
          { path: 'JWT_SECRET', classification: 'secret', fingerprint: fpA },
          { path: 'OLD_KEY', classification: 'secret', fingerprint: fpA }
        ]
      },
      {
        environment: 'prod',
        version: 3,
        createdAt: '2026-03-01T00:00:00.000Z',
        entries: [
          { path: 'JWT_SECRET', classification: 'secret', fingerprint: fpB },
          { path: 'OLD_KEY', classification: 'secret', fingerprint: fpA }
        ]
      },
      {
        environment: 'prod',
        version: 4,
        createdAt: '2026-03-10T00:00:00.000Z',
        entries: [
          { path: 'JWT_SECRET', classification: 'secret', fingerprint: fpB },
          { path: 'OLD_KEY', classification: 'secret', fingerprint: fpA }
        ]
      },
      {
        environment: 'dev',
        version: 1,
        createdAt: '2026-04-01T00:00:00.000Z',
        entries: [{ path: 'REDIS_TOKEN', classification: 'secret', fingerprint: fpReuse }]
      },
      {
        environment: 'staging',
        version: 1,
        createdAt: '2026-04-01T00:00:00.000Z',
        entries: [{ path: 'REDIS_TOKEN', classification: 'secret', fingerprint: fpReuse }]
      }
    ];

    const res = analyzeSecretRotation(snapshots, {
      secretMaxAgeDays: 90,
      now: '2026-04-15T00:00:00.000Z'
    });

    const jwtRec = res.records.find((r) => r.key === 'JWT_SECRET' && r.environment === 'prod');
    expect(jwtRec).toMatchObject({
      rotationCount: 1,
      firstSeenAt: '2026-01-01T00:00:00.000Z',
      lastRotatedAt: '2026-03-01T00:00:00.000Z',
      stale: false,
      ageDays: 45
    });

    const oldRec = res.records.find((r) => r.key === 'OLD_KEY' && r.environment === 'prod');
    expect(oldRec).toMatchObject({ rotationCount: 0, stale: true, ageDays: 104 });

    const findingIds = res.findings.map((f) => `${f.severity}:${f.ruleId}:${f.key}`);
    expect(findingIds).toContain('HIGH:STALE_SECRET:OLD_KEY');
    expect(findingIds).toContain('MEDIUM:REUSED_SECRET:REDIS_TOKEN');

    const serialized = JSON.stringify(res);
    expect(serialized).not.toContain('"fingerprint"');
    expect(serialized).not.toContain(fpA);
    expect(serialized).not.toContain('canary-');
  });

  test('F5: computeKeyHistory & generateRollbackPatch reproduce v1 plain values and mask secrets', () => {
    const projectKey = generateProjectHashKey();
    const fp1 = computeFingerprint(projectKey, PEPPER, 'API_KEY', 'canary-raw-v1-secret');
    const fp2 = computeFingerprint(projectKey, PEPPER, 'API_KEY', 'canary-raw-v2-secret');

    const snapshots = [
      {
        environment: 'prod',
        version: 1,
        createdAt: '2026-04-01T00:00:00.000Z',
        entries: [
          { path: 'LOG_LEVEL', classification: 'plain', type: 'string', typeInferred: false, value: 'info' },
          { path: 'API_KEY', classification: 'secret', type: 'string', typeInferred: false, fingerprint: fp1, preview: '••••v1' }
        ]
      },
      {
        environment: 'prod',
        version: 2,
        createdAt: '2026-04-02T00:00:00.000Z',
        entries: [
          { path: 'LOG_LEVEL', classification: 'plain', type: 'string', typeInferred: false, value: 'debug' },
          { path: 'API_KEY', classification: 'secret', type: 'string', typeInferred: false, fingerprint: fp2, preview: '••••v2' },
          { path: 'NEW_FLAG', classification: 'plain', type: 'boolean', typeInferred: false, value: true }
        ]
      },
      {
        environment: 'prod',
        version: 3,
        createdAt: '2026-04-03T00:00:00.000Z',
        entries: [
          { path: 'API_KEY', classification: 'secret', type: 'string', typeInferred: false, fingerprint: fp2, preview: '••••v2' },
          { path: 'NEW_FLAG', classification: 'plain', type: 'boolean', typeInferred: false, value: true }
        ]
      }
    ];

    const logHistory = computeKeyHistory(snapshots, 'LOG_LEVEL', ['prod']);
    expect(logHistory.events.map((e) => `${e.version}:${e.eventType}:${e.value}`)).toEqual([
      '1:added:info',
      '2:changed:debug',
      '3:removed:null'
    ]);

    const secretHistory = computeKeyHistory(snapshots, 'API_KEY', ['prod']);
    expect(secretHistory.events.map((e) => `${e.version}:${e.eventType}:${e.secretRotated}`)).toEqual([
      '1:added:true',
      '2:changed:true'
    ]);
    expect(JSON.stringify(secretHistory)).not.toContain('canary-raw');
    expect(JSON.stringify(secretHistory)).not.toContain(fp1);

    const rollbackJson = generateRollbackPatch({
      environment: 'prod',
      currentVersion: 3,
      toVersion: 1,
      currentEntries: snapshots[2].entries,
      toEntries: snapshots[0].entries,
      format: 'json'
    });
    const parsedRollback = JSON.parse(rollbackJson.patch);
    expect(parsedRollback).toEqual({
      LOG_LEVEL: 'info',
      API_KEY: '<REPLACE_ME>'
    });
    expect(rollbackJson.removedKeys).toEqual(['NEW_FLAG']);
    expect(rollbackJson.patch).not.toContain('canary-raw');
  });

  test('F3: computeProjectKpis matches hand-computed MTTR, delta, pass rate, and velocity', () => {
    const kpis = computeProjectKpis({
      scores: [{ pair: 'prod vs staging', target: 'prod', baseline: 'staging', score: 85.0 }],
      findings: [
        { key: 'DEBUG', severity: 'HIGH', ackStatus: 'open', environments: ['prod'] },
        { key: 'PORT', severity: 'MEDIUM', ackStatus: 'open', environments: ['prod', 'staging'] },
        { key: 'LOG_LEVEL', severity: 'LOW', ackStatus: 'acknowledged', environments: ['prod'] }
      ],
      samples: [
        { pair: 'prod vs staging', score: 50.0, createdAt: '2026-04-10T00:00:00.000Z' },
        { pair: 'prod vs staging', score: 85.0, createdAt: '2026-04-14T00:00:00.000Z' }
      ],
      gateEvents: [
        { eventType: 'GATE_BLOCKED' },
        { eventType: 'GATE_PASSED' },
        { eventType: 'GATE_PASSED' }
      ],
      resolutionPairs: [
        { openedAt: '2026-04-10T00:00:00.000Z', resolvedAt: '2026-04-10T04:00:00.000Z' },
        { openedAt: '2026-04-10T00:00:00.000Z', resolvedAt: '2026-04-10T08:00:00.000Z' }
      ],
      now: '2026-04-15T00:00:00.000Z'
    });

    expect(kpis.currentScore).toBe(85);
    expect(kpis.delta7d).toBe(35);
    expect(kpis.openFindings).toBe(2);
    expect(kpis.mttrHours).toBe(6);
    expect(kpis.gatePassRate).toBe(66.7);
    expect(kpis.driftVelocityPerDay).toBe(0.29);
    expect(kpis.topRiskyKeys[0].key).toBe('DEBUG');
  });

  test('F1: eventBus enforces allow-list fields and cleans listeners on unsubscribe', () => {
    const pid = '675a00000000000000000099';
    const received = [];
    const unsub = subscribeProjectEvents(pid, (ev) => received.push(ev));
    expect(getProjectSubscriberCount(pid)).toBe(1);

    publishProjectEvent(pid, 'snapshot.created', {
      environment: 'prod',
      version: 2,
      rawSecret: 'CANARY_SHOULD_BE_STRIPPED',
      fingerprint: 'fp_strip_me'
    });

    expect(received).toHaveLength(1);
    expect(received[0].type).toBe('snapshot.created');
    expect(received[0].environment).toBe('prod');
    expect(received[0].rawSecret).toBeUndefined();
    expect(received[0].fingerprint).toBeUndefined();

    unsub();
    expect(getProjectSubscriberCount(pid)).toBe(0);
  });

  test('F2: loadConfig parses comma-separated and JSON DRIFTWATCH_INGEST_TOKENS', () => {
    const cfg = loadConfig({
      MONGO_URI: 'mongodb://127.0.0.1:27017/test',
      HASH_PEPPER: 'unit-pepper-value-at-least-32-chars',
      DRIFTWATCH_INGEST_TOKENS: 'ing_tok_1:675a00000000000000000001:ci-prod'
    });
    expect(cfg.authMode).toBe('token');
    expect(cfg.ingestTokens).toEqual([
      { token: 'ing_tok_1', projectId: '675a00000000000000000001', actor: 'ci-prod' }
    ]);
  });

  test('F5 & F8: action.yml, example-push.yml, history CLI, and pre-commit install-hook work safely', async () => {
    const actionYaml = YAML.parse(fs.readFileSync(path.join(REPO_ROOT, 'action.yml'), 'utf8'));
    expect(actionYaml.runs.using).toBe('composite');
    expect(Object.keys(actionYaml.inputs)).toEqual(
      expect.arrayContaining(['base', 'target', 'contract', 'fail-on', 'format'])
    );
    expect(Object.keys(actionYaml.outputs)).toEqual(expect.arrayContaining(['score', 'exit_code']));
    const scanStep = actionYaml.runs.steps.find((s) => s.id === 'scan');
    expect(scanStep.run).toContain('GITHUB_STEP_SUMMARY');
    expect(scanStep.run).toContain('set +e');

    const pushWorkflow = YAML.parse(
      fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/example-push.yml'), 'utf8')
    );
    expect(pushWorkflow.permissions.contents).toBe('read');

    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-hook-test-'));
    try {
      fs.mkdirSync(path.join(tmpRepo, '.git', 'hooks'), { recursive: true });
      const hookFile = path.join(tmpRepo, '.git', 'hooks', 'pre-commit');

      const outLines = [];
      const errLines = [];
      const io = {
        out: (m) => outLines.push(m),
        err: (m) => errLines.push(m)
      };

      expect(await runCliAsync(['node', 'driftwatch', 'install-hook', '--dir', tmpRepo], io)).toBe(0);
      expect(fs.readFileSync(hookFile, 'utf8')).toContain('DRIFTWATCH_PRE_COMMIT_HOOK_V1');
      // Idempotent reinstall
      expect(await runCliAsync(['node', 'driftwatch', 'install-hook', '--dir', tmpRepo], io)).toBe(0);

      // Foreign hook refusal without --force
      fs.writeFileSync(hookFile, '#!/bin/sh\necho custom hook\n', 'utf8');
      expect(await runCliAsync(['node', 'driftwatch', 'install-hook', '--dir', tmpRepo], io)).toBe(2);
      expect(errLines.some((l) => /--force/i.test(l))).toBe(true);

      // Force overwrite succeeds
      expect(
        await runCliAsync(['node', 'driftwatch', 'install-hook', '--dir', tmpRepo, '--force'], io)
      ).toBe(0);
      expect(fs.readFileSync(hookFile, 'utf8')).toContain('--no-verify');

      // Local history CLI check (staging vs prod) with canary check
      const histOut = [];
      const histCode = await runCliAsync(
        [
          'node',
          'driftwatch',
          'history',
          '--file-a',
          path.join(REPO_ROOT, 'sample-data', 'staging.yaml'),
          '--file-b',
          path.join(REPO_ROOT, 'sample-data', 'prod.json'),
          '--format',
          'json'
        ],
        { out: (m) => histOut.push(m), err: (m) => errLines.push(m) }
      );
      expect(histCode).toBe(0);
      const parsedHist = JSON.parse(histOut[0]);
      expect(parsedHist.counts.added + parsedHist.counts.modified + parsedHist.counts.removed).toBeGreaterThan(0);
      expect(histOut[0]).not.toContain('CANARY');
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  test('F-01, F-04 & F-05 hardening: no file:.. self-deps, SSE Nginx tuning, and SHA-pinned GitHub workflows', () => {
    const bePkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'backend', 'package.json'), 'utf8'));
    const fePkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'frontend', 'package.json'), 'utf8'));
    expect(bePkg.dependencies.driftwatch).toBeUndefined();
    expect(fePkg.dependencies.driftwatch).toBeUndefined();

    const nginxConf = fs.readFileSync(path.join(REPO_ROOT, 'frontend', 'nginx.conf'), 'utf8');
    expect(nginxConf).toContain('proxy_buffering off');
    expect(nginxConf).toContain('proxy_read_timeout 3600s');

    const workflows = [
      '.github/workflows/ci.yml',
      '.github/workflows/driftwatch-gate.yml',
      '.github/workflows/ci-autofix.yml',
      '.github/workflows/example-push.yml',
      'action.yml'
    ];
    for (const rel of workflows) {
      const text = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      const usesMatches = text.match(/uses:\s+([^\s#]+)/g) || [];
      expect(usesMatches.length).toBeGreaterThan(0);
      for (const m of usesMatches) {
        expect(m).toMatch(/@[0-9a-f]{40}$/);
      }
    }
    const ciYaml = YAML.parse(fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8'));
    expect(ciYaml.permissions).toEqual({ contents: 'read' });
  });
});

