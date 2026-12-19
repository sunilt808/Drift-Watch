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
  patchEnvPreservingComments,
  patchYamlPreservingComments
} = require('../../src/engine/patchPreserve');
const { loadConfig } = require('../../src/config/env');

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
});
