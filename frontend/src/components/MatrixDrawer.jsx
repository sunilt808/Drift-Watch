import { useEffect, useRef, useState } from 'react';
import { X, Lock, Wrench, EyeOff, ShieldAlert, ClipboardCopy } from 'lucide-react';
import { copyTextSafe } from '../api/client';
import { useToast } from '../hooks/useToast';

export default function MatrixDrawer({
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
