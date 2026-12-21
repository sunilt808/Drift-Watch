#!/usr/bin/env node
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const crypto = require('crypto');
const YAML = require('yaml');
const { parseConfig } = require('../src/parsers');
const { resolveCanonicalFormat } = require('../src/parsers/detectFormat');
const { flattenConfig } = require('../src/parsers/flatten');
const { parseContractFile } = require('../src/parsers/contractFile');
const { classifyEntry } = require('../src/security/classify');
const { computeFingerprint } = require('../src/security/hmac');
const { maskSecret } = require('../src/security/mask');
const { buildDriftMatrix, compareSnapshotVersions } = require('../src/engine/diff');
const { computeAllPairScores } = require('../src/engine/score');
const { evaluateFindings } = require('../src/engine/rules');
const { evaluateContractRules, evaluateBannedRules } = require('../src/engine/contracts');
const { analyzeSecretRotation } = require('../src/engine/rotation');
const { evaluatePromotionGate } = require('../src/engine/gate');
const { diagnoseAndHealWithGemini } = require('../src/services/ciHealService');
const {
  setNestedValue,
  patchEnvPreservingComments,
  patchYamlPreservingComments
} = require('../src/engine/patchPreserve');

const SEVERITY_RANK = { INFO: 0, LOW: 1, MEDIUM: 2, HIGH: 3 };

const CLI_USAGE = [
  'Usage:',
  '  driftwatch scan --base <file> --target <file...> [--contract <schema.json|.env.example>] [--fail-on high|medium|low|none] [--format table|json|markdown] [--code <dir>] [--help]',
  '  driftwatch heal --base <file> --target <file...> [--contract <schema.json|.env.example>] [--log <file>] [--phase shadow|reruns|pr_only] [--from-plan <heal-plan.json>] [--plan-out <heal-plan.json>] [--allow-keys <k1,k2>] [--apply] [--out <file>] [--format table|json|markdown] [--help]',
  '  driftwatch push --project <id> --env <name> --file <path> --server <url> [--token-env DRIFTWATCH_TOKEN] [--baseline <env>] [--enforce] [--no-dedupe] [--insecure] [--format table|json] [--help]',
  '  driftwatch history --file-a <path> --file-b <path> [--format table|json] [--help]',
  '  driftwatch install-hook [--dir <repoDir>] [--force] [--help]'
].join('\n');

function parseCliArgs(argv) {
  const args = argv.slice(2);
  const cmd = args[0];
  const opts = {
    command: cmd,
    help: cmd === '--help' || cmd === '-h',
    base: null,
    targets: [],
    contract: null,
    failOn: 'high',
    format: 'table',
    codeDir: null,
    logFile: null,
    fromPlan: null,
    planOut: null,
    allowKeys: [],
    phase: process.env.HEAL_PHASE || 'shadow',
    apply: false,
    outFile: null,
    project: null,
    env: null,
    file: null,
    server: null,
    tokenEnv: 'DRIFTWATCH_TOKEN',
    forbiddenTokenFlag: false,
    dedupe: true,
    enforce: false,
    baseline: '',
    insecure: false,
    fileA: null,
    fileB: null,
    force: false,
    hookDir: process.cwd()
  };

  for (let i = 1; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--base' || token === '-b') {
      opts.base = args[++i];
    } else if (token === '--target' || token === '-t') {
      while (i + 1 < args.length && !args[i + 1].startsWith('-')) {
        opts.targets.push(args[++i]);
      }
    } else if (token === '--contract' || token === '-c') {
      opts.contract = args[++i];
    } else if (token === '--fail-on') {
      opts.failOn = String(args[++i] || 'high').toLowerCase();
    } else if (token === '--format' || token === '-f') {
      opts.format = String(args[++i] || 'table').toLowerCase();
    } else if (token === '--code') {
      opts.codeDir = args[++i];
    } else if (token === '--log') {
      opts.logFile = args[++i];
    } else if (token === '--from-plan') {
      opts.fromPlan = args[++i];
    } else if (token === '--plan-out') {
      opts.planOut = args[++i];
    } else if (token === '--allow-keys') {
      opts.allowKeys = String(args[++i] || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (token === '--phase') {
      opts.phase = String(args[++i] || 'shadow').toLowerCase();
    } else if (token === '--apply') {
      opts.apply = true;
    } else if (token === '--out') {
      opts.outFile = args[++i];
    } else if (token === '--project' || token === '-p') {
      opts.project = args[++i];
    } else if (token === '--env' || token === '-e') {
      opts.env = args[++i];
    } else if (token === '--file') {
      opts.file = args[++i];
    } else if (token === '--server' || token === '-s') {
      opts.server = args[++i];
    } else if (token === '--token-env') {
      opts.tokenEnv = args[++i] || 'DRIFTWATCH_TOKEN';
    } else if (token === '--token') {
      opts.forbiddenTokenFlag = true;
      i += 1;
    } else if (token === '--dedupe') {
      opts.dedupe = true;
    } else if (token === '--no-dedupe') {
      opts.dedupe = false;
    } else if (token === '--enforce') {
      opts.enforce = true;
    } else if (token === '--baseline') {
      opts.baseline = String(args[++i] || '');
    } else if (token === '--insecure') {
      opts.insecure = true;
    } else if (token === '--file-a') {
      opts.fileA = args[++i];
    } else if (token === '--file-b') {
      opts.fileB = args[++i];
    } else if (token === '--force') {
      opts.force = true;
    } else if (token === '--dir') {
      opts.hookDir = args[++i] || process.cwd();
    } else if (token === '--help' || token === '-h') {
      opts.help = true;
    }
  }
  return opts;
}

function inferEnvLabel(filePath, used) {
  const base = path.basename(filePath).toLowerCase();
  let label = base.replace(/\.(env|json|ya?ml)$/i, '').replace(/^\.env\.?/, '') || 'env';
  if (label === 'env') label = 'default';
  let candidate = label;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${label}-${n}`;
    n += 1;
  }
  used.add(candidate);
  return candidate;
}

function readPlanFileDecoded(filePath) {
  const buf = fs.readFileSync(path.resolve(filePath));
  let text;
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    text = buf.subarray(3).toString('utf8');
  } else if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    text = buf.subarray(2).toString('utf16le');
  } else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const body = Buffer.from(buf.subarray(2));
    for (let i = 0; i + 1 < body.length; i += 2) {
      const tmp = body[i];
      body[i] = body[i + 1];
      body[i + 1] = tmp;
    }
    text = body.toString('utf16le');
  } else if (buf.length >= 4 && buf[1] === 0 && buf[3] === 0) {
    text = buf.toString('utf16le');
  } else {
    text = buf.toString('utf8');
  }

  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`Invalid JSON in --from-plan file (${err?.name || 'SyntaxError'}).`);
  }
}

function ingestLocalFile(filePath, ephemeralKey, ephemeralPepper) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const format = resolveCanonicalFormat(filePath, raw, { isFilename: true });
  const parsed = parseConfig(raw, format);
  const forcedSecrets = new Set(parsed.forcedSecretKeys || []);
  const flat = flattenConfig(parsed.data, { typeInferred: parsed.typeInferred });
  const warnings = [...parsed.warnings, ...flat.warnings];

  const entries = flat.entries.map((item) => {
    const { classification: detectedClass, flags } = classifyEntry(item.path, item.value, item.type);
    const classification = forcedSecrets.has(item.path) ? 'secret' : detectedClass;
    if (classification === 'secret') {
      const masked = maskSecret(item.value);
      return {
        path: item.path,
        type: item.type,
        typeInferred: item.typeInferred,
        classification,
        fingerprint: computeFingerprint(ephemeralKey, ephemeralPepper, item.path, item.value),
        preview: masked.preview,
        length: masked.length,
        flags: { ...flags, isSecretNamed: flags.isSecretNamed || forcedSecrets.has(item.path) }
      };
    }
    return {
      path: item.path,
      type: item.type,
      typeInferred: item.typeInferred,
      classification,
      value: item.value,
      length: item.value === null ? 0 : String(item.value).length,
      flags
    };
  });

  return { entries, warnings, rawData: parsed.data, rawText: raw, format };
}

function applySafePatchesToTargetFile(
  targetPath,
  rawData,
  format,
  proposedActions,
  allowedKeysSet = null,
  rawText = ''
) {
  const skippedKeys = [];
  const safeActions = (proposedActions || []).filter(
    (a) =>
      a.safeToAutoApply &&
      typeof a.key === 'string' &&
      !classifyEntry(a.key, a.after, typeof a.after).flags.isSecretNamed &&
      classifyEntry(a.key, a.after, typeof a.after).classification !== 'secret'
  );
  if (safeActions.length === 0 || (format !== 'json' && format !== 'yaml' && format !== 'env')) {
    return { applied: 0, outputPath: targetPath, skippedKeys };
  }

  const nextObj = structuredClone(rawData || {});
  const envUpdates = {};
  const yamlUpdates = [];
  let applied = 0;

  for (const act of safeActions) {
    if (allowedKeysSet && allowedKeysSet.size > 0 && !allowedKeysSet.has(act.key)) {
      skippedKeys.push({ key: act.key, reason: 'Excluded by patchable key allowlist.' });
      continue;
    }
    if (format === 'env') {
      if (act.key.includes('.') || act.key.includes('[')) {
        skippedKeys.push({ key: act.key, reason: 'Nested path cannot be written to flat .env format.' });
        continue;
      }
      nextObj[act.key] = act.after;
      envUpdates[act.key] = act.after;
      applied += 1;
      continue;
    }

    try {
      setNestedValue(nextObj, act.key, act.after);
      yamlUpdates.push({ key: act.key, value: act.after });
      applied += 1;
    } catch (err) {
      skippedKeys.push({ key: act.key, reason: err.message });
    }
  }

  if (applied === 0) {
    return { applied: 0, outputPath: targetPath, skippedKeys };
  }

  let serialized;
  if (format === 'json') {
    serialized = `${JSON.stringify(nextObj, null, 2)}\n`;
  } else if (format === 'yaml') {
    serialized = rawText ? patchYamlPreservingComments(rawText, yamlUpdates) : YAML.stringify(nextObj);
  } else {
    serialized = rawText
      ? patchEnvPreservingComments(rawText, envUpdates)
      : `${Object.entries(nextObj)
          .map(([k, v]) => `${k}=${v === null ? '' : String(v)}`)
          .join('\n')}\n`;
  }

  fs.writeFileSync(targetPath, serialized, 'utf8');
  return { applied, outputPath: targetPath, skippedKeys };
}

function formatScanOutput(result, format) {
  if (format === 'json') {
    return JSON.stringify(result, null, 2);
  }
  if (format === 'markdown') {
    const icon = result.gatePassed ? '✅ PASSED' : '❌ BLOCKED';
    const lines = [
      `## DriftWatch PR Gate: ${icon}`,
      '',
      `**Environments:** ${result.environments.join(', ')} | **Fail threshold:** \`${result.failOn.toUpperCase()}\``,
      '',
      '| Pair | Sync Score | Identical | Diff | Type Mismatch | Missing |',
      '|---|---:|---:|---:|---:|---:|',
      ...result.scores.map(
        (s) =>
          `| ${s.pair} | ${s.score.toFixed(1)}% | ${s.identicalCount} | ${s.diffCount} | ${s.mismatchCount} | ${s.missingCount} |`
      ),
      '',
      `### Findings (${result.findings.length})`,
      ...(result.findings.length === 0
        ? ['- Zero findings detected.']
        : result.findings.map(
            (f) => `- **[${f.severity}] \`${f.key}\`** (${f.environments.join(', ')}): ${f.message}`
          )),
      ...(result.warnings.length > 0
        ? ['', '### Parse Warnings', ...result.warnings.map((w) => `- ${w}`)]
        : [])
    ];
    return lines.join('\n');
  }

  const lines = [
    `DriftWatch Scan (${result.environments.join(' vs ')}) — Gate: ${result.gatePassed ? 'PASSED' : 'BLOCKED'} (fail-on=${result.failOn})`,
    '------------------------------------------------------------------------',
    ...result.scores.map(
      (s) =>
        `Sync Score [${s.pair}]: ${s.score.toFixed(1)}% (${s.identicalCount} same, ${s.diffCount} diff, ${s.mismatchCount} type, ${s.missingCount} missing)`
    ),
    `Matrix: ${result.summary.totalKeys} keys (${result.summary.consistent} consistent, ${result.summary.valueDiff} diff, ${result.summary.typeMismatch} type, ${result.summary.missing} missing)`
  ];
  if (result.findings.length > 0) {
    lines.push('Findings:');
    for (const f of result.findings) {
      lines.push(`  [${f.severity}] ${f.ruleId} (${f.key} @ ${f.environments.join(',')}): ${f.message}`);
    }
  }
  if (result.warnings.length > 0) {
    lines.push('Warnings:');
    for (const w of result.warnings) {
      lines.push(`  [WARN] ${w}`);
    }
  }
  return lines.join('\n');
}

function formatHealOutput(plan, appliedSummary, format) {
  if (format === 'json') {
    return JSON.stringify({ ...plan, appliedSummary }, null, 2);
  }
  if (format === 'markdown') {
    const lines = [
      `## DriftWatch AI Self-Healer (${plan.mode})`,
      '',
      `- **Decision:** \`${plan.decision || 'COMMENT_TICKET_ONLY'}\` (Category: \`${plan.category || 'config_drift'}\`, Risk: \`${plan.risk || 'medium'}\`)`,
      `- **Policy Note:** ${plan.decisionReason || 'Human verification required.'}`,
      `- **Root Cause:** ${plan.rootCause}`,
      `- **Confidence:** \`${plan.confidence}\` (${plan.confidenceScore ?? 'n/a'}) | **Sync Score:** ${plan.verification.beforeScore.toFixed(1)}% → **${plan.verification.afterScore.toFixed(1)}%** (+${plan.verification.delta.toFixed(1)}%)`,
      ...(appliedSummary?.applied
        ? [`- **Auto-Applied Non-Secret Fixes:** ${appliedSummary.applied} key(s) written to \`${appliedSummary.outputPath}\``]
        : appliedSummary?.skippedReason
          ? [`- **Auto-Apply Skipped:** ${appliedSummary.skippedReason}`]
          : []),
      ...(plan.auditHashes
        ? [
            `- **Audit Hashes:** prompt=\`${plan.auditHashes.promptHash.slice(0, 12)}\`, response=\`${plan.auditHashes.responseHash.slice(0, 12)}\``
          ]
        : []),
      '',
      '### Proposed Actions',
      ...plan.proposedActions.map(
        (a) =>
          `- **\`${a.key}\`** (\`${a.action}\`, ${a.safeToAutoApply ? 'auto-safe' : 'human/secret required'}): ${a.reason}`
      )
    ];
    return lines.join('\n');
  }
  return [
    `DriftWatch Self-Healer (${plan.mode})`,
    `Decision: ${plan.decision || 'COMMENT_TICKET_ONLY'} [${plan.category || 'config_drift'} / risk=${plan.risk || 'medium'}]`,
    `Decision Reason: ${plan.decisionReason || 'Human verification required.'}`,
    `Root Cause: ${plan.rootCause}`,
    `Projected Sync Score: ${plan.verification.beforeScore.toFixed(1)}% -> ${plan.verification.afterScore.toFixed(1)}%`,
    ...(appliedSummary?.skippedReason ? [`Auto-Apply Skipped: ${appliedSummary.skippedReason}`] : []),
    ...plan.proposedActions.map(
      (a) => `  - ${a.key} [${a.action}] (${a.safeToAutoApply ? 'AUTO-SAFE' : 'MANUAL'}): ${a.reason}`
    )
  ].join('\n');
}

function runScanSync(opts, ephemeralKey, ephemeralPepper) {
  const files = [...(opts.base ? [opts.base] : []), ...opts.targets];
  const usedNames = new Set();
  const environments = [];
  const entriesByEnv = {};
  const ingestedMap = {};
  const warnings = [];

  for (const filePath of files) {
    const envName = inferEnvLabel(filePath, usedNames);
    environments.push(envName);
    const resolved = path.resolve(filePath);
    const ingested = ingestLocalFile(resolved, ephemeralKey, ephemeralPepper);
    entriesByEnv[envName] = ingested.entries;
    ingestedMap[envName] = { ...ingested, resolvedPath: resolved };
    for (const w of ingested.warnings) {
      warnings.push(`[${envName}] ${w}`);
    }
  }

  let contractRules = [];
  let bannedRules = [];
  let patchableKeys = [];
  if (opts.contract) {
    const contractPath = path.resolve(opts.contract);
    const rawContract = fs.readFileSync(contractPath, 'utf8');
    const kind = path.basename(contractPath).toLowerCase().endsWith('.json')
      ? 'schema'
      : 'env-example';
    const parsedContract = parseContractFile(rawContract, kind);
    contractRules = parsedContract.contractRules;
    bannedRules = parsedContract.bannedRules;
    patchableKeys = parsedContract.patchableKeys || [];
  }

  const matrix = buildDriftMatrix(entriesByEnv, environments);
  const scores = computeAllPairScores(entriesByEnv, environments);
  const contractFindings = evaluateContractRules(entriesByEnv, environments, contractRules);
  const bannedFindings = evaluateBannedRules(entriesByEnv, environments, bannedRules);

  let codeFindings = [];
  if (opts.codeDir) {
    const { scanCodeDirectory } = require('../src/engine/codeScan');
    const scanRes = scanCodeDirectory(path.resolve(opts.codeDir), entriesByEnv, environments);
    codeFindings = scanRes.findings;
  }

  const rotationSnapshots = environments.map((env) => ({
    environment: env,
    version: 1,
    createdAt: new Date(),
    entries: entriesByEnv[env]
  }));
  const rotation = analyzeSecretRotation(rotationSnapshots);

  const { findings, severityCounts } = evaluateFindings({
    rows: matrix.rows,
    entriesByEnv,
    environments,
    extraFindings: [...contractFindings, ...bannedFindings, ...codeFindings, ...rotation.findings]
  });

  const threshold = SEVERITY_RANK[opts.failOn.toUpperCase()];
  const gatePassed =
    opts.failOn === 'none' || threshold === undefined
      ? true
      : !findings.some((f) => (SEVERITY_RANK[f.severity] ?? 0) >= threshold);

  return {
    gatePassed,
    failOn: opts.failOn,
    environments,
    entriesByEnv,
    ingestedMap,
    patchableKeys,
    summary: { ...matrix.counts, severityCounts },
    scores,
    findings,
    warnings
  };
}

function resolveCombinedAllowlist(opts, scanRes) {
  const combined = new Set([...(scanRes.patchableKeys || []), ...(opts.allowKeys || [])]);
  return combined.size > 0 ? combined : null;
}

const HOOK_MARKER = '# DRIFTWATCH_PRE_COMMIT_HOOK_V1';

function sendJsonRequest(urlObj, payload, { token = '', insecure = false } = {}) {
  const isHttps = urlObj.protocol === 'https:';
  const transport = isHttps ? https : http;
  const serializedBody = JSON.stringify(payload);

  const headers = {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(serializedBody, 'utf8')
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  return new Promise((resolve, reject) => {
    const req = transport.request(
      {
        hostname: urlObj.hostname,
        port: urlObj.port || (isHttps ? 443 : 80),
        path: `${urlObj.pathname}${urlObj.search}`,
        method: 'POST',
        headers,
        timeout: 15000,
        ...(isHttps ? { rejectUnauthorized: !insecure } : {})
      },
      (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let body = null;
          if (raw) {
            try {
              body = JSON.parse(raw);
            } catch {
              body = null;
            }
          }
          resolve({ status: res.statusCode || 0, body });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Request timed out after 15s.')));
    req.on('error', reject);
    req.write(serializedBody);
    req.end();
  });
}

async function runPushCommand(opts, io) {
  if (opts.forbiddenTokenFlag) {
    io.err('Error: Do not pass raw --token on CLI; set an env var and use --token-env <VAR>.');
    return 2;
  }
  if (!opts.project || !opts.env || !opts.file || !opts.server) {
    io.err('Error: push requires --project <id>, --env <name>, --file <path>, and --server <url>.');
    return 2;
  }

  let serverUrl;
  try {
    serverUrl = new URL(opts.server);
    if (serverUrl.protocol !== 'http:' && serverUrl.protocol !== 'https:') {
      throw new Error('Only http:// and https:// server URLs are supported.');
    }
  } catch (err) {
    io.err(`Error: Invalid --server URL (${err.message}).`);
    return 2;
  }

  if (opts.insecure && serverUrl.protocol === 'https:') {
    io.err('[WARN] TLS certificate verification disabled via --insecure.');
  }

  const resolvedFile = path.resolve(opts.file);
  if (!fs.existsSync(resolvedFile)) {
    io.err(`Error: Config file not found: ${resolvedFile}`);
    return 2;
  }

  const rawContent = fs.readFileSync(resolvedFile, 'utf8');
  const format = resolveCanonicalFormat(resolvedFile, rawContent, { isFilename: true });
  const envVarName = opts.tokenEnv || 'DRIFTWATCH_TOKEN';
  const token = String(process.env[envVarName] || '').trim();

  const qs = new URLSearchParams();
  if (opts.dedupe) qs.set('dedupe', 'true');
  if (opts.enforce) qs.set('enforce', 'true');
  if (opts.baseline) qs.set('baseline', opts.baseline);
  const basePath = serverUrl.pathname.replace(/\/+$/, '');
  serverUrl.pathname = `${basePath}/api/projects/${encodeURIComponent(opts.project)}/snapshots`;
  serverUrl.search = qs.toString() ? `?${qs.toString()}` : '';

  try {
    const resp = await sendJsonRequest(
      serverUrl,
      { environment: opts.env, format, content: rawContent },
      { token, insecure: opts.insecure }
    );

    const safeOut = {
      status: resp.status,
      projectId: opts.project,
      environment: opts.env,
      version: resp.body?.snapshot?.version ?? resp.body?.error?.details?.snapshot?.version ?? null,
      deduplicated: Boolean(resp.body?.deduplicated ?? resp.body?.error?.details?.deduplicated),
      score: resp.body?.score ?? resp.body?.error?.details?.score ?? null,
      gateVerdict: resp.body?.gateVerdict ?? resp.body?.error?.details?.gateVerdict ?? null
    };

    if (resp.status === 422 && resp.body?.error?.code === 'GATE_BLOCKED') {
      io.out(
        opts.format === 'json'
          ? JSON.stringify({ ...safeOut, gateBlocked: true }, null, 2)
          : `DriftWatch Push: saved ${opts.env} v${safeOut.version ?? '?'} — Promotion Gate BLOCKED (score=${safeOut.score?.score ?? 'n/a'}%).`
      );
      return 1;
    }

    if (resp.status < 200 || resp.status >= 300) {
      io.err(
        `DriftWatch push failed: HTTP ${resp.status} (${resp.body?.error?.code || 'ERROR'}): ${resp.body?.error?.message || 'Request rejected.'}`
      );
      return 2;
    }

    if (opts.format === 'json') {
      io.out(JSON.stringify(safeOut, null, 2));
    } else {
      const scoreText = safeOut.score ? `${safeOut.score.score.toFixed(1)}% vs ${safeOut.score.baseline}` : 'n/a';
      io.out(
        `DriftWatch Push: ${opts.env} v${safeOut.version} (${safeOut.deduplicated ? 'deduplicated' : 'created'}) | Sync=${scoreText} | Gate=${safeOut.gateVerdict?.status || 'UNKNOWN'}`
      );
    }

    if (opts.enforce && safeOut.gateVerdict?.status === 'BLOCKED') {
      return 1;
    }
    return 0;
  } catch (err) {
    io.err(`DriftWatch push network/TLS error: ${err.message}`);
    return 2;
  }
}

function runHistoryCommand(opts, io) {
  if (!opts.fileA || !opts.fileB) {
    io.err('Error: history requires --file-a <path> and --file-b <path>.');
    return 2;
  }
  const pathA = path.resolve(opts.fileA);
  const pathB = path.resolve(opts.fileB);
  if (!fs.existsSync(pathA) || !fs.existsSync(pathB)) {
    io.err('Error: One or both history files do not exist.');
    return 2;
  }
  const ephemeralKey = crypto.randomBytes(16).toString('hex');
  const ephemeralPepper = crypto.randomBytes(32).toString('hex');
  const snapA = ingestLocalFile(pathA, ephemeralKey, ephemeralPepper);
  const snapB = ingestLocalFile(pathB, ephemeralKey, ephemeralPepper);

  const cmp = compareSnapshotVersions(
    { environment: path.basename(pathA), version: 1, entries: snapA.entries },
    { environment: path.basename(pathB), version: 2, entries: snapB.entries }
  );
  const safeChanges = cmp.changes.map((c) => ({
    key: c.key,
    changeType: c.changeType,
    isSecret: c.isSecret,
    before: c.before?.classification === 'secret' ? c.before.preview || '••••' : c.before?.value ?? null,
    after: c.after?.classification === 'secret' ? c.after.preview || '••••' : c.after?.value ?? null
  }));
  const payload = {
    fromFile: path.basename(pathA),
    toFile: path.basename(pathB),
    counts: cmp.counts,
    changes: safeChanges
  };

  if (opts.format === 'json') {
    io.out(JSON.stringify(payload, null, 2));
  } else {
    io.out(
      `DriftWatch History (${payload.fromFile} -> ${payload.toFile}): +${cmp.counts.added} added, ~${cmp.counts.modified} changed, -${cmp.counts.removed} removed`
    );
    for (const c of safeChanges) {
      io.out(`  [${c.changeType.toUpperCase()}] ${c.key}: ${c.before} -> ${c.after}`);
    }
  }
  return 0;
}

function runInstallHookCommand(opts, io) {
  const repoRoot = path.resolve(opts.hookDir || process.cwd());
  const gitDir = path.join(repoRoot, '.git');
  if (!fs.existsSync(gitDir)) {
    io.err(`Error: Not a git repository root (${repoRoot}).`);
    return 2;
  }
  const hooksDir = path.join(gitDir, 'hooks');
  fs.mkdirSync(hooksDir, { recursive: true });
  const hookPath = path.join(hooksDir, 'pre-commit');

  if (fs.existsSync(hookPath)) {
    const existing = fs.readFileSync(hookPath, 'utf8');
    if (!existing.includes(HOOK_MARKER) && !opts.force) {
      io.err(
        `Refusing to overwrite foreign pre-commit hook at ${hookPath} without --force.`
      );
      return 2;
    }
  }

  const hookScript = [
    '#!/bin/sh',
    HOOK_MARKER,
    '# Verify staged config files before commit (bypass intentionally with git commit --no-verify)',
    'STAGED=$(git diff --cached --name-only --diff-filter=ACMR | grep -E "(\\.env(\\..*)?$|\\.(json|ya?ml)$)" || true)',
    'if [ -z "$STAGED" ]; then',
    '  exit 0',
    'fi',
    'if [ -f sample-data/staging.yaml ] && [ -f sample-data/prod.json ] && [ -f backend/bin/driftwatch.js ]; then',
    '  echo "DriftWatch pre-commit: staged config change detected; running scan..."',
    '  node backend/bin/driftwatch.js scan --base sample-data/staging.yaml --target sample-data/prod.json --fail-on high || {',
    '    echo "Commit blocked by DriftWatch HIGH drift check. Re-run with --no-verify to bypass intentionally."',
    '    exit 1',
    '  }',
    'fi',
    'exit 0',
    ''
  ].join('\n');

  fs.writeFileSync(hookPath, hookScript, 'utf8');
  try {
    fs.chmodSync(hookPath, 0o755);
  } catch {
    // chmod is best-effort on Windows filesystems
  }
  io.out(`Installed DriftWatch pre-commit hook at ${hookPath}`);
  return 0;
}

async function runCliAsync(argv = process.argv, io = { out: console.log, err: console.error }) {
  const opts = parseCliArgs(argv);

  if (!opts.help && opts.command === 'push') {
    return runPushCommand(opts, io);
  }
  if (!opts.help && opts.command === 'history') {
    return runHistoryCommand(opts, io);
  }
  if (!opts.help && opts.command === 'install-hook') {
    return runInstallHookCommand(opts, io);
  }

  // Support --from-plan without requiring --base/--target when formatting a previously computed plan
  if (!opts.help && opts.command === 'heal' && opts.fromPlan && !opts.apply && !opts.base && opts.targets.length === 0) {
    try {
      const savedPlan = readPlanFileDecoded(opts.fromPlan);
      io.out(formatHealOutput(savedPlan, savedPlan.appliedSummary || null, opts.format));
      return 0;
    } catch (err) {
      io.err(`DriftWatch error reading --from-plan: ${err.message}`);
      return 2;
    }
  }

  if (
    opts.help ||
    (opts.command !== 'scan' && opts.command !== 'heal') ||
    (!opts.base && opts.targets.length < 2)
  ) {
    io.out(CLI_USAGE);
    return opts.help ? 0 : 2;
  }

  const files = [...(opts.base ? [opts.base] : []), ...opts.targets];
  if (files.length < 2) {
    io.err('Error: Provide at least 2 config files (--base and --target).');
    return 2;
  }

  const ephemeralKey = crypto.randomBytes(16).toString('hex');
  const ephemeralPepper = crypto.randomBytes(32).toString('hex');

  try {
    const scanRes = runScanSync(opts, ephemeralKey, ephemeralPepper);

    if (opts.command === 'scan') {
      const outputPayload = {
        gatePassed: scanRes.gatePassed,
        failOn: scanRes.failOn,
        environments: scanRes.environments,
        summary: scanRes.summary,
        scores: scanRes.scores,
        findings: scanRes.findings,
        warnings: scanRes.warnings
      };
      io.out(formatScanOutput(outputPayload, opts.format));
      return scanRes.gatePassed ? 0 : 1;
    }

    const baseEnv = scanRes.environments[0];
    const targetEnvs = scanRes.environments.slice(1);
    if (opts.outFile && targetEnvs.length > 1) {
      io.err('Error: --out can only be specified when healing a single target file.');
      return 2;
    }

    const healPhase = opts.phase || 'shadow';
    const allowlistSet = resolveCombinedAllowlist(opts, scanRes);
    const savedPlanRoot = opts.fromPlan ? readPlanFileDecoded(opts.fromPlan) : null;

    const rawFailureLog = opts.logFile ? fs.readFileSync(path.resolve(opts.logFile), 'utf8') : '';
    const targetPlans = [];
    const modifiedFiles = [];

    for (const targetEnv of targetEnvs) {
      let plan;
      if (savedPlanRoot) {
        plan =
          Array.isArray(savedPlanRoot.targetPlans)
            ? savedPlanRoot.targetPlans.find((tp) => tp.targetEnv === targetEnv) || savedPlanRoot.targetPlans[0]
            : savedPlanRoot;
      } else {
        const gateResult = evaluatePromotionGate({
          targetEnv,
          baselineEnv: baseEnv,
          targetEntries: scanRes.entriesByEnv[targetEnv],
          baselineEntries: scanRes.entriesByEnv[baseEnv],
          findings: scanRes.findings
        });

        plan = await diagnoseAndHealWithGemini({
          targetEnv,
          baselineEnv: baseEnv,
          targetEntries: scanRes.entriesByEnv[targetEnv],
          baselineEntries: scanRes.entriesByEnv[baseEnv],
          findings: scanRes.findings,
          gateResult,
          rawFailureLog,
          geminiApiKey: process.env.GEMINI_API_KEY || '',
          geminiModel: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite'
        });
      }

      let appliedSummary = null;
      if (opts.apply) {
        if (healPhase !== 'pr_only') {
          appliedSummary = {
            applied: 0,
            outputPath: null,
            skippedKeys: [],
            skippedReason: `Phase "${healPhase}" disables code modifications.`
          };
        } else if (plan.decision !== 'SAFE_AUTOFIX_PR' || !plan.canAutoFix) {
          appliedSummary = {
            applied: 0,
            outputPath: null,
            skippedKeys: [],
            skippedReason: `Decision "${plan.decision}" forbids automatic patch writes.`
          };
        } else {
          const targetMeta = scanRes.ingestedMap[targetEnv];
          const outPath = opts.outFile ? path.resolve(opts.outFile) : targetMeta.resolvedPath;
          appliedSummary = applySafePatchesToTargetFile(
            outPath,
            targetMeta.rawData,
            targetMeta.format,
            plan.proposedActions,
            allowlistSet,
            targetMeta.rawText
          );
          if (appliedSummary.applied > 0) {
            modifiedFiles.push(appliedSummary.outputPath);
          }
        }
      }

      targetPlans.push({ ...plan, targetEnv, appliedSummary });
    }

    if (targetPlans.length === 1) {
      const only = targetPlans[0];
      if (opts.planOut) {
        const planPayload = { ...only, ...(only.appliedSummary ? { appliedSummary: only.appliedSummary } : {}) };
        fs.writeFileSync(path.resolve(opts.planOut), `${JSON.stringify(planPayload, null, 2)}\n`, 'utf8');
      }
      io.out(formatHealOutput(only, only.appliedSummary, opts.format));
      return 0;
    }

    // Multi-target aggregate plan
    const allActions = targetPlans.flatMap((tp) =>
      (tp.proposedActions || []).map((a) => ({ ...a, targetEnv: tp.targetEnv }))
    );
    const anyTicketOnly = targetPlans.some((tp) => tp.decision === 'COMMENT_TICKET_ONLY');
    const anySafeFix = targetPlans.some((tp) => tp.decision === 'SAFE_AUTOFIX_PR' && tp.canAutoFix);
    const aggregateDecision = anyTicketOnly
      ? 'COMMENT_TICKET_ONLY'
      : anySafeFix
        ? 'SAFE_AUTOFIX_PR'
        : targetPlans[0].decision;

    const aggregatePlan = {
      ...targetPlans[0],
      decision: aggregateDecision,
      canAutoFix: targetPlans.every((tp) => tp.canAutoFix),
      rootCause: targetPlans.map((tp) => `[${tp.targetEnv}] ${tp.rootCause}`).join(' | '),
      proposedActions: allActions,
      targetPlans,
      modifiedFiles
    };
    const totalApplied = targetPlans.reduce((sum, tp) => sum + (tp.appliedSummary?.applied || 0), 0);
    const aggSummary = opts.apply
      ? {
          applied: totalApplied,
          outputPath: modifiedFiles.join(', ') || null,
          modifiedFiles,
          skippedReason:
            totalApplied === 0 ? targetPlans.map((tp) => tp.appliedSummary?.skippedReason).filter(Boolean).join('; ') : ''
        }
      : null;

    if (opts.planOut) {
      const planPayload = { ...aggregatePlan, ...(aggSummary ? { appliedSummary: aggSummary } : {}) };
      fs.writeFileSync(path.resolve(opts.planOut), `${JSON.stringify(planPayload, null, 2)}\n`, 'utf8');
    }
    io.out(formatHealOutput(aggregatePlan, aggSummary, opts.format));
    return 0;
  } catch (err) {
    io.err(`DriftWatch error: ${err.message}`);
    return 2;
  }
}

function runCli(argv = process.argv, io = { out: console.log, err: console.error }) {
  const opts = parseCliArgs(argv);
  if (
    opts.help ||
    opts.command !== 'scan' ||
    (!opts.base && opts.targets.length < 2)
  ) {
    if (opts.command === 'heal') {
      return runCliAsync(argv, io);
    }
    io.out(CLI_USAGE);
    return opts.help ? 0 : 2;
  }

  const ephemeralKey = crypto.randomBytes(16).toString('hex');
  const ephemeralPepper = crypto.randomBytes(32).toString('hex');

  try {
    const scanRes = runScanSync(opts, ephemeralKey, ephemeralPepper);
    const outputPayload = {
      gatePassed: scanRes.gatePassed,
      failOn: scanRes.failOn,
      environments: scanRes.environments,
      summary: scanRes.summary,
      scores: scanRes.scores,
      findings: scanRes.findings,
      warnings: scanRes.warnings
    };
    io.out(formatScanOutput(outputPayload, opts.format));
    return scanRes.gatePassed ? 0 : 1;
  } catch (err) {
    io.err(`DriftWatch scan error: ${err.message}`);
    return 2;
  }
}

if (require.main === module) {
  runCliAsync(process.argv).then((code) => {
    process.exitCode = code;
  });
}

module.exports = {
  runCli,
  runCliAsync,
  parseCliArgs
};
