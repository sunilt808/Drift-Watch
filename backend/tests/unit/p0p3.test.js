const fs = require('fs');
const os = require('os');
const path = require('path');
const YAML = require('yaml');
const { runCli, runCliAsync } = require('../../bin/driftwatch');
const { parseK8sManifest } = require('../../src/parsers/parseK8s');
const { parseEnv } = require('../../src/parsers/parseEnv');
const { parseContractFile } = require('../../src/parsers/contractFile');
const { analyzeCodeCoverage } = require('../../src/engine/codeScan');
const { applyKeyAliases, evaluateBannedRules, evaluateContractRules } = require('../../src/engine/contracts');
const { buildDriftMatrix } = require('../../src/engine/diff');
const { computeAllPairScores } = require('../../src/engine/score');
const { evaluatePromotionGate } = require('../../src/engine/gate');
const { evaluateFindings } = require('../../src/engine/rules');
const {
  setNestedValue,
  patchEnvPreservingComments,
  patchYamlPreservingComments
} = require('../../src/engine/patchPreserve');
const { generateFixPatch } = require('../../src/engine/patch');
const { scrubLogText } = require('../../src/engine/heal');
const { scanCodeDirectory } = require('../../src/engine/codeScan');
const { runDueMonitorsOnce, startMonitorScheduler } = require('../../src/services/monitorScheduler');
const Project = require('../../src/models/Project');
const driftService = require('../../src/services/driftService');
const { parseJson } = require('../../src/parsers/parseJson');
const { connectDatabase, disconnectDatabase } = require('../../src/config/db');
const { errorHandler, notFoundHandler } = require('../../src/middleware/errorHandler');
const multer = require('multer');
const { spawnSync } = require('child_process');
const { loadConfig } = require('../../src/config/env');
const { createShutdownHandler } = require('../../src/server');

const sampleDir = path.join(__dirname, '../../../sample-data');

describe('P0 CLI, checked-in schema, K8s importer, and Code-to-Config scanner', () => {
  test('CLI exits 1 on high findings for sample staging vs prod and never leaks CANARY', () => {
    const out = [];
    const err = [];
    const code = runCli(
      [
        'node',
        'driftwatch',
        'scan',
        '--base',
        path.join(sampleDir, 'staging.yaml'),
        '--target',
        path.join(sampleDir, 'prod.json'),
        '--contract',
        path.join(sampleDir, 'driftwatch.schema.json'),
        '--fail-on',
        'high',
        '--format',
        'json'
      ],
      { out: (m) => out.push(m), err: (m) => err.push(m) }
    );

    expect(code).toBe(1);
    expect(err).toHaveLength(0);
    const parsed = JSON.parse(out.join('\n'));
    expect(parsed.gatePassed).toBe(false);
    expect(JSON.stringify(parsed)).not.toContain('CANARY');
  });

  test('CLI exits 0 when comparing identical configs and 2 on invalid args', () => {
    const out = [];
    const err = [];
    const okCode = runCli(
      [
        'node',
        'driftwatch',
        'scan',
        '--base',
        path.join(sampleDir, 'staging.yaml'),
        '--target',
        path.join(sampleDir, 'staging.yaml'),
        '--fail-on',
        'high'
      ],
      { out: (m) => out.push(m), err: (m) => err.push(m) }
    );
    expect(okCode).toBe(0);

    const badCode = runCli(['node', 'driftwatch', 'scan'], {
      out: (m) => out.push(m),
      err: (m) => err.push(m)
    });
    expect(badCode).toBe(2);
  });

  test('parseK8sManifest parses multi-doc ConfigMap + Secret and forces secret classification', () => {
    const secretB64 = Buffer.from('k8s-CANARY-db-pass').toString('base64');
    const manifest = `
apiVersion: v1
kind: ConfigMap
metadata:
  name: app-cfg
data:
  NODE_ENV: production
  PORT: "8080"
---
apiVersion: v1
kind: Secret
metadata:
  name: app-secrets
type: Opaque
data:
  CUSTOM_CERT_DATA: ${secretB64}
`;
    const parsed = parseK8sManifest(manifest);
    expect(parsed.format).toBe('k8s');
    expect(parsed.data.NODE_ENV).toBe('production');
    expect(parsed.data.CUSTOM_CERT_DATA).toBe('k8s-CANARY-db-pass');
    expect(parsed.forcedSecretKeys).toContain('CUSTOM_CERT_DATA');
  });

  test('parseContractFile supports both driftwatch.schema.json and .env.example', () => {
    const envExample = 'PORT=3000\nJWT_SECRET=\n';
    const fromEnv = parseContractFile(envExample, 'env-example');
    expect(fromEnv.contractRules.map((r) => r.key)).toEqual(['PORT', 'JWT_SECRET']);
    expect(fromEnv.contractRules.every((r) => r.required)).toBe(true);

    const bannedFindings = evaluateBannedRules(
      {
        prod: [{ path: 'DEBUG', classification: 'plain', value: 'true' }]
      },
      ['prod'],
      [{ key: 'DEBUG', valuePattern: '^true$', environments: ['prod'], reason: 'No debug' }]
    );
    expect(bannedFindings).toHaveLength(1);
    expect(bannedFindings[0].ruleId).toBe('BANNED_CONFIG_VALUE');
  });

  test('analyzeCodeCoverage detects process.env keys missing in prod', () => {
    const snippets = [
      {
        filename: 'server.js',
        content: 'const port = process.env.PORT;\nconst flag = process.env.MISSING_FEATURE_FLAG;\n'
      }
    ];
    const entriesByEnv = {
      staging: [
        { path: 'PORT' },
        { path: 'MISSING_FEATURE_FLAG' }
      ],
      prod: [{ path: 'PORT' }]
    };

    const res = analyzeCodeCoverage(snippets, entriesByEnv, ['staging', 'prod']);
    expect(res.referencedKeysCount).toBe(2);
    expect(res.coveredCount).toBe(1);
    expect(res.findings.map((f) => `${f.ruleId}:${f.key}`)).toContain(
      'CODE_KEY_MISSING_IN_PROD:MISSING_FEATURE_FLAG'
    );
  });

  test('CLI heal --apply writes safe non-secret patches to temp target file without touching secrets', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'driftwatch-heal-'));
    const tempProd = path.join(tmpDir, 'prod.json');
    fs.copyFileSync(path.join(sampleDir, 'prod.json'), tempProd);

    try {
      const out = [];
      const err = [];
      const code = await runCliAsync(
        [
          'node',
          'driftwatch',
          'heal',
          '--base',
          path.join(sampleDir, 'staging.yaml'),
          '--target',
          tempProd,
          '--contract',
          path.join(sampleDir, 'driftwatch.schema.json'),
          '--phase',
          'pr_only',
          '--apply',
          '--format',
          'json'
        ],
        { out: (m) => out.push(m), err: (m) => err.push(m) }
      );
      expect(code).toBe(0);
      const patched = JSON.parse(fs.readFileSync(tempProd, 'utf8'));
      expect(patched.DEBUG).toBe(false);
      expect(patched.PORT).toBe(3000);
      expect(patched.REDIS_TIMEOUT_MS).toBe(500);
      expect(patched.STRIPE_WEBHOOK_SECRET).toBeUndefined();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('CLI heal in shadow phase skips writing patches even with --apply', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'driftwatch-shadow-'));
    const tempProd = path.join(tmpDir, 'prod.json');
    fs.copyFileSync(path.join(sampleDir, 'prod.json'), tempProd);
    const beforeRaw = fs.readFileSync(tempProd, 'utf8');

    try {
      const out = [];
      const err = [];
      const code = await runCliAsync(
        [
          'node',
          'driftwatch',
          'heal',
          '--base',
          path.join(sampleDir, 'staging.yaml'),
          '--target',
          tempProd,
          '--contract',
          path.join(sampleDir, 'driftwatch.schema.json'),
          '--phase',
          'shadow',
          '--apply',
          '--format',
          'json'
        ],
        { out: (m) => out.push(m), err: (m) => err.push(m) }
      );
      expect(code).toBe(0);
      const res = JSON.parse(out.join('\n'));
      expect(res.appliedSummary.applied).toBe(0);
      expect(res.appliedSummary.skippedReason).toMatch(/shadow/);
      expect(fs.readFileSync(tempProd, 'utf8')).toBe(beforeRaw);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('parseEnv duplicate warning includes exact winning line and overridden line', () => {
    const parsed = parseEnv('PORT=3000\nDEBUG=false\nPORT=8080\n');
    expect(parsed.data.PORT).toBe('8080');
    expect(parsed.warnings[0]).toContain('line 3 overrode line(s) 1');
  });

  test('codeScan ignores commented-out env references to prevent false positives', () => {
    const snippets = [
      {
        filename: 'app.js',
        content: '// const ignored = process.env.COMMENTED_OUT_VAR;\n# const pyIgnored = os.getenv("PY_COMMENTED");\nconst real = process.env.REAL_VAR;\n'
      }
    ];
    const res = analyzeCodeCoverage(snippets, { prod: [{ path: 'REAL_VAR' }] }, ['prod']);
    expect(res.referencedKeysCount).toBe(1);
    expect(res.findings).toHaveLength(0);
  });

  test('parseK8sManifest rejects unsupported kind and invalid Secret base64', () => {
    expect(() => parseK8sManifest('kind: Deployment\napiVersion: apps/v1\n')).toThrow(/must be ConfigMap or Secret/);
    expect(() =>
      parseK8sManifest('kind: Secret\napiVersion: v1\ndata:\n  BAD: "%%%not-base64%%%"\n')
    ).toThrow(/Invalid base64/);
  });

  test('alias canonicalization improves Sync Score and contract/banned rules block promotion gate', () => {
    const stagingRaw = [{ path: 'db.host', type: 'string', classification: 'plain', value: 'rds.internal', flags: {} }];
    const prodRaw = [{ path: 'DB_HOST', type: 'string', classification: 'plain', value: 'rds.internal', flags: {} }];
    const aliases = [{ alias: 'db.host', canonical: 'DB_HOST' }];
    const stagingNorm = applyKeyAliases(stagingRaw, aliases).entries;
    const prodNorm = applyKeyAliases(prodRaw, aliases).entries;

    const scores = computeAllPairScores({ staging: stagingNorm, prod: prodNorm }, ['staging', 'prod']);
    expect(scores[0].score).toBe(100);

    const contractFindings = evaluateContractRules(
      { staging: stagingNorm, prod: prodNorm },
      ['staging', 'prod'],
      [{ key: 'MUST_HAVE_KEY', required: true }]
    );
    const gate = evaluatePromotionGate({
      targetEnv: 'prod',
      baselineEnv: 'staging',
      targetEntries: prodNorm,
      baselineEntries: stagingNorm,
      findings: contractFindings,
      policy: { minSyncScore: 80, blockOnHigh: true }
    });
    expect(gate.status).toBe('BLOCKED');
  });

  test('large 1,500-key matrix diff and Sync Score evaluation stays under 1000ms', () => {
    const base = [];
    const prod = [];
    for (let i = 0; i < 1500; i += 1) {
      base.push({ path: `KEY_${i}`, type: 'string', typeInferred: false, classification: 'plain', value: `val_${i}`, flags: {} });
      prod.push({
        path: `KEY_${i}`,
        type: 'string',
        typeInferred: false,
        classification: 'plain',
        value: i % 10 === 0 ? `drift_${i}` : `val_${i}`,
        flags: {}
      });
    }
    const start = Date.now();
    const matrix = buildDriftMatrix({ staging: base, prod }, ['staging', 'prod']);
    const scores = computeAllPairScores({ staging: base, prod }, ['staging', 'prod']);
    const elapsedMs = Date.now() - start;
    expect(matrix.rows).toHaveLength(1500);
    expect(scores[0].score).toBe(95);
    expect(elapsedMs).toBeLessThan(1000);
  });

  test('CLI help documents all heal flags and default heal --apply stays read-only (shadow)', async () => {
    const outHelp = [];
    const errHelp = [];
    const helpCode = runCli(['node', 'driftwatch', '--help'], {
      out: (m) => outHelp.push(m),
      err: (m) => errHelp.push(m)
    });
    expect(helpCode).toBe(0);
    const usage = outHelp.join('\n');
    for (const flag of ['--log', '--phase', '--from-plan', '--allow-keys', '--apply', '--out']) {
      expect(usage).toContain(flag);
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'driftwatch-default-shadow-'));
    const tempProd = path.join(tmpDir, 'prod.json');
    fs.copyFileSync(path.join(sampleDir, 'prod.json'), tempProd);
    const beforeRaw = fs.readFileSync(tempProd, 'utf8');
    try {
      const out = [];
      const code = await runCliAsync(
        [
          'node',
          'driftwatch',
          'heal',
          '--base',
          path.join(sampleDir, 'staging.yaml'),
          '--target',
          tempProd,
          '--apply',
          '--format',
          'json'
        ],
        { out: (m) => out.push(m), err: () => {} }
      );
      expect(code).toBe(0);
      const parsed = JSON.parse(out.join('\n'));
      expect(parsed.appliedSummary.applied).toBe(0);
      expect(parsed.appliedSummary.skippedReason).toMatch(/shadow/);
      expect(fs.readFileSync(tempProd, 'utf8')).toBe(beforeRaw);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('CLI supports nested paths, --from-plan reuse, --allow-keys allowlist, and multi-target heal', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'driftwatch-nested-multi-'));
    const baseFile = path.join(tmpDir, 'dev.json');
    const midYaml = path.join(tmpDir, 'staging.yaml');
    const prodJson = path.join(tmpDir, 'prod.json');
    const planFile = path.join(tmpDir, 'plan.json');
    const envTarget = path.join(tmpDir, 'target.env');

    fs.writeFileSync(
      baseFile,
      JSON.stringify({ db: { host: 'rds.internal' }, servers: [{ url: 'https://a.internal' }], DEBUG: false }),
      'utf8'
    );
    fs.writeFileSync(midYaml, 'db:\n  host: old.internal\nDEBUG: false\n', 'utf8');
    fs.writeFileSync(
      prodJson,
      JSON.stringify({ db: { host: 'old.internal' }, servers: [{ url: 'https://old.internal' }], DEBUG: false }),
      'utf8'
    );
    fs.writeFileSync(envTarget, 'FLAT_KEY=ok\n', 'utf8');

    try {
      // Multi-target heal evaluates BOTH staging AND prod without dropping middle target
      const outMulti = [];
      const multiCode = await runCliAsync(
        ['node', 'driftwatch', 'heal', '--base', baseFile, '--target', midYaml, prodJson, '--format', 'json'],
        { out: (m) => outMulti.push(m), err: () => {} }
      );
      expect(multiCode).toBe(0);
      const multiPlan = JSON.parse(outMulti.join('\n'));
      expect(multiPlan.targetPlans.map((t) => t.targetEnv)).toEqual(['staging', 'prod']);

      // --from-plan applies nested JSON keys (db.host) while blocking __proto__ & respecting allowlist
      const craftedPlan = {
        mode: 'gemini-api',
        decision: 'SAFE_AUTOFIX_PR',
        canAutoFix: true,
        rootCause: 'Nested drift & proto test',
        confidence: 'high',
        confidenceScore: 0.95,
        proposedActions: [
          { key: 'db.host', action: 'ADOPT', after: 'rds.internal', safeToAutoApply: true, reason: 'nested fix' },
          { key: 'servers[0].url', action: 'ADOPT', after: 'https://a.internal', safeToAutoApply: true, reason: 'arr fix' },
          { key: 'UNLISTED_KEY', action: 'ADOPT', after: 'x', safeToAutoApply: true, reason: 'not allowlisted' },
          { key: '__proto__.polluted', action: 'ADOPT', after: 'bad', safeToAutoApply: true, reason: 'proto pollution' }
        ],
        verification: { beforeScore: 50, afterScore: 100, delta: 50 },
        auditHashes: { promptHash: 'a'.repeat(64), responseHash: 'b'.repeat(64) }
      };
      fs.writeFileSync(planFile, JSON.stringify(craftedPlan), 'utf8');

      // Render markdown purely from saved plan (--from-plan) without touching target or calling Gemini
      const outMd = [];
      const mdCode = await runCliAsync(
        ['node', 'driftwatch', 'heal', '--from-plan', planFile, '--format', 'markdown'],
        { out: (m) => outMd.push(m), err: () => {} }
      );
      expect(mdCode).toBe(0);
      expect(outMd.join('\n')).toContain('SAFE_AUTOFIX_PR');

      // Apply structured nested path with --allow-keys
      const outApply = [];
      const applyCode = await runCliAsync(
        [
          'node',
          'driftwatch',
          'heal',
          '--base',
          baseFile,
          '--target',
          prodJson,
          '--from-plan',
          planFile,
          '--allow-keys',
          'db.host,servers[0].url,__proto__.polluted',
          '--phase',
          'pr_only',
          '--apply',
          '--format',
          'json'
        ],
        { out: (m) => outApply.push(m), err: () => {} }
      );
      expect(applyCode).toBe(0);
      const applyRes = JSON.parse(outApply.join('\n'));
      expect(applyRes.appliedSummary.applied).toBe(2);
      expect(applyRes.appliedSummary.skippedKeys.some((s) => s.key === 'UNLISTED_KEY')).toBe(true);
      expect(applyRes.appliedSummary.skippedKeys.some((s) => s.key === '__proto__.polluted')).toBe(true);
      const updatedProd = JSON.parse(fs.readFileSync(prodJson, 'utf8'));
      expect(updatedProd.db.host).toBe('rds.internal');
      expect(updatedProd.servers[0].url).toBe('https://a.internal');
      expect({}.polluted).toBeUndefined();

      // Flat .env skips nested path explicitly
      const outEnv = [];
      await runCliAsync(
        [
          'node',
          'driftwatch',
          'heal',
          '--base',
          baseFile,
          '--target',
          envTarget,
          '--from-plan',
          planFile,
          '--phase',
          'pr_only',
          '--apply',
          '--format',
          'json'
        ],
        { out: (m) => outEnv.push(m), err: () => {} }
      );
      const envRes = JSON.parse(outEnv.join('\n'));
      expect(envRes.appliedSummary.skippedKeys.some((s) => s.key === 'db.host')).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('parseK8sManifest & parseContractFile edge cases boost coverage cleanly', () => {
    expect(() => parseK8sManifest('')).toThrow(/cannot be empty/);
    expect(() => parseK8sManifest(':\n  [bad')).toThrow(/Invalid YAML/);
    const k8sMulti = parseK8sManifest(
      `kind: ConfigMap\napiVersion: v1\ndata:\n  APP_MODE: prod\n---\nkind: Secret\napiVersion: v1\nstringData:\n  APP_MODE: override\n  RAW_TOKEN: abc123456\n`
    );
    expect(k8sMulti.warnings[0]).toContain('Duplicate key "APP_MODE"');
    expect(k8sMulti.forcedSecretKeys).toContain('RAW_TOKEN');
    const schemaWithAllowlist = parseContractFile(
      JSON.stringify({ patchableKeys: ['PORT'], keys: { PORT: { type: 'number', required: true } } }),
      'schema'
    );
    expect(schemaWithAllowlist.patchableKeys).toEqual(['PORT']);
  });

  test('Workflow security QA: ci-autofix.yml enforces shadow default, same-repo gate, job separation, and single Gemini call', () => {
    const wfPath = path.join(__dirname, '../../../.github/workflows/ci-autofix.yml');
    const wfText = fs.readFileSync(wfPath, 'utf8');
    const parsed = YAML.parse(wfText, { strict: true });

    expect(parsed.permissions).toEqual({ actions: 'read', contents: 'read' });
    expect(parsed.env.HEAL_PHASE).toContain("'shadow'");
    expect(parsed.env.HEAL_ALLOW_SAME_REPO_ONLY).toBe('true');
    expect(parsed.jobs.diagnose.if).toContain('head_repository.full_name == github.repository');
    expect(parsed.jobs.diagnose.permissions).toEqual({ actions: 'read', contents: 'read' });
    expect(parsed.jobs.execute_decision.needs).toBe('diagnose');
    expect(parsed.jobs.execute_decision.if).toContain('head_repository.full_name == github.repository');
    expect(wfText.match(/bin\/driftwatch\.js heal\b/g).length).toBeGreaterThanOrEqual(2);
    expect(wfText).toContain('--from-plan');
    expect(JSON.stringify(parsed.jobs.execute_decision)).not.toContain('GEMINI_API_KEY');
  });

  test('codeScan strips /* */ block comments and extracts ES destructured env reads', () => {
    const coverage = analyzeCodeCoverage(
      [
        {
          filename: 'worker.js',
          content: [
            '/*',
            ' * Example usage inside block comment: process.env.BLOCK_COMMENT_ONLY',
            ' */',
            'const { PORT, DB_HOST: host = "localhost", MISSING_QUEUE_URL } = process.env;',
            'const mode = process.env.APP_MODE;'
          ].join('\n')
        }
      ],
      { prod: [{ path: 'PORT', value: '3000' }, { path: 'DB_HOST', value: 'pg.prod' }] },
      ['prod']
    );

    expect(coverage.referencedKeysCount).toBe(4);
    expect(coverage.coverage.some((r) => r.key === 'BLOCK_COMMENT_ONLY')).toBe(false);
    expect(coverage.findings.some((f) => f.key === 'MISSING_QUEUE_URL')).toBe(true);
    expect(coverage.findings.some((f) => f.key === 'APP_MODE')).toBe(true);
    expect(coverage.findings.some((f) => f.key === 'PORT')).toBe(false);
  });

  test('UNRESOLVED_VAR_REF flags undefined ${VAR} references inside values', () => {
    const entriesByEnv = {
      dev: [
        { path: 'PORT', value: '3000', type: 'number', classification: 'plain' },
        { path: 'LOCAL_OK', value: 'http://localhost:${PORT}', type: 'string', classification: 'plain' }
      ],
      prod: [
        { path: 'PORT', value: '3000', type: 'number', classification: 'plain' },
        { path: 'GATEWAY_URL', value: 'https://${MISSING_HOST}:${PORT}/api', type: 'string', classification: 'plain' }
      ]
    };
    const res = evaluateFindings({ rows: [], entriesByEnv, environments: ['dev', 'prod'] });
    const unresolved = res.findings.filter((f) => f.ruleId === 'UNRESOLVED_VAR_REF');
    expect(unresolved).toHaveLength(1);
    expect(unresolved[0].key).toBe('GATEWAY_URL');
    expect(unresolved[0].severity).toBe('MEDIUM');
  });

  test('patchEnvPreservingComments and patchYamlPreservingComments preserve comments and quotes', async () => {
    const rawEnv = [
      '# Database configuration',
      'export PORT=3000',
      'APP_NAME="Drift Watch"',
      '',
      '# Keep trailing comment'
    ].join('\n');
    const patchedEnv = patchEnvPreservingComments(rawEnv, {
      PORT: 8080,
      NEW_FLAG: 'enabled'
    });
    expect(patchedEnv).toContain('# Database configuration');
    expect(patchedEnv).toContain('export PORT=8080');
    expect(patchedEnv).toContain('APP_NAME="Drift Watch"');
    expect(patchedEnv).toContain('NEW_FLAG=enabled');
    expect(patchedEnv).toContain('# Keep trailing comment');

    const rawYaml = '# Service YAML\nserver:\n  port: 3000 # keep comment\n  workers: 1\n';
    const patchedYaml = patchYamlPreservingComments(rawYaml, [{ key: 'server.workers', value: 4 }]);
    expect(patchedYaml).toContain('# Service YAML');
    expect(patchedYaml).toContain('port: 3000 # keep comment');
    expect(patchedYaml).toContain('workers: 4');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-preserve-cli-'));
    try {
      const basePath = path.join(tmpDir, 'staging.env');
      const prodPath = path.join(tmpDir, 'prod.env');
      fs.writeFileSync(basePath, 'PORT=3000\nNEW_CONFIG=safe_val\n', 'utf8');
      fs.writeFileSync(prodPath, '# Header stays\nPORT=3000\n', 'utf8');
      const out = [];
      const code = await runCliAsync(
        [
          'node',
          'driftwatch',
          'heal',
          '--base',
          basePath,
          '--target',
          prodPath,
          '--phase',
          'pr_only',
          '--apply',
          '--format',
          'json'
        ],
        { out: (m) => out.push(m), err: () => {} }
      );
      expect(code).toBe(0);
      const afterText = fs.readFileSync(prodPath, 'utf8');
      expect(afterText).toContain('# Header stays');
      expect(afterText).toContain('NEW_CONFIG=safe_val');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('loadConfig parses optional DRIFTWATCH_API_TOKENS tuple and JSON formats', () => {
    const base = {
      MONGO_URI: 'mongodb://127.0.0.1:27017/dw',
      HASH_PEPPER: 'abcdefghijklmnopqrstuvwxyz123456'
    };
    const localCfg = loadConfig(base);
    expect(localCfg.authMode).toBe('local-demo');
    expect(localCfg.apiTokens).toEqual([]);

    const tupleCfg = loadConfig({
      ...base,
      DRIFTWATCH_API_TOKENS: 'tokA:devops:alice,tokB:viewer:bob'
    });
    expect(tupleCfg.authMode).toBe('token');
    expect(tupleCfg.apiTokens).toEqual([
      { token: 'tokA', role: 'devops', actor: 'alice' },
      { token: 'tokB', role: 'viewer', actor: 'bob' }
    ]);

    const jsonCfg = loadConfig({
      ...base,
      DRIFTWATCH_API_TOKENS: JSON.stringify([{ token: 'tokJ', role: 'developer', actor: 'ci' }])
    });
    expect(jsonCfg.apiTokens).toEqual([{ token: 'tokJ', role: 'developer', actor: 'ci' }]);
  });

  test('T2: driftwatch-gate.yml captures CLI exit code reliably without set -e abort and writes summary', () => {
    const wfPath = path.join(__dirname, '../../../.github/workflows/driftwatch-gate.yml');
    const wfText = fs.readFileSync(wfPath, 'utf8');
    const parsed = YAML.parse(wfText, { strict: true });

    expect(parsed.permissions).toEqual({ contents: 'read', 'pull-requests': 'write' });
    const scanStep = parsed.jobs['drift-gate'].steps.find((s) => s.id === 'driftwatch');
    expect(scanStep).toBeTruthy();
    expect(scanStep['continue-on-error']).toBeFalsy();
    expect(scanStep.run).toContain('set +e');
    expect(scanStep.run).toContain('code=$?');
    expect(scanStep.run).toContain('set -e');
    expect(scanStep.run).toContain('GITHUB_OUTPUT');
    expect(scanStep.run).toContain('GITHUB_STEP_SUMMARY');
  });

  test('T5: heal --plan-out writes UTF-8 and --from-plan decodes UTF-8, BOM, UTF-16LE, UTF-16BE cleanly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-t5-enc-'));
    try {
      const planPath = path.join(tmpDir, 'plan.json');
      const codeGen = await runCliAsync(
        [
          'node',
          'driftwatch',
          'heal',
          '--base',
          path.join(sampleDir, 'staging.yaml'),
          '--target',
          path.join(sampleDir, 'prod.json'),
          '--contract',
          path.join(sampleDir, 'driftwatch.schema.json'),
          '--phase',
          'shadow',
          '--plan-out',
          planPath
        ],
        { out: () => {}, err: () => {} }
      );
      expect(codeGen).toBe(0);
      const utf8Buf = fs.readFileSync(planPath);
      expect(utf8Buf[0]).not.toBe(0xff);
      expect(utf8Buf[0]).not.toBe(0xfe);
      const utf8Text = utf8Buf.toString('utf8');
      JSON.parse(utf8Text);

      // Convert to UTF-8 BOM, UTF-16LE BOM, UTF-16BE BOM
      const variants = [
        { name: 'utf8.json', buf: Buffer.from(utf8Text, 'utf8') },
        {
          name: 'utf8bom.json',
          buf: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(utf8Text, 'utf8')])
        },
        {
          name: 'utf16le.json',
          buf: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(utf8Text, 'utf16le')])
        }
      ];
      // Construct UTF-16BE BOM buffer
      const leBody = Buffer.from(utf8Text, 'utf16le');
      const beBody = Buffer.alloc(leBody.length);
      for (let i = 0; i < leBody.length; i += 2) {
        beBody[i] = leBody[i + 1];
        beBody[i + 1] = leBody[i];
      }
      variants.push({
        name: 'utf16be.json',
        buf: Buffer.concat([Buffer.from([0xfe, 0xff]), beBody])
      });

      const outputs = [];
      for (const v of variants) {
        const p = path.join(tmpDir, v.name);
        fs.writeFileSync(p, v.buf);
        const out = [];
        const code = await runCliAsync(
          [
            'node',
            'driftwatch',
            'heal',
            '--base',
            path.join(sampleDir, 'staging.yaml'),
            '--target',
            path.join(sampleDir, 'prod.json'),
            '--from-plan',
            p,
            '--format',
            'markdown'
          ],
          { out: (m) => out.push(m), err: () => {} }
        );
        expect(code).toBe(0);
        outputs.push(out.join('\n'));
      }
      expect(new Set(outputs).size).toBe(1);

      // Corrupt plan fails exit 2 without echoing content
      const badPlanPath = path.join(tmpDir, 'corrupt.json');
      fs.writeFileSync(badPlanPath, '{ BROKEN_SECRET_VALUE_LEAK_CANARY ', 'utf8');
      const errOut = [];
      const badCode = await runCliAsync(
        [
          'node',
          'driftwatch',
          'heal',
          '--base',
          path.join(sampleDir, 'staging.yaml'),
          '--target',
          path.join(sampleDir, 'prod.json'),
          '--from-plan',
          badPlanPath
        ],
        { out: () => {}, err: (m) => errOut.push(m) }
      );
      expect(badCode).toBe(2);
      expect(errOut.join('\n')).not.toContain('BROKEN_SECRET_VALUE_LEAK_CANARY');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('T6: server graceful shutdown handler and child startup config failure handling', async () => {
    let schedulerStopped = false;
    let dbDisconnected = false;
    let exitCode = null;
    const fakeServer = {
      closeIdleConnections: () => {},
      close: (cb) => cb(null)
    };
    const handler = createShutdownHandler({
      server: fakeServer,
      stopScheduler: () => {
        schedulerStopped = true;
      },
      disconnectDb: async () => {
        dbDisconnected = true;
      },
      exitFn: (code) => {
        exitCode = code;
      },
      timeoutMs: 200
    });

    handler('SIGTERM');
    handler('SIGINT'); // Idempotent duplicate signal ignored
    await new Promise((r) => setTimeout(r, 20));
    expect(schedulerStopped).toBe(true);
    expect(dbDisconnected).toBe(true);
    expect(exitCode).toBe(0);

    // Timeout force exit 1 check when server hangs
    let forcedExitCode = null;
    const hangHandler = createShutdownHandler({
      server: { close: () => {} },
      stopScheduler: () => {},
      disconnectDb: async () => {},
      exitFn: (c) => {
        forcedExitCode = c;
      },
      timeoutMs: 30
    });
    hangHandler('SIGTERM');
    await new Promise((r) => setTimeout(r, 60));
    expect(forcedExitCode).toBe(1);

    // Real child process startup validation check (NODE_ENV=production without tokens fails with exit 1)
    const serverPath = path.join(__dirname, '../../src/server.js');
    const child = spawnSync(process.execPath, [serverPath], {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MONGO_URI: 'mongodb://127.0.0.1:27017/driftwatch',
        HASH_PEPPER: 'test-pepper-at-least-32-chars-long',
        DRIFTWATCH_API_TOKENS: ''
      },
      encoding: 'utf8',
      timeout: 15000
    });
    expect(child.status).toBe(1);
    expect(child.stderr).toContain('DRIFTWATCH_API_TOKENS');
  });

  test('T8 & T9: Dockerfiles/compose hardened and ci-autofix.yml pins full SHAs, label gate, & narrow perms', () => {
    const composePath = path.join(__dirname, '../../../docker-compose.yml');
    const compose = YAML.parse(fs.readFileSync(composePath, 'utf8'));
    expect(compose.services.mongo.image).not.toBe('mongo:7');
    expect(compose.services.mongo.healthcheck).toBeTruthy();
    expect(compose.services.api.healthcheck).toBeTruthy();
    expect(compose.services.ui.healthcheck).toBeTruthy();
    expect(compose.services.api.depends_on.mongo.condition).toBe('service_healthy');
    expect(compose.services.ui.depends_on.api.condition).toBe('service_healthy');
    expect(compose.services.api.environment.HASH_PEPPER).not.toContain('replace-this');

    const beDocker = fs.readFileSync(path.join(__dirname, '../../Dockerfile'), 'utf8');
    const feDocker = fs.readFileSync(path.join(__dirname, '../../../frontend/Dockerfile'), 'utf8');
    expect(beDocker).toContain('USER node');
    expect(beDocker).toContain('HEALTHCHECK');
    expect(feDocker).toContain('USER nginx');
    expect(feDocker).toContain('HEALTHCHECK');

    const wfPath = path.join(__dirname, '../../../.github/workflows/ci-autofix.yml');
    const wfText = fs.readFileSync(wfPath, 'utf8');
    const wf = YAML.parse(wfText, { strict: true });

    // Every uses: step must pin a 40-char commit SHA
    const usesLines = wfText.match(/uses:\s+([^\s#]+)/g) || [];
    expect(usesLines.length).toBeGreaterThanOrEqual(4);
    for (const line of usesLines) {
      expect(line).toMatch(/@[0-9a-f]{40}$/);
    }
    expect(wf.jobs.execute_decision.permissions).toEqual({
      contents: 'write',
      'pull-requests': 'write'
    });
    expect(wfText).toContain('allow-autofix');
    expect(wfText).toContain('heal-summary-safe.md');
    expect(wfText).toContain('--repo "${{ github.repository }}"');
  });

  test('T10, T11, T16 & QA hotspots: shared path guard, dot/dash env keys, multiline rejection, entropy scrub, codeScan dir, db, scheduler, errorHandler', async () => {
    // T10: patch.js & patchPreserve.js block prototype pollution segments consistently
    const obj = {};
    expect(() => setNestedValue(obj, '__proto__.polluted', true)).toThrow(/Unsafe path segment/);
    expect(() => setNestedValue(obj, 'nested.constructor.evil', 'x')).toThrow(/Unsafe path segment/);
    expect(() =>
      generateFixPatch({
        targetEnv: 'prod',
        baselineEnv: 'staging',
        targetEntries: [],
        baselineEntries: [
          { path: '__proto__.polluted', type: 'string', classification: 'plain', value: 'x', flags: {} }
        ],
        format: 'json'
      })
    ).toThrow(/Unsafe path segment/);

    // T11: patchEnvPreservingComments handles dot/dash keys and rejects multiline injection
    const envBefore = 'service.port=3000\nmy-feature=off\n';
    const envAfter = patchEnvPreservingComments(envBefore, {
      'service.port': 8080,
      'my-feature': 'on'
    });
    expect(envAfter).toBe('service.port=8080\nmy-feature=on\n');
    expect(() => patchEnvPreservingComments('PORT=3000\n', { PORT: '3000\nHACKED=true' })).toThrow(
      /Multiline values are rejected/
    );
    expect(() => patchEnvPreservingComments('PORT=3000\n', { 'BAD KEY': '1' })).toThrow(
      /Unsafe or invalid .env key/
    );

    // T16: high-entropy unknown 32+ char token is scrubbed cleanly while keeping identifiers/hashes intact
    const unknownSecret = 'Qz8mK2pW9xR4tL7vN1bF6yH3jD5sA0cE9';
    const hexHash = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const scrubbed = scrubLogText(
      `Failed login with token ${unknownSecret} ref=${hexHash} label=UNTRUSTED_CI_LOG_DATA_KEY`
    );
    expect(scrubbed).not.toContain(unknownSecret);
    expect(scrubbed).toContain('<REDACTED_HIGH_ENTROPY>');
    expect(scrubbed).toContain(hexHash);
    expect(scrubbed).toContain('UNTRUSTED_CI_LOG_DATA_KEY');

    // scanCodeDirectory temp workspace scan (ignores node_modules)
    const tmpCode = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-codescan-'));
    try {
      fs.mkdirSync(path.join(tmpCode, 'node_modules'));
      fs.writeFileSync(path.join(tmpCode, 'node_modules', 'dep.js'), 'process.env.IGNORED_DEP_KEY', 'utf8');
      fs.writeFileSync(
        path.join(tmpCode, 'app.js'),
        'const { PORT, MISSING_WORKSPACE_VAR } = process.env;\n',
        'utf8'
      );
      const scanDirRes = scanCodeDirectory(
        tmpCode,
        { prod: [{ path: 'PORT', value: '3000' }] },
        ['prod']
      );
      expect(scanDirRes.findings.some((f) => f.key === 'MISSING_WORKSPACE_VAR')).toBe(true);
      expect(scanDirRes.coverage.some((c) => c.key === 'IGNORED_DEP_KEY')).toBe(false);
    } finally {
      fs.rmSync(tmpCode, { recursive: true, force: true });
    }

    // errorHandler branch coverage (multer, entity.too.large, SyntaxError, 11000, 404, 500)
    const makeRes = () => {
      const res = { statusCode: 200, body: null };
      res.status = (c) => {
        res.statusCode = c;
        return res;
      };
      res.json = (b) => {
        res.body = b;
        return res;
      };
      return res;
    };
    const r413 = makeRes();
    errorHandler(new multer.MulterError('LIMIT_FILE_SIZE'), {}, r413, () => {});
    expect(r413.statusCode).toBe(413);

    const rUp = makeRes();
    errorHandler(new multer.MulterError('LIMIT_UNEXPECTED_FILE'), {}, rUp, () => {});
    expect(rUp.statusCode).toBe(400);

    const rLarge = makeRes();
    errorHandler({ type: 'entity.too.large' }, {}, rLarge, () => {});
    expect(rLarge.statusCode).toBe(413);

    const rJson = makeRes();
    const synErr = Object.assign(new SyntaxError('bad json'), { status: 400, body: '{}' });
    errorHandler(synErr, {}, rJson, () => {});
    expect(rJson.statusCode).toBe(400);

    const rDup = makeRes();
    errorHandler({ code: 11000 }, {}, rDup, () => {});
    expect(rDup.statusCode).toBe(409);

    const r500 = makeRes();
    errorHandler(new Error('CANARY_INTERNAL_FAILURE'), {}, r500, () => {});
    expect(r500.statusCode).toBe(500);
    expect(JSON.stringify(r500.body)).not.toContain('CANARY_INTERNAL_FAILURE');

    let nextErr = null;
    notFoundHandler({}, {}, (e) => {
      nextErr = e;
    });
    expect(nextErr.statusCode).toBe(404);

    // startMonitorScheduler start + stop + runDueMonitorsOnce + parseJson branch checks + db disconnect
    expect(() => parseJson('')).toThrow(/cannot be empty/);
    expect(() => parseJson('[1, 2, 3]')).toThrow(/JSON root must be an object/);
    expect(() => parseJson('{"a": ')).toThrow(/Invalid JSON syntax/);
    expect(parseJson('\uFEFF{"PORT": 3000}').data).toEqual({ PORT: 3000 });

    const origFind = Project.find;
    const origRunMon = driftService.runMonitorCheck;
    const nowTs = Date.now();
    try {
      Project.find = () => ({
        select: () => ({
          lean: async () => [
            { _id: 'p1', name: 'due-ok', monitorConfig: { enabled: true, intervalMinutes: 10, lastCheckedAt: new Date(nowTs - 20 * 60000) } },
            { _id: 'p2', name: 'skip-recent', monitorConfig: { enabled: true, intervalMinutes: 30, lastCheckedAt: new Date(nowTs - 5 * 60000) } },
            { _id: 'p3', name: 'due-err', monitorConfig: { enabled: true, intervalMinutes: 5, lastCheckedAt: null } }
          ]
        })
      });
      driftService.runMonitorCheck = async ({ projectId }) => {
        if (projectId === 'p3') throw new Error('insufficient snapshots');
        return { status: 'OK' };
      };
      const monSummary = await runDueMonitorsOnce({
        hashPepper: 'pepper-at-least-32-chars-long-abcd',
        now: nowTs
      });
      expect(monSummary).toEqual({ checked: 1, skipped: 1, errors: 1 });
    } finally {
      Project.find = origFind;
      driftService.runMonitorCheck = origRunMon;
    }

    const stopTimer = startMonitorScheduler({ hashPepper: 'pepper-at-least-32-chars-long-abcd', tickMs: 50000 });
    stopTimer();
    await disconnectDatabase();
    await expect(connectDatabase('mongodb://127.0.0.1:1/invalid', { serverSelectionTimeoutMS: 200 })).rejects.toThrow(
      /Failed to connect to MongoDB/
    );
  });
});
