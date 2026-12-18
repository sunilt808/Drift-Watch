const { loadConfig } = require('../../src/config/env');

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
});
