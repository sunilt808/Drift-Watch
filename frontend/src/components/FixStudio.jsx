import { useState, useEffect, useCallback, useMemo } from 'react';
import { Copy, Download, ShieldAlert, TrendingUp, Rocket, Columns2, FileCode } from 'lucide-react';
import { getFixPatch, simulateRemediation, copyTextSafe } from '../api/client';
import { useToast } from '../hooks/useToast';

function renderLineWithPlaceholders(line) {
  if (!line.includes('<REPLACE_ME>')) return line || ' ';
  const parts = line.split(/(<REPLACE_ME>)/g);
  return parts.map((part, idx) =>
    part === '<REPLACE_ME>' ? (
      <span key={idx} className="replace-pill">
        {part}
      </span>
    ) : (
      part
    )
  );
}

function PatchCodeViewer({ text }) {
  const lines = String(text || '').split(/\r?\n/);
  return (
    <div className="patch-viewer" role="region" aria-label="Generated patch preview">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        const isComment = trimmed.startsWith('#');
        const inlineCommentIdx = !isComment ? line.indexOf(' # ') : -1;
        const codePart = inlineCommentIdx >= 0 ? line.slice(0, inlineCommentIdx) : line;
        const commentPart = inlineCommentIdx >= 0 ? line.slice(inlineCommentIdx) : '';
        const hasPlaceholder = codePart.includes('<REPLACE_ME>');
        const isKv = trimmed.includes('=') || trimmed.includes(':');
        return (
          <div key={i} className="patch-line">
            <span className="patch-ln">{i + 1}</span>
            {isComment ? (
              <span className="patch-comment">{line || ' '}</span>
            ) : (
              <span
                className={
                  hasPlaceholder
                    ? 'patch-secret-placeholder'
                    : isKv
                      ? 'patch-kv'
                      : ''
                }
              >
                {renderLineWithPlaceholders(codePart)}
                {commentPart && <span className="patch-comment">{commentPart}</span>}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function formatMatrixCellPreview(cell) {
  if (!cell || cell.status === 'missing') return '∅ missing';
  if (cell.classification === 'secret') return `${cell.preview || '••••'} (secret)`;
  if (cell.status === 'null') return 'null';
  if (cell.status === 'empty') return '"" (empty)';
  return String(cell.value);
}

export default function FixStudio({
  projectId,
  environments,
  drift,
  focusKey = null,
  focusPair = null,
  onJumpToGate = null
}) {
  const toast = useToast();
  const defaultTarget =
    environments.find((e) => /^(?:prod|production)$/i.test(e)) || environments[environments.length - 1];
  const defaultBaseline =
    environments.find((e) => e !== defaultTarget && /staging/i.test(e)) ||
    environments.find((e) => e !== defaultTarget) ||
    environments[0];

  const [target, setTarget] = useState(focusPair?.target || defaultTarget);
  const [baseline, setBaseline] = useState(focusPair?.baseline || defaultBaseline);
  const [format, setFormat] = useState('env');
  const [patchView, setPatchView] = useState('unified');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const [adoptKeys, setAdoptKeys] = useState([]);
  const [alignKeys, setAlignKeys] = useState([]);
  const [simResult, setSimResult] = useState(null);

  useEffect(() => {
    if (focusPair?.target && environments.includes(focusPair.target)) {
      setTarget(focusPair.target);
    }
    if (focusPair?.baseline && environments.includes(focusPair.baseline)) {
      setBaseline(focusPair.baseline);
    }
  }, [focusPair, environments]);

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

  const splitRows = useMemo(() => {
    if (!data) return [];
    const rowByKey = new Map((drift?.matrix?.rows || []).map((r) => [r.key, r]));
    const items = [];
    for (const key of data.placeholders || []) {
      const row = rowByKey.get(key);
      items.push({
        key,
        kind: 'secret placeholder',
        badgeClass: 'chip chip-accent',
        currentText: formatMatrixCellPreview(row?.cells?.[target]),
        proposedText: '<REPLACE_ME>'
      });
    }
    for (const key of data.proposals || []) {
      const row = rowByKey.get(key);
      const baseCell = row?.cells?.[baseline];
      items.push({
        key,
        kind: 'proposal',
        badgeClass: 'chip chip-ok',
        currentText: formatMatrixCellPreview(row?.cells?.[target]),
        proposedText: baseCell ? `${formatMatrixCellPreview(baseCell)} (${baseCell.type})` : `adopt from ${baseline}`
      });
    }
    for (const key of data.conflicts || []) {
      const row = rowByKey.get(key);
      items.push({
        key,
        kind: 'conflict',
        badgeClass: 'chip chip-warn',
        currentText: formatMatrixCellPreview(row?.cells?.[target]),
        proposedText: `Review vs ${baseline}: ${formatMatrixCellPreview(row?.cells?.[baseline])}`
      });
    }
    return items;
  }, [data, drift, target, baseline]);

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
        <div className="panel-header">
          <div>
            <h2 className="panel-title row-inline">
              <TrendingUp size={16} style={{ color: 'var(--ok)' }} /> Interactive &ldquo;What-If&rdquo; Sync Score Simulator
            </h2>
            <div className="panel-sub">
              Toggle missing keys or type fixes below to preview exact Sync Score impact before promoting
              {focusKey && (
                <span className="chip chip-accent" style={{ marginLeft: '0.5rem' }}>
                  Focused: {focusKey}
                </span>
              )}
            </div>
          </div>

          {simResult && (
            <div className="card-subtle stack-sm" style={{ padding: '0.55rem 0.85rem', minWidth: '240px' }}>
              <div className="row-actions" style={{ justifyContent: 'space-between' }}>
                <div>
                  <div className="muted" style={{ fontSize: '0.68rem', textTransform: 'uppercase' }}>Current</div>
                  <strong className="mono">{simResult.beforeScore.toFixed(1)}%</strong>
                </div>
                <span className="muted">→</span>
                <div>
                  <div className="muted" style={{ fontSize: '0.68rem', textTransform: 'uppercase' }}>Projected</div>
                  <strong className="mono" style={{ color: 'var(--ok-fg)', fontSize: '1.05rem' }}>
                    {simResult.projectedScore.toFixed(1)}%
                  </strong>
                </div>
                <span className="sev-badge sev-INFO">+{simResult.delta.toFixed(1)}%</span>
              </div>
              <div className="score-meter-track" aria-label="Projected sync score meter">
                <div
                  className="score-meter-base"
                  style={{ width: `${Math.max(0, Math.min(100, simResult.beforeScore))}%` }}
                />
                <div
                  className="score-meter-proj"
                  style={{ width: `${Math.max(0, Math.min(100, simResult.projectedScore))}%` }}
                />
              </div>
            </div>
          )}
        </div>

        {data && (
          <div className="grid-2" style={{ gap: '0.85rem' }}>
            <div className="list-stack">
              <div className="list-row" style={{ background: 'var(--surface-alt)', padding: '0.62rem 0.85rem' }}>
                <strong style={{ fontSize: '0.82rem' }}>
                  Adopt Missing Keys into {target} ({(data.proposals?.length || 0) + (data.placeholders?.length || 0)})
                </strong>
              </div>
              {(data.proposals?.length || 0) + (data.placeholders?.length || 0) === 0 ? (
                <div className="list-row muted" style={{ fontSize: '0.82rem' }}>
                  No missing keys to adopt.
                </div>
              ) : (
                [...(data.proposals || []), ...(data.placeholders || [])].map((key) => {
                  const isSec = (data.placeholders || []).includes(key);
                  const isFocused = focusKey === key;
                  return (
                    <label
                      key={key}
                      className="list-row checkbox-row fix-check-row"
                      style={{
                        padding: '0.58rem 0.85rem',
                        background: isFocused ? 'var(--accent-subtle)' : undefined
                      }}
                    >
                      <span className="row-inline" style={{ minWidth: 0, flex: 1 }}>
                        <input
                          type="checkbox"
                          checked={adoptKeys.includes(key)}
                          onChange={() => toggleItem(adoptKeys, setAdoptKeys, key)}
                        />
                        <code className="mono" style={{ overflowWrap: 'anywhere' }}>{key}</code>
                      </span>
                      <span className={`chip ${isSec ? 'chip-accent' : ''}`} style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
                        {isSec ? 'secret placeholder' : 'proposal'}
                      </span>
                    </label>
                  );
                })
              )}
            </div>

            <div className="list-stack">
              <div className="list-row" style={{ background: 'var(--surface-alt)', padding: '0.62rem 0.85rem' }}>
                <strong style={{ fontSize: '0.82rem' }}>
                  Align Type Mismatches ({typeMismatchKeys.length})
                </strong>
              </div>
              {typeMismatchKeys.length === 0 ? (
                <div className="list-row muted" style={{ fontSize: '0.82rem' }}>
                  No explicit type mismatches between {target} and {baseline}.
                </div>
              ) : (
                typeMismatchKeys.map((key) => {
                  const isFocused = focusKey === key;
                  return (
                    <label
                      key={key}
                      className="list-row checkbox-row fix-check-row"
                      style={{
                        padding: '0.58rem 0.85rem',
                        background: isFocused ? 'var(--accent-subtle)' : undefined
                      }}
                    >
                      <span className="row-inline" style={{ minWidth: 0, flex: 1 }}>
                        <input
                          type="checkbox"
                          checked={alignKeys.includes(key)}
                          onChange={() => toggleItem(alignKeys, setAlignKeys, key)}
                        />
                        <code className="mono" style={{ overflowWrap: 'anywhere' }}>{key}</code>
                      </span>
                      <span className="chip" style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>match {baseline} type</span>
                    </label>
                  );
                })
              )}
            </div>
          </div>
        )}
      </section>

      <section className="card" aria-label="Safe remediation patch studio">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Safe Fix Patch Output</h2>
            <div className="panel-sub">
              Generate missing configuration keys without exposing baseline secrets
            </div>
          </div>
          <div className="fix-studio-toolbar">
            <div className="segmented-control" role="group" aria-label="Patch view mode">
              <button
                type="button"
                aria-pressed={patchView === 'unified'}
                className={`filter-pill ${patchView === 'unified' ? 'active' : ''}`}
                onClick={() => setPatchView('unified')}
              >
                <FileCode size={13} /> Unified Patch
              </button>
              <button
                type="button"
                aria-pressed={patchView === 'split'}
                className={`filter-pill ${patchView === 'split' ? 'active' : ''}`}
                onClick={() => setPatchView('split')}
              >
                <Columns2 size={13} /> Side-by-Side Diff
              </button>
            </div>
            <span className="toolbar-sep" aria-hidden="true" />
            <div className="row-actions">
              {onJumpToGate && (
                <button type="button" className="btn" onClick={onJumpToGate}>
                  <Rocket size={14} /> Test Promotion Gate
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleCopy}
                disabled={!data || nothingToFix}
              >
                <Copy size={14} /> {copied ? 'Copied!' : 'Copy Patch'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={handleDownload}
                disabled={!data || nothingToFix}
              >
                <Download size={14} /> Download
              </button>
            </div>
          </div>
        </div>

        <div className="alert alert-info row-inline" style={{ width: '100%', marginBottom: '0.9rem' }}>
          <ShieldAlert size={15} style={{ flexShrink: 0 }} />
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

            {patchView === 'unified' ? (
              <PatchCodeViewer text={data.patch} />
            ) : splitRows.length === 0 ? (
              <div className="alert alert-ok">
                No missing keys or conflicts between {target} and {baseline}.
              </div>
            ) : (
              <div className="matrix-scroll sbs-scroll-wrap" aria-label="Side-by-side patch diff">
                <table className="matrix-table sbs-diff-table">
                  <thead>
                    <tr>
                      <th className="matrix-key-col">Key Path</th>
                      <th>Tag</th>
                      <th>Current ({target})</th>
                      <th>Proposed Addition / Mask</th>
                    </tr>
                  </thead>
                  <tbody>
                    {splitRows.map((item) => (
                      <tr key={item.key} className={item.kind === 'conflict' ? 'diff-modified' : 'diff-added'}>
                        <td className="matrix-key-col" data-label="Key Path">
                          {item.key}
                        </td>
                        <td data-label="Tag">
                          <span className={item.badgeClass} style={{ whiteSpace: 'nowrap' }}>{item.kind}</span>
                        </td>
                        <td className="cell-val" data-label={`Current (${target})`}>
                          {item.currentText}
                        </td>
                        <td className="cell-val" data-label="Proposed Addition / Mask">
                          {item.proposedText === '<REPLACE_ME>' ? (
                            <span className="replace-pill">&lt;REPLACE_ME&gt;</span>
                          ) : (
                            item.proposedText
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
