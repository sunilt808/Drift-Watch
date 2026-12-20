const fs = require('fs');
const path = require('path');
const { isProdEnv } = require('./rules');

const CODE_EXTENSIONS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.py']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage']);
const OS_IGNORED_VARS = new Set(['PATH', 'HOME', 'USER', 'PWD', 'SHELL', 'TERM', 'LANG', 'TZ', 'CI']);

const ENV_PATTERNS = [
  /\bprocess\.env\.([A-Za-z_][A-Za-z0-9_]*)\b/g,
  /\bprocess\.env\[['"]([A-Za-z_][A-Za-z0-9_]*)['"]\]/g,
  /\bimport\.meta\.env\.([A-Za-z_][A-Za-z0-9_]*)\b/g,
  /\bos\.environ(?:\.get)?\s*[[(]\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g,
  /\bos\.getenv\s*\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g
];

const DESTRUCTURE_RE = /\b(?:const|let|var)\s*\{([^}]+)\}\s*=\s*(?:process\.env|import\.meta\.env)\b/g;

function stripBlockCommentsPreservingLines(sourceText) {
  return sourceText.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
}

/**
 * Extract referenced environment variable names and locations from source text.
 * Handles direct property access, bracket notation, Python os.environ/getenv,
 * multi-line block comment stripping, and JS/TS object destructuring.
 *
 * @param {string} sourceText
 * @param {string} filename
 * @returns {Array<{ key: string, file: string, line: number }>}
 */
function extractEnvRefsFromSource(sourceText, filename = 'snippet.js') {
  if (typeof sourceText !== 'string' || !sourceText) {
    return [];
  }
  const cleaned = stripBlockCommentsPreservingLines(sourceText);
  const refs = [];
  const seen = new Set();
  const pushRef = (key, line) => {
    if (!key || OS_IGNORED_VARS.has(key)) return;
    const sig = `${key}@${line}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    refs.push({ key, file: filename, line });
  };

  const lines = cleaned.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i];
    const trimmed = lineText.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) {
      continue;
    }
    for (const pattern of ENV_PATTERNS) {
      pattern.lastIndex = 0;
      let match;
      while ((match = pattern.exec(lineText)) !== null) {
        pushRef(match[1], i + 1);
      }
    }
  }

  // Extract single or multi-line destructuring: const { PORT, DB_HOST: host = 'localhost' } = process.env
  DESTRUCTURE_RE.lastIndex = 0;
  let dMatch;
  while ((dMatch = DESTRUCTURE_RE.exec(cleaned)) !== null) {
    const baseLine = cleaned.slice(0, dMatch.index).split(/\r?\n/).length;
    const inner = dMatch[1];
    const parts = inner.split(',');
    for (const part of parts) {
      const cleanPart = part.replace(/\/\/.*$/, '').trim();
      if (!cleanPart || cleanPart.startsWith('...')) continue;
      const keyMatch = /^([A-Za-z_][A-Za-z0-9_]*)(?:\s*[:=]|$)/.exec(cleanPart);
      if (keyMatch) {
        const innerOffset = inner.indexOf(cleanPart);
        const lineOffset = innerOffset >= 0 ? inner.slice(0, innerOffset).split(/\r?\n/).length - 1 : 0;
        pushRef(keyMatch[1], baseLine + lineOffset);
      }
    }
  }

  return refs.sort((a, b) => a.line - b.line || a.key.localeCompare(b.key));
}

/**
 * Compare extracted code environment references against configured environment snapshots.
 *
 * @param {Array<{ filename: string, content: string }>} snippets
 * @param {Record<string, Array<object>>} entriesByEnv
 * @param {string[]} environments
 */
function analyzeCodeCoverage(snippets, entriesByEnv, environments) {
  const refsByKey = new Map();

  for (const snippet of snippets || []) {
    const refs = extractEnvRefsFromSource(snippet.content, snippet.filename);
    for (const r of refs) {
      if (!refsByKey.has(r.key)) {
        refsByKey.set(r.key, []);
      }
      refsByKey.get(r.key).push({ file: r.file, line: r.line });
    }
  }

  const envKeySets = {};
  const allConfiguredKeys = new Set();
  for (const env of environments) {
    const set = new Set((entriesByEnv[env] || []).map((e) => e.path));
    envKeySets[env] = set;
    for (const k of set) allConfiguredKeys.add(k);
  }

  const codeKeys = [...refsByKey.keys()].sort((a, b) => a.localeCompare(b));
  const findings = [];
  const coverage = [];

  for (const key of codeKeys) {
    const missingEnvs = environments.filter((env) => !envKeySets[env].has(key));
    const locations = refsByKey.get(key);
    coverage.push({
      key,
      locations: locations.slice(0, 5),
      missingEnvs,
      coveredAll: missingEnvs.length === 0
    });

    const missingProd = missingEnvs.filter(isProdEnv);
    const missingNonProd = missingEnvs.filter((e) => !isProdEnv(e));

    if (missingProd.length > 0) {
      findings.push({
        ruleId: 'CODE_KEY_MISSING_IN_PROD',
        severity: 'HIGH',
        key,
        environments: missingProd,
        message: `Referenced in code (${locations[0].file}:${locations[0].line}) but missing in ${missingProd.join(', ')}.`
      });
    }
    if (missingNonProd.length > 0) {
      findings.push({
        ruleId: 'CODE_KEY_MISSING_IN_ENV',
        severity: 'MEDIUM',
        key,
        environments: missingNonProd,
        message: `Referenced in code (${locations[0].file}:${locations[0].line}) but missing in ${missingNonProd.join(', ')}.`
      });
    }
  }

  const unusedConfiguredKeys = [...allConfiguredKeys]
    .filter((k) => !refsByKey.has(k) && !/\.length$/.test(k))
    .sort((a, b) => a.localeCompare(b));

  return {
    scannedFiles: (snippets || []).length,
    referencedKeysCount: codeKeys.length,
    coveredCount: coverage.filter((c) => c.coveredAll).length,
    coverage,
    unusedConfiguredKeys,
    findings
  };
}

/**
 * Safely walk a directory on disk (bounded file count & size) and run code-to-config coverage.
 *
 * @param {string} rootDir
 * @param {Record<string, Array<object>>} entriesByEnv
 * @param {string[]} environments
 */
function scanCodeDirectory(rootDir, entriesByEnv, environments) {
  const snippets = [];
  const maxFiles = 400;
  const maxBytesPerFile = 256 * 1024;

  function walk(dir) {
    if (snippets.length >= maxFiles) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const item of entries) {
      if (snippets.length >= maxFiles) break;
      if (item.isDirectory()) {
        if (!SKIP_DIRS.has(item.name)) {
          walk(path.join(dir, item.name));
        }
        continue;
      }
      if (!item.isFile()) continue;
      const ext = path.extname(item.name).toLowerCase();
      if (!CODE_EXTENSIONS.has(ext)) continue;
      const fullPath = path.join(dir, item.name);
      const stat = fs.statSync(fullPath);
      if (stat.size <= maxBytesPerFile) {
        snippets.push({
          filename: path.relative(rootDir, fullPath).replace(/\\/g, '/'),
          content: fs.readFileSync(fullPath, 'utf8')
        });
      }
    }
  }

  if (fs.existsSync(rootDir)) {
    const stat = fs.statSync(rootDir);
    if (stat.isFile()) {
      snippets.push({
        filename: path.basename(rootDir),
        content: fs.readFileSync(rootDir, 'utf8')
      });
    } else {
      walk(rootDir);
    }
  }

  return analyzeCodeCoverage(snippets, entriesByEnv, environments);
}

module.exports = {
  extractEnvRefsFromSource,
  analyzeCodeCoverage,
  scanCodeDirectory
};
