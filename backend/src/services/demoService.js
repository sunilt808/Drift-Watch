const fs = require('fs');
const path = require('path');
const Project = require('../models/Project');
const Snapshot = require('../models/Snapshot');
const AuditEvent = require('../models/AuditEvent');
const { createProject, getLatestSnapshotMetaMap } = require('./projectService');
const { createSnapshot } = require('./snapshotService');
const { recordScoreSamplesForSnapshot } = require('./trendsService');

const SAMPLE_DIR = path.resolve(__dirname, '../../../sample-data');

const DEMO_CATALOG = {
  'payments-api': {
    key: 'payments-api',
    label: 'Payments API (Node · .env / YAML / JSON)',
    description:
      'Golden demo project comparing dev (.env), staging (.yaml), and prod (.json) — 42.9% Sync Score, DEBUG/TLS/localhost drift, and live Stripe key protection.',
    badge: 'Node Microservice',
    environments: ['dev', 'staging', 'prod'],
    getSpecs: () => [
      { env: 'dev', format: 'env', content: fs.readFileSync(path.join(SAMPLE_DIR, 'dev.env'), 'utf8') },
      { env: 'staging', format: 'yaml', content: fs.readFileSync(path.join(SAMPLE_DIR, 'staging.yaml'), 'utf8') },
      { env: 'prod', format: 'json', content: fs.readFileSync(path.join(SAMPLE_DIR, 'prod.json'), 'utf8') }
    ],
    policies: {
      contractRules: [
        { key: 'NODE_ENV', required: true, expectedType: 'string', allowedValues: ['development', 'staging', 'production'], environments: [] },
        { key: 'PORT', required: true, expectedType: 'number', minNumber: 1, maxNumber: 65535, environments: [] }
      ],
      bannedRules: [
        { key: 'DEBUG', valuePattern: '^true$', environments: ['prod', 'production'], reason: 'DEBUG must be disabled in production' }
      ]
    }
  },
  'auth-gateway': {
    key: 'auth-gateway',
    label: 'Auth Gateway (Kubernetes Secret + YAML + JSON)',
    description:
      'Zero-trust OAuth2 edge gateway combining .env, K8s ConfigMap+Secret (base64 HMAC masked), localhost CORS drift, and missing JWKS TTL in prod.',
    badge: 'Kubernetes & OAuth2',
    environments: ['dev', 'staging', 'prod'],
    getSpecs: () => [
      {
        env: 'dev',
        format: 'env',
        content: [
          'NODE_ENV=development',
          'PORT=4000',
          'DEBUG=true',
          'JWT_ISSUER=http://localhost:4000',
          'CORS_ORIGIN=http://localhost:5173',
          'RATE_LIMIT_MAX=1000',
          'JWKS_CACHE_TTL_MS=5000',
          'JWT_SIGNING_KEY=auth-dev-secret-local-only-012345',
          'OIDC_CLIENT_SECRET=oidc-dev-client-secret-987654'
        ].join('\n')
      },
      {
        env: 'staging',
        format: 'k8s',
        content: [
          'apiVersion: v1',
          'kind: ConfigMap',
          'metadata:',
          '  name: auth-gateway-cm',
          'data:',
          '  NODE_ENV: staging',
          '  PORT: "4000"',
          '  DEBUG: "false"',
          '  JWT_ISSUER: https://auth.staging.internal',
          '  CORS_ORIGIN: https://staging.driftwatch.local',
          '  RATE_LIMIT_MAX: "300"',
          '  JWKS_CACHE_TTL_MS: "60000"',
          '---',
          'apiVersion: v1',
          'kind: Secret',
          'metadata:',
          '  name: auth-gateway-secrets',
          'type: Opaque',
          'data:',
          `  JWT_SIGNING_KEY: ${Buffer.from('auth-SHARED-CANARY-signing-key-9999').toString('base64')}`,
          `  OIDC_CLIENT_SECRET: ${Buffer.from('oidc-staging-secret-abcdef123456').toString('base64')}`
        ].join('\n')
      },
      {
        env: 'prod',
        format: 'json',
        content: JSON.stringify(
          {
            NODE_ENV: 'production',
            PORT: 4000,
            DEBUG: false,
            JWT_ISSUER: 'http://auth.prod.internal',
            CORS_ORIGIN: 'http://localhost:3000',
            RATE_LIMIT_MAX: 200,
            JWT_SIGNING_KEY: 'auth-SHARED-CANARY-signing-key-9999'
          },
          null,
          2
        )
      }
    ],
    policies: {
      contractRules: [
        { key: 'JWT_ISSUER', required: true, pattern: '^https://', environments: ['prod'] },
        { key: 'JWKS_CACHE_TTL_MS', required: true, environments: ['prod'] },
        { key: 'OIDC_CLIENT_SECRET', required: true, minLength: 16, environments: ['prod'] }
      ],
      bannedRules: [
        { key: 'CORS_ORIGIN', valuePattern: 'localhost|127\\.0\\.0\\.1', environments: ['prod'], reason: 'Loopback CORS origin prohibited in production' }
      ]
    }
  },
  'ml-inference-worker': {
    key: 'ml-inference-worker',
    label: 'ML Inference Worker (Python · Nested JSON & Var Refs)',
    description:
      'GPU FastAPI inference worker showcasing nested paths (db.host, model.timeout_ms), unresolved ${MODEL_BUCKET_HOST} variable ref, debug logging, and HF API token masking.',
    badge: 'Python / AI Worker',
    environments: ['dev', 'staging', 'prod'],
    getSpecs: () => [
      {
        env: 'dev',
        format: 'env',
        content: [
          'ENV=dev',
          'LOG_LEVEL=debug',
          'MODEL_BUCKET_HOST=s3.dev.internal',
          'MODEL_ENDPOINT=https://${MODEL_BUCKET_HOST}/weights',
          'DB_HOST=localhost',
          'WORKERS=1',
          'GPU_BATCH_SIZE=8',
          'HF_API_TOKEN=hf_CANARYDEVTOKEN1234567890'
        ].join('\n')
      },
      {
        env: 'staging',
        format: 'yaml',
        content: [
          'ENV: staging',
          'LOG_LEVEL: info',
          'MODEL_BUCKET_HOST: s3.staging.internal',
          'MODEL_ENDPOINT: https://${MODEL_BUCKET_HOST}/weights',
          'db:',
          '  host: postgres.staging.internal',
          'model:',
          '  timeout_ms: 4500',
          'gpu:',
          '  batch_size: 16',
          'WORKERS: 4',
          'HF_API_TOKEN: hf_STAGINGTOKEN_9876543210'
        ].join('\n')
      },
      {
        env: 'prod',
        format: 'json',
        content: JSON.stringify(
          {
            ENV: 'production',
            LOG_LEVEL: 'debug',
            MODEL_ENDPOINT: 'https://${MODEL_BUCKET_HOST}/weights',
            DB_HOST: 'postgres.prod.internal',
            model: { timeout_ms: '4500' },
            gpu: { batch_size: 32 },
            HF_API_TOKEN: 'hf_PRODTOKEN_aabbccddeeff1122'
          },
          null,
          2
        )
      }
    ],
    policies: {
      aliases: [{ alias: 'db.host', canonical: 'DB_HOST' }],
      contractRules: [
        { key: 'WORKERS', required: true, environments: ['prod'] },
        { key: 'MODEL_BUCKET_HOST', required: true, environments: ['prod'] }
      ],
      bannedRules: [
        { key: 'LOG_LEVEL', valuePattern: '^debug$', environments: ['prod'], reason: 'Verbose debug logs degrade inference latency' }
      ]
    }
  }
};

function listDemoDatasets() {
  return Object.values(DEMO_CATALOG).map((item) => ({
    key: item.key,
    label: item.label,
    description: item.description,
    badge: item.badge,
    environments: item.environments
  }));
}

function resolveDatasetKey(requested = 'payments-api', exclude = '') {
  const keys = Object.keys(DEMO_CATALOG);
  if (requested === 'random') {
    const candidates = keys.filter((k) => k !== exclude);
    const pool = candidates.length > 0 ? candidates : keys;
    return pool[Math.floor(Math.random() * pool.length)];
  }
  return DEMO_CATALOG[requested] ? requested : 'payments-api';
}

/**
 * Idempotently seed a named or random sample project across environments.
 *
 * @param {string} hashPepper
 * @param {{ dataset?: string, exclude?: string, actor?: string }} [options]
 */
async function seedDemoProject(hashPepper, { dataset = 'payments-api', exclude = '', actor = 'demo-seeder' } = {}) {
  const selectedKey = resolveDatasetKey(dataset, exclude);
  const template = DEMO_CATALOG[selectedKey];
  let project = await Project.findOne({ name: template.key });
  let created = false;

  if (!project) {
    project = await createProject({
      name: template.key,
      description: template.description,
      environments: template.environments
    });
    if (template.policies) {
      if (template.policies.aliases) project.aliases = template.policies.aliases;
      if (template.policies.contractRules) project.contractRules = template.policies.contractRules;
      if (template.policies.bannedRules) project.bannedRules = template.policies.bannedRules;
      await project.save();
    }
    created = true;
  }

  const seededSnaps = {};
  for (const spec of template.getSpecs()) {
    const existingSnap = await Snapshot.findOne({
      projectId: project._id,
      environment: spec.env
    }).lean();

    if (!existingSnap) {
      seededSnaps[spec.env] = await createSnapshot({
        projectId: String(project._id),
        environment: spec.env,
        format: spec.format,
        rawContent: spec.content,
        hashPepper,
        actor
      });
      created = true;
    } else {
      seededSnaps[spec.env] = existingSnap;
    }
  }

  if (created) {
    const lastEnv = template.environments[template.environments.length - 1];
    await recordScoreSamplesForSnapshot({
      project,
      latestMap: seededSnaps,
      activeSnapshot: seededSnaps[lastEnv],
      gateStatus: 'UNKNOWN'
    });
    await AuditEvent.create({
      projectId: project._id,
      eventType: 'DEMO_SEEDED',
      status: 'ok',
      actor,
      summary: `Seeded "${template.key}" demo dataset across ${template.environments.join(', ')}.`,
      metadata: { datasetKey: template.key }
    });
  }

  const latestSnapshots = await getLatestSnapshotMetaMap(project._id, project.environments);
  return {
    project,
    latestSnapshots,
    datasetKey: template.key,
    availableDatasets: listDemoDatasets(),
    seeded: true,
    created
  };
}

module.exports = {
  seedDemoProject,
  listDemoDatasets
};
