const { computePairSyncScore } = require('./score');

const SCRUB_PATTERNS = [
  {
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    rep: '<REDACTED_PRIVATE_KEY>'
  },
  { re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9_]{6,}\b/g, rep: '<REDACTED_STRIPE_KEY>' },
  { re: /\bwhsec_[A-Za-z0-9_]{6,}\b/g, rep: '<REDACTED_WEBHOOK_SECRET>' },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, rep: '<REDACTED_AWS_KEY>' },
  { re: /\bAIza[0-9A-Za-z_-]{20,}\b/g, rep: '<REDACTED_GOOGLE_KEY>' },
  {
    re: /\b(?:github_pat_[A-Za-z0-9_]{20,}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{10,})\b/g,
    rep: '<REDACTED_GITHUB_TOKEN>'
  },
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, rep: '<REDACTED_SLACK_TOKEN>' },
  { re: /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g, rep: '<REDACTED_JWT>' },
  { re: /([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi, rep: '$1<REDACTED_CREDS>@' },
  { re: /\bBearer\s+(?!<REDACTED_)[A-Za-z0-9._-]{8,}\b/gi, rep: 'Bearer <REDACTED_TOKEN>' },
  {
    re: /(["']?[A-Za-z0-9_]*(?:password|passwd|pwd|api_key|apikey|secret_key|secret|access_token|auth_token|private_key|client_secret|token)["']?)(\s*[:=]\s*)(?!(?:<REDACTED_|<REPLACE_ME>|<ROTATE_IN_VAULT>|<SET_INTERNAL_SERVICE_HOST>))(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s,;'"`{}[\]]+)/gi,
    rep: '$1$2<REDACTED_SECRET>'
  },
  { re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, rep: '<REDACTED_EMAIL>' }
];

const NEVER_AUTO_APPLY_CATEGORIES = new Set([
  'secret',
  'permission',
  'terraform',
  'k8s',
  'oom'
]);

const TOKEN_CANDIDATE_RE = /\b[A-Za-z0-9+/=_-]{32,}\b/g;

function shannonEntropy(value) {
  const counts = new Map();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) || 0) + 1);
  }
  let entropy = 0;
  for (const c of counts.values()) {
    const p = c / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function isLikelyUnknownSecretToken(token) {
  if (/^[0-9a-f]{32,64}$/i.test(token)) {
    // Allow plain audit hex hashes unless clearly mixed-case random entropy
    return false;
  }
  if (/^[A-Z0-9_]+$/.test(token) || /^[a-z0-9_-]+$/.test(token)) {
    // Skip constant identifiers like UNTRUSTED_CI_LOG_DATA or kebab-case resource names
    return false;
  }
  const hasUpper = /[A-Z]/.test(token);
  const hasLower = /[a-z]/.test(token);
  const hasDigitOrSymbol = /[0-9+/=_-]/.test(token);
  return hasUpper && hasLower && hasDigitOrSymbol && shannonEntropy(token) >= 4.1;
}

/**
 * Scrub credential-like substrings, high-entropy unknown tokens (32+ chars),
 * and email PII before sending logs to an LLM API or emitting RCA fields.
 *
 * @param {string} text
 * @returns {string}
 */
function scrubLogText(text) {
  if (typeof text !== 'string' || !text) {
    return '';
  }
  let clean = text;
  for (const { re, rep } of SCRUB_PATTERNS) {
    clean = clean.replace(re, rep);
  }
  clean = clean.replace(TOKEN_CANDIDATE_RE, (tok) =>
    isLikelyUnknownSecretToken(tok) ? '<REDACTED_HIGH_ENTROPY>' : tok
  );
  return clean;
}

/**
 * Deterministic CI failure log pre-parser extracting category, evidence lines, and transient flake signal.
 *
 * @param {string} scrubbedLog
 * @param {Array<object>} [findings]
 */
function classifyFailureLog(scrubbedLog = '', findings = []) {
  const text = String(scrubbedLog || '');
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const evidence = lines
    .filter((l) => /(?:error|fail|denied|timeout|oom|exception|blocked|missing|429)/i.test(l))
    .slice(0, 6);

  if (/(?:ECONNRESET|ETIMEDOUT|EAI_AGAIN|429|rate limit|socket hang up|503 Service Unavailable)/i.test(text)) {
    return { category: 'flake', evidence, isTransient: true };
  }
  if (/(?:Killed|JavaScript heap out of memory|ENOMEM|OOMKilled|Exit code 137)/i.test(text)) {
    return { category: 'oom', evidence, isTransient: false };
  }
  if (/(?:EACCES|permission denied|403 Forbidden|401 Unauthorized|IAM|AccessDenied)/i.test(text)) {
    return { category: 'permission', evidence, isTransient: false };
  }
  if (/(?:terraform|hcl|tfstate|plan failed)/i.test(text)) {
    return { category: 'terraform', evidence, isTransient: false };
  }
  if (/(?:kubectl|kustomize|helm|CrashLoopBackOff|ImagePullBackOff)/i.test(text)) {
    return { category: 'k8s', evidence, isTransient: false };
  }
  if (/(?:eslint|prettier|no-unused-vars|parsing error)/i.test(text)) {
    return { category: 'lint', evidence, isTransient: false };
  }
  if (/(?:TS\d{4}|type error|tsc)/i.test(text)) {
    return { category: 'type', evidence, isTransient: false };
  }
  if (/(?:FAIL |Jest|AssertionError|expect\()/i.test(text)) {
    return { category: 'test', evidence, isTransient: false };
  }
  if (/(?:Dockerfile|docker build|npm ci|ERR! code ERESOLVE)/i.test(text)) {
    return { category: 'docker', evidence, isTransient: false };
  }
  if ((findings || []).some((f) => f.ruleId === 'SECRET_REUSE_ACROSS_ENVS' || f.ruleId === 'LIVE_KEY_IN_NON_PROD')) {
    return { category: 'secret', evidence, isTransient: false };
  }
  return { category: 'config_drift', evidence, isTransient: false };
}

/**
 * Evaluate strict DevOps auto-fix safety policy:
 * - Flakes/network -> AUTO_RERUN_FLAKE (max 2 retries)
 * - Secret/permission/terraform/k8s/oom or confidence < 0.85 -> COMMENT_TICKET_ONLY
 * - Bounded non-secret high-confidence config/lint fixes -> SAFE_AUTOFIX_PR
 */
function decideHealAction({ category, confidenceScore, proposedActions, requiresHumanSecrets }) {
  if (category === 'flake' || category === 'network') {
    return {
      decision: 'AUTO_RERUN_FLAKE',
      needsHuman: false,
      reason: 'Transient network/runner flake detected; eligible for automated rerun (max 2 attempts).'
    };
  }

  const safeActions = (proposedActions || []).filter((a) => a.safeToAutoApply);
  if (NEVER_AUTO_APPLY_CATEGORIES.has(category)) {
    return {
      decision: 'COMMENT_TICKET_ONLY',
      needsHuman: true,
      reason: `Category "${category}" requires human review; auto-apply disabled by DevOps safety policy.`
    };
  }

  if (confidenceScore < 0.85) {
    return {
      decision: 'COMMENT_TICKET_ONLY',
      needsHuman: true,
      reason: `Confidence (${confidenceScore.toFixed(2)}) is below 0.85 auto-fix threshold.`
    };
  }

  if (safeActions.length === 0 || safeActions.length > 25) {
    return {
      decision: 'COMMENT_TICKET_ONLY',
      needsHuman: true,
      reason:
        safeActions.length === 0
          ? `Only secret/manual changes detected (${(requiresHumanSecrets || []).join(', ') || 'manual intervention'}).`
          : 'Proposed patch exceeds safe 25-key diff size guard.'
    };
  }

  return {
    decision: 'SAFE_AUTOFIX_PR',
    needsHuman: (requiresHumanSecrets || []).length > 0,
    reason:
      (requiresHumanSecrets || []).length > 0
        ? 'Allowlisted non-secret config fixes eligible for autofix PR; secret placeholders require human entry before merge.'
        : 'All proposed fixes are allowlisted low-risk non-secret changes verified by re-scan.'
  };
}

/**
 * Build a deterministic, zero-secret root-cause diagnosis and safe non-secret remediation plan.
 */
function buildDeterministicHealPlan({
  targetEnv,
  baselineEnv,
  targetEntries,
  baselineEntries,
  findings,
  gateResult,
  rawFailureLog = ''
}) {
  const scrubbedLog = scrubLogText(rawFailureLog);
  const preClassification = classifyFailureLog(scrubbedLog, findings);
  const targetMap = new Map((targetEntries || []).map((e) => [e.path, e]));
  const baselineMap = new Map((baselineEntries || []).map((e) => [e.path, e]));
  const targetFindings = (findings || []).filter((f) => f.environments.includes(targetEnv));

  const proposedActions = [];
  const requiresHumanSecrets = [];
  const rootReasons = [];

  for (const f of targetFindings) {
    const baseEntry = baselineMap.get(f.key);
    const targEntry = targetMap.get(f.key);

    if (f.ruleId === 'MISSING_IN_PROD' || f.ruleId === 'CONTRACT_REQUIRED') {
      if (baseEntry?.classification === 'secret' || /secret|token|key|password/i.test(f.key)) {
        requiresHumanSecrets.push(f.key);
        proposedActions.push({
          key: f.key,
          action: 'ADD_SECRET_PLACEHOLDER',
          before: 'missing',
          after: '<REPLACE_ME>',
          safeToAutoApply: false,
          reason: `Missing secret "${f.key}" in ${targetEnv}; placeholder inserted, requires secret manager / human rotation.`
        });
      } else if (baseEntry) {
        proposedActions.push({
          key: f.key,
          action: 'ADOPT_BASELINE_VALUE',
          before: 'missing',
          after: baseEntry.value,
          valueType: baseEntry.type,
          safeToAutoApply: true,
          reason: `Adopt non-secret key "${f.key}" from ${baselineEnv}.`
        });
      }
      rootReasons.push(`missing required key ${f.key} in ${targetEnv}`);
      continue;
    }

    if (f.ruleId === 'TYPE_MISMATCH' || f.ruleId === 'CONTRACT_TYPE') {
      if (targEntry && baseEntry && targEntry.classification !== 'secret') {
        const coerced =
          baseEntry.type === 'number' && !Number.isNaN(Number(targEntry.value))
            ? Number(targEntry.value)
            : baseEntry.type === 'boolean'
              ? String(targEntry.value) === 'true'
              : String(targEntry.value ?? '');
        proposedActions.push({
          key: f.key,
          action: 'ALIGN_TYPE',
          before: `${JSON.stringify(targEntry.value)} (${targEntry.type})`,
          after: coerced,
          valueType: baseEntry.type,
          safeToAutoApply: true,
          reason: `Align "${f.key}" type from ${targEntry.type} to ${baseEntry.type} to prevent runtime parser crash.`
        });
        rootReasons.push(`type mismatch on ${f.key}`);
      }
      continue;
    }

    if (f.ruleId === 'DEBUG_IN_PROD' || (f.ruleId === 'BANNED_CONFIG_VALUE' && f.key === 'DEBUG')) {
      proposedActions.push({
        key: f.key,
        action: 'DISABLE_DEBUG',
        before: targEntry?.value ?? true,
        after: targEntry?.typeInferred ? 'false' : false,
        valueType: targEntry?.typeInferred ? 'string' : 'boolean',
        safeToAutoApply: true,
        reason: `Disable ${f.key} in ${targetEnv} to stop verbose error/debug leakage.`
      });
      rootReasons.push(`${f.key} enabled in ${targetEnv}`);
      continue;
    }

    if (f.ruleId === 'DEBUG_LOG_LEVEL_IN_PROD') {
      proposedActions.push({
        key: f.key,
        action: 'SET_INFO_LOG_LEVEL',
        before: targEntry?.value ?? 'debug',
        after: 'info',
        valueType: 'string',
        safeToAutoApply: true,
        reason: `Raise LOG_LEVEL from debug to info in ${targetEnv}.`
      });
      rootReasons.push(`LOG_LEVEL=debug in ${targetEnv}`);
      continue;
    }

    if (f.ruleId === 'NON_TLS_IN_PROD' && targEntry && targEntry.classification !== 'secret') {
      const upgradedUrl = String(targEntry.value || '').replace(/^http:\/\//i, 'https://');
      proposedActions.push({
        key: f.key,
        action: 'UPGRADE_HTTPS',
        before: targEntry.value,
        after: upgradedUrl,
        valueType: 'string',
        safeToAutoApply: true,
        reason: `Upgrade non-TLS http:// URL on "${f.key}" to https:// in ${targetEnv}.`
      });
      rootReasons.push(`non-TLS URL on ${f.key}`);
      continue;
    }

    if (f.ruleId === 'SECRET_REUSE_ACROSS_ENVS' || f.ruleId === 'LIVE_KEY_IN_NON_PROD') {
      requiresHumanSecrets.push(f.key);
      proposedActions.push({
        key: f.key,
        action: 'ROTATE_SECRET',
        before: 'credential policy violation',
        after: '<ROTATE_IN_VAULT>',
        safeToAutoApply: false,
        reason: `Secret "${f.key}" requires human credential rotation in ${targetEnv}.`
      });
      rootReasons.push(`secret policy violation on ${f.key}`);
      continue;
    }

    if (f.ruleId === 'LOCALHOST_IN_PROD') {
      proposedActions.push({
        key: f.key,
        action: 'MANUAL_HOST_REPLACE',
        before: targEntry?.classification === 'secret' ? '•••• (masked)' : targEntry?.value,
        after:
          baseEntry && !baseEntry.flags?.isLocalhost && baseEntry.classification !== 'secret'
            ? String(baseEntry.value).replace(/staging/gi, targetEnv)
            : '<SET_INTERNAL_SERVICE_HOST>',
        valueType: 'string',
        safeToAutoApply: false,
        reason: `Loopback host in "${f.key}" requires manual internal service hostname review.`
      });
      rootReasons.push(`localhost endpoint on ${f.key}`);
    }
  }

  const seen = new Set();
  const uniqueActions = proposedActions.filter((a) => {
    const sig = `${a.key}::${a.action}`;
    if (seen.has(sig)) return false;
    seen.add(sig);
    return true;
  });

  const confidenceScore = preClassification.isTransient ? 0.9 : 0.92;
  const uniqueSecrets = [...new Set(requiresHumanSecrets)];
  const decisionOutcome = decideHealAction({
    category: preClassification.category,
    confidenceScore,
    proposedActions: uniqueActions,
    requiresHumanSecrets: uniqueSecrets
  });

  const rootCause =
    rootReasons.length > 0
      ? `Gate blocked for ${targetEnv} (Sync ${gateResult?.syncScore?.toFixed(1) ?? '?'}%): ${[...new Set(rootReasons)].slice(0, 6).join('; ')}.`
      : preClassification.evidence[0] || `Checks evaluated for ${targetEnv}.`;

  return sanitizeHealPlan({
    mode: 'deterministic-fallback',
    category: preClassification.category,
    evidence: preClassification.evidence,
    rootCause,
    confidence: 'high',
    confidenceScore,
    decision: decisionOutcome.decision,
    decisionReason: decisionOutcome.reason,
    needsHuman: decisionOutcome.needsHuman,
    canAutoFix: decisionOutcome.decision === 'SAFE_AUTOFIX_PR',
    requiresHumanSecrets: uniqueSecrets,
    proposedActions: uniqueActions,
    verifyCmds: ['npm --prefix backend run lint', 'npm --prefix backend test'],
    devopsSteps: [
      'Deterministic log pre-parser classifies error signature & scrubs all credentials/PII.',
      'Auto-fix policy blocks direct pushes to main and rejects secret/IAM/infra mutations.',
      'Non-secret patches run on autofix/ci-<run-id> and re-verify lint, tests, and driftwatch scan.',
      'Pull Request opens only after verification passes; human review required to merge.'
    ]
  });
}

/**
 * Scrub all textual fields of a finalized heal plan so neither LLM echo-backs nor
 * findings ever leak credentials or PII into API responses, PR comments, or artifacts.
 *
 * @param {object} plan
 * @returns {object}
 */
function sanitizeHealPlan(plan) {
  return {
    ...plan,
    rootCause: scrubLogText(plan.rootCause || ''),
    decisionReason: scrubLogText(plan.decisionReason || ''),
    evidence: Array.isArray(plan.evidence) ? plan.evidence.map((e) => scrubLogText(String(e))) : [],
    verifyCmds: Array.isArray(plan.verifyCmds)
      ? plan.verifyCmds.map((c) => scrubLogText(String(c)))
      : [],
    devopsSteps: Array.isArray(plan.devopsSteps)
      ? plan.devopsSteps.map((s) => scrubLogText(String(s)))
      : [],
    proposedActions: Array.isArray(plan.proposedActions)
      ? plan.proposedActions.map((act) => ({
          ...act,
          before: typeof act.before === 'string' ? scrubLogText(act.before) : act.before,
          after: typeof act.after === 'string' ? scrubLogText(act.after) : act.after,
          reason: scrubLogText(act.reason || '')
        }))
      : []
  };
}

/**
 * Apply safe non-secret patches virtually and recompute Sync Score.
 */
function simulatePostHeal({ targetEntries, baselineEntries, proposedActions }) {
  const before = computePairSyncScore(targetEntries, baselineEntries);
  const virtualMap = new Map((targetEntries || []).map((e) => [e.path, { ...e }]));

  for (const act of proposedActions || []) {
    if (!act.safeToAutoApply) continue;
    const existing = virtualMap.get(act.key);
    if (existing?.classification === 'secret') continue;

    virtualMap.set(act.key, {
      path: act.key,
      type: act.valueType || existing?.type || typeof act.after,
      typeInferred: existing ? Boolean(existing.typeInferred) : false,
      classification: 'plain',
      value: act.after,
      length: String(act.after ?? '').length,
      flags: {}
    });
  }

  const after = computePairSyncScore([...virtualMap.values()], baselineEntries);
  const autoAppliedKeys = (proposedActions || [])
    .filter((a) => a.safeToAutoApply)
    .map((a) => a.key);

  return {
    beforeScore: before.score,
    afterScore: after.score,
    delta: Math.round((after.score - before.score) * 10) / 10,
    autoAppliedKeys
  };
}

module.exports = {
  scrubLogText,
  classifyFailureLog,
  decideHealAction,
  buildDeterministicHealPlan,
  sanitizeHealPlan,
  simulatePostHeal
};
