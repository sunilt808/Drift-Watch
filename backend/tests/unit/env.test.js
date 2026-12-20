const request = require('supertest');
const { loadConfig } = require('../../src/config/env');
const { createActorContextMiddleware } = require('../../src/middleware/rbac');
const { createApp } = require('../../src/app');
const { isSafeWebhookUrl, isSafeRegexPattern } = require('../../src/validators/schemas');

describe('loadConfig', () => {
  test('fails fast when HASH_PEPPER is missing or shorter than 32 chars', () => {
    expect(() => loadConfig({ MONGO_URI: 'mongodb://127.0.0.1:27017/dw' })).toThrow(
      /HASH_PEPPER/
    );
    expect(() =>
      loadConfig({ MONGO_URI: 'mongodb://127.0.0.1:27017/dw', HASH_PEPPER: 'too-short' })
    ).toThrow(/32 characters/);
  });

  test('applies secure localhost defaults when valid env provided', () => {
    const cfg = loadConfig({
      MONGO_URI: 'mongodb://127.0.0.1:27017/driftwatch',
      HASH_PEPPER: 'a-very-secure-pepper-at-least-32-chars-long'
    });
    expect(cfg.host).toBe('127.0.0.1');
    expect(cfg.port).toBe(5000);
    expect(cfg.corsOrigins).toContain('http://127.0.0.1:5173');
  });

  test('T3: refuses startup in production when DRIFTWATCH_API_TOKENS is empty', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        MONGO_URI: 'mongodb://127.0.0.1:27017/driftwatch',
        HASH_PEPPER: 'a-very-secure-pepper-at-least-32-chars-long',
        DRIFTWATCH_API_TOKENS: ''
      })
    ).toThrow(/DRIFTWATCH_API_TOKENS/);

    const validProd = loadConfig({
      NODE_ENV: 'production',
      MONGO_URI: 'mongodb://127.0.0.1:27017/driftwatch',
      HASH_PEPPER: 'a-very-secure-pepper-at-least-32-chars-long',
      DRIFTWATCH_API_TOKENS: 'prod-token-1:devops:ci-runner'
    });
    expect(validProd.authMode).toBe('token');
    expect(validProd.apiTokens).toHaveLength(1);
  });

  test('F-12: preserves colons inside actor names and restricts development fallback to loopback IPs', () => {
    const cfg = loadConfig({
      MONGO_URI: 'mongodb://127.0.0.1:27017/driftwatch',
      HASH_PEPPER: 'a-very-secure-pepper-at-least-32-chars-long',
      DRIFTWATCH_API_TOKENS: 'tok_abc:developer:ci:runner:eu-west-1',
      DRIFTWATCH_INGEST_TOKENS: 'ing_xyz:675a00000000000000000001:gh:workflow:prod'
    });
    expect(cfg.apiTokens[0]).toEqual({
      token: 'tok_abc',
      role: 'developer',
      actor: 'ci:runner:eu-west-1'
    });
    expect(cfg.ingestTokens[0]).toEqual({
      token: 'ing_xyz',
      projectId: '675a00000000000000000001',
      actor: 'gh:workflow:prod'
    });

    const devMw = createActorContextMiddleware([], { nodeEnv: 'development' });
    const makeReq = (ip, reqPath = '/api/projects') => ({
      path: reqPath,
      ip,
      socket: { remoteAddress: ip },
      header: () => ''
    });

    let errRemote = null;
    devMw(makeReq('203.0.113.10'), {}, (e) => {
      errRemote = e || null;
    });
    expect(errRemote).toBeTruthy();
    expect(errRemote.statusCode).toBe(401);

    const localReq = makeReq('127.0.0.1');
    let errLocal = null;
    devMw(localReq, {}, (e) => {
      errLocal = e || null;
    });
    expect(errLocal).toBeNull();
    expect(localReq.authMode).toBe('local-demo');

    const stagingMw = createActorContextMiddleware([], { nodeEnv: 'staging' });
    let errStaging = null;
    stagingMw(makeReq('127.0.0.1'), {}, (e) => {
      errStaging = e || null;
    });
    expect(errStaging).toBeTruthy();
    expect(errStaging.statusCode).toBe(503);
  });

  test('production safety: TRUST_PROXY defaults, SSRF guard, ReDoS filter, and X-Forwarded-For behind Nginx', async () => {
    const devCfg = loadConfig({
      NODE_ENV: 'development',
      MONGO_URI: 'mongodb://127.0.0.1:27017/driftwatch',
      HASH_PEPPER: 'a-very-secure-pepper-at-least-32-chars-long'
    });
    expect(devCfg.trustProxy).toBe(0);

    const prodCfg = loadConfig({
      NODE_ENV: 'production',
      MONGO_URI: 'mongodb://127.0.0.1:27017/driftwatch',
      HASH_PEPPER: 'a-very-secure-pepper-at-least-32-chars-long',
      DRIFTWATCH_API_TOKENS: 'prod-tok:devops:prod-ops',
      TRUST_PROXY: '1'
    });
    expect(prodCfg.trustProxy).toBe(1);

    // Webhook SSRF checks
    expect(isSafeWebhookUrl('https://hooks.slack.com/services/T00/B00/XXX', 'production')).toBe(true);
    expect(isSafeWebhookUrl('https://169.254.169.254/latest/meta-data', 'production')).toBe(false);
    expect(isSafeWebhookUrl('https://10.0.0.5/hook', 'production')).toBe(false);
    expect(isSafeWebhookUrl('https://192.168.1.10/hook', 'production')).toBe(false);
    expect(isSafeWebhookUrl('https://172.16.0.5/hook', 'production')).toBe(false);
    expect(isSafeWebhookUrl('https://[::ffff:169.254.169.254]/hook', 'production')).toBe(false);
    expect(isSafeWebhookUrl('https://user:pass@hooks.slack.com/services/a', 'production')).toBe(false);
    expect(isSafeWebhookUrl('http://127.0.0.1:4000/hook', 'production')).toBe(false);
    expect(isSafeWebhookUrl('http://127.0.0.1:4000/hook', 'test')).toBe(true);

    // ReDoS checks
    expect(isSafeRegexPattern('^(dev|staging|prod)$')).toBe(true);
    expect(isSafeRegexPattern('(a+)+$')).toBe(false);
    expect(isSafeRegexPattern('(a)\\1')).toBe(false);

    // Proxied Nginx request under NODE_ENV=production does not throw ERR_ERL_UNEXPECTED_X_FORWARDED_FOR
    const prodApp = createApp(prodCfg);
    const healthRes = await request(prodApp)
      .get('/api/health')
      .set('X-Forwarded-For', '203.0.113.9');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.authMode).toBe('token');

    const unauthRes = await request(prodApp)
      .get('/api/metrics')
      .set('X-Forwarded-For', '203.0.113.9');
    expect(unauthRes.status).toBe(401);
  });
});
