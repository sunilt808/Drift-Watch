const { classifyEntry } = require('../../src/security/classify');
const { computeFingerprint, compareFingerprints, generateProjectHashKey } = require('../../src/security/hmac');
const { maskSecret } = require('../../src/security/mask');

const PEPPER = 'unit-test-pepper-at-least-32-characters-long';

describe('secret classifier (60-row labelled corpus)', () => {
  const secretSamples = [
    ['JWT_SECRET', 'prod-jwt-CANARY-e41b07'],
    ['STRIPE_API_KEY', 'sk_live_PRODCANARY_k9j8h7g6f5d4'],
    ['STRIPE_WEBHOOK_SECRET', 'whsec_STGCANARY_4a1c9e7b'],
    ['DB_PASSWORD', 'superSecret123'],
    ['AUTH_TOKEN', 'tok_abc12345'],
    ['AWS_ACCESS_KEY_ID', 'AKIAIOSFODNN7EXAMPLE12'],
    ['AWS_SECRET_ACCESS_KEY', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'],
    ['GITHUB_PAT', 'ghp_1234567890abcdefghij1234567890'],
    ['SLACK_BOT', 'xoxb-1234567890-123456789012-abcdefgh'],
    ['GOOGLE_KEY', 'AIzaSyA1234567890abcdefgHIJKLMN12345'],
    ['SESSION_JWT', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.signaturepart123'],
    ['DATABASE_DSN', 'postgres://admin:s3cr3tpass@db.prod.internal:5432/app'],
    ['REDIS_CONN', 'redis://default:r3d1sPass!@redis.internal:6379'],
    ['PRIVATE_KEY_PEM', '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA'],
    ['SIGNING_KEY', 'abc123456'],
    ['CLIENT_SECRET', 'cs_987654321'],
    ['ENCRYPTION_KEY', 'enc_123456789'],
    ['WEBHOOK_SIGNING_SECRET', 'secret_val'],
    ['MAILER_PASSWD', 'mailpass123'],
    ['OAUTH_BEARER', 'bearer_value_xyz'],
    ['CUSTOM_OPAQUE_VAL', 'a9X!kL2#mQ8$pZ4@wR7^tB1&nV5cD3'],
    ['UNMARKED_RAND', 'Q7mK9pX2vN4zB8wL5cR1tY6hJ3fG0s'],
    ['APP_CFG_X', 'sk_test_51N9x8y7z6w5v4u3t2s1r0q'],
    ['MY_SETTING', 'gho_12345678901234567890abcdef'],
    ['SERVICE_CREDENTIALS', 'user:pass'],
    ['ADMIN_PWD', 'hunter2'],
    ['HMAC_PEPPER', 'pepper-value-123'],
    ['COOKIE_SALT', 'salt-value-123'],
    ['CERT_PASSPHRASE', 'pass-phrase'],
    ['service.authToken', 'token-999']
  ];

  const nonSecretSamples = [
    ['NODE_ENV', 'production'],
    ['PORT', '3000'],
    ['DEBUG', 'true'],
    ['LOG_LEVEL', 'debug'],
    ['DB_HOST', 'db.prod.internal'],
    ['DB_PORT', '27017'],
    ['DB_POOL_MAX', '20'],
    ['REDIS_URL', 'redis://redis.staging.internal:6379'],
    ['REDIS_TIMEOUT_MS', '500'],
    ['FEATURE_NEW_CHECKOUT', 'true'],
    ['API_BASE_URL', 'https://staging.api.example.com'],
    ['APP_NAME', 'driftwatch-payments'],
    ['PAYMENT_MODE', 'sandbox'],
    ['CORRELATION_HEADER', 'x-request-id'],
    ['CORS_ORIGIN', 'http://localhost:5173'],
    ['LOG_FORMAT', 'json'],
    ['HEALTHCHECK_PATH', '/api/health'],
    ['UPLOAD_DIR', '/var/app/uploads/configs'],
    ['MAX_RETRIES', '3'],
    ['CACHE_TTL_SECONDS', '3600'],
    ['GRACEFUL_SHUTDOWN_MS', '5000'],
    ['LOCALE', 'en-US'],
    ['TIMEZONE', 'UTC'],
    ['QUEUE_NAME', 'orders-processing-queue'],
    ['METRICS_ENDPOINT', 'https://metrics.internal.company.io/v1/ingest'],
    ['SENTRY_ENV', 'staging'],
    ['RATE_LIMIT_WINDOW_MS', '60000'],
    ['RATE_LIMIT_MAX', '100'],
    ['ENABLE_TELEMETRY', 'false'],
    ['SERVICE_VERSION', '1.4.2']
  ];

  test('achieves >= 95% precision and recall on labelled corpus', () => {
    let tp = 0;
    let fp = 0;
    let fn = 0;

    for (const [k, v] of secretSamples) {
      const res = classifyEntry(k, v, 'string');
      if (res.classification === 'secret') tp += 1;
      else fn += 1;
    }
    for (const [k, v] of nonSecretSamples) {
      const res = classifyEntry(k, v, 'string');
      if (res.classification === 'secret') fp += 1;
    }

    const precision = tp / (tp + fp);
    const recall = tp / (tp + fn);
    expect(precision).toBeGreaterThanOrEqual(0.95);
    expect(recall).toBeGreaterThanOrEqual(0.95);
  });

  test('captures ingestion flags for prod risk rules', () => {
    expect(classifyEntry('REDIS_URL', 'redis://localhost:6379', 'string').flags.isLocalhost).toBe(true);
    expect(classifyEntry('API_BASE_URL', 'http://api.example.com', 'string').flags.isNonTlsHttp).toBe(true);
    expect(classifyEntry('DEBUG', true, 'boolean').flags.isDebugFlag).toBe(true);
    expect(classifyEntry('LOG_LEVEL', 'debug', 'string').flags.isDebugLogLevel).toBe(true);
    expect(classifyEntry('NODE_ENV', 'development', 'string').flags.isDevNodeEnv).toBe(true);
    expect(classifyEntry('STRIPE_API_KEY', 'sk_live_PRODCANARY_k9j8h7g6f5d4', 'string').flags.hasLiveKeyPrefix).toBe(true);
  });
});

describe('HMAC fingerprints and secret masking', () => {
  test('HMAC is deterministic within project and isolated across projects', () => {
    const keyA = generateProjectHashKey();
    const keyB = generateProjectHashKey();

    const fp1 = computeFingerprint(keyA, PEPPER, 'JWT_SECRET', 'super-secret');
    const fp2 = computeFingerprint(keyA, PEPPER, 'JWT_SECRET', 'super-secret');
    const fpOtherProject = computeFingerprint(keyB, PEPPER, 'JWT_SECRET', 'super-secret');
    const fpOtherValue = computeFingerprint(keyA, PEPPER, 'JWT_SECRET', 'different-secret');

    expect(compareFingerprints(fp1, fp2)).toBe(true);
    expect(compareFingerprints(fp1, fpOtherProject)).toBe(false);
    expect(compareFingerprints(fp1, fpOtherValue)).toBe(false);
  });

  test('masks short secrets completely and reveals <=4 trailing chars only when length >= 20', () => {
    expect(maskSecret('')).toMatchObject({ preview: '•••• (empty)', length: 0, bucket: 'empty' });
    expect(maskSecret('short')).toMatchObject({ preview: '•••• (<8)', length: 5, bucket: '<8' });
    expect(maskSecret('medium-secret-12')).toMatchObject({ preview: '•••• (8-16)', length: 16, bucket: '8-16' });

    const longMask = maskSecret('sk_live_PRODCANARY_k9j8h7g6f5d4');
    expect(longMask.bucket).toBe('>16');
    expect(longMask.preview).toBe('••••f5d4 (>16)');
    expect(longMask.preview).not.toContain('CANARY');
  });
});
