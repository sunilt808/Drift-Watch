import { ArrowRight, BarChart3, PieChart } from 'lucide-react';

const SEV_ORDER = { HIGH: 0, MEDIUM: 1, LOW: 2, INFO: 3 };

function SeverityDonut({ counts, total }) {
  const radius = 40;
  const circumference = 2 * Math.PI * radius;
  const segments = [
    { key: 'HIGH', count: counts.HIGH || 0, color: 'var(--high)' },
    { key: 'MEDIUM', count: counts.MEDIUM || 0, color: 'var(--medium)' },
    { key: 'LOW', count: counts.LOW || 0, color: 'var(--low)' },
    { key: 'INFO', count: counts.INFO || 0, color: 'var(--info)' }
  ].filter((s) => s.count > 0);

  const safeTotal = Math.max(1, total);
  let cumulative = 0;

  return (
    <svg width="112" height="112" viewBox="0 0 112 112" className="donut-svg" aria-hidden="true">
      <circle
        cx="56"
        cy="56"
        r={radius}
        fill="none"
        stroke="var(--gauge-track)"
        strokeWidth="12"
      />
      {segments.map((seg) => {
        const len = (seg.count / safeTotal) * circumference;
        const offset = -cumulative;
        cumulative += len;
        return (
          <circle
            key={seg.key}
            cx="56"
            cy="56"
            r={radius}
            fill="none"
            stroke={seg.color}
            strokeWidth="12"
            strokeDasharray={`${len} ${circumference}`}
            strokeDashoffset={offset}
            transform="rotate(-90 56 56)"
          >
            <title>{`${seg.key}: ${seg.count}`}</title>
          </circle>
        );
      })}
      <text
        x="56"
        y="53"
        textAnchor="middle"
        fill="var(--text)"
        fontSize="19"
        fontWeight="700"
      >
        {total}
      </text>
      <text
        x="56"
        y="69"
        textAnchor="middle"
        fill="var(--muted)"
        fontSize="10"
        fontWeight="600"
      >
        FINDINGS
      </text>
    </svg>
  );
}

export default function TelemetryCharts({ drift, onInspectKey }) {
  if (!drift) return null;

  const scores = drift.scores || [];
  const findings = drift.findings || [];
  const sevCounts = drift.summary?.severityCounts || { HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 };
  const totalFindings =
    (sevCounts.HIGH || 0) +
    (sevCounts.MEDIUM || 0) +
    (sevCounts.LOW || 0) +
    (sevCounts.INFO || 0);

  // Deduplicate top 5 riskiest keys by highest severity
  const keyMap = new Map();
  for (const f of findings) {
    const existing = keyMap.get(f.key);
    const rank = SEV_ORDER[f.severity] ?? 9;
    if (!existing || rank < existing.rank) {
      keyMap.set(f.key, { key: f.key, severity: f.severity, ruleId: f.ruleId, rank });
    }
  }
  const topRiskKeys = [...keyMap.values()]
    .sort((a, b) => a.rank - b.rank || a.key.localeCompare(b.key))
    .slice(0, 5);

  return (
    <div className="grid-2" aria-label="Drift and hygiene telemetry charts">
      <section className="card" aria-label="Pairwise drift distribution">
        <div className="panel-header">
          <div>
            <h2 className="panel-title row-inline">
              <BarChart3 size={16} style={{ color: 'var(--accent)' }} /> Pairwise Drift Distribution
            </h2>
            <div className="panel-sub">
              Key parity breakdown across environment pairs (Same vs Value Diff vs Type vs Missing)
            </div>
          </div>
        </div>

        <div className="stack-md">
          {scores.map((item) => {
            const union = Math.max(1, item.unionCount);
            const parts = [
              { label: 'Same', count: item.identicalCount, color: 'var(--ok)' },
              { label: 'Value Diff', count: item.diffCount, color: 'var(--diff)' },
              { label: 'Type', count: item.mismatchCount, color: 'var(--type)' },
              { label: 'Missing', count: item.missingCount, color: 'var(--missing)' }
            ];
            let cursorX = 0;

            return (
              <div key={item.pair} className="chart-pair-row">
                <div className="row-between" style={{ marginBottom: '0.28rem' }}>
                  <strong style={{ fontSize: '0.84rem' }}>{item.pair}</strong>
                  <span className="mono" style={{ fontSize: '0.82rem', fontWeight: 700 }}>
                    {item.score.toFixed(1)}%
                  </span>
                </div>
                <svg
                  viewBox="0 0 400 14"
                  width="100%"
                  height="14"
                  preserveAspectRatio="none"
                  className="svg-bar-track"
                  role="img"
                  aria-label={`${item.pair}: ${item.identicalCount} same, ${item.diffCount} diff, ${item.mismatchCount} type, ${item.missingCount} missing`}
                >
                  <rect x="0" y="0" width="400" height="14" rx="7" fill="var(--surface-inset)" />
                  {parts.map((part) => {
                    const width = (part.count / union) * 400;
                    const x = cursorX;
                    cursorX += width;
                    if (width <= 0) return null;
                    return (
                      <rect
                        key={part.label}
                        x={x}
                        y="0"
                        width={width}
                        height="14"
                        fill={part.color}
                      >
                        <title>{`${part.label}: ${part.count} of ${union}`}</title>
                      </rect>
                    );
                  })}
                </svg>
                <div className="muted mono" style={{ fontSize: '0.72rem', marginTop: '0.22rem' }}>
                  {item.identicalCount} same · {item.diffCount} diff · {item.mismatchCount} type · {item.missingCount} missing
                </div>
              </div>
            );
          })}

          <div className="chips" style={{ paddingTop: '0.25rem', borderTop: '1px solid var(--border)' }}>
            <span className="chip env-chip env-fmt-k8s">Same</span>
            <span className="chip env-chip env-fmt-env">Value Diff</span>
            <span className="chip env-chip env-fmt-yaml">Type Mismatch</span>
            <span className="chip env-chip env-fmt-missing">Missing</span>
          </div>
        </div>
      </section>

      <section className="card" aria-label="Risk severity distribution and top risky keys">
        <div className="panel-header">
          <div>
            <h2 className="panel-title row-inline">
              <PieChart size={16} style={{ color: 'var(--type)' }} /> Risk Severity & Top Keys
            </h2>
            <div className="panel-sub">
              Click any high-risk key below to inspect its values in Drift Explorer
            </div>
          </div>
        </div>

        <div className="donut-layout">
          <div className="donut-wrap">
            <SeverityDonut counts={sevCounts} total={totalFindings} />
            <div className="donut-legend-grid">
              <span className="sev-badge sev-HIGH">{sevCounts.HIGH || 0} HIGH</span>
              <span className="sev-badge sev-MEDIUM">{sevCounts.MEDIUM || 0} MED</span>
              <span className="sev-badge sev-LOW">{sevCounts.LOW || 0} LOW</span>
              <span className="sev-badge sev-INFO">{sevCounts.INFO || 0} INFO</span>
            </div>
          </div>

          <div className="stack-sm risky-keys-panel">
            <div className="muted" style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              Top Flagged Keys
            </div>
            {topRiskKeys.length === 0 ? (
              <div className="alert alert-ok">Zero security or drift risks flagged.</div>
            ) : (
              <div className="list-stack">
                {topRiskKeys.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className="list-row risky-key-row"
                    onClick={() => onInspectKey?.(item.key)}
                  >
                    <div className="risky-key-left">
                      <span className={`sev-badge sev-${item.severity}`}>{item.severity}</span>
                      <span className="mono risky-key-name">{item.key}</span>
                    </div>
                    <span className="row-inline risky-key-cta">
                      Inspect <ArrowRight size={12} />
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
