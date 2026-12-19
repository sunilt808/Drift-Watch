const { flattenConfig } = require('../../src/parsers/flatten');
const { ParseError } = require('../../src/utils/errors');

describe('flattenConfig', () => {
  test('flattens nested objects, indexed arrays with length, null, and empty string deterministically', () => {
    const input = {
      zKey: true,
      db: { pool: { max: 20 }, pass: null },
      empty: '',
      servers: ['https://a.internal', 'https://b.internal']
    };

    const first = flattenConfig(input, { typeInferred: false });
    const second = flattenConfig(input, { typeInferred: false });
    expect(first).toEqual(second);

    const byPath = new Map(first.entries.map((e) => [e.path, e]));
    expect(byPath.get('db.pool.max')).toMatchObject({ type: 'number', value: 20, typeInferred: false });
    expect(byPath.get('db.pass')).toMatchObject({ type: 'null', value: null });
    expect(byPath.get('empty')).toMatchObject({ type: 'string', value: '' });
    expect(byPath.get('servers.length')).toMatchObject({ type: 'number', value: 2 });
    expect(byPath.get('servers[0]')).toMatchObject({ type: 'string', value: 'https://a.internal' });
    expect(byPath.get('servers[1]')).toMatchObject({ type: 'string', value: 'https://b.internal' });
  });

  test('marks .env entries as string with typeInferred=true', () => {
    const res = flattenConfig({ PORT: '3000', DEBUG: 'true', EMPTY: '' }, { typeInferred: true });
    for (const entry of res.entries) {
      expect(entry.type).toBe('string');
      expect(entry.typeInferred).toBe(true);
    }
  });

  test('warns on case-only key collisions', () => {
    const res = flattenConfig({ PORT: 3000, port: 4000 });
    expect(res.warnings.length).toBe(1);
    expect(res.warnings[0]).toMatch(/Case-only key collision/);
  });

  test('enforces key-count and nesting depth limits', () => {
    const tooMany = {};
    for (let i = 0; i < 2005; i += 1) {
      tooMany[`KEY_${i}`] = i;
    }
    expect(() => flattenConfig(tooMany)).toThrow(ParseError);

    let deep = { leaf: 1 };
    for (let i = 0; i < 15; i += 1) {
      deep = { nested: deep };
    }
    expect(() => flattenConfig(deep)).toThrow(ParseError);
  });

  test('T12: omits empty object {} with warning rather than coercing to empty string leaf', () => {
    const res = flattenConfig({ featureFlags: {}, realEmpty: '' }, { typeInferred: false });
    expect(res.entries).toEqual([
      { path: 'realEmpty', type: 'string', typeInferred: false, value: '' }
    ]);
    expect(res.warnings.some((w) => w.includes('Empty object "{}" at "featureFlags"'))).toBe(true);
  });
});
