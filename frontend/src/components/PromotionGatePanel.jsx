import { useState, useEffect } from 'react';
import {
  ShieldCheck,
  ShieldX,
  Play,
  Save,
  Copy,
  Terminal,
  Sparkles,
  Bot,
  CheckCircle2,
  XCircle,
  Lock
} from 'lucide-react';
import { runPromotionGate, updateProjectPolicies, runCiHeal, copyTextSafe } from '../api/client';
import { useToast } from '../hooks/useToast';

const REDACTED_TOKEN_RE = /(<REDACTED_[A-Z0-9_]+>|\[REDACTED_[A-Z0-9_]+\])/g;

function renderRedactedText(text) {
  const str = String(text || '');
  const parts = str.split(REDACTED_TOKEN_RE);
  return parts.map((part, idx) =>
    part.startsWith('<REDACTED_') || part.startsWith('[REDACTED_') ? (
      <span key={idx} className="redacted-pill">
        {part}
      </span>
    ) : (
      part
    )
  );
}

function scrubPreviewFallback(raw) {
  if (!raw) return '';
  return String(raw)
    .replace(/(password|passwd|pwd|api_key|apikey|secret|token)(\s*[:=]\s*)(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s,;]+)/gi, '$1$2<REDACTED_SECRET>')
    .replace(/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9_]{6,}\b/g, '<REDACTED_STRIPE_KEY>')
    .replace(/\bwhsec_[A-Za-z0-9_]{6,}\b/g, '<REDACTED_WEBHOOK_SECRET>')
    .replace(/\bBearer\s+[A-Za-z0-9._-]{8,}\b/gi, 'Bearer <REDACTED_TOKEN>');
}

export default function PromotionGatePanel({ project, environments, onAuditRecorded }) {
  const toast = useToast();
  const defaultTarget =
    environments.find((e) => /^(?:prod|production)$/i.test(e)) || environments[environments.length - 1];
  const defaultBaseline =
    environments.find((e) => e !== defaultTarget && /staging/i.test(e)) ||
    environments.find((e) => e !== defaultTarget) ||
    environments[0];

  const [target, setTarget] = useState(defaultTarget);
  const [baseline, setBaseline] = useState(defaultBaseline);
  const [minSyncScore, setMinSyncScore] = useState(project.gatePolicy?.minSyncScore ?? 80);
  const [blockOnHigh, setBlockOnHigh] = useState(project.gatePolicy?.blockOnHigh !== false);
  const [blockOnMedium, setBlockOnMedium] = useState(Boolean(project.gatePolicy?.blockOnMediumInTarget));
  const [blockOnSecretReuse, setBlockOnSecretReuse] = useState(project.gatePolicy?.blockOnSecretReuse !== false);
  const [enforceOnUpload, setEnforceOnUpload] = useState(Boolean(project.gatePolicy?.enforceOnUpload));
  const [requiredKeysText, setRequiredKeysText] = useState((project.gatePolicy?.requiredKeys || []).join(', '));

  const [result, setResult] = useState(null);
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedMsg, setSavedMsg] = useState('');
  const [copiedCurl, setCopiedCurl] = useState(false);
  const [copiedPr, setCopiedPr] = useState(false);

  const [ciFailureLog, setCiFailureLog] = useState('');
  const [healPlan, setHealPlan] = useState(null);
  const [healing, setHealing] = useState(false);
  const [healError, setHealError] = useState('');

  useEffect(() => {
    setMinSyncScore(project.gatePolicy?.minSyncScore ?? 80);
    setBlockOnHigh(project.gatePolicy?.blockOnHigh !== false);
    setBlockOnMedium(Boolean(project.gatePolicy?.blockOnMediumInTarget));
    setBlockOnSecretReuse(project.gatePolicy?.blockOnSecretReuse !== false);
    setEnforceOnUpload(Boolean(project.gatePolicy?.enforceOnUpload));
    setRequiredKeysText((project.gatePolicy?.requiredKeys || []).join(', '));
  }, [project.gatePolicy]);

  const sameEnvSelected = target === baseline;

  function buildPolicyObject() {
    return {
      minSyncScore: Number(minSyncScore),
      blockOnHigh,
      blockOnMediumInTarget: blockOnMedium,
      blockOnSecretReuse,
      enforceOnUpload,
      requiredKeys: requiredKeysText
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean)
    };
  }

  async function handleRunGate() {
    if (sameEnvSelected) {
      setError('Target and baseline environments must differ.');
      return;
    }
    try {
      setRunning(true);
      setError('');
      setSavedMsg('');
      setHealPlan(null);
      const res = await runPromotionGate(project.id, {
        target,
        baseline,
        policy: buildPolicyObject()
      });
      setResult(res);
      if (res.status === 'PASSED') toast.success(`Promotion Gate PASSED (${res.baselineEnv} → ${res.targetEnv}).`);
      else toast.warn(`Promotion Gate BLOCKED (${res.summary.failedChecks} check(s) failed).`);
      if (onAuditRecorded) await onAuditRecorded();
    } catch (err) {
      setError(err.message);
      toast.error(err.message);
    } finally {
      setRunning(false);
    }
  }

  async function handleRunHeal(overrideLog = null) {
    if (sameEnvSelected) {
      setHealError('Target and baseline environments must differ.');
      return;
    }
    try {
      setHealing(true);
      setHealError('');
      const logToSend = typeof overrideLog === 'string' ? overrideLog : ciFailureLog;
      const res = await runCiHeal(project.id, {
        target,
        baseline,
        rawFailureLog: logToSend
      });
      setHealPlan(res);
      toast.info(`CI Self-Healer decision: ${res.decision} (${res.mode}).`);
      if (onAuditRecorded) await onAuditRecorded();
    } catch (err) {
      setHealError(err.message);
      toast.error(err.message);
    } finally {
      setHealing(false);
    }
  }

  async function handleSaveDefault() {
    try {
      setSaving(true);
      setError('');
      setSavedMsg('');
      await updateProjectPolicies(project.id, { gatePolicy: buildPolicyObject() });
      setSavedMsg('Default promotion gate policy saved to MongoDB.');
      toast.success('Default promotion gate policy saved.');
      if (onAuditRecorded) await onAuditRecorded();
    } catch (err) {
      setError(err.message);
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  const curlSnippet = `curl -sS -X POST http://127.0.0.1:5000/api/projects/${project.id}/gate \\
  -H "Content-Type: application/json" \\
  -d '{"target":"${target}","baseline":"${baseline}"}' | jq -e '.status == "PASSED"'`;

  const cliSnippet = `node backend/bin/driftwatch.js heal --base sample-data/${baseline}.yaml --target sample-data/${target}.json --contract sample-data/driftwatch.schema.json --apply --format markdown`;

  const prCommentPreview = result
    ? [
        `## DriftWatch PR Gate: ${result.status === 'PASSED' ? 'PASSED' : 'BLOCKED'} (${result.baselineEnv} -> ${result.targetEnv})`,
        `- **Sync Score:** ${result.syncScore.toFixed(1)}% (min ${result.policy.minSyncScore}%)`,
        ...result.checks.map((c) => `- ${c.passed ? 'PASS' : 'BLOCK'} **${c.label}** - \`${c.actual}\``)
      ].join('\n')
    : '';

  async function handleCopyCurl() {
    const ok = await copyTextSafe(curlSnippet);
    if (ok) {
      setCopiedCurl(true);
      toast.success('Copied API Gate curl command.');
      setTimeout(() => setCopiedCurl(false), 1800);
    } else {
      setError('Clipboard access blocked by browser.');
      toast.error('Clipboard access blocked.');
    }
  }

  async function handleCopyPrComment() {
    if (!prCommentPreview) return;
    const ok = await copyTextSafe(prCommentPreview);
    if (ok) {
      setCopiedPr(true);
      toast.success('Copied GitHub PR comment preview.');
      setTimeout(() => setCopiedPr(false), 1800);
    } else {
      setError('Clipboard access blocked by browser.');
      toast.error('Clipboard access blocked.');
    }
  }

  const redactedLogPreview = healPlan
    ? healPlan.redactedLog ||
      healPlan.scrubbedLog ||
      (Array.isArray(healPlan.evidence) && healPlan.evidence.length > 0
        ? healPlan.evidence.join('\n')
        : scrubPreviewFallback(ciFailureLog) || '# No raw CI failure log submitted; analyzed Drift Matrix findings.')
    : '';

  const confidencePct =
    typeof healPlan?.confidenceScore === 'number'
      ? Math.max(0, Math.min(100, Math.round(healPlan.confidenceScore * 100)))
      : healPlan?.confidence === 'high'
        ? 90
        : healPlan?.confidence === 'medium'
          ? 65
          : 40;

  return (
    <div className="stack-lg">
      <section className="card" aria-label="Deployment promotion gate">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Pre-Deployment Promotion Gate</h2>
            <div className="panel-sub">
              Enforce release readiness thresholds before promoting a baseline environment into production
            </div>
          </div>
          <div className="row-actions">
            <button type="button" className="btn" onClick={handleSaveDefault} disabled={saving}>
              <Save size={14} /> {saving ? 'Saving…' : 'Save Policy'}
            </button>
            <button type="button" className="btn btn-primary" onClick={handleRunGate} disabled={running || sameEnvSelected}>
              <Play size={14} /> {running ? 'Evaluating…' : 'Run Promotion Gate'}
            </button>
          </div>
        </div>

        <div className="grid-2" style={{ gap: '1rem' }}>
          <div className="card-subtle">
            <div className="form-grid-2">
              <div className="form-row">
                <label htmlFor="gate-baseline">Promote From (Baseline)</label>
                <select id="gate-baseline" className="select" value={baseline} onChange={(e) => setBaseline(e.target.value)}>
                  {environments.map((env) => (
                    <option key={env} value={env}>{env}</option>
                  ))}
                </select>
              </div>
              <div className="form-row">
                <label htmlFor="gate-target">Promote To (Target)</label>
                <select id="gate-target" className="select" value={target} onChange={(e) => setTarget(e.target.value)}>
                  {environments.map((env) => (
                    <option key={env} value={env}>{env}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="form-row">
              <label htmlFor="gate-min-score">
                Minimum Sync Score Threshold: <strong className="mono">{minSyncScore}%</strong>
              </label>
              <input
                id="gate-min-score"
                type="range"
                className="range-input"
                min="0"
                max="100"
                step="5"
                value={minSyncScore}
                onChange={(e) => setMinSyncScore(Number(e.target.value))}
              />
            </div>

            <div className="form-row" style={{ marginBottom: 0 }}>
              <label htmlFor="gate-req-keys">Required Release Keys (comma-separated)</label>
              <input
                id="gate-req-keys"
                className="input mono"
                placeholder="e.g. PORT, DB_HOST, JWT_SECRET, STRIPE_WEBHOOK_SECRET"
                value={requiredKeysText}
                onChange={(e) => setRequiredKeysText(e.target.value)}
              />
            </div>
          </div>

          <div className="card-subtle stack-sm">
            <strong style={{ fontSize: '0.84rem' }}>Policy Guardrails</strong>
            <label className="checkbox-row">
              <input type="checkbox" checked={blockOnHigh} onChange={(e) => setBlockOnHigh(e.target.checked)} />
              <span>Block if any <strong>HIGH</strong> risk finding targets <code>{target}</code></span>
            </label>
            <label className="checkbox-row">
              <input type="checkbox" checked={blockOnSecretReuse} onChange={(e) => setBlockOnSecretReuse(e.target.checked)} />
              <span>Block on <strong>Secret Reuse</strong> across dev/staging & prod</span>
            </label>
            <label className="checkbox-row">
              <input type="checkbox" checked={blockOnMedium} onChange={(e) => setBlockOnMedium(e.target.checked)} />
              <span>Strict Mode: also block on <strong>MEDIUM</strong> findings (localhost / debug / http://)</span>
            </label>
            <label className="checkbox-row">
              <input type="checkbox" checked={enforceOnUpload} onChange={(e) => setEnforceOnUpload(e.target.checked)} />
              <span>Enforce Gate on Snapshot Upload (returns <code>422 GATE_BLOCKED</code>)</span>
            </label>
          </div>
        </div>

        {sameEnvSelected && (
          <div className="alert alert-warn" style={{ marginTop: '0.85rem' }}>
            Baseline and target environments are identical (<code>{target}</code>). Select two different environments to evaluate.
          </div>
        )}

        {error && <div className="alert alert-error" style={{ marginTop: '0.85rem' }}>{error}</div>}
        {savedMsg && <div className="alert alert-ok" style={{ marginTop: '0.85rem' }}>{savedMsg}</div>}
        {!result && (
          <div className="alert alert-info" style={{ marginTop: '0.85rem' }}>
            No gate evaluation recorded yet for this view. Click <strong>Run Promotion Gate</strong> to test <code>{baseline} → {target}</code> or <strong>Save Policy</strong> to persist defaults for CLI/CI.
          </div>
        )}

        {result && (
          <div className="stack-md" style={{ marginTop: '0.95rem' }}>
            <div className={`alert ${result.status === 'PASSED' ? 'alert-ok' : 'alert-error'} row-between`}>
              <div className="row-inline">
                {result.status === 'PASSED' ? <ShieldCheck size={20} /> : <ShieldX size={20} />}
                <div>
                  <strong style={{ fontSize: '1rem' }}>
                    GATE {result.status}: {result.baselineEnv} → {result.targetEnv}
                  </strong>
                  <div style={{ fontSize: '0.82rem' }}>
                    Sync Score: {result.syncScore.toFixed(1)}% · {result.summary.failedChecks} of {result.summary.totalChecks} checks failed
                  </div>
                </div>
              </div>

              <div className="row-actions">
                <span className="chip">Recorded in MongoDB Audit Log</span>
                {result.status === 'BLOCKED' && (
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => handleRunHeal()} disabled={healing}>
                    <Sparkles size={13} /> {healing ? 'Diagnosing…' : 'Diagnose & Auto-Heal with Gemini'}
                  </button>
                )}
              </div>
            </div>

            <div className="card-subtle stack-sm">
              <div className="row-between">
                <span style={{ fontSize: '0.78rem', fontWeight: 700 }}>
                  Sync Score vs Threshold ({result.syncScore.toFixed(1)}% / {result.policy.minSyncScore}% required)
                </span>
                <span className={`sev-badge ${result.syncScore >= result.policy.minSyncScore ? 'sev-INFO' : 'sev-HIGH'}`}>
                  {result.syncScore >= result.policy.minSyncScore ? 'THRESHOLD MET' : 'BELOW THRESHOLD'}
                </span>
              </div>
              <div className="gate-threshold-track" aria-label="Gate threshold progress">
                <div
                  className={`gate-threshold-fill ${result.syncScore >= result.policy.minSyncScore ? 'ok' : 'blocked'}`}
                  style={{ width: `${Math.max(0, Math.min(100, result.syncScore))}%` }}
                />
                <div
                  className="gate-threshold-marker"
                  style={{ left: `${Math.max(0, Math.min(100, result.policy.minSyncScore))}%` }}
                  title={`Min Sync Threshold: ${result.policy.minSyncScore}%`}
                />
              </div>
              <div className="gate-threshold-axis">
                <span className="muted mono">0%</span>
                <span
                  className="gate-threshold-label mono"
                  style={{ left: `${Math.max(8, Math.min(92, result.policy.minSyncScore))}%` }}
                >
                  {result.policy.minSyncScore}% min
                </span>
                <span className="muted mono">100%</span>
              </div>
            </div>

            <div className="gate-stepper" role="list" aria-label="Promotion gate pipeline stages">
              {result.checks.map((chk, idx) => (
                <div
                  key={chk.id}
                  role="listitem"
                  className={`gate-stage ${chk.passed ? 'gate-stage-pass' : 'gate-stage-block'}`}
                >
                  <div className="row-between" style={{ marginBottom: '0.28rem' }}>
                    <span className="row-inline" style={{ fontSize: '0.74rem', fontWeight: 700 }}>
                      {chk.passed ? (
                        <CheckCircle2 size={14} style={{ color: 'var(--ok-fg)' }} />
                      ) : (
                        <XCircle size={14} style={{ color: 'var(--missing-fg)' }} />
                      )}
                      Stage {idx + 1}
                    </span>
                    <span className={`sev-badge ${chk.passed ? 'sev-INFO' : 'sev-HIGH'}`}>
                      {chk.passed ? 'PASS' : 'BLOCK'}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text)' }}>
                    {chk.label}
                  </div>
                  <div className="mono muted" style={{ fontSize: '0.74rem', marginTop: '0.22rem' }}>
                    {chk.actual}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {result?.status === 'BLOCKED' && (
        <section className="card" aria-label="Optional CI Failure Log Simulator">
          <div className="panel-header">
            <div>
              <h3 className="panel-title">Optional CI Log Context for Phased AI Decision Guardrails</h3>
              <div className="panel-sub">
                Test how credentials are scrubbed and how transient flakes, Terraform/K8s errors, or non-secret drift route safely
              </div>
            </div>
            <div className="chips">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setCiFailureLog('npm ERR! network timeout ETIMEDOUT (429 Too Many Requests)')}
              >
                Transient Flake
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setCiFailureLog('Error: terraform plan failed on prod.tf with password=CanaryPass99')}
              >
                Terraform + Secret
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setCiFailureLog('Drift gate failed on prod.json config drift; no infra or secrets changed.')}
              >
                Config Drift
              </button>
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <textarea
              className="textarea"
              style={{ minHeight: '72px', flex: 1, minWidth: '240px' }}
              placeholder="Paste optional raw CI log snippet to test scrubbing & decision routing..."
              value={ciFailureLog}
              onChange={(e) => setCiFailureLog(e.target.value)}
            />
            <button type="button" className="btn btn-primary" onClick={() => handleRunHeal()} disabled={healing}>
              <Bot size={14} /> {healing ? 'Running RCA…' : 'Run CI Self-Healer'}
            </button>
          </div>
        </section>
      )}

      {healError && <div className="alert alert-error">{healError}</div>}

      {healPlan && (
        <section className="card" aria-label="Gemini CI Self-Healer analysis">
          <div className="panel-header">
            <div>
              <h3 className="panel-title row-inline">
                <Bot size={17} style={{ color: 'var(--accent)' }} /> CI Self-Healer Root Cause & Verified Patch Plan
              </h3>
              <div className="panel-sub">
                Raw secrets scrubbed before Gemini call; only non-secret config fixes can auto-apply on an isolated autofix PR
              </div>
            </div>
            <div className="chips">
              <span
                className={`sev-badge ${
                  healPlan.decision === 'SAFE_AUTOFIX_PR'
                    ? 'sev-MEDIUM'
                    : healPlan.decision === 'AUTO_RERUN_FLAKE'
                      ? 'sev-INFO'
                      : 'sev-HIGH'
                }`}
              >
                {healPlan.decision || 'COMMENT_TICKET_ONLY'}
              </span>
              <span className="chip">Mode: {healPlan.mode}</span>
              <span className="sev-badge sev-INFO">
                Score: {healPlan.verification.beforeScore.toFixed(1)}% → {healPlan.verification.afterScore.toFixed(1)}% (+{healPlan.verification.delta.toFixed(1)}%)
              </span>
            </div>
          </div>

          {healPlan.fallbackReason && (
            <div className="alert alert-info" style={{ marginBottom: '0.75rem' }}>
              {healPlan.fallbackReason}
            </div>
          )}

          {healPlan.decisionReason && (
            <div className="alert alert-warn" style={{ marginBottom: '0.75rem' }}>
              <strong>Guardrail Decision ({healPlan.decision}):</strong> {healPlan.decisionReason}
            </div>
          )}

          <div className="grid-2" style={{ marginBottom: '0.85rem' }}>
            <div className="card-subtle stack-sm">
              <div className="row-between">
                <strong className="row-inline" style={{ fontSize: '0.83rem' }}>
                  <Lock size={13} style={{ color: 'var(--accent)' }} /> Redacted Log Sent to Gemini
                </strong>
                <span className="chip chip-accent">Zero-Secret Scrubbed</span>
              </div>
              <div className="patch-viewer" role="region" aria-label="Scrubbed log output">
                {redactedLogPreview.split(/\r?\n/).map((line, i) => (
                  <div key={i} className="patch-line">
                    <span className="patch-ln">{i + 1}</span>
                    <span className="patch-secret-placeholder">{renderRedactedText(line)}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="card-subtle stack-sm">
              <div className="row-between">
                <strong style={{ fontSize: '0.83rem' }}>RCA Classification & Confidence</strong>
                <span className="chip mono">
                  {healPlan.category || 'config_drift'} · risk: {healPlan.risk || 'medium'}
                </span>
              </div>
              <div style={{ fontSize: '0.84rem' }}>
                <strong>Root Cause:</strong> {renderRedactedText(healPlan.rootCause)}
              </div>
              <div>
                <div className="row-between" style={{ fontSize: '0.75rem', marginBottom: '0.25rem' }}>
                  <span className="muted">Confidence Meter ({healPlan.confidence})</span>
                  <strong className="mono">{confidencePct}%</strong>
                </div>
                <div className="score-meter-track">
                  <div className="score-meter-proj" style={{ width: `${confidencePct}%` }} />
                </div>
              </div>
              {healPlan.auditHashes && (
                <div className="muted mono" style={{ fontSize: '0.73rem' }}>
                  Prompt: {healPlan.auditHashes.promptHash.slice(0, 14)}… · Resp: {healPlan.auditHashes.responseHash.slice(0, 14)}…
                </div>
              )}
            </div>
          </div>

          <div className="matrix-scroll" style={{ marginBottom: '0.85rem' }}>
            <table className="matrix-table">
              <thead>
                <tr>
                  <th>Key</th>
                  <th>Action</th>
                  <th>Proposed Value</th>
                  <th>Auto-Fix Policy</th>
                  <th>Rationale</th>
                </tr>
              </thead>
              <tbody>
                {healPlan.proposedActions.map((act, idx) => (
                  <tr key={`${act.key}-${idx}`}>
                    <td className="mono" style={{ fontWeight: 600 }}>{act.key}</td>
                    <td><span className="chip">{act.action}</span></td>
                    <td className="mono">{String(act.after ?? '')}</td>
                    <td>
                      <span className={`sev-badge ${act.safeToAutoApply ? 'sev-INFO' : 'sev-MEDIUM'}`}>
                        {act.safeToAutoApply ? 'AUTO-SAFE' : 'HUMAN / SECRET'}
                      </span>
                    </td>
                    <td className="muted">{act.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="card-subtle">
            <strong style={{ fontSize: '0.84rem' }}>Autonomous CI Verification Steps:</strong>
            <ol style={{ margin: '0.4rem 0 0 1.25rem', padding: 0, fontSize: '0.83rem' }}>
              {healPlan.devopsSteps.map((step, idx) => (
                <li key={idx}>{step}</li>
              ))}
            </ol>
          </div>
        </section>
      )}

      <section className="card" aria-label="CI/CD pipeline integration">
        <div className="panel-header">
          <h3 className="panel-title row-inline">
            <Terminal size={15} style={{ color: 'var(--accent)' }} /> CI/CD Gate, Autonomous Self-Heal CLI & GitHub PR Comment
          </h3>
          <button type="button" className="btn btn-sm" onClick={handleCopyCurl}>
            <Copy size={13} /> {copiedCurl ? 'Copied!' : 'Copy API Gate Check'}
          </button>
        </div>
        <pre className="code-pre" style={{ marginBottom: '0.75rem' }}>{curlSnippet}</pre>
        <div className="muted" style={{ fontSize: '0.79rem', marginBottom: '0.4rem' }}>
          Autonomous CI Heal CLI (zero DB; mirrored in <code>.github/workflows/ci-autofix.yml</code>):
        </div>
        <pre className="code-pre">{cliSnippet}</pre>
        {prCommentPreview && (
          <div style={{ marginTop: '0.85rem' }}>
            <div className="row-between" style={{ marginBottom: '0.35rem' }}>
              <span className="muted" style={{ fontSize: '0.79rem' }}>
                GitHub PR Comment Preview:
              </span>
              <button type="button" className="btn btn-sm" onClick={handleCopyPrComment}>
                <Copy size={13} /> {copiedPr ? 'Copied Comment!' : 'Copy PR Comment'}
              </button>
            </div>
            <pre className="code-pre">{prCommentPreview}</pre>
          </div>
        )}
      </section>
    </div>
  );
}
