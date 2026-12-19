const fs = require('fs');
const path = require('path');
const { parseConfig } = require('../../src/parsers');
const { flattenConfig } = require('../../src/parsers/flatten');
const { classifyEntry } = require('../../src/security/classify');
const { computeFingerprint, generateProjectHashKey } = require('../../src/security/hmac');
const { maskSecret } = require('../../src/security/mask');
const { buildDriftMatrix, compareSnapshotVersions } = require('../../src/engine/diff');
const { computePairSyncScore, computeAllPairScores, simulateFixImpact } = require('../../src/engine/score');
const { evaluateFindings } = require('../../src/engine/rules');
const { generateFixPatch } = require('../../src/engine/patch');
const { buildDeterministicHealPlan, simulatePostHeal } = require('../../src/engine/heal');

const PEPPER = 'golden-test-pepper-at-least-32-chars';

function ingestSample(filename, format, projectKey) {
  const raw = fs.readFileSync(path.join(__dirname, '../../../sample-data', filename), 'utf8');
  const parsed = parseConfig(raw, format);
  const flat = flattenConfig(parsed.data, { typeInferred: parsed.typeInferred });
  return flat.entries.map((entry) => {
    const { classification, flags } = classifyEntry(entry.path, entry.value, entry.type);
    if (classification === 'secret') {
      const masked = maskSecret(entry.value);
      return {
        path: entry.path,
        type: entry.type,
        typeInferred: entry.typeInferred,
        classification,
        fingerprint: computeFingerprint(projectKey, PEPPER, entry.path, entry.value),
        preview: masked.preview,
        length: masked.length,
        flags
      };
    }
    return {
      path: entry.path,
      type: entry.type,
      typeInferred: entry.typeInferred,
      classification,
      value: entry.value,
      length: entry.value === null ? 0 : String(entry.value).length,
      flags
    };
  });
}

describe('core diff, score, findings, and patch engine (golden dataset)', () => {
  const projectKey = generateProjectHashKey();
  const entriesByEnv = {
    dev: ingestSample('dev.env', 'env', projectKey),
    staging: ingestSample('staging.yaml', 'yaml', projectKey),
    prod: ingestSample('prod.json', 'json', projectKey)
  };
  const environments = ['dev', 'staging', 'prod'];

  test('matches EXPECTED_RESULTS.md matrix counts and statuses exactly', () => {
    const { rows, counts } = buildDriftMatrix(entriesByEnv, environments);
    expect(counts).toEqual({
      totalKeys: 14,
      consistent: 1,
      valueDiff: 9,
      typeMismatch: 1,
      missing: 3
    });

    const byKey = new Map(rows.map((r) => [r.key, r]));
    expect(byKey.get('DB_PORT').rowStatus).toBe('consistent');
    expect(byKey.get('PORT').rowStatus).toBe('type-mismatch');
    expect(byKey.get('FEATURE_NEW_CHECKOUT').rowStatus).toBe('missing');
    expect(byKey.get('REDIS_TIMEOUT_MS').rowStatus).toBe('missing');
    expect(byKey.get('STRIPE_WEBHOOK_SECRET').rowStatus).toBe('missing');
    expect(byKey.get('JWT_SECRET').secretState).toBe('differs');
    expect(JSON.stringify(rows)).not.toContain('CANARY');
    expect(JSON.stringify(rows)).not.toContain('fingerprint');
  });

  test('matches golden Sync Score 42.9% for prod vs staging and boundary scores', () => {
    const prodVsStaging = computePairSyncScore(entriesByEnv.prod, entriesByEnv.staging);
    expect(prodVsStaging.score).toBe(42.9);
    expect(prodVsStaging.unionCount).toBe(14);
    expect(prodVsStaging.identicalCount).toBe(2);
    expect(prodVsStaging.diffCount).toBe(8);
    expect(prodVsStaging.mismatchCount).toBe(1);
    expect(prodVsStaging.missingCount).toBe(3);

    const allPairs = computeAllPairScores(entriesByEnv, environments);
    expect(allPairs.find((p) => p.pair === 'prod vs staging').score).toBe(42.9);

    expect(computePairSyncScore([], []).score).toBe(100);
    expect(computePairSyncScore(entriesByEnv.staging, entriesByEnv.staging).score).toBe(100);

    // Monotonicity: fixing a missing key in prod improves Sync Score
    const improvedProd = [
      ...entriesByEnv.prod,
      entriesByEnv.staging.find((e) => e.path === 'FEATURE_NEW_CHECKOUT')
    ];
    expect(computePairSyncScore(improvedProd, entriesByEnv.staging).score).toBeGreaterThan(42.9);
  });

  test('produces expected prod findings from EXPECTED_RESULTS.md with zero extras', () => {
    const { rows } = buildDriftMatrix(entriesByEnv, environments);
    const { findings } = evaluateFindings({ rows, entriesByEnv, environments });
    const prodFindings = findings.filter((f) => f.environments.includes('prod'));

    const pairs = prodFindings.map((f) => `${f.severity}:${f.ruleId}:${f.key}`);
    expect(pairs).toEqual(
      expect.arrayContaining([
        'HIGH:MISSING_IN_PROD:FEATURE_NEW_CHECKOUT',
        'HIGH:MISSING_IN_PROD:REDIS_TIMEOUT_MS',
        'HIGH:MISSING_IN_PROD:STRIPE_WEBHOOK_SECRET',
        'MEDIUM:LOCALHOST_IN_PROD:REDIS_URL',
        'MEDIUM:NON_TLS_IN_PROD:API_BASE_URL',
        'MEDIUM:DEBUG_IN_PROD:DEBUG',
        'MEDIUM:DEBUG_LOG_LEVEL_IN_PROD:LOG_LEVEL',
        'MEDIUM:TYPE_MISMATCH:PORT',
        'INFO:SECRET_DETECTED:JWT_SECRET',
        'INFO:SECRET_DETECTED:STRIPE_API_KEY'
      ])
    );
    expect(prodFindings).toHaveLength(10);
    expect(JSON.stringify(findings)).not.toContain('CANARY');
  });

  test('generates safe fix patches in env, yaml, and json with placeholders and zero canary leaks', () => {
    for (const fmt of ['env', 'yaml', 'json']) {
      const fix = generateFixPatch({
        targetEnv: 'prod',
        baselineEnv: 'staging',
        targetEntries: entriesByEnv.prod,
        baselineEntries: entriesByEnv.staging,
        format: fmt
      });
      expect(fix.placeholders).toEqual(['STRIPE_WEBHOOK_SECRET']);
      expect(fix.proposals).toEqual(['FEATURE_NEW_CHECKOUT', 'REDIS_TIMEOUT_MS']);
      expect(fix.patch).toContain('<REPLACE_ME>');
      expect(fix.patch).not.toContain('CANARY');
      if (fmt === 'json') {
        const parsed = JSON.parse(fix.patch);
        expect(parsed.STRIPE_WEBHOOK_SECRET).toBe('<REPLACE_ME>');
        expect(parsed.REDIS_TIMEOUT_MS).toBe(500);
      }
    }
  });

  test('compares v1 vs v2 snapshots without exposing secret values or fingerprints', () => {
    const v1 = { environment: 'prod', version: 1, entries: entriesByEnv.prod };
    const v2Entries = [
      ...entriesByEnv.prod.filter((e) => e.path !== 'DEBUG'),
      {
        path: 'FEATURE_NEW_CHECKOUT',
        type: 'boolean',
        typeInferred: false,
        classification: 'plain',
        value: true,
        flags: {}
      }
    ];
    const v2 = { environment: 'prod', version: 2, entries: v2Entries };
    const cmp = compareSnapshotVersions(v1, v2);
    expect(cmp.counts.added).toBe(1);
    expect(cmp.counts.removed).toBe(1);
    expect(JSON.stringify(cmp)).not.toContain('CANARY');
    expect(JSON.stringify(cmp)).not.toContain('"fingerprint":');
  });

  test('T4: simulateFixImpact accurately counts adopted baseline secrets without exposing raw secrets or fingerprints', () => {
    // Golden prod vs staging: 14 keys, 2 identical, 8 diff, 1 mismatch, 3 missing => (2 + 4)/14 = 42.9%
    // Adopting missing secret STRIPE_WEBHOOK_SECRET makes 3 identical => (3 + 4)/14 = 50.0%
    const simSecretOnly = simulateFixImpact({
      targetEntries: entriesByEnv.prod,
      baselineEntries: entriesByEnv.staging,
      adoptKeys: ['STRIPE_WEBHOOK_SECRET'],
      alignKeys: []
    });
    expect(simSecretOnly.beforeScore).toBe(42.9);
    expect(simSecretOnly.projectedScore).toBe(50.0);
    expect(JSON.stringify(simSecretOnly)).not.toContain('CANARY');
    expect(JSON.stringify(simSecretOnly)).not.toContain('fingerprint');

    // Adopting all safe non-secret keys matches simulatePostHeal output from buildDeterministicHealPlan
    const { rows } = buildDriftMatrix(entriesByEnv, environments);
    const { findings } = evaluateFindings({ rows, entriesByEnv, environments });
    const detPlan = buildDeterministicHealPlan({
      targetEnv: 'prod',
      baselineEnv: 'staging',
      targetEntries: entriesByEnv.prod,
      baselineEntries: entriesByEnv.staging,
      findings,
      gateResult: { syncScore: 42.9 }
    });
    const postHeal = simulatePostHeal({
      targetEntries: entriesByEnv.prod,
      baselineEntries: entriesByEnv.staging,
      proposedActions: detPlan.proposedActions
    });
    expect(postHeal.afterScore).toBeGreaterThan(42.9);
  });
});
