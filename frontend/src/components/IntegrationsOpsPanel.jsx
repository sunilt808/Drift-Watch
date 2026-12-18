import { useState, useEffect } from 'react';
import { Code2, BellRing, Radio, Play, Save } from 'lucide-react';
import {
  runCodeScan,
  updateMonitorConfig,
  runMonitorCheck,
  compareLiveRuntime
} from '../api/client';
import { useToast } from '../hooks/useToast';

const DEFAULT_CODE_SNIPPET = `// Example microservice bootstrap reading env vars
const port = process.env.PORT;
const dbHost = process.env.DB_HOST;
const stripeKey = process.env.STRIPE_API_KEY;
const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
const newFlag = process.env.FEATURE_NEW_CHECKOUT;
const missingFlag = process.env.BILLING_RETRY_MAX;`;

const DEFAULT_LIVE_RUNTIME = JSON.stringify(
  {
    NODE_ENV: 'production',
    PORT: '3000',
    DEBUG: true,
    DB_HOST: 'db.prod.internal',
    DB_PORT: 27017,
    RUNTIME_HOTFIX_FLAG: 'enabled'
  },
  null,
  2
);

export default function IntegrationsOpsPanel({ project, environments, onAuditRecorded }) {
  const toast = useToast();
  // Code-to-Config state
  const [scanMode, setScanMode] = useState('snippets');
  const [scanDir, setScanDir] = useState('backend/src');
  const [snippetText, setSnippetText] = useState(DEFAULT_CODE_SNIPPET);
  const [codeResult, setCodeResult] = useState(null);
  const [codeError, setCodeError] = useState('');
  const [scanningCode, setScanningCode] = useState(false);
  const [showUnused, setShowUnused] = useState(false);

  // Monitor & Webhook alert state
  const [monEnabled, setMonEnabled] = useState(Boolean(project.monitorConfig?.enabled));
  const [monInterval, setMonInterval] = useState(project.monitorConfig?.intervalMinutes || 15);
  const [monWebhook, setMonWebhook] = useState(project.monitorConfig?.webhookUrl || '');
  const [monResult, setMonResult] = useState(null);
  const [monError, setMonError] = useState('');
  const [monSaved, setMonSaved] = useState('');
  const [savingMon, setSavingMon] = useState(false);
  const [runningMon, setRunningMon] = useState(false);

  // Live Runtime Probe state
  const [liveEnv, setLiveEnv] = useState(
    environments.find((e) => /^(?:prod|production)$/i.test(e)) || environments[0] || 'prod'
  );
  const [liveJson, setLiveJson] = useState(DEFAULT_LIVE_RUNTIME);
  const [liveResult, setLiveResult] = useState(null);
  const [liveError, setLiveError] = useState('');
  const [probingLive, setProbingLive] = useState(false);

  useEffect(() => {
    setMonEnabled(Boolean(project.monitorConfig?.enabled));
    setMonInterval(project.monitorConfig?.intervalMinutes || 15);
    setMonWebhook(project.monitorConfig?.webhookUrl || '');
  }, [project.monitorConfig]);

  async function handleRunCodeScan(e) {
    e.preventDefault();
    if (scanMode === 'workspace' && !scanDir.trim()) {
      setCodeError('Enter a relative workspace directory to scan.');
      return;
    }
    if (scanMode === 'snippets' && !snippetText.trim()) {
      setCodeError('Paste source code snippet before scanning.');
      return;
    }
    try {
      setScanningCode(true);
      setCodeError('');
      const payload =
        scanMode === 'workspace'
          ? { mode: 'workspace', dir: scanDir.trim() }
          : { mode: 'snippets', snippets: [{ filename: 'service.js', content: snippetText }] };
      const res = await runCodeScan(project.id, payload);
      setCodeResult(res);
      toast.success(`Scanned ${res.scannedFiles} file(s): ${res.findings.length} code-config finding(s).`);
    } catch (err) {
      setCodeError(err.message);
      toast.error(err.message);
    } finally {
      setScanningCode(false);
    }
  }

  async function handleSaveMonitor() {
    try {
      setSavingMon(true);
      setMonError('');
      setMonSaved('');
      await updateMonitorConfig(project.id, {
        enabled: monEnabled,
        intervalMinutes: Number(monInterval),
        webhookUrl: monWebhook.trim()
      });
      setMonSaved(
        `Monitor policy saved to MongoDB (enabled=${monEnabled ? 'yes' : 'no'}, interval=${monInterval}m).`
      );
      toast.success('Drift monitor policy saved.');
      if (onAuditRecorded) await onAuditRecorded();
    } catch (err) {
      setMonError(err.message);
      toast.error(err.message);
    } finally {
      setSavingMon(false);
    }
  }

  async function handleRunMonitorNow() {
    try {
      setRunningMon(true);
      setMonError('');
      setMonSaved('');
      const res = await runMonitorCheck(project.id);
      setMonResult(res);
      toast.info(`Monitor check finished: ${res.status} (${res.payload.highCount} HIGH findings).`);
      if (onAuditRecorded) await onAuditRecorded();
    } catch (err) {
      setMonError(err.message);
      toast.error(err.message);
    } finally {
      setRunningMon(false);
    }
  }

  async function handleLiveProbe(e) {
    e.preventDefault();
    let parsed;
    try {
      parsed = JSON.parse(liveJson);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setLiveError('Runtime payload must be a JSON object mapping env keys to values.');
        return;
      }
    } catch {
      setLiveError('Invalid JSON syntax in Runtime Env Payload — fix brackets/quotes and retry.');
      return;
    }
    try {
      setProbingLive(true);
      setLiveError('');
      const res = await compareLiveRuntime(project.id, {
        environment: liveEnv,
        runtimeValues: parsed
      });
      setLiveResult(res);
      toast.success(`Live probe checked ${res.totalKeys} keys (${res.driftCount} drifted).`);
      if (onAuditRecorded) await onAuditRecorded();
    } catch (err) {
      setLiveError(err.message);
      toast.error(err.message);
    } finally {
      setProbingLive(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <section className="card" aria-label="Code to config coverage scanner">
        <div className="matrix-toolbar">
          <div>
            <h2 style={{ margin: 0, fontSize: '1.1rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <Code2 size={18} color="#38bdf8" /> Code-to-Config Coverage Scanner (EnvRadar-style)
            </h2>
            <div className="muted" style={{ fontSize: '0.82rem' }}>
              Detect <code>process.env.*</code> / <code>import.meta.env.*</code> / <code>os.getenv()</code> keys used in source code that are missing in prod
            </div>
          </div>

          <div className="filter-group">
            <button
              type="button"
              className={`filter-pill ${scanMode === 'snippets' ? 'active' : ''}`}
              onClick={() => setScanMode('snippets')}
            >
              Paste Code Snippet
            </button>
            <button
              type="button"
              className={`filter-pill ${scanMode === 'workspace' ? 'active' : ''}`}
              onClick={() => setScanMode('workspace')}
            >
              Scan Repo Directory
            </button>
          </div>
        </div>

        <form onSubmit={handleRunCodeScan}>
          {scanMode === 'workspace' ? (
            <div className="form-row">
              <label htmlFor="scan-dir">Workspace Directory (relative to repo root)</label>
              <input
                id="scan-dir"
                className="input"
                value={scanDir}
                onChange={(e) => setScanDir(e.target.value)}
              />
            </div>
          ) : (
            <div className="form-row">
              <label htmlFor="code-snippet">Source Code Snippet</label>
              <textarea
                id="code-snippet"
                className="textarea"
                style={{ minHeight: '140px' }}
                value={snippetText}
                onChange={(e) => setSnippetText(e.target.value)}
              />
            </div>
          )}

          <button type="submit" className="btn btn-primary" disabled={scanningCode}>
            <Play size={15} /> {scanningCode ? 'Scanning…' : 'Run Code-to-Config Scan'}
          </button>
        </form>

        {codeError && <div className="alert alert-error" style={{ marginTop: '0.75rem' }}>{codeError}</div>}

        {codeResult && (
          <div style={{ marginTop: '1rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <div className="chips">
              <span className="chip">{codeResult.scannedFiles} file(s) scanned</span>
              <span className="chip">{codeResult.referencedKeysCount} env keys referenced in code</span>
              <span className="chip">{codeResult.coveredCount} present in all envs</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowUnused((v) => !v)}
              >
                {codeResult.unusedConfiguredKeys.length} unused key(s) ({showUnused ? 'hide' : 'inspect'})
              </button>
            </div>

            {showUnused && codeResult.unusedConfiguredKeys.length > 0 && (
              <div className="card-subtle">
                <div className="muted" style={{ fontSize: '0.78rem', marginBottom: '0.45rem' }}>
                  Keys defined in snapshots but unreferenced in scanned code:
                </div>
                <div className="chips">
                  {codeResult.unusedConfiguredKeys.map((k) => (
                    <span key={k} className="chip mono">{k}</span>
                  ))}
                </div>
              </div>
            )}

            {codeResult.findings.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                {codeResult.findings.map((f, idx) => (
                  <div key={idx} className="card-subtle">
                    <span className={`sev-badge sev-${f.severity}`} style={{ marginRight: '0.5rem' }}>{f.severity}</span>
                    <strong style={{ fontFamily: 'var(--font-mono)' }}>{f.key}</strong> — {f.message}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <div className="grid-2">
        <section className="card" aria-label="Scheduled drift monitor and alerts">
          <div className="matrix-toolbar">
            <div>
              <h2 style={{ margin: 0, fontSize: '1.08rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                <BellRing size={17} color="#fbbf24" /> Drift Monitor & Signed Webhook Alerts
              </h2>
              <div className="muted" style={{ fontSize: '0.8rem' }}>
                Generates HMAC-SHA256 signed alert payloads (zero raw secrets) and records audit alerts
              </div>
            </div>
          </div>

          <div className="form-row">
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
              <input type="checkbox" checked={monEnabled} onChange={(e) => setMonEnabled(e.target.checked)} />
              <span>Enable background monitor policy</span>
            </label>
          </div>
          <div className="grid-2" style={{ gridTemplateColumns: '1fr 2fr', gap: '0.6rem' }}>
            <div className="form-row">
              <label htmlFor="mon-int">Interval (min)</label>
              <input id="mon-int" type="number" min="1" className="input" value={monInterval} onChange={(e) => setMonInterval(Number(e.target.value))} />
            </div>
            <div className="form-row">
              <label htmlFor="mon-hook">Alert Webhook (https:// or http://127.0.0.1/)</label>
              <input id="mon-hook" className="input" placeholder="https://hooks.slack.com/services/..." value={monWebhook} onChange={(e) => setMonWebhook(e.target.value)} />
            </div>
          </div>

          <div style={{ display: 'flex', gap: '0.55rem', flexWrap: 'wrap' }}>
            <button type="button" className="btn" onClick={handleSaveMonitor} disabled={savingMon}>
              <Save size={14} /> {savingMon ? 'Saving…' : 'Save Monitor Config'}
            </button>
            <button type="button" className="btn btn-primary" onClick={handleRunMonitorNow} disabled={runningMon}>
              <Play size={14} /> {runningMon ? 'Checking…' : 'Run Monitor Check Now'}
            </button>
          </div>

          {monSaved && <div className="alert alert-ok" style={{ marginTop: '0.75rem' }}>{monSaved}</div>}
          {monError && <div className="alert alert-error" style={{ marginTop: '0.75rem' }}>{monError}</div>}

          {monResult && (
            <div style={{ marginTop: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <div className={`alert ${monResult.status === 'ALERT' ? 'alert-warn' : 'alert-ok'}`}>
                Status: <strong>{monResult.status}</strong> · {monResult.payload.highCount} HIGH finding(s) · Signature: <code>{monResult.signature.slice(0, 16)}…</code>
              </div>
              <pre className="code-pre" style={{ maxHeight: '180px' }}>{JSON.stringify(monResult.payload, null, 2)}</pre>
            </div>
          )}
        </section>

        <section className="card" aria-label="Live runtime drift probe">
          <div className="matrix-toolbar">
            <div>
              <h2 style={{ margin: 0, fontSize: '1.08rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                <Radio size={17} color="#22c55e" /> Live Runtime Drift Probe
              </h2>
              <div className="muted" style={{ fontSize: '0.8rem' }}>
                Compare running container/service env metadata or HMAC hashes against your stored snapshot
              </div>
            </div>
          </div>

          <form onSubmit={handleLiveProbe}>
            <div className="form-row">
              <label htmlFor="live-env">Target Environment Snapshot</label>
              <select id="live-env" className="select" value={liveEnv} onChange={(e) => setLiveEnv(e.target.value)}>
                {environments.map((env) => (
                  <option key={env} value={env}>{env}</option>
                ))}
              </select>
            </div>

            <div className="form-row">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <label htmlFor="live-json">Simulated Runtime Env Payload (JSON)</label>
                <div style={{ display: 'flex', gap: '0.35rem' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      setLiveJson(
                        JSON.stringify(
                          { NODE_ENV: 'production', PORT: '3000', DEBUG: false, LOG_LEVEL: 'info' },
                          null,
                          2
                        )
                      )
                    }
                  >
                    Clean Preset
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setLiveJson(DEFAULT_LIVE_RUNTIME)}
                  >
                    Drifted Preset
                  </button>
                </div>
              </div>
              <textarea
                id="live-json"
                className="textarea"
                style={{ minHeight: '130px' }}
                value={liveJson}
                onChange={(e) => setLiveJson(e.target.value)}
              />
            </div>

            <button type="submit" className="btn btn-primary" disabled={probingLive}>
              <Play size={14} /> {probingLive ? 'Comparing…' : 'Compare Live Runtime vs Snapshot'}
            </button>
          </form>

          {liveError && <div className="alert alert-error" style={{ marginTop: '0.75rem' }}>{liveError}</div>}

          {liveResult && (
            <div style={{ marginTop: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <div className={`alert ${liveResult.inSync ? 'alert-ok' : 'alert-warn'}`}>
                Compared against <strong>{liveResult.environment} v{liveResult.snapshotVersion}</strong>: {liveResult.inSyncCount}/{liveResult.totalKeys} in sync ({liveResult.driftCount} drift item(s))
              </div>
              {liveResult.diffs.slice(0, 6).map((d, idx) => (
                <div key={idx} className="card-subtle" style={{ fontSize: '0.82rem' }}>
                  <span className="chip" style={{ marginRight: '0.45rem' }}>{d.status}</span>
                  <strong style={{ fontFamily: 'var(--font-mono)' }}>{d.key}</strong> — {d.detail}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
