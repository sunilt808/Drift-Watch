import { useState, useMemo, useEffect, useCallback } from 'react';
import { GitCompare, Activity, ChevronLeft, ChevronRight } from 'lucide-react';
import {
  compareSnapshotVersions,
  listSnapshots,
  listAuditEvents,
  recordCiHealOutcome
} from '../api/client';
import { useToast } from '../hooks/useToast';

const EMPTY_ARRAY = [];

function formatDiffCell(cell) {
  if (!cell || cell.status === 'missing') return '∅ missing';
  if (cell.classification === 'secret') return `🔒 ${cell.preview || '••••'}`;
  if (cell.status === 'null') return 'null';
  if (cell.status === 'empty') return '"" (empty)';
  return String(cell.value);
}

function changeBadgeInfo(changeType) {
  if (changeType === 'added') return { cls: 'sev-badge sev-INFO', label: '+ Added' };
  if (changeType === 'removed') return { cls: 'sev-badge sev-HIGH', label: '- Removed' };
  return { cls: 'sev-badge sev-MEDIUM', label: '~ Changed' };
}

export default function HistoryTimeline({
  projectId,
  environments,
  initialSnapshots = EMPTY_ARRAY,
  initialAuditEvents = EMPTY_ARRAY
}) {
  const toast = useToast();
  const [envFilter, setEnvFilter] = useState('ALL');
  const [snapPage, setSnapPage] = useState(1);
  const [snapItems, setSnapItems] = useState(initialSnapshots);
  const [snapMeta, setSnapMeta] = useState({ page: 1, totalPages: 1, total: initialSnapshots.length });

  const [eventFilter, setEventFilter] = useState('ALL');
  const [auditPage, setAuditPage] = useState(1);
  const [auditItems, setAuditItems] = useState(initialAuditEvents);
  const [auditMeta, setAuditMeta] = useState({ page: 1, totalPages: 1, total: initialAuditEvents.length });
  const [expandedEventId, setExpandedEventId] = useState(null);

  const [compareEnv, setCompareEnv] = useState('');
  const [fromVer, setFromVer] = useState('');
  const [toVer, setToVer] = useState('');
  const [diffResult, setDiffResult] = useState(null);
  const [diffError, setDiffError] = useState('');
  const [comparing, setComparing] = useState(false);

  const fetchSnapshotsPage = useCallback(async () => {
    try {
      const res = await listSnapshots(projectId, {
        environment: envFilter,
        page: snapPage,
        limit: 12
      });
      setSnapItems(res.snapshots || []);
      if (res.pagination) setSnapMeta(res.pagination);
    } catch {
      // Fallback safely to cached items
    }
  }, [projectId, envFilter, snapPage]);

  const fetchAuditPage = useCallback(async () => {
    try {
      const res = await listAuditEvents(projectId, {
        eventType: eventFilter,
        page: auditPage,
        limit: 15
      });
      setAuditItems(res.events || []);
      if (res.pagination) setAuditMeta(res.pagination);
    } catch {
      // Fallback safely
    }
  }, [projectId, eventFilter, auditPage]);

  useEffect(() => {
    fetchSnapshotsPage();
  }, [fetchSnapshotsPage, initialSnapshots]);

  useEffect(() => {
    fetchAuditPage();
  }, [fetchAuditPage, initialAuditEvents]);

  const versionsByEnv = useMemo(() => {
    const map = {};
    const source = initialSnapshots.length >= snapItems.length ? initialSnapshots : snapItems;
    for (const env of environments || []) {
      map[env] = source
        .filter((s) => s.environment === env)
        .map((s) => s.version)
        .sort((a, b) => a - b);
    }
    return map;
  }, [environments, initialSnapshots, snapItems]);

  const comparableEnvs = useMemo(
    () => (environments || []).filter((env) => (versionsByEnv[env] || []).length >= 2),
    [environments, versionsByEnv]
  );

  useEffect(() => {
    if (comparableEnvs.length === 0) {
      setCompareEnv('');
      setFromVer('');
      setToVer('');
      setDiffResult(null);
      return;
    }
    setCompareEnv((prev) => (prev && comparableEnvs.includes(prev) ? prev : comparableEnvs[0]));
  }, [comparableEnvs]);

  useEffect(() => {
    const vers = versionsByEnv[compareEnv] || [];
    if (vers.length < 2) return;
    const fromOk = vers.includes(Number(fromVer));
    const toOk = vers.includes(Number(toVer));
    if (fromOk && toOk && fromVer !== toVer) return;
    setFromVer(String(vers[vers.length - 2]));
    setToVer(String(vers[vers.length - 1]));
  }, [compareEnv, versionsByEnv, fromVer, toVer]);

  async function handleCompare(e) {
    e.preventDefault();
    if (!compareEnv || !fromVer || !toVer) return;
    if (fromVer === toVer) {
      setDiffError('Select two different version numbers to compare.');
      return;
    }
    try {
      setComparing(true);
      setDiffError('');
      const res = await compareSnapshotVersions(projectId, {
        environment: compareEnv,
        from: Number(fromVer),
        to: Number(toVer)
      });
      setDiffResult(res);
    } catch (err) {
      setDiffError(err.message);
      setDiffResult(null);
    } finally {
      setComparing(false);
    }
  }

  return (
    <div className="stack-lg">
      <section className="card" aria-label="Compare snapshot versions">
        <div className="panel-header">
          <div>
            <h2 className="panel-title row-inline">
              <GitCompare size={16} style={{ color: 'var(--accent)' }} /> Side-by-Side Version Delta Diff
            </h2>
            <div className="panel-sub">
              Inspect keys added, changed, or removed between two immutable versions (secrets stay HMAC-masked)
            </div>
          </div>
        </div>

        {comparableEnvs.length === 0 ? (
          <div className="alert alert-info">
            Upload at least <strong>2 snapshot versions</strong> for any single environment to unlock version-to-version diffing.
          </div>
        ) : (
          <form onSubmit={handleCompare}>
            <div className="grid-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.75rem', alignItems: 'end' }}>
              <div className="form-row" style={{ marginBottom: 0 }}>
                <label htmlFor="cmp-env">Environment</label>
                <select
                  id="cmp-env"
                  className="select"
                  value={compareEnv}
                  onChange={(e) => {
                    const nextEnv = e.target.value;
                    setCompareEnv(nextEnv);
                    const vers = versionsByEnv[nextEnv] || [];
                    if (vers.length >= 2) {
                      setFromVer(String(vers[vers.length - 2]));
                      setToVer(String(vers[vers.length - 1]));
                    }
                    setDiffResult(null);
                  }}
                >
                  {comparableEnvs.map((env) => (
                    <option key={env} value={env}>{env}</option>
                  ))}
                </select>
              </div>

              <div className="form-row" style={{ marginBottom: 0 }}>
                <label htmlFor="cmp-from">Version A (From)</label>
                <select id="cmp-from" className="select" value={fromVer} onChange={(e) => setFromVer(e.target.value)}>
                  {(versionsByEnv[compareEnv] || []).map((v) => (
                    <option key={v} value={v}>v{v}</option>
                  ))}
                </select>
              </div>

              <div className="form-row" style={{ marginBottom: 0 }}>
                <label htmlFor="cmp-to">Version B (To)</label>
                <select id="cmp-to" className="select" value={toVer} onChange={(e) => setToVer(e.target.value)}>
                  {(versionsByEnv[compareEnv] || []).map((v) => (
                    <option key={v} value={v}>v{v}</option>
                  ))}
                </select>
              </div>

              <button type="submit" className="btn btn-primary" disabled={comparing || fromVer === toVer}>
                {comparing ? 'Comparing…' : 'Compare Versions'}
              </button>
            </div>
            {fromVer && toVer && fromVer === toVer && (
              <div style={{ fontSize: '0.78rem', marginTop: '0.45rem', color: 'var(--diff-fg)' }}>
                Choose two different version numbers (From ≠ To) to compare.
              </div>
            )}
          </form>
        )}

        {diffError && <div className="alert alert-error" style={{ marginTop: '0.75rem' }}>{diffError}</div>}

        {diffResult && (
          <div style={{ marginTop: '1rem' }}>
            <div className="chips" style={{ marginBottom: '0.75rem' }}>
              <span className="sev-badge sev-INFO">+{diffResult.counts.added} Added</span>
              <span className="sev-badge sev-MEDIUM">~{diffResult.counts.modified} Changed</span>
              <span className="sev-badge sev-HIGH">-{diffResult.counts.removed} Removed</span>
              <span className="chip">{diffResult.counts.unchanged} Unchanged</span>
            </div>

            <div className="matrix-scroll">
              <table className="matrix-table">
                <thead>
                  <tr>
                    <th className="matrix-key-col">Key Path</th>
                    <th>Delta</th>
                    <th>Version A (v{diffResult.fromVersion})</th>
                    <th>Version B (v{diffResult.toVersion})</th>
                  </tr>
                </thead>
                <tbody>
                  {diffResult.changes
                    .filter((c) => c.changeType !== 'unchanged')
                    .map((c) => {
                      const badge = changeBadgeInfo(c.changeType);
                      return (
                        <tr key={c.key} className={`diff-${c.changeType}`}>
                          <td className="matrix-key-col">{c.key}</td>
                          <td><span className={badge.cls}>{badge.label}</span></td>
                          <td className="cell-val">{formatDiffCell(c.before)}</td>
                          <td className="cell-val">{formatDiffCell(c.after)}</td>
                        </tr>
                      );
                    })}
                  {diffResult.changes.every((c) => c.changeType === 'unchanged') && (
                    <tr>
                      <td colSpan={4} className="muted">
                        No differences between v{diffResult.fromVersion} and v{diffResult.toVersion}.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      <div className="grid-2">
        <section className="card" aria-label="Snapshot version history">
          <div className="panel-header">
            <h2 className="panel-title">
              Snapshots ({snapMeta.total})
            </h2>

            <div className="filter-group">
              {['ALL', ...(environments || [])].map((env) => (
                <button
                  key={env}
                  type="button"
                  className={`filter-pill ${envFilter === env ? 'active' : ''}`}
                  onClick={() => {
                    setEnvFilter(env);
                    setSnapPage(1);
                  }}
                >
                  {env}
                </button>
              ))}
            </div>
          </div>

          {snapItems.length === 0 ? (
            <div className="muted">No snapshots uploaded yet for this filter.</div>
          ) : (
            <div className="list-stack" style={{ maxHeight: '380px', overflowY: 'auto' }}>
              {snapItems.map((snap) => (
                <div key={snap.id} className="list-row">
                  <div className="row-between">
                    <div className="row-inline">
                      <strong>{snap.environment}</strong>
                      <span className="chip mono">v{snap.version}</span>
                      <span className={`chip mono env-chip env-fmt-${snap.format}`}>{snap.format}</span>
                    </div>
                    <span className="muted" style={{ fontSize: '0.76rem' }}>
                      {new Date(snap.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <div className="muted" style={{ fontSize: '0.79rem', marginTop: '0.28rem' }}>
                    {snap.summary.totalKeys} keys · {snap.summary.secretCount} masked secrets · {snap.summary.warningCount} warning(s)
                  </div>
                </div>
              ))}
            </div>
          )}

          {snapMeta.totalPages > 1 && (
            <div className="row-between" style={{ marginTop: '0.75rem' }}>
              <span className="muted" style={{ fontSize: '0.78rem' }}>
                Page {snapMeta.page} of {snapMeta.totalPages}
              </span>
              <div className="row-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={snapPage <= 1}
                  onClick={() => setSnapPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft size={13} /> Prev
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={snapPage >= snapMeta.totalPages}
                  onClick={() => setSnapPage((p) => p + 1)}
                >
                  Next <ChevronRight size={13} />
                </button>
              </div>
            </div>
          )}
        </section>

        <section className="card" aria-label="Persisted audit event feed">
          <div className="panel-header">
            <h2 className="panel-title row-inline">
              <Activity size={16} style={{ color: 'var(--accent)' }} /> Audit Activity ({auditMeta.total})
            </h2>
            <div className="filter-group">
              {[
                { id: 'ALL', label: 'All' },
                { id: 'GATE', label: 'Gates' },
                { id: 'SNAPSHOT', label: 'Snapshots' },
                { id: 'POLICY', label: 'Policies' },
                { id: 'CI_HEAL', label: 'AI Healer' }
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`filter-pill ${eventFilter === t.id ? 'active' : ''}`}
                  onClick={() => {
                    setEventFilter(t.id);
                    setAuditPage(1);
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {auditItems.length === 0 ? (
            <div className="muted">No audit events match this category yet.</div>
          ) : (
            <div className="list-stack" style={{ maxHeight: '380px', overflowY: 'auto' }}>
              {auditItems.map((ev) => {
                const isOpen = expandedEventId === ev.id;
                const hasMeta = ev.metadata && Object.keys(ev.metadata).length > 0;
                return (
                  <div key={ev.id} className="list-row">
                    <div className="row-between">
                      <div className="row-inline" style={{ flexWrap: 'wrap' }}>
                        <span
                          className={`sev-badge ${
                            ev.status === 'blocked' ? 'sev-HIGH' : ev.status === 'warn' ? 'sev-MEDIUM' : 'sev-INFO'
                          }`}
                        >
                          {ev.eventType}
                        </span>
                        {ev.actor && <span className="chip mono">{ev.actor}</span>}
                      </div>
                      <span className="muted" style={{ fontSize: '0.75rem' }}>
                        {new Date(ev.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.83rem', marginTop: '0.32rem' }}>{ev.summary}</div>
                    {ev.eventType === 'CI_HEAL_ANALYZED' && (
                      <div style={{ marginTop: '0.45rem', display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }}>
                        <span className="muted" style={{ fontSize: '0.73rem' }}>
                          {ev.metadata?.outcome ? `Outcome: ${ev.metadata.outcome}` : 'Mark outcome:'}
                        </span>
                        {[
                          { id: 'accurate', label: 'Accurate' },
                          { id: 'pr_merged', label: 'PR Merged' },
                          { id: 'rerun_resolved', label: 'Rerun Fixed' },
                          { id: 'false_positive', label: 'False Positive' }
                        ].map((opt) => {
                          const active = ev.metadata?.outcome === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              className={`filter-pill ${active ? 'active' : ''}`}
                              style={{ padding: '0.16rem 0.5rem', fontSize: '0.72rem' }}
                              onClick={async () => {
                                try {
                                  const res = await recordCiHealOutcome(projectId, ev.id, { outcome: opt.id });
                                  setAuditItems((prev) =>
                                    prev.map((item) => (item.id === ev.id ? res.auditEvent : item))
                                  );
                                  toast.success(`Recorded CI Heal feedback: ${opt.label}.`);
                                } catch (err) {
                                  toast.error(err.message);
                                }
                              }}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {hasMeta && (
                      <div style={{ marginTop: '0.4rem' }}>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          style={{ padding: '0.15rem 0.45rem', fontSize: '0.73rem' }}
                          onClick={() => setExpandedEventId(isOpen ? null : ev.id)}
                        >
                          {isOpen ? 'Hide Metadata' : 'Inspect Metadata'}
                        </button>
                        {isOpen && (
                          <pre className="code-pre" style={{ marginTop: '0.4rem', fontSize: '0.74rem' }}>
                            {JSON.stringify(ev.metadata, null, 2)}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {auditMeta.totalPages > 1 && (
            <div className="row-between" style={{ marginTop: '0.75rem' }}>
              <span className="muted" style={{ fontSize: '0.78rem' }}>
                Page {auditMeta.page} of {auditMeta.totalPages}
              </span>
              <div className="row-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={auditPage <= 1}
                  onClick={() => setAuditPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft size={13} /> Prev
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={auditPage >= auditMeta.totalPages}
                  onClick={() => setAuditPage((p) => p + 1)}
                >
                  Next <ChevronRight size={13} />
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
