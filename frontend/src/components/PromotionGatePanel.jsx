import { useState, useEffect } from 'react';
import { ShieldCheck, ShieldX, Play, Save, Copy, Terminal, Sparkles, Bot } from 'lucide-react';
import { runPromotionGate, updateProjectPolicies, runCiHeal, copyTextSafe } from '../api/client';
import { useToast } from '../hooks/useToast';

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
        `## DriftWatch PR Gate: ${result.status === 'PASSED' ? '✅ PASSED' : '❌ BLOCKED'} (${result.baselineEnv} → ${result.targetEnv})`,
        `- **Sync Score:** ${result.syncScore.toFixed(1)}% (min ${result.policy.minSyncScore}%)`,
        ...result.checks.map((c) => `- ${c.passed ? '✅' : '❌'} **${c.label}** — \`${c.actual}\``)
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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <section className="card" aria-label="Deployment promotion gate">
        <div className="matrix-toolbar">
          <div>
            <h2 style={{ margin: 0, fontSize: '1.12rem' }}>Pre-Deployment Promotion Gate</h2>
            <div className="muted" style={{ fontSize: '0.82rem' }}>
              Enforce release readiness thresholds before promoting a baseline environment into production
            </div>
          </div>
          <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap' }}>
            <button type="button" className="btn" onClick={handleSaveDefault} disabled={saving}>
              <Save size={15} /> {saving ? 'Saving…' : 'Save Policy'}
            </button>
            <button type="button" className="btn btn-primary" onClick={handleRunGate} disabled={running || sameEnvSelected}>
              <Play size={15} /> {running ? 'Evaluating…' : 'Run Promotion Gate'}
            </button>
          </div>
        </div>

        <div className="grid-2" style={{ gap: '0.9rem', marginTop: '0.75rem' }}>
          <div className="card-subtle">
            <div className="grid-2" style={{ gridTemplateColumns: '1fr 1fr', gap: '0.65rem' }}>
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
                Minimum Sync Score Threshold: <strong>{minSyncScore}%</strong>
              </label>
              <input
                id="gate-min-score"
                type="range"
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
                className="input"
                placeholder="e.g. PORT, DB_HOST, JWT_SECRET, STRIPE_WEBHOOK_SECRET"
                value={requiredKeysText}
                onChange={(e) => setRequiredKeysText(e.target.value)}
              />
            </div>
          </div>

          <div className="card-subtle" style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            <strong style={{ fontSize: '0.88rem' }}>Policy Guardrails</strong>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', cursor: 'pointer' }}>
              <input type="checkbox" checked={blockOnHigh} onChange={(e) => setBlockOnHigh(e.target.checked)} />
              <span>Block if any <strong>HIGH</strong> risk finding targets <code>{target}</code></span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', cursor: 'pointer' }}>
              <input type="checkbox" checked={blockOnSecretReuse} onChange={(e) => setBlockOnSecretReuse(e.target.checked)} />
              <span>Block on <strong>Secret Reuse</strong> across dev/staging & prod</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', cursor: 'pointer' }}>
              <input type="checkbox" checked={blockOnMedium} onChange={(e) => setBlockOnMedium(e.target.checked)} />
              <span>Strict Mode: also block on <strong>MEDIUM</strong> findings (localhost / debug / http://)</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', cursor: 'pointer' }}>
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
          <div style={{ marginTop: '1rem', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            <div
              className={`alert ${result.status === 'PASSED' ? 'alert-ok' : 'alert-error'}`}
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                {result.status === 'PASSED' ? <ShieldCheck size={22} /> : <ShieldX size={22} />}
                <div>
                  <strong style={{ fontSize: '1.05rem' }}>
                    GATE {result.status}: {result.baselineEnv} → {result.targetEnv}
                  </strong>
                  <div style={{ fontSize: '0.83rem' }}>
                    Sync Score: {result.syncScore.toFixed(1)}% · {result.summary.failedChecks} of {result.summary.totalChecks} checks failed
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <span className="chip">Recorded in MongoDB Audit Log</span>
                {result.status === 'BLOCKED' && (
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => handleRunHeal()} disabled={healing}>
                    <Sparkles size={14} /> {healing ? 'Diagnosing…' : 'Diagnose & Auto-Heal with Gemini'}
                  </button>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {result.checks.map((chk) => (
                <div
                  key={chk.id}
                  className="card-subtle"
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.75rem',
                    borderColor: chk.passed ? 'rgba(34, 197, 94, 0.4)' : 'rgba(239, 68, 68, 0.45)'
                  }}
                >
                  <div>
                    <span className={`sev-badge ${chk.passed ? 'sev-INFO' : 'sev-HIGH'}`} style={{ marginRight: '0.55rem' }}>
                      {chk.passed ? 'PASS' : 'BLOCK'}
                    </span>
                    <span>{chk.label}</span>
                  </div>
                  <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '0.84rem' }}>{chk.actual}</strong>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {result?.status === 'BLOCKED' && (
        <section className="card" aria-label="Optional CI Failure Log Simulator">
          <div className="matrix-toolbar" style={{ marginBottom: '0.5rem' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: '0.96rem' }}>Optional CI Log Context for Phased AI Decision Guardrails</h3>
              <div className="muted" style={{ fontSize: '0.78rem' }}>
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
              style={{ minHeight: '70px', flex: 1, minWidth: '240px' }}
              placeholder="Paste optional raw CI log snippet to test scrubbing & decision routing..."
              value={ciFailureLog}
              onChange={(e) => setCiFailureLog(e.target.value)}
            />
            <button type="button" className="btn btn-primary" onClick={() => handleRunHeal()} disabled={healing}>
              <Bot size={15} /> {healing ? 'Running RCA…' : 'Run CI Self-Healer'}
            </button>
          </div>
        </section>
      )}

      {healError && <div className="alert alert-error">{healError}</div>}

      {healPlan && (
        <section className="card" aria-label="Gemini CI Self-Healer analysis">
          <div className="matrix-toolbar">
            <div>
              <h3 style={{ margin: 0, fontSize: '1.08rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <Bot size={18} color="#38bdf8" /> CI Self-Healer Root Cause & Verified Patch Plan
              </h3>
              <div className="muted" style={{ fontSize: '0.8rem' }}>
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
              <span className="chip">Category: {healPlan.category || 'config_drift'} ({healPlan.risk || 'medium'})</span>
              <span className="chip">
                Confidence: {healPlan.confidence} ({typeof healPlan.confidenceScore === 'number' ? healPlan.confidenceScore.toFixed(2) : 'n/a'})
              </span>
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

          <div className="card-subtle" style={{ marginBottom: '0.85rem' }}>
            <div><strong>Root Cause Diagnosis:</strong> {healPlan.rootCause}</div>
            {Array.isArray(healPlan.evidence) && healPlan.evidence.length > 0 && (
              <div style={{ marginTop: '0.5rem', fontSize: '0.82rem' }}>
                <strong>Evidence:</strong>
                <ul style={{ margin: '0.25rem 0 0 1.2rem', padding: 0 }}>
                  {healPlan.evidence.map((ev, idx) => (
                    <li key={idx}><code>{ev}</code></li>
                  ))}
                </ul>
              </div>
            )}
            {healPlan.auditHashes && (
              <div className="muted" style={{ marginTop: '0.5rem', fontSize: '0.76rem', fontFamily: 'var(--font-mono)' }}>
                Audit Hashes — prompt: {healPlan.auditHashes.promptHash.slice(0, 16)}… · response: {healPlan.auditHashes.responseHash.slice(0, 16)}…
              </div>
            )}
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
                    <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{act.key}</td>
                    <td><span className="chip">{act.action}</span></td>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>{String(act.after ?? '')}</td>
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
            <strong style={{ fontSize: '0.85rem' }}>Autonomous CI Verification Steps:</strong>
            <ol style={{ margin: '0.4rem 0 0 1.25rem', padding: 0, fontSize: '0.84rem' }}>
              {healPlan.devopsSteps.map((step, idx) => (
                <li key={idx}>{step}</li>
              ))}
            </ol>
          </div>
        </section>
      )}

      <section className="card" aria-label="CI/CD pipeline integration">
        <div className="matrix-toolbar" style={{ marginBottom: '0.55rem' }}>
          <h3 style={{ margin: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <Terminal size={16} color="#38bdf8" /> CI/CD Gate, Autonomous Self-Heal CLI & GitHub PR Comment
          </h3>
          <button type="button" className="btn btn-sm" onClick={handleCopyCurl}>
            <Copy size={13} /> {copiedCurl ? 'Copied!' : 'Copy API Gate Check'}
          </button>
        </div>
        <pre className="code-pre" style={{ marginBottom: '0.75rem' }}>{curlSnippet}</pre>
        <div className="muted" style={{ fontSize: '0.8rem', marginBottom: '0.4rem' }}>
          Autonomous CI Heal CLI (zero DB; mirrored in <code>.github/workflows/ci-autofix.yml</code>):
        </div>
        <pre className="code-pre">{cliSnippet}</pre>
        {prCommentPreview && (
          <div style={{ marginTop: '0.85rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
              <span className="muted" style={{ fontSize: '0.8rem' }}>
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
