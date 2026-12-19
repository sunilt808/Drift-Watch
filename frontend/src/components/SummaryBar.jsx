import { useId } from 'react';
import { Info, ShieldCheck } from 'lucide-react';

function SyncGauge({ score }) {
  const rawId = useId();
  const gradId = `dw-gauge-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const radius = 25;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, score));
  const offset = circumference - (clamped / 100) * circumference;
  const tier = clamped >= 80 ? 'ok' : clamped >= 50 ? 'diff' : 'missing';
  const [startColor, endColor] =
    tier === 'ok'
      ? ['#10b981', '#34d399']
      : tier === 'diff'
        ? ['#f59e0b', '#fbbf24']
        : ['#f43f5e', '#fb7185'];

  return (
    <svg width="64" height="64" viewBox="0 0 64 64" className="gauge-ring" aria-hidden="true">
      <defs>
        <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={startColor} />
          <stop offset="100%" stopColor={endColor} />
        </linearGradient>
      </defs>
      <circle cx="32" cy="32" r={radius} fill="none" stroke="var(--gauge-track)" strokeWidth="5.5" />
      <circle
        cx="32"
        cy="32"
        r={radius}
        fill="none"
        stroke={`url(#${gradId})`}
        strokeWidth="5.5"
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={offset}
        transform="rotate(-90 32 32)"
        className={`gauge-ring-${tier}`}
      />
      <text
        x="32"
        y="36"
        textAnchor="middle"
        fill="var(--text)"
        fontSize="11.5"
        fontWeight="700"
      >
        {Math.round(clamped)}%
      </text>
    </svg>
  );
}

export default function SummaryBar({ drift, hidePairs = false }) {
  if (!drift) return null;

  const { scores, summary, matrix } = drift;
  const sev = summary.severityCounts || { HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 };
  const totalKeys = Math.max(1, summary.totalKeys);
  const secretRows = (matrix?.rows || []).filter((r) => r.isSecret).length;

  return (
    <section aria-label="Drift summary" className="summary-stack">
      {!hidePairs && scores.length > 0 && (
        <div className="summary-pairs-grid">
          {scores.map((item) => {
            const tier = item.score >= 80 ? 'ok' : item.score >= 50 ? 'diff' : 'missing';
            return (
              <div key={item.pair} className={`gauge-card gauge-${tier}`}>
                <SyncGauge score={item.score} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="kpi-header">
                    <span className="truncate">{item.pair}</span>
                    <span
                      title="Sync Score = (1.0 × identical + 0.5 × compatible diff + 0 × missing or type mismatch) / union keys × 100"
                      style={{ display: 'inline-flex', cursor: 'help', flexShrink: 0 }}
                    >
                      <Info size={13} />
                    </span>
                  </div>
                  <div style={{ fontSize: '1.2rem', fontWeight: 700, margin: '0.12rem 0' }}>
                    {item.score.toFixed(1)}% Sync
                  </div>
                  <div className="muted" style={{ fontSize: '0.75rem' }}>
                    {item.identicalCount} same · {item.diffCount} diff · {item.mismatchCount} type · {item.missingCount} missing
                  </div>
                  <div className="stacked-bar" aria-hidden="true">
                    <div style={{ width: `${(item.identicalCount / Math.max(1, item.unionCount)) * 100}%`, background: 'var(--ok)' }} />
                    <div style={{ width: `${(item.diffCount / Math.max(1, item.unionCount)) * 100}%`, background: 'var(--diff)' }} />
                    <div style={{ width: `${(item.mismatchCount / Math.max(1, item.unionCount)) * 100}%`, background: 'var(--type)' }} />
                    <div style={{ width: `${(item.missingCount / Math.max(1, item.unionCount)) * 100}%`, background: 'var(--missing)' }} />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="summary-meta-grid">
        <div className="kpi-card kpi-accent-indigo">
          <div className="kpi-header">
            <span>Matrix Key Breakdown</span>
            <span className="mono">{summary.totalKeys} keys</span>
          </div>
          <div className="kpi-num">{summary.totalKeys - summary.consistent} drifted</div>
          <div className="muted" style={{ fontSize: '0.76rem' }}>
            {summary.consistent} consistent · {summary.valueDiff} value diff · {summary.typeMismatch} type · {summary.missing} missing
          </div>
          <div className="stacked-bar" aria-hidden="true">
            <div style={{ width: `${(summary.consistent / totalKeys) * 100}%`, background: 'var(--ok)' }} />
            <div style={{ width: `${(summary.valueDiff / totalKeys) * 100}%`, background: 'var(--diff)' }} />
            <div style={{ width: `${(summary.typeMismatch / totalKeys) * 100}%`, background: 'var(--type)' }} />
            <div style={{ width: `${(summary.missing / totalKeys) * 100}%`, background: 'var(--missing)' }} />
          </div>
        </div>

        <div className="kpi-card kpi-accent-sky">
          <div className="kpi-header">
            <span>Findings & Secret Hygiene</span>
            <ShieldCheck size={14} style={{ color: 'var(--accent)' }} />
          </div>
          <div className="chips" style={{ marginTop: '0.28rem' }}>
            <span className="sev-badge sev-HIGH">{sev.HIGH} HIGH</span>
            <span className="sev-badge sev-MEDIUM">{sev.MEDIUM} MED</span>
            <span className="sev-badge sev-LOW">{sev.LOW} LOW</span>
            <span className="sev-badge sev-INFO">{sev.INFO} INFO</span>
          </div>
          <div className="muted" style={{ fontSize: '0.76rem', marginTop: '0.38rem' }}>
            {secretRows} masked secret keys · {summary.totalWarnings} ingestion warning(s)
          </div>
        </div>
      </div>
    </section>
  );
}
