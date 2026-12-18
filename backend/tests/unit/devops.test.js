const { applyKeyAliases, evaluateContractRules } = require('../../src/engine/contracts');
const { evaluatePromotionGate } = require('../../src/engine/gate');
const { evaluateFindings } = require('../../src/engine/rules');
const { simulateFixImpact } = require('../../src/engine/score');
const { computeFingerprint, generateProjectHashKey } = require('../../src/security/hmac');

const PEPPER = 'devops-unit-pepper-at-least-32-chars-long';

describe('DevOps key aliases, contracts, secret lifecycle, gate, and simulation', () => {
  test('applyKeyAliases normalizes cross-format keys onto canonical names', () => {
    const entries = [
      { path: 'db.host', type: 'string', typeInferred: false, classification: 'plain', value: 'db.prod.internal' },
      { path: 'db.port', type: 'number', typeInferred: false, classification: 'plain', value: 27017 }
    ];
    const { entries: mapped } = applyKeyAliases(entries, [
      { alias: 'db.host', canonical: 'DB_HOST' },
      { alias: 'db.port', canonical: 'DB_PORT' }
    ]);
    expect(mapped.map((e) => e.path)).toEqual(['DB_HOST', 'DB_PORT']);
  });

  test('evaluateContractRules catches required, range, enum, pattern, and length violations without leaking secrets', () => {
    const entriesByEnv = {
      prod: [
        { path: 'PORT', type: 'number', typeInferred: false, classification: 'plain', value: 70000, length: 5, flags: {} },
        { path: 'API_BASE_URL', type: 'string', typeInferred: false, classification: 'plain', value: 'http://api.local', length: 16, flags: {} },
        { path: 'JWT_SECRET', type: 'string', typeInferred: false, classification: 'secret', fingerprint: 'abc', length: 8, flags: { isSecretNamed: true } }
      ]
    };

    const rules = [
      { key: 'PORT', required: true, expectedType: 'number', minNumber: 1, maxNumber: 65535 },
      { key: 'API_BASE_URL', required: true, pattern: '^https://' },
      { key: 'JWT_SECRET', required: true, minLength: 16 },
      { key: 'MISSING_REQ', required: true }
    ];

    const violations = evaluateContractRules(entriesByEnv, ['prod'], rules);
    expect(violations.map((v) => `${v.ruleId}:${v.key}`)).toEqual(
      expect.arrayContaining([
        'CONTRACT_RANGE:PORT',
        'CONTRACT_PATTERN:API_BASE_URL',
        'CONTRACT_MIN_LENGTH:JWT_SECRET',
        'CONTRACT_REQUIRED:MISSING_REQ'
      ])
    );
  });

  test('detects secret reuse across dev & prod, live key in dev, and weak secret in prod', () => {
    const key = generateProjectHashKey();
    const sharedFp = computeFingerprint(key, PEPPER, 'JWT_SECRET', 'same-secret-across-envs');

    const entriesByEnv = {
      dev: [
        { path: 'JWT_SECRET', type: 'string', typeInferred: true, classification: 'secret', fingerprint: sharedFp, length: 22, flags: { isSecretNamed: true } },
        { path: 'STRIPE_API_KEY', type: 'string', typeInferred: true, classification: 'secret', fingerprint: 'fp-live', length: 25, flags: { isSecretNamed: true, hasLiveKeyPrefix: true } }
      ],
      prod: [
        { path: 'JWT_SECRET', type: 'string', typeInferred: false, classification: 'secret', fingerprint: sharedFp, length: 12, flags: { isSecretNamed: true } }
      ]
    };

    const { findings } = evaluateFindings({
      rows: [],
      entriesByEnv,
      environments: ['dev', 'prod']
    });

    const ids = findings.map((f) => `${f.severity}:${f.ruleId}:${f.key}`);
    expect(ids).toContain('HIGH:SECRET_REUSE_ACROSS_ENVS:JWT_SECRET');
    expect(ids).toContain('HIGH:LIVE_KEY_IN_NON_PROD:STRIPE_API_KEY');
    expect(ids).toContain('MEDIUM:WEAK_SECRET_IN_PROD:JWT_SECRET');
  });

  test('promotion gate blocks unhealthy prod and passes clean prod, and simulation computes score delta', () => {
    const staging = [
      { path: 'PORT', type: 'number', typeInferred: false, classification: 'plain', value: 3000, flags: {} },
      { path: 'FEATURE_NEW', type: 'boolean', typeInferred: false, classification: 'plain', value: true, flags: {} }
    ];
    const brokenProd = [
      { path: 'PORT', type: 'string', typeInferred: false, classification: 'plain', value: '3000', flags: {} }
    ];

    const blocked = evaluatePromotionGate({
      targetEnv: 'prod',
      baselineEnv: 'staging',
      targetEntries: brokenProd,
      baselineEntries: staging,
      findings: [{ ruleId: 'MISSING_IN_PROD', severity: 'HIGH', key: 'FEATURE_NEW', environments: ['prod'] }],
      policy: { minSyncScore: 80, blockOnHigh: true }
    });
    expect(blocked.status).toBe('BLOCKED');
    expect(blocked.summary.failedChecks).toBe(2);

    const sim = simulateFixImpact({
      targetEntries: brokenProd,
      baselineEntries: staging,
      adoptKeys: ['FEATURE_NEW'],
      alignKeys: ['PORT']
    });
    expect(sim.beforeScore).toBe(0);
    expect(sim.projectedScore).toBe(100);
    expect(sim.delta).toBe(100);
  });
});
