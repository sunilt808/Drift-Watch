import { Info, ShieldCheck } from 'lucide-react';

function SyncGauge({ score }) {
  const radius = 26;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, score));
  const offset = circumference - (clamped / 100) * circumference;
  const strokeColor = clamped >= 80 ? '#22c55e' : clamped >= 50 ? '#f59e0b' : '#ef4444';

  return (
    <svg width="68" height="68" viewBox="0 0 68 68" className="gauge-ring" aria-hidden="true">
      <circle cx="34" cy="34" r={radius} fill="none" stroke="#1e293b" strokeWidth="6" />
      <circle
        cx="34"
        cy="34"
        r={radius}
        fill="none"
        stroke={strokeColor}
        strokeWidth="6"
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={offset}
        transform="rotate(-90 34 34)"
      />
      <text
        x="34"
        y="37"
        textAnchor="middle"
        fill="#f1f5f9"
        fontSize="12"
        fontWeight="700"
      >
        {Math.round(clamped)}%
      </text>
    </svg>
  );
}

export default function SummaryBar({ drift }) {
  if (!drift) return null;

  const { scores, summary, matrix } = drift;
  const sev = summary.severityCounts || { HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 };
  const totalKeys = Math.max(1, summary.totalKeys);
  const secretRows = (matrix?.rows || []).filter((r) => r.isSecret).length;

  return (
    <section aria-label="Drift summary" className="summary-grid">
      {scores.map((item) => (
        <div key={item.pair} className="gauge-card">
          <SyncGauge score={item.score} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="kpi-header">
              <span>{item.pair}</span>
              <span
                title="Sync Score = (1.0 × identical + 0.5 × compatible diff + 0 × missing or type mismatch) / union keys × 100"
                style={{ display: 'inline-flex', cursor: 'help' }}
              >
                <Info size={14} />
              </span>
            </div>
            <div style={{ fontSize: '1.25rem', fontWeight: 700, margin: '0.1rem 0' }}>
              {item.score.toFixed(1)}% Sync
            </div>
            <div className="muted" style={{ fontSize: '0.76rem' }}>
              {item.identicalCount} same · {item.diffCount} diff · {item.mismatchCount} type · {item.missingCount} missing
            </div>
            <div className="stacked-bar" aria-hidden="true">
              <div style={{ width: `${(item.identicalCount / Math.max(1, item.unionCount)) * 100}%`, background: '#22c55e' }} />
              <div style={{ width: `${(item.diffCount / Math.max(1, item.unionCount)) * 100}%`, background: '#f59e0b' }} />
              <div style={{ width: `${(item.mismatchCount / Math.max(1, item.unionCount)) * 100}%`, background: '#a855f7' }} />
              <div style={{ width: `${(item.missingCount / Math.max(1, item.unionCount)) * 100}%`, background: '#ef4444' }} />
            </div>
          </div>
        </div>
      ))}

      <div className="kpi-card">
        <div className="kpi-header">
          <span>Matrix Key Breakdown</span>
          <span>{summary.totalKeys} keys</span>
        </div>
        <div className="kpi-num">{summary.totalKeys - summary.consistent} drifted</div>
        <div className="muted" style={{ fontSize: '0.78rem' }}>
          {summary.consistent} consistent · {summary.valueDiff} value diff · {summary.typeMismatch} type · {summary.missing} missing
        </div>
        <div className="stacked-bar" aria-hidden="true">
          <div style={{ width: `${(summary.consistent / totalKeys) * 100}%`, background: '#22c55e' }} />
          <div style={{ width: `${(summary.valueDiff / totalKeys) * 100}%`, background: '#f59e0b' }} />
          <div style={{ width: `${(summary.typeMismatch / totalKeys) * 100}%`, background: '#a855f7' }} />
          <div style={{ width: `${(summary.missing / totalKeys) * 100}%`, background: '#ef4444' }} />
        </div>
      </div>

      <div className="kpi-card">
        <div className="kpi-header">
          <span>Findings & Secret Hygiene</span>
          <ShieldCheck size={15} color="#38bdf8" />
        </div>
        <div className="chips" style={{ marginTop: '0.25rem' }}>
          <span className="sev-badge sev-HIGH">{sev.HIGH} HIGH</span>
          <span className="sev-badge sev-MEDIUM">{sev.MEDIUM} MED</span>
          <span className="sev-badge sev-LOW">{sev.LOW} LOW</span>
          <span className="sev-badge sev-INFO">{sev.INFO} INFO</span>
        </div>
        <div className="muted" style={{ fontSize: '0.78rem', marginTop: '0.35rem' }}>
          {secretRows} masked secret keys · {summary.totalWarnings} ingestion warning(s)
        </div>
      </div>
    </section>
  );
}
