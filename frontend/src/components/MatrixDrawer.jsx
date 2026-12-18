import { useEffect } from 'react';
import { X, Lock, Wrench, EyeOff, ShieldAlert } from 'lucide-react';

export default function MatrixDrawer({
  row,
  environments = [],
  findings = [],
  onClose,
  onOpenFixForKey,
  onIgnoreKey
}) {
  useEffect(() => {
    if (!row) return;
    function onKey(e) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [row, onClose]);

  if (!row) return null;

  const rowFindings = findings.filter((f) => f.key === row.key);

  return (
    <div className="drawer-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={`Inspect key ${row.key}`}>
      <aside className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <div style={{ minWidth: 0 }}>
            <div className="muted" style={{ fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              Key Inspector
            </div>
            <h2 className="mono truncate" style={{ margin: '0.15rem 0 0', fontSize: '1.12rem' }}>
              {row.key}
            </h2>
          </div>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose} aria-label="Close inspector">
            <X size={16} />
          </button>
        </div>

        <div className="drawer-body">
          <div className="chips">
            <span className="chip">{row.rowStatus}</span>
            {row.isSecret && (
              <span className="chip" style={{ borderColor: 'rgba(56, 189, 248, 0.45)', color: '#7dd3fc' }}>
                <Lock size={12} style={{ marginRight: '0.3rem', verticalAlign: 'middle' }} />
                HMAC Secret ({row.secretState})
              </span>
            )}
            <span className="chip">{rowFindings.length} finding(s)</span>
          </div>

          <div className="row-actions" style={{ marginTop: '0.9rem' }}>
            {row.rowStatus !== 'consistent' && onOpenFixForKey && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => {
                  onOpenFixForKey(row.key);
                  onClose();
                }}
              >
                <Wrench size={13} /> Open Fix Studio
              </button>
            )}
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

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', marginTop: '1.1rem' }}>
            <div className="muted" style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase' }}>
              Environment Values
            </div>
            {environments.map((env) => {
              const cell = row.cells[env];
              return (
                <div key={env} className="card-subtle">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.25rem' }}>
                    <strong style={{ fontSize: '0.78rem', textTransform: 'uppercase', letterSpacing: '0.05em', color: '#94a3b8' }}>
                      {env}
                    </strong>
                    <span className="cell-meta">
                      {cell?.status === 'missing'
                        ? 'missing'
                        : `${cell?.type}${cell?.typeInferred ? ' (inferred)' : ''}`}
                    </span>
                  </div>
                  {cell?.status === 'missing' ? (
                    <div style={{ color: '#fca5a5', fontWeight: 600 }}>∅ Missing in {env}</div>
                  ) : cell?.classification === 'secret' ? (
                    <div className="mono" style={{ color: '#7dd3fc' }}>
                      {cell.preview || '••••'} (length: {cell.length})
                    </div>
                  ) : (
                    <div className="mono" style={{ wordBreak: 'break-word', color: 'var(--text)' }}>
                      {cell?.status === 'null' ? 'null' : cell?.status === 'empty' ? '"" (empty)' : String(cell?.value)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div style={{ marginTop: '1.2rem' }}>
            <div className="muted" style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', marginBottom: '0.5rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <ShieldAlert size={14} color="#38bdf8" /> Active Findings ({rowFindings.length})
            </div>
            {rowFindings.length === 0 ? (
              <div className="alert alert-ok">Zero findings raised for this key.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {rowFindings.map((f, idx) => (
                  <div key={idx} className="card-subtle">
                    <div className="row-inline" style={{ marginBottom: '0.25rem' }}>
                      <span className={`sev-badge sev-${f.severity}`}>{f.severity}</span>
                      <span className="chip">{f.ruleId}</span>
                    </div>
                    <div className="muted" style={{ fontSize: '0.82rem' }}>{f.message}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
