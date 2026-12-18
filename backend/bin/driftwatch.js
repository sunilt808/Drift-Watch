#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const YAML = require('yaml');
const { parseConfig } = require('../src/parsers');
const { detectFormatFromFilename } = require('../src/parsers/detectFormat');
const { flattenConfig } = require('../src/parsers/flatten');
const { parseContractFile } = require('../src/parsers/contractFile');
const { classifyEntry } = require('../src/security/classify');
const { computeFingerprint } = require('../src/security/hmac');
const { maskSecret } = require('../src/security/mask');
const { buildDriftMatrix } = require('../src/engine/diff');
const { computeAllPairScores } = require('../src/engine/score');
const { evaluateFindings } = require('../src/engine/rules');
const { evaluateContractRules, evaluateBannedRules } = require('../src/engine/contracts');
const { evaluatePromotionGate } = require('../src/engine/gate');
const { diagnoseAndHealWithGemini } = require('../src/services/ciHealService');

const SEVERITY_RANK = { INFO: 0, LOW: 1, MEDIUM: 2, HIGH: 3 };
const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_PATH_RE = /^[A-Za-z0-9_-]+(?:\[\d+\])*(?:\.[A-Za-z0-9_-]+(?:\[\d+\])*)*$/;

const CLI_USAGE = [
  'Usage:',
  '  driftwatch scan --base <file> --target <file...> [--contract <schema.json|.env.example>] [--fail-on high|medium|low|none] [--format table|json|markdown] [--code <dir>] [--help]',
  '  driftwatch heal --base <file> --target <file...> [--contract <schema.json|.env.example>] [--log <file>] [--phase shadow|reruns|pr_only] [--from-plan <heal-plan.json>] [--allow-keys <k1,k2>] [--apply] [--out <file>] [--format table|json|markdown] [--help]'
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
    allowKeys: [],
    phase: process.env.HEAL_PHASE || 'shadow',
    apply: false,
    outFile: null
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

function ingestLocalFile(filePath, ephemeralKey, ephemeralPepper) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const detected = detectFormatFromFilename(filePath);
  const format =
    detected === 'yaml' && /^kind:\s*(?:ConfigMap|Secret)\b/m.test(raw) ? 'k8s' : detected;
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

  return { entries, warnings, rawData: parsed.data, format };
}

function parsePathSegments(keyPath) {
  if (typeof keyPath !== 'string' || !VALID_PATH_RE.test(keyPath)) {
    throw new Error(`Invalid key path syntax "${keyPath}".`);
  }
  const segments = [];
  const tokenRe = /([^.[\]]+)|\[(\d+)\]/g;
  let match;
  while ((match = tokenRe.exec(keyPath)) !== null) {
    if (match[1] !== undefined) {
      if (FORBIDDEN_PATH_SEGMENTS.has(match[1])) {
        throw new Error(`Unsafe path segment "${match[1]}" rejected.`);
      }
      segments.push(match[1]);
    } else if (match[2] !== undefined) {
      segments.push(Number(match[2]));
    }
  }
  return segments;
}

function setNestedValue(rootObj, keyPath, value) {
  const segments = parsePathSegments(keyPath);
  let cursor = rootObj;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    const nextSeg = segments[i + 1];
    if (typeof seg === 'number') {
      if (!Array.isArray(cursor)) {
        throw new Error(`Expected array before index [${seg}] in "${keyPath}".`);
      }
      if (cursor[seg] === null || cursor[seg] === undefined || typeof cursor[seg] !== 'object') {
        cursor[seg] = typeof nextSeg === 'number' ? [] : {};
      }
      cursor = cursor[seg];
    } else {
      if (
        !Object.prototype.hasOwnProperty.call(cursor, seg) ||
        cursor[seg] === null ||
        cursor[seg] === undefined ||
        typeof cursor[seg] !== 'object'
      ) {
        cursor[seg] = typeof nextSeg === 'number' ? [] : {};
      }
      cursor = cursor[seg];
    }
  }
  const leaf = segments[segments.length - 1];
  cursor[leaf] = value;
}

function applySafePatchesToTargetFile(
  targetPath,
  rawData,
  format,
  proposedActions,
  allowedKeysSet = null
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
      applied += 1;
      continue;
    }

    try {
      setNestedValue(nextObj, act.key, act.after);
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
    serialized = YAML.stringify(nextObj);
  } else {
    serialized = `${Object.entries(nextObj)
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

  const { findings, severityCounts } = evaluateFindings({
    rows: matrix.rows,
    entriesByEnv,
    environments,
    extraFindings: [...contractFindings, ...bannedFindings, ...codeFindings]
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

async function runCliAsync(argv = process.argv, io = { out: console.log, err: console.error }) {
  const opts = parseCliArgs(argv);

  // Support --from-plan without requiring --base/--target when formatting a previously computed plan
  if (!opts.help && opts.command === 'heal' && opts.fromPlan && !opts.apply && !opts.base && opts.targets.length === 0) {
    try {
      const savedPlan = JSON.parse(fs.readFileSync(path.resolve(opts.fromPlan), 'utf8'));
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
    const savedPlanRoot = opts.fromPlan
      ? JSON.parse(fs.readFileSync(path.resolve(opts.fromPlan), 'utf8'))
      : null;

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
          geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash'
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
            allowlistSet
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
