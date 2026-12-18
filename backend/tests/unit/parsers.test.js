const fs = require('fs');
const path = require('path');
const { parseConfig } = require('../../src/parsers');
const { detectFormatFromFilename } = require('../../src/parsers/detectFormat');
const { ParseError, AppError } = require('../../src/utils/errors');

const fixture = (name) =>
  fs.readFileSync(path.join(__dirname, '../fixtures', name), 'utf8');
const sample = (name) =>
  fs.readFileSync(path.join(__dirname, '../../../sample-data', name), 'utf8');

describe('detectFormatFromFilename', () => {
  test('detects .env, .json, .yaml, and .yml extensions', () => {
    expect(detectFormatFromFilename('dev.env')).toBe('env');
    expect(detectFormatFromFilename('.env')).toBe('env');
    expect(detectFormatFromFilename('.env.production')).toBe('env');
    expect(detectFormatFromFilename('prod.json')).toBe('json');
    expect(detectFormatFromFilename('staging.yaml')).toBe('yaml');
    expect(detectFormatFromFilename('config.yml')).toBe('yaml');
  });

  test('rejects unsupported extensions with 415 AppError', () => {
    expect(() => detectFormatFromFilename('binary.exe')).toThrow(AppError);
    try {
      detectFormatFromFilename('binary.exe');
    } catch (err) {
      expect(err.statusCode).toBe(415);
    }
  });
});

describe('parsers (.env, JSON, YAML)', () => {
  test('parses empty values, quotes, comments, and base64 "=" in .env', () => {
    const emptyRes = parseConfig(fixture('empty-values.env'), 'env');
    expect(emptyRes.typeInferred).toBe(true);
    expect(emptyRes.data.EMPTY_NO_QUOTES).toBe('');
    expect(emptyRes.data.EMPTY_QUOTED).toBe('');
    expect(emptyRes.data.SPACE_VALUE).toBe(' ');
    expect(emptyRes.data.NORMAL).toBe('hello');

    const commentRes = parseConfig(fixture('comments.env'), 'env');
    expect(commentRes.data.KEY_WITH_COMMENT).toBe('value');
    expect(commentRes.data.QUOTED_HASH).toBe('a#b');
    expect(commentRes.data.BASE64_TOKEN).toBe('YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXo9PQ==');
  });

  test('emits warning for duplicate keys in .env and supports BOM + CRLF', () => {
    const dupRes = parseConfig(`\uFEFF${fixture('duplicates.env').replace(/\n/g, '\r\n')}`, 'env');
    expect(dupRes.data.X).toBe('second');
    expect(dupRes.warnings.length).toBe(1);
    expect(dupRes.warnings[0]).toMatch(/Duplicate key "X"/);
  });

  test('rejects malformed JSON without echoing secret canary in message', () => {
    const malformed = sample('malformed.json');
    expect(() => parseConfig(malformed, 'json')).toThrow(ParseError);
    try {
      parseConfig(malformed, 'json');
    } catch (err) {
      expect(err.statusCode).toBe(422);
      expect(err.message).not.toContain('CANARY');
      expect(err.message).not.toContain('MALFORMED');
      expect(JSON.stringify(err.details || {})).not.toContain('CANARY');
    }
  });

  test('rejects empty JSON and non-object JSON roots with 422 ParseError', () => {
    expect(() => parseConfig('   ', 'json')).toThrow(ParseError);
    expect(() => parseConfig('[1, 2, 3]', 'json')).toThrow(ParseError);
    expect(() => parseConfig('"hello"', 'json')).toThrow(ParseError);
  });

  test('parses nested YAML with maps, arrays, null, and anchors', () => {
    const res = parseConfig(fixture('nested.yaml'), 'yaml');
    expect(res.typeInferred).toBe(false);
    expect(res.data.app.nullField).toBeNull();
    expect(res.data.app.emptyStr).toBe('');
    expect(res.data.servers).toHaveLength(2);
    expect(res.data.service.timeoutMs).toBe(500);
  });

  test('rejects duplicate YAML keys, multi-doc YAML, non-object YAML, and alias bombs fast', () => {
    expect(() => parseConfig('a: 1\na: 2\n', 'yaml')).toThrow(ParseError);
    expect(() => parseConfig('a: 1\n---\nb: 2\n', 'yaml')).toThrow(ParseError);
    expect(() => parseConfig('- item1\n- item2\n', 'yaml')).toThrow(ParseError);
    expect(parseConfig('', 'yaml').data).toEqual({});

    const start = Date.now();
    expect(() => parseConfig(fixture('alias-bomb.yaml'), 'yaml')).toThrow(ParseError);
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
