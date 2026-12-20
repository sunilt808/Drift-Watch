import { useEffect, useRef, useState } from 'react';
import { X, Lock, Wrench, EyeOff, ShieldAlert, ClipboardCopy, History, RotateCcw } from 'lucide-react';
import { copyTextSafe, getKeyHistory, getRollbackPatch } from '../api/client';
import { useToast } from '../hooks/useToast';

export default function MatrixDrawer({
  projectId,
  row,
  environments = [],
  findings = [],
  onClose,
  onOpenFixForKey,
  onIgnoreKey,
  inline = false
}) {
  const toast = useToast();
  const closeBtnRef = useRef(null);
  const prevFocusRef = useRef(null);
  const [copiedKeyIssue, setCopiedKeyIssue] = useState(false);
  const [timeline, setTimeline] = useState([]);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [rollbackPreview, setRollbackPreview] = useState(null);
  const [rollbackLoading, setRollbackLoading] = useState(false);

  useEffect(() => {
    setRollbackPreview(null);
    if (!projectId || !row?.key) {
      setTimeline([]);
      setTimelineLoading(false);
      return undefined;
    }

    let active = true;
    setTimelineLoading(true);
    getKeyHistory(projectId, row.key, { limit: 8 })
      .then((res) => {
        if (active) setTimeline(res?.events || []);
      })
      .catch(() => {
        if (active) setTimeline([]);
      })
      .finally(() => {
        if (active) setTimelineLoading(false);
      });

    return () => {
      active = false;
    };
  }, [projectId, row?.key]);

  useEffect(() => {
    if (!row || inline) return undefined;
    prevFocusRef.current = document.activeElement;
    const timer = setTimeout(() => closeBtnRef.current?.focus(), 10);
    function onKey(e) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', onKey);
      if (prevFocusRef.current && typeof prevFocusRef.current.focus === 'function') {
        prevFocusRef.current.focus();
      }
    };
  }, [row, inline, onClose]);

  if (!row) return null;

  const rowFindings = findings.filter((f) => f.key === row.key);

  async function handleCopyKeyIssue() {
    const md = [
      `### Config Key Audit: \`${row.key}\` (${row.rowStatus})`,
      '',
      ...environments.map((env) => {
        const cell = row.cells[env];
        if (!cell || cell.status === 'missing') return `- **${env}:** \`missing\``;
        if (cell.classification === 'secret') return `- **${env}:** \`${cell.preview || '••••'}\` (HMAC secret, len=${cell.length})`;
        return `- **${env}:** \`${String(cell.value)}\` (${cell.type})`;
      }),
      ...(rowFindings.length
        ? ['', '#### Active Findings', ...rowFindings.map((f) => `- **[${f.severity}] \`${f.ruleId}\`:** ${f.message}`)]
        : [])
    ].join('\n');
    const ok = await copyTextSafe(md);
    if (ok) {
      setCopiedKeyIssue(true);
      toast.success(`Copied GitHub Issue summary for ${row.key}.`);
      setTimeout(() => setCopiedKeyIssue(false), 1800);
    } else {
      toast.error('Clipboard access blocked by browser.');
    }
  }

  async function handlePreviewRollback(ev) {
    if (!projectId || !ev?.environment || !ev?.version) return;
    setRollbackLoading(true);
    try {
      const res = await getRollbackPatch(projectId, {
        environment: ev.environment,
        toVersion: ev.version,
        format: 'env'
      });
      setRollbackPreview(res);
    } catch (err) {
      toast.error(err?.message || 'Unable to generate rollback patch.');
    } finally {
      setRollbackLoading(false);
    }
  }

  async function handleCopyRollback() {
    if (!rollbackPreview?.patch) return;
    const ok = await copyTextSafe(rollbackPreview.patch);
    if (ok) toast.success('Copied sanitized rollback patch (<REPLACE_ME> placeholders).');
    else toast.error('Clipboard access blocked by browser.');
  }

  const content = (
    <>
      <div className="drawer-header">
        <div style={{ minWidth: 0 }}>
          <div className="muted" style={{ fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.07em', fontWeight: 600 }}>
            Key Inspector
          </div>
          <h2 className="mono truncate" style={{ margin: '0.15rem 0 0', fontSize: '1.05rem' }}>
            {row.key}
          </h2>
        </div>
        <button
          ref={closeBtnRef}
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={onClose}
          aria-label="Close inspector"
        >
          <X size={16} />
        </button>
      </div>

      <div className="drawer-body stack-md">
        <div className="chips">
          <span className="chip mono">{row.rowStatus}</span>
          {row.isSecret && (
            <span className="chip chip-accent row-inline">
              <Lock size={11} />
              HMAC Secret ({row.secretState})
            </span>
          )}
          <span className="chip">{rowFindings.length} finding(s)</span>
        </div>

        <div className="row-actions">
          {row.rowStatus !== 'consistent' && onOpenFixForKey && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => {
                onOpenFixForKey(row.key);
                if (!inline) onClose();
              }}
            >
              <Wrench size={13} /> Open Fix Studio
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleCopyKeyIssue}
          >
            <ClipboardCopy size={13} /> {copiedKeyIssue ? 'Copied Issue!' : 'Copy GitHub Issue'}
          </button>
          {onIgnoreKey && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onIgnoreKey(row.key)}
            >
              <EyeOff size={13} /> Ignore Key
            </button>
          )}
        </div>

        <div>
          <div className="muted" style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: '0.45rem' }}>
            Environment Values
          </div>
          <div className="list-stack">
            {environments.map((env) => {
              const cell = row.cells[env];
              return (
                <div key={env} className="list-row">
                  <div className="row-between" style={{ marginBottom: '0.22rem' }}>
                    <strong className="mono" style={{ fontSize: '0.76rem', textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--muted)' }}>
                      {env}
                    </strong>
                    <span className="cell-meta">
                      {cell?.status === 'missing'
                        ? 'missing'
                        : `${cell?.type}${cell?.typeInferred ? ' (inferred)' : ''}`}
                    </span>
                  </div>
                  {cell?.status === 'missing' ? (
                    <div style={{ color: 'var(--missing-fg)', fontWeight: 600, fontSize: '0.84rem' }}>
                      Missing in {env}
                    </div>
                  ) : cell?.classification === 'secret' ? (
                    <div className="mono" style={{ color: 'var(--secret-fg)', fontSize: '0.83rem' }}>
                      {cell.preview || '••••'} {typeof cell.length === 'number' ? `(length: ${cell.length})` : '(HMAC-SHA256)'}
                    </div>
                  ) : (
                    <div className="mono" style={{ wordBreak: 'break-word', color: 'var(--text)', fontSize: '0.83rem' }}>
                      {cell?.status === 'null' ? 'null' : cell?.status === 'empty' ? '"" (empty)' : String(cell?.value)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div>
          <div className="muted row-inline" style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: '0.45rem' }}>
            <ShieldAlert size={13} style={{ color: 'var(--accent)' }} /> Active Findings ({rowFindings.length})
          </div>
          {rowFindings.length === 0 ? (
            <div className="alert alert-ok">Zero findings raised for this key.</div>
          ) : (
            <div className="list-stack">
              {rowFindings.map((f, idx) => (
                <div key={idx} className={`list-row finding-${f.severity}`}>
                  <div className="row-inline" style={{ marginBottom: '0.28rem', flexWrap: 'wrap' }}>
                    <span className={`sev-badge sev-${f.severity}`}>{f.severity}</span>
                    <span className="chip mono">{f.ruleId}</span>
                  </div>
                  <div className="muted" style={{ fontSize: '0.82rem' }}>{f.message}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        {projectId && (
          <div>
            <div className="muted row-inline" style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: '0.45rem' }}>
              <History size={13} style={{ color: 'var(--accent)' }} /> Config Time Machine ({timeline.length})
            </div>

            {timelineLoading ? (
              <div className="muted" style={{ fontSize: '0.82rem' }}>Loading key history…</div>
            ) : timeline.length === 0 ? (
              <div className="muted" style={{ fontSize: '0.82rem' }}>No multi-version changes recorded for this key yet.</div>
            ) : (
              <div className="list-stack">
                {timeline.map((ev, idx) => (
                  <div key={`${ev.environment}-${ev.version}-${idx}`} className="list-row">
                    <div className="row-between" style={{ gap: '0.4rem', flexWrap: 'wrap' }}>
                      <div className="row-inline" style={{ gap: '0.35rem', flexWrap: 'wrap' }}>
                        <span className="chip mono" style={{ fontSize: '0.72rem' }}>
                          {ev.environment} · v{ev.version}
                        </span>
                        <span className={`sev-badge sev-${ev.eventType === 'removed' ? 'HIGH' : ev.eventType === 'added' ? 'INFO' : 'MEDIUM'}`}>
                          {ev.eventType}
                        </span>
                        {ev.secretRotated && (
                          <span className="chip chip-accent" style={{ fontSize: '0.7rem' }}>
                            Rotated
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        disabled={rollbackLoading}
                        onClick={() => handlePreviewRollback(ev)}
                        title={`Generate sanitized rollback patch to ${ev.environment} v${ev.version}`}
                      >
                        <RotateCcw size={12} /> Rollback v{ev.version}
                      </button>
                    </div>
                    <div className="mono muted" style={{ fontSize: '0.78rem', marginTop: '0.28rem', wordBreak: 'break-word' }}>
                      {ev.classification === 'secret'
                        ? `${ev.preview || '••••'} (HMAC secret · ${ev.actor || 'operator'})`
                        : `${ev.previousValue !== null && ev.previousValue !== undefined ? `${String(ev.previousValue)} → ` : ''}${String(ev.value ?? 'removed')} · ${ev.actor || 'operator'}`}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {rollbackPreview && (
              <div className="rollback-preview stack-sm" style={{ marginTop: '0.65rem' }}>
                <div className="row-between">
                  <strong className="mono" style={{ fontSize: '0.76rem' }}>
                    Rollback {rollbackPreview.environment} v{rollbackPreview.fromVersion} → v{rollbackPreview.toVersion}
                  </strong>
                  <div className="row-inline">
                    <button type="button" className="btn btn-sm" onClick={handleCopyRollback}>
                      <ClipboardCopy size={12} /> Copy Patch
                    </button>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => setRollbackPreview(null)}>
                      Close
                    </button>
                  </div>
                </div>
                <pre className="code-pre" style={{ maxHeight: '160px', margin: 0 }}>{rollbackPreview.patch}</pre>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );

  if (inline) {
    return (
      <aside className="inspector-pane" aria-label={`Inspect key ${row.key}`}>
        {content}
      </aside>
    );
  }

  return (
    <div
      className="drawer-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Inspect key ${row.key}`}
    >
      <aside className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        {content}
      </aside>
    </div>
  );
}
