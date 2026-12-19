import { useState, useMemo, useId } from 'react';
import { Sparkles, Lock, Check, AlertTriangle, ArrowLeftRight, Ban } from 'lucide-react';

function SandboxSyncRing({ score }) {
  const rawId = useId();
  const gradId = `sbx-ring-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const radius = 24;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, score));
  const offset = circumference - (clamped / 100) * circumference;
  const tier = clamped >= 80 ? 'ok' : clamped >= 50 ? 'diff' : 'missing';
  const [startColor, endColor] =
    tier === 'ok'
      ? ['#059669', '#34d399']
      : tier === 'diff'
        ? ['#d97706', '#fbbf24']
        : ['#e11d48', '#fb7185'];

  return (
    <svg
      width="62"
      height="62"
      viewBox="0 0 62 62"
      className="gauge-ring"
      role="img"
      aria-label={`Sync score ring: ${clamped.toFixed(1)}%`}
    >
      <defs>
        <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={startColor} />
          <stop offset="100%" stopColor={endColor} />
        </linearGradient>
      </defs>
      <circle cx="31" cy="31" r={radius} fill="none" stroke="var(--gauge-track)" strokeWidth="5.5" />
      <circle
        cx="31"
        cy="31"
        r={radius}
        fill="none"
        stroke={`url(#${gradId})`}
        strokeWidth="5.5"
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={offset}
        transform="rotate(-90 31 31)"
        className={`gauge-ring-${tier}`}
      />
      <text x="31" y="35" textAnchor="middle" fill="var(--text)" fontSize="11" fontWeight="700">
        {Math.round(clamped)}%
      </text>
    </svg>
  );
}

const SECRET_KEY_RE = /(?:secret|key|token|password|passwd|pwd|private_key|api_key|webhook|auth)/i;
const SECRET_VAL_RE = /^(?:sk_live_|sk_test_|rk_live_|rk_test_|whsec_|AKIA[0-9A-Z]{8,}|AIza[0-9A-Za-z_-]{12,}|gh[pousr]_|github_pat_|xox[baprs]-|eyJ[A-Za-z0-9_-]{6,}\.|Bearer\s+)/i;

const SANDBOX_PRESETS = [
  {
    id: 'env-vs-json',
    label: 'Staging .env vs Prod JSON',
    leftLabel: 'staging (.env)',
    rightLabel: 'prod (.json)',
    leftText: [
      'NODE_ENV=staging',
      'PORT=3000',
      'DEBUG=false',
      'API_BASE_URL=https://staging.example.com',
      'JWT_SECRET=stg-demo-jwt-7712',
      'STRIPE_WEBHOOK_SECRET=whsec_demo_stg_9981'
    ].join('\n'),
    rightText: JSON.stringify(
      {
        NODE_ENV: 'production',
        PORT: '3000',
        DEBUG: true,
        API_BASE_URL: 'http://localhost:3000',
        JWT_SECRET: 'prod-demo-jwt-4401'
      },
      null,
      2
    )
  },
  {
    id: 'k8s-vs-env',
    label: 'K8s YAML vs Local .env',
    leftLabel: 'k8s (yaml)',
    rightLabel: 'local (.env)',
    leftText: [
      'REPLICAS: 3',
      'LOG_LEVEL: info',
      'DB_HOST: db.prod.internal',
      'REDIS_URL: redis://redis.prod.internal:6379',
      'API_KEY: demo_k8s_key_8812'
    ].join('\n'),
    rightText: [
      'REPLICAS=1',
      'LOG_LEVEL=debug',
      'DB_HOST=localhost',
      'API_KEY=demo_k8s_key_8812'
    ].join('\n')
  },
  {
    id: 'clean-sync',
    label: '100% Synced Configs',
    leftLabel: 'staging (.env)',
    rightLabel: 'prod (.json)',
    leftText: 'NODE_ENV=production\nPORT=3000\nLOG_LEVEL=info\nJWT_SECRET=synced-demo-9910',
    rightText: JSON.stringify(
      { NODE_ENV: 'production', PORT: 3000, LOG_LEVEL: 'info', JWT_SECRET: 'synced-demo-9910' },
      null,
      2
    )
  }
];

function inferPrimitive(raw) {
  const trimmed = String(raw).trim();
  if (trimmed === '') return { status: 'empty', type: 'string', value: '' };
  if (trimmed === 'null' || trimmed === '~') return { status: 'null', type: 'null', value: null };
  if (trimmed === 'true') return { status: 'present', type: 'boolean', value: true };
  if (trimmed === 'false') return { status: 'present', type: 'boolean', value: false };
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return { status: 'present', type: 'number', value: Number(trimmed) };
  }
  return { status: 'present', type: 'string', value: trimmed };
}

function maskSecret(rawText) {
  const s = String(rawText ?? '');
  const tail = s.length >= 6 ? s.slice(-4) : '';
  return {
    preview: tail ? `••••${tail}` : '••••',
    length: s.length
  };
}

const FNV64_OFFSET = 0xcbf29ce484222325n;
const FNV64_ALT_OFFSET = 0x9e3779b97f4a7c15n;
const FNV64_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

function fingerprintSecret(rawStr) {
  const str = String(rawStr ?? '');
  const bytes =
    typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(str)
      : Array.from(str, (ch) => ch.charCodeAt(0) & 0xff);
  let h1 = FNV64_OFFSET;
  let h2 = FNV64_ALT_OFFSET;
  for (let i = 0; i < bytes.length; i += 1) {
    const b = BigInt(bytes[i]);
    h1 = ((h1 ^ b) * FNV64_PRIME) & MASK_64;
    h2 = (((h2 ^ b) * FNV64_PRIME) ^ (h1 >> 13n)) & MASK_64;
  }
  return `fnv64:${h1.toString(16).padStart(16, '0')}${h2.toString(16).padStart(16, '0')}`;
}

function decodeBase64Utf8(rawVal) {
  const clean = String(rawVal ?? '').replace(/\s+/g, '');
  if (!clean) return '';
  try {
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return typeof TextDecoder !== 'undefined'
      ? new TextDecoder('utf-8', { fatal: false }).decode(bytes)
      : bin;
  } catch {
    return String(rawVal ?? '');
  }
}

function flattenObject(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj || {})) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      flattenObject(v, path, out);
    } else if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        if (item && typeof item === 'object') flattenObject(item, `${path}[${idx}]`, out);
        else out[`${path}[${idx}]`] = item;
      });
    } else {
      out[path] = v;
    }
  }
  return out;
}

function makeEntry(key, val, typeHint = null, forceSecret = false) {
  const isNull = val === null || val === undefined;
  const rawStr = isNull ? '' : String(val);
  const isSecret = forceSecret || SECRET_KEY_RE.test(key) || SECRET_VAL_RE.test(rawStr);
  const inferred = typeHint
    ? { status: isNull ? 'null' : rawStr === '' ? 'empty' : 'present', type: typeHint, value: val }
    : inferPrimitive(rawStr);

  if (isSecret) {
    const masked = maskSecret(rawStr);
    return {
      key,
      classification: 'secret',
      status: inferred.status,
      type: inferred.type,
      preview: masked.preview,
      length: masked.length,
      _fp: fingerprintSecret(rawStr)
    };
  }
  return {
    key,
    classification: 'plain',
    status: inferred.status,
    type: inferred.type,
    value: inferred.value
  };
}

function isK8sManifestObj(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  if (obj.kind !== 'ConfigMap' && obj.kind !== 'Secret') return false;
  return Boolean(
    obj.apiVersion !== undefined ||
      obj.metadata !== undefined ||
      obj.data !== undefined ||
      obj.stringData !== undefined ||
      obj.binaryData !== undefined
  );
}

function ingestFlattenedMap(obj, map, forceSecret = false) {
  const flat = flattenObject(obj);
  for (const [k, v] of Object.entries(flat)) {
    const type = v === null || v === undefined ? 'null' : typeof v;
    map.set(k, makeEntry(k, v, type, forceSecret));
  }
}

function extractK8sDocument(doc, map) {
  const isK8sSecret = doc.kind === 'Secret';
  const sections = [
    { name: 'data', decodeBase64: isK8sSecret },
    { name: 'stringData', decodeBase64: false },
    { name: 'binaryData', decodeBase64: true }
  ];

  for (const { name, decodeBase64 } of sections) {
    const section = doc[name];
    if (!section || typeof section !== 'object' || Array.isArray(section)) continue;
    const flat = flattenObject(section);
    for (const [k, rawVal] of Object.entries(flat)) {
      const val = decodeBase64 && typeof rawVal === 'string' ? decodeBase64Utf8(rawVal) : rawVal;
      const type = val === null || val === undefined ? 'null' : typeof val;
      map.set(k, makeEntry(k, val, type, isK8sSecret));
    }
  }
}

function stripYamlComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line;
}

function splitYamlKeyValue(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '\\' && inDouble) {
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && ch === ':') {
      const next = line[i + 1];
      if (i === line.length - 1 || next === ' ' || next === '\t') {
        let key = line.slice(0, i).trim();
        if (
          (key.startsWith('"') && key.endsWith('"') && key.length >= 2) ||
          (key.startsWith("'") && key.endsWith("'") && key.length >= 2)
        ) {
          key = key.slice(1, -1);
        }
        const rawVal = line.slice(i + 1).trim();
        return key ? { key, rawVal } : null;
      }
    }
  }
  return null;
}

function splitFlowTopLevel(inner) {
  const parts = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let depth = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '\\' && inDouble) {
      cur += ch + (inner[i + 1] || '');
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === '[' || ch === '{') depth += 1;
      else if (ch === ']' || ch === '}') depth -= 1;
      else if (ch === ',' && depth === 0) {
        if (cur.trim()) parts.push(cur.trim());
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function parseYamlScalar(rawVal) {
  const trimmed = String(rawVal ?? '').trim();
  if (trimmed === '') return null;
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      const inner = trimmed.slice(1, -1).trim();
      return inner ? splitFlowTopLevel(inner).map((item) => parseYamlScalar(item)) : [];
    }
  }
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      const inner = trimmed.slice(1, -1).trim();
      const obj = {};
      if (inner) {
        for (const item of splitFlowTopLevel(inner)) {
          const kv = splitYamlKeyValue(item);
          if (kv) obj[kv.key] = parseYamlScalar(kv.rawVal);
        }
      }
      return obj;
    }
  }
  if (trimmed === 'null' || trimmed === 'Null' || trimmed === 'NULL' || trimmed === '~') {
    return null;
  }
  if (trimmed === 'true' || trimmed === 'True' || trimmed === 'TRUE') return true;
  if (trimmed === 'false' || trimmed === 'False' || trimmed === 'FALSE') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

function parseBlockScalar(lines, state, parentIndent, indicator) {
  const folded = indicator.startsWith('>');
  const chomp = indicator.includes('-') ? 'strip' : indicator.includes('+') ? 'keep' : 'clip';
  const collected = [];
  let contentIndent = null;

  while (state.idx < lines.length) {
    const line = lines[state.idx];
    if (line.rawTrimmed === '') {
      collected.push('');
      state.idx += 1;
      continue;
    }
    if (line.indent <= parentIndent) break;
    if (contentIndent === null) contentIndent = line.indent;
    if (line.indent < contentIndent) break;
    collected.push(line.rawLine.slice(contentIndent));
    state.idx += 1;
  }

  let trailingEmpty = 0;
  while (collected.length > 0 && collected[collected.length - 1] === '') {
    collected.pop();
    trailingEmpty += 1;
  }
  if (collected.length === 0) return '';
  let text = folded ? collected.join(' ') : collected.join('\n');
  if (chomp === 'clip') text += '\n';
  else if (chomp === 'keep') text += '\n'.repeat(1 + trailingEmpty);
  return text;
}

function parseYamlSequence(lines, state, seqIndent) {
  const arr = [];
  while (state.idx < lines.length) {
    while (state.idx < lines.length && lines[state.idx].isBlankOrComment) state.idx += 1;
    if (state.idx >= lines.length) break;
    const cur = lines[state.idx];
    if (cur.indent !== seqIndent || (cur.clean !== '-' && !cur.clean.startsWith('- '))) break;

    const afterDash = cur.clean.slice(1).trimStart();
    state.idx += 1;

    if (!afterDash) {
      let look = state.idx;
      while (look < lines.length && lines[look].isBlankOrComment) look += 1;
      if (look < lines.length && lines[look].indent > seqIndent) {
        arr.push(parseYamlBlock(lines, state, lines[look].indent));
      } else {
        arr.push(null);
      }
      continue;
    }

    const kv = splitYamlKeyValue(afterDash);
    if (kv) {
      const itemObj = {};
      if (/^[|>][+-]?\d*$/.test(kv.rawVal)) {
        itemObj[kv.key] = parseBlockScalar(lines, state, seqIndent, kv.rawVal);
      } else if (kv.rawVal === '') {
        let look = state.idx;
        while (look < lines.length && lines[look].isBlankOrComment) look += 1;
        if (look < lines.length && lines[look].indent > seqIndent) {
          itemObj[kv.key] = parseYamlBlock(lines, state, lines[look].indent);
        } else {
          itemObj[kv.key] = null;
        }
      } else {
        itemObj[kv.key] = parseYamlScalar(kv.rawVal);
      }
      let look = state.idx;
      while (look < lines.length && lines[look].isBlankOrComment) look += 1;
      if (
        look < lines.length &&
        lines[look].indent > seqIndent &&
        lines[look].clean !== '-' &&
        !lines[look].clean.startsWith('- ')
      ) {
        Object.assign(itemObj, parseYamlMapping(lines, state, lines[look].indent));
      }
      arr.push(itemObj);
    } else {
      arr.push(parseYamlScalar(afterDash));
    }
  }
  return arr;
}

function parseYamlMapping(lines, state, mapIndent) {
  const obj = {};
  while (state.idx < lines.length) {
    while (state.idx < lines.length && lines[state.idx].isBlankOrComment) state.idx += 1;
    if (state.idx >= lines.length) break;
    const cur = lines[state.idx];
    if (cur.indent < mapIndent) break;
    if (cur.indent > mapIndent) {
      state.idx += 1;
      continue;
    }
    if (cur.clean === '-' || cur.clean.startsWith('- ')) break;

    const kv = splitYamlKeyValue(cur.clean);
    if (!kv) {
      state.idx += 1;
      continue;
    }
    state.idx += 1;

    const { key, rawVal } = kv;
    if (/^[|>][+-]?\d*$/.test(rawVal)) {
      obj[key] = parseBlockScalar(lines, state, mapIndent, rawVal);
    } else if (rawVal === '') {
      let look = state.idx;
      while (look < lines.length && lines[look].isBlankOrComment) look += 1;
      if (look < lines.length) {
        const next = lines[look];
        if (
          next.indent > mapIndent ||
          (next.indent === mapIndent && (next.clean === '-' || next.clean.startsWith('- ')))
        ) {
          obj[key] = parseYamlBlock(lines, state, next.indent);
        } else {
          obj[key] = null;
        }
      } else {
        obj[key] = null;
      }
    } else {
      obj[key] = parseYamlScalar(rawVal);
    }
  }
  return obj;
}

function parseYamlBlock(lines, state, minIndent) {
  while (state.idx < lines.length && lines[state.idx].isBlankOrComment) state.idx += 1;
  if (state.idx >= lines.length) return {};
  const first = lines[state.idx];
  if (first.indent < minIndent) return {};
  if (first.clean === '-' || first.clean.startsWith('- ')) {
    return parseYamlSequence(lines, state, first.indent);
  }
  return parseYamlMapping(lines, state, first.indent);
}

function parseYamlDocuments(raw) {
  const allLines = raw.split(/\r?\n/);
  const docChunks = [];
  let current = [];

  for (const line of allLines) {
    if (/^---\s*(?:#.*)?$/.test(line)) {
      if (current.length > 0) docChunks.push(current);
      current = [];
      continue;
    }
    if (/^\.\.\.\s*(?:#.*)?$/.test(line)) {
      if (current.length > 0) docChunks.push(current);
      current = [];
      continue;
    }
    current.push(line);
  }
  if (current.length > 0) docChunks.push(current);

  const docs = [];
  for (const chunk of docChunks) {
    const parsedLines = chunk.map((rawLine) => {
      const rawTrimmed = rawLine.trim();
      const clean = stripYamlComment(rawLine).trim();
      return {
        rawLine,
        rawTrimmed,
        clean,
        indent: rawLine.length - rawLine.trimStart().length,
        isBlankOrComment: clean === ''
      };
    });
    if (!parsedLines.some((l) => !l.isBlankOrComment)) continue;
    docs.push(parseYamlBlock(parsedLines, { idx: 0 }, 0));
  }
  return docs;
}

function isEnvLine(trimmed) {
  return /^(?:export\s+)?[A-Za-z0-9_.-]+\s*=/.test(trimmed);
}

function parseClientConfig(text) {
  const raw = String(text || '').trim();
  if (!raw) return { format: 'empty', entries: new Map(), error: '' };

  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { format: 'json', entries: new Map(), error: 'JSON root must be an object.' };
      }
      const map = new Map();
      if (isK8sManifestObj(parsed)) {
        extractK8sDocument(parsed, map);
        return { format: 'k8s', entries: map, error: '' };
      }
      ingestFlattenedMap(parsed, map);
      return { format: 'json', entries: map, error: '' };
    } catch {
      return { format: 'json', entries: new Map(), error: 'Invalid JSON syntax.' };
    }
  }

  const lines = raw.split(/\r?\n/);
  const activeLines = lines
    .map((l) => l.trim())
    .filter((t) => t && !t.startsWith('#'));

  if (activeLines.length === 0) {
    return { format: 'env', entries: new Map(), error: '' };
  }

  const looksLikeYaml =
    activeLines.some((t) => /^---(?:\s|$)/.test(t)) ||
    activeLines.some((t) => !isEnvLine(t) && (Boolean(splitYamlKeyValue(t)) || t === '-' || t.startsWith('- ')));

  if (!looksLikeYaml) {
    const map = new Map();
    for (const trimmed of activeLines) {
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim().replace(/^export\s+/, '');
      let val = trimmed.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
        (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
      ) {
        val = val.slice(1, -1);
      }
      if (key) {
        map.set(key, makeEntry(key, val));
      }
    }
    return { format: 'env', entries: map, error: '' };
  }

  const docs = parseYamlDocuments(raw);
  const map = new Map();
  let hasK8s = false;

  for (const doc of docs) {
    if (Array.isArray(doc)) {
      return { format: 'yaml', entries: new Map(), error: 'YAML root must be a mapping object.' };
    }
    if (!doc || typeof doc !== 'object') continue;
    if (isK8sManifestObj(doc)) {
      hasK8s = true;
      extractK8sDocument(doc, map);
    } else {
      ingestFlattenedMap(doc, map);
    }
  }

  return { format: hasK8s ? 'k8s' : 'yaml', entries: map, error: '' };
}

export default function QuickDiffSandbox() {
  const [leftText, setLeftText] = useState(SANDBOX_PRESETS[0].leftText);
  const [rightText, setRightText] = useState(SANDBOX_PRESETS[0].rightText);
  const [leftLabel, setLeftLabel] = useState(SANDBOX_PRESETS[0].leftLabel);
  const [rightLabel, setRightLabel] = useState(SANDBOX_PRESETS[0].rightLabel);
  const [filter, setFilter] = useState('all');

  const analysis = useMemo(() => {
    const left = parseClientConfig(leftText);
    const right = parseClientConfig(rightText);
    const keys = [...new Set([...left.entries.keys(), ...right.entries.keys()])].sort();

    let identical = 0;
    let valueDiff = 0;
    let typeMismatch = 0;
    let missing = 0;
    let secretCount = 0;
    const rows = [];

    for (const key of keys) {
      const a = left.entries.get(key) || null;
      const b = right.entries.get(key) || null;
      const isSecret = Boolean(a?.classification === 'secret' || b?.classification === 'secret');
      if (isSecret) secretCount += 1;

      let rowStatus = 'consistent';
      let secretState = null;

      if (!a || !b) {
        rowStatus = 'missing';
        missing += 1;
      } else if (isSecret) {
        secretState = a.classification === b.classification && a._fp === b._fp ? 'same' : 'differs';
        if (secretState === 'same') {
          rowStatus = 'consistent';
          identical += 1;
        } else {
          rowStatus = 'value-diff';
          valueDiff += 1;
        }
      } else if (a.type !== b.type) {
        rowStatus = 'type-mismatch';
        typeMismatch += 1;
      } else if (a.value !== b.value) {
        rowStatus = 'value-diff';
        valueDiff += 1;
      } else {
        identical += 1;
      }

      rows.push({ key, a, b, rowStatus, isSecret, secretState });
    }

    const unionCount = Math.max(1, keys.length);
    const score = keys.length === 0 ? 100 : ((identical + 0.5 * valueDiff) / unionCount) * 100;

    return { left, right, rows, identical, valueDiff, typeMismatch, missing, secretCount, score };
  }, [leftText, rightText]);

  const visibleRows = useMemo(() => {
    if (filter === 'drifted') return analysis.rows.filter((r) => r.rowStatus !== 'consistent');
    if (filter === 'secrets') return analysis.rows.filter((r) => r.isSecret);
    return analysis.rows;
  }, [analysis.rows, filter]);

  const tier = analysis.score >= 80 ? 'sev-INFO' : analysis.score >= 50 ? 'sev-MEDIUM' : 'sev-HIGH';

  return (
    <section className="card" aria-label="Instant client-side config diff sandbox">
      <div className="panel-header">
        <div>
          <h2 className="panel-title">Instant Client-Side Config Diff Sandbox</h2>
          <div className="panel-sub">
            Paste any <code>.env</code>, <code>JSON</code>, or <code>YAML</code> pair — runs 100% in browser memory with live secret masking
          </div>
        </div>
        <div className="chips">
          {SANDBOX_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setLeftText(preset.leftText);
                setRightText(preset.rightText);
                setLeftLabel(preset.leftLabel);
                setRightLabel(preset.rightLabel);
              }}
            >
              <Sparkles size={12} /> {preset.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid-2" style={{ marginBottom: '1rem' }}>
        <div className="form-row" style={{ marginBottom: 0 }}>
          <div className="row-between">
            <label htmlFor="sandbox-left">Baseline ({leftLabel})</label>
            <span className="chip mono">{analysis.left.format} · {analysis.left.entries.size} keys</span>
          </div>
          <textarea
            id="sandbox-left"
            className="textarea"
            style={{ minHeight: '150px' }}
            value={leftText}
            onChange={(e) => setLeftText(e.target.value)}
          />
          {analysis.left.error && <div className="alert alert-error">{analysis.left.error}</div>}
        </div>

        <div className="form-row" style={{ marginBottom: 0 }}>
          <div className="row-between">
            <label htmlFor="sandbox-right">Target ({rightLabel})</label>
            <span className="chip mono">{analysis.right.format} · {analysis.right.entries.size} keys</span>
          </div>
          <textarea
            id="sandbox-right"
            className="textarea"
            style={{ minHeight: '150px' }}
            value={rightText}
            onChange={(e) => setRightText(e.target.value)}
          />
          {analysis.right.error && <div className="alert alert-error">{analysis.right.error}</div>}
        </div>
      </div>

      <div role="region" aria-label="Sandbox diff results" className="stack-md">
        <div className="sandbox-score-banner">
          <div className="row-inline" style={{ gap: '0.85rem', flexWrap: 'wrap' }}>
            <SandboxSyncRing score={analysis.score} />
            <div className="stack-sm" style={{ gap: '0.3rem' }}>
              <div className="row-inline" style={{ flexWrap: 'wrap' }}>
                <span className={`sev-badge ${tier}`}>{analysis.score.toFixed(1)}% Sync</span>
                <span className="chip chip-accent row-inline">
                  <Lock size={11} /> {analysis.secretCount} masked secrets
                </span>
              </div>
              <div className="chips">
                <span className="chip">{analysis.identical} same</span>
                <span className="chip">{analysis.valueDiff} diff</span>
                <span className="chip">{analysis.typeMismatch} type</span>
                <span className="chip">{analysis.missing} missing</span>
              </div>
            </div>
          </div>

          <div className="segmented-control" role="group" aria-label="Sandbox filter">
            {[
              { id: 'all', label: 'All keys', count: analysis.rows.length },
              { id: 'drifted', label: 'Drifted', count: analysis.rows.filter((r) => r.rowStatus !== 'consistent').length },
              { id: 'secrets', label: 'Secrets', count: analysis.secretCount }
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                className={`filter-pill ${filter === f.id ? 'active' : ''}`}
                onClick={() => setFilter(f.id)}
              >
                <span>{f.label}</span>
                <span className="tab-badge">{f.count}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="matrix-scroll sandbox-table-scroll">
          <table className="matrix-table">
            <thead>
              <tr>
                <th className="matrix-key-col">Key Path</th>
                <th>{leftLabel}</th>
                <th>{rightLabel}</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={3} className="muted">No keys match the active filter.</td>
                </tr>
              ) : (
                visibleRows.map((row) => (
                  <tr key={row.key} className={`matrix-row row-${row.rowStatus}`}>
                    <td className="matrix-key-col">
                      <div>{row.key}</div>
                      <div className="cell-meta">{row.rowStatus}</div>
                    </td>
                    {[row.a, row.b].map((cell, idx) => {
                      if (!cell) {
                        return (
                          <td key={idx} className="cell-td-missing">
                            <div className="cell-badge cell-missing">
                              <Ban size={12} /> <span>Missing</span>
                            </div>
                          </td>
                        );
                      }
                      if (cell.classification === 'secret') {
                        const secLabel =
                          row.secretState === 'differs'
                            ? 'Secret differs'
                            : row.secretState === 'same'
                              ? 'Secret same'
                              : 'Secret';
                        return (
                          <td key={idx} className="cell-td-secret">
                            <div className="cell-badge cell-secret">
                              <Lock size={12} /> <span>{secLabel}</span>
                            </div>
                            <div className="cell-val">{cell.preview}</div>
                            <div className="cell-meta">secret (len: {cell.length})</div>
                          </td>
                        );
                      }
                      const tdCls =
                        row.rowStatus === 'type-mismatch'
                          ? 'cell-td-type'
                          : row.rowStatus === 'value-diff'
                            ? 'cell-td-diff'
                            : 'cell-td-same';
                      const badgeCls =
                        row.rowStatus === 'type-mismatch'
                          ? 'cell-type'
                          : row.rowStatus === 'value-diff'
                            ? 'cell-diff'
                            : 'cell-same';
                      const BadgeIcon =
                        row.rowStatus === 'type-mismatch'
                          ? AlertTriangle
                          : row.rowStatus === 'value-diff'
                            ? ArrowLeftRight
                            : Check;
                      const badgeText =
                        row.rowStatus === 'type-mismatch'
                          ? 'Type'
                          : row.rowStatus === 'value-diff'
                            ? 'Differs'
                            : 'Same';
                      return (
                        <td key={idx} className={tdCls}>
                          <div className={`cell-badge ${badgeCls}`}>
                            <BadgeIcon size={12} /> <span>{badgeText}</span>
                          </div>
                          <div className="cell-val">{cell.status === 'empty' ? '"" (empty)' : String(cell.value)}</div>
                          <div className="cell-meta">{cell.type}</div>
                        </td>
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
