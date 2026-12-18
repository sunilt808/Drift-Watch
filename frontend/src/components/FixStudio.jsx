import { useState, useEffect, useCallback, useMemo } from 'react';
import { Copy, Download, ShieldAlert, TrendingUp, Rocket } from 'lucide-react';
import { getFixPatch, simulateRemediation, copyTextSafe } from '../api/client';
import { useToast } from '../hooks/useToast';

function PatchCodeViewer({ text }) {
  const lines = String(text || '').split(/\r?\n/);
  return (
    <div className="patch-viewer" role="region" aria-label="Generated patch preview">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        const isComment = trimmed.startsWith('#');
        const hasPlaceholder = line.includes('<REPLACE_ME>');
        return (
          <div key={i} className="patch-line">
            <span className="patch-ln">{i + 1}</span>
            <span
              className={
                isComment
                  ? 'patch-comment'
                  : hasPlaceholder
                    ? 'patch-secret-placeholder'
                    : trimmed.includes('=') || trimmed.includes(':')
                      ? 'patch-kv'
                      : ''
              }
            >
              {line || ' '}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export default function FixStudio({ projectId, environments, drift, focusKey = null, onJumpToGate = null }) {
  const toast = useToast();
  const defaultTarget =
    environments.find((e) => /^(?:prod|production)$/i.test(e)) || environments[environments.length - 1];
  const defaultBaseline =
    environments.find((e) => e !== defaultTarget && /staging/i.test(e)) ||
    environments.find((e) => e !== defaultTarget) ||
    environments[0];

  const [target, setTarget] = useState(defaultTarget);
  const [baseline, setBaseline] = useState(defaultBaseline);
  const [format, setFormat] = useState('env');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const [adoptKeys, setAdoptKeys] = useState([]);
  const [alignKeys, setAlignKeys] = useState([]);
  const [simResult, setSimResult] = useState(null);

  const typeMismatchKeys = useMemo(() => {
    if (!drift?.matrix?.rows) return [];
    return drift.matrix.rows
      .filter(
        (r) =>
          r.rowStatus === 'type-mismatch' &&
          r.cells[target]?.status !== 'missing' &&
          r.cells[baseline]?.status !== 'missing'
      )
      .map((r) => r.key);
  }, [drift, target, baseline]);

  const loadPatch = useCallback(async () => {
    if (!target || !baseline || target === baseline) {
      setError('Target and baseline environments must differ.');
      setData(null);
      return;
    }
    try {
      setLoading(true);
      setError('');
      const res = await getFixPatch(projectId, { target, baseline, format });
      setData(res);
      const initialAdopt = [...(res.proposals || []), ...(res.placeholders || [])];
      if (focusKey && initialAdopt.includes(focusKey)) {
        setAdoptKeys([focusKey, ...initialAdopt.filter((k) => k !== focusKey)]);
      } else {
        setAdoptKeys(initialAdopt);
      }
      if (focusKey && typeMismatchKeys.includes(focusKey)) {
        setAlignKeys([focusKey]);
      } else {
        setAlignKeys([]);
      }
    } catch (err) {
      setError(err.message);
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [projectId, target, baseline, format, focusKey, typeMismatchKeys]);

  useEffect(() => {
    loadPatch();
  }, [loadPatch]);

  useEffect(() => {
    if (!target || !baseline || target === baseline) return;
    let active = true;
    simulateRemediation(projectId, { target, baseline, adoptKeys, alignKeys })
      .then((res) => {
        if (active) setSimResult(res);
      })
      .catch(() => {
        if (active) setSimResult(null);
      });
    return () => {
      active = false;
    };
  }, [projectId, target, baseline, adoptKeys, alignKeys]);

  function toggleItem(list, setter, key) {
    setter(list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);
  }

  async function handleCopy() {
    if (!data?.patch) return;
    const ok = await copyTextSafe(data.patch);
    if (ok) {
      setCopied(true);
      toast.success('Copied patch snippet to clipboard.');
      setTimeout(() => setCopied(false), 1800);
    } else {
      toast.error('Clipboard access blocked — use Download instead.');
    }
  }

  function handleDownload() {
    if (!data?.patch) return;
    const ext = format === 'env' ? 'env' : format;
    const blob = new Blob([data.patch], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `driftwatch-${target}-fix.${ext}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast.success(`Downloaded driftwatch-${target}-fix.${ext}`);
  }

  const nothingToFix =
    data &&
    data.placeholders.length === 0 &&
    data.proposals.length === 0 &&
    data.conflicts.length === 0;

  return (
    <div className="stack-lg">
      <section className="card" aria-label="What-If remediation simulator">
        <div className="matrix-toolbar" style={{ marginBottom: '0.6rem' }}>
          <div>
            <h2 className="row-inline" style={{ margin: 0, fontSize: '1.1rem' }}>
              <TrendingUp size={18} color="#22c55e" /> Interactive &ldquo;What-If&rdquo; Sync Score Simulator
            </h2>
            <div className="muted" style={{ fontSize: '0.82rem' }}>
              Toggle missing keys or type fixes below to preview exact Sync Score impact before promoting
              {focusKey && (
                <span className="chip" style={{ marginLeft: '0.5rem', borderColor: 'rgba(56, 189, 248, 0.5)', color: '#7dd3fc' }}>
                  Focused: {focusKey}
                </span>
              )}
            </div>
          </div>

          {simResult && (
            <div className="card-subtle row-actions" style={{ padding: '0.55rem 0.9rem' }}>
              <div>
                <div className="muted" style={{ fontSize: '0.72rem' }}>Current</div>
                <strong>{simResult.beforeScore.toFixed(1)}%</strong>
              </div>
              <span className="muted">→</span>
              <div>
                <div className="muted" style={{ fontSize: '0.72rem' }}>Projected</div>
                <strong style={{ color: '#22c55e', fontSize: '1.15rem' }}>
                  {simResult.projectedScore.toFixed(1)}%
                </strong>
              </div>
              <span className="sev-badge sev-INFO">+{simResult.delta.toFixed(1)}%</span>
            </div>
          )}
        </div>

        {data && (
          <div className="grid-2" style={{ gap: '0.8rem' }}>
            <div className="card-subtle">
              <strong style={{ fontSize: '0.85rem' }}>
                Adopt Missing Keys into {target} ({(data.proposals?.length || 0) + (data.placeholders?.length || 0)})
              </strong>
              <div className="stack-sm" style={{ marginTop: '0.5rem' }}>
                {[...(data.proposals || []), ...(data.placeholders || [])].map((key) => {
                  const isSec = (data.placeholders || []).includes(key);
                  const isFocused = focusKey === key;
                  return (
                    <label
                      key={key}
                      className="row-inline"
                      style={{
                        cursor: 'pointer',
                        fontSize: '0.84rem',
                        padding: isFocused ? '0.2rem 0.4rem' : 0,
                        borderRadius: '6px',
                        background: isFocused ? 'rgba(56, 189, 248, 0.12)' : 'transparent'
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={adoptKeys.includes(key)}
                        onChange={() => toggleItem(adoptKeys, setAdoptKeys, key)}
                      />
                      <code className="mono">{key}</code>
                      <span className="chip">{isSec ? 'secret placeholder' : 'proposal'}</span>
                    </label>
                  );
                })}
                {(data.proposals?.length || 0) + (data.placeholders?.length || 0) === 0 && (
                  <span className="muted" style={{ fontSize: '0.82rem' }}>No missing keys to adopt.</span>
                )}
              </div>
            </div>

            <div className="card-subtle">
              <strong style={{ fontSize: '0.85rem' }}>
                Align Type Mismatches ({typeMismatchKeys.length})
              </strong>
              <div className="stack-sm" style={{ marginTop: '0.5rem' }}>
                {typeMismatchKeys.map((key) => {
                  const isFocused = focusKey === key;
                  return (
                    <label
                      key={key}
                      className="row-inline"
                      style={{
                        cursor: 'pointer',
                        fontSize: '0.84rem',
                        padding: isFocused ? '0.2rem 0.4rem' : 0,
                        borderRadius: '6px',
                        background: isFocused ? 'rgba(56, 189, 248, 0.12)' : 'transparent'
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={alignKeys.includes(key)}
                        onChange={() => toggleItem(alignKeys, setAlignKeys, key)}
                      />
                      <code className="mono">{key}</code>
                      <span className="chip">match {baseline} type</span>
                    </label>
                  );
                })}
                {typeMismatchKeys.length === 0 && (
                  <span className="muted" style={{ fontSize: '0.82rem' }}>
                    No explicit type mismatches between {target} and {baseline}.
                  </span>
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      <section className="card" aria-label="Safe remediation patch studio">
        <div className="matrix-toolbar">
          <div>
            <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Safe Fix Patch Output</h2>
            <div className="muted" style={{ fontSize: '0.82rem' }}>
              Generate missing configuration keys without exposing baseline secrets
            </div>
          </div>
          <div className="row-actions">
            {onJumpToGate && (
              <button type="button" className="btn" onClick={onJumpToGate}>
                <Rocket size={15} /> Test Promotion Gate
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleCopy}
              disabled={!data || nothingToFix}
            >
              <Copy size={15} /> {copied ? 'Copied!' : 'Copy Patch'}
            </button>
            <button
              type="button"
              className="btn"
              onClick={handleDownload}
              disabled={!data || nothingToFix}
            >
              <Download size={15} /> Download
            </button>
          </div>
        </div>

        <div className="alert alert-info row-inline" style={{ width: '100%', marginBottom: '1rem' }}>
          <ShieldAlert size={16} />
          <span>
            <strong>Zero-secret guarantee:</strong> Missing secret keys emit <code>&lt;REPLACE_ME&gt;</code> placeholders; non-secret values are proposals only.
          </span>
        </div>

        <div className="grid-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem' }}>
          <div className="form-row">
            <label htmlFor="studio-target">Target Environment</label>
            <select id="studio-target" className="select" value={target} onChange={(e) => setTarget(e.target.value)}>
              {environments.map((env) => (
                <option key={env} value={env}>{env}</option>
              ))}
            </select>
          </div>
          <div className="form-row">
            <label htmlFor="studio-baseline">Baseline Environment</label>
            <select id="studio-baseline" className="select" value={baseline} onChange={(e) => setBaseline(e.target.value)}>
              {environments.map((env) => (
                <option key={env} value={env}>{env}</option>
              ))}
            </select>
          </div>
          <div className="form-row">
            <label htmlFor="studio-format">Patch Format</label>
            <select id="studio-format" className="select" value={format} onChange={(e) => setFormat(e.target.value)}>
              <option value="env">.env</option>
              <option value="yaml">YAML</option>
              <option value="json">JSON</option>
            </select>
          </div>
        </div>

        {error && <div className="alert alert-error">{error}</div>}
        {loading && <div className="skeleton" style={{ height: '140px', marginTop: '0.5rem' }} />}

        {!loading && data && (
          <div className="stack-sm">
            <div className="chips">
              <span className="chip">{data.placeholders.length} secret placeholder(s)</span>
              <span className="chip">{data.proposals.length} non-secret proposal(s)</span>
              <span className="chip">{data.conflicts.length} manual conflict(s)</span>
            </div>
            <PatchCodeViewer text={data.patch} />
          </div>
        )}
      </section>
    </div>
  );
}
