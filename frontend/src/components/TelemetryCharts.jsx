import { useEffect, useState } from 'react';
import { ArrowRight, BarChart3, PieChart, TrendingUp } from 'lucide-react';
import { getProjectKpis, getProjectTrends } from '../api/client';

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

function TrendSparkline({ points = [] }) {
  if (!points || points.length === 0) return null;
  const width = 460;
  const height = 84;
  const padX = 14;
  const padY = 12;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const coords = points.map((pt, idx) => {
    const x = points.length === 1 ? width / 2 : padX + (idx / (points.length - 1)) * innerW;
    const clamped = Math.max(0, Math.min(100, Number(pt.score || 0)));
    const y = padY + ((100 - clamped) / 100) * innerH;
    return { x, y, pt };
  });

  const polyline = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width="100%"
      height={height}
      className="trend-svg"
      role="img"
      aria-label={`Sync score trend across ${points.length} snapshots`}
    >
      <line x1={padX} y1={padY} x2={width - padX} y2={padY} stroke="var(--border)" strokeDasharray="3 3" />
      <line x1={padX} y1={height - padY} x2={width - padX} y2={height - padY} stroke="var(--border)" />
      {coords.length > 1 && (
        <polyline
          fill="none"
          stroke="var(--accent)"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={polyline}
        />
      )}
      {coords.map(({ x, y, pt }, idx) => (
        <circle
          key={pt.id || idx}
          cx={x}
          cy={y}
          r="4"
          fill={pt.gateStatus === 'BLOCKED' ? 'var(--high)' : 'var(--ok)'}
          stroke="var(--surface)"
          strokeWidth="1.5"
        >
          <title>{`${pt.pair} v${pt.snapshotVersion}: ${Number(pt.score).toFixed(1)}%${pt.gateStatus ? ` (${pt.gateStatus})` : ''}`}</title>
        </circle>
      ))}
    </svg>
  );
}

export default function TelemetryCharts({ projectId, drift, onInspectKey }) {
  const [kpis, setKpis] = useState(null);
  const [trendPoints, setTrendPoints] = useState([]);

  useEffect(() => {
    if (!projectId) {
      setKpis(null);
      setTrendPoints([]);
      return undefined;
    }

    let active = true;
    Promise.allSettled([
      getProjectKpis(projectId),
      getProjectTrends(projectId, { limit: 20 })
    ]).then(([kpiRes, trendRes]) => {
      if (!active) return;
      if (kpiRes.status === 'fulfilled' && kpiRes.value) {
        setKpis(kpiRes.value);
      }
      if (trendRes.status === 'fulfilled' && Array.isArray(trendRes.value?.points)) {
        setTrendPoints(trendRes.value.points);
      }
    });

    return () => {
      active = false;
    };
  }, [projectId, drift]);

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
    <div className="stack-lg" aria-label="Drift and hygiene telemetry charts">
      {kpis && (
        <section className="kpi-grid-4" aria-label="Continuous platform KPIs">
          <div className="kpi-card kpi-accent-indigo">
            <div className="kpi-header">
              <span>Primary Parity</span>
              <span className="mono">{kpis.primaryPair || 'pair'}</span>
            </div>
            <div className="kpi-num mono">
              {typeof kpis.currentScore === 'number' ? `${kpis.currentScore.toFixed(1)}%` : '—'}
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-header">
              <span>7-Day Score Delta</span>
              <span>trend</span>
            </div>
            <div
              className="kpi-num mono"
              style={{
                color:
                  typeof kpis.delta7d === 'number' && kpis.delta7d > 0
                    ? 'var(--ok-fg)'
                    : typeof kpis.delta7d === 'number' && kpis.delta7d < 0
                      ? 'var(--high-fg)'
                      : 'var(--text)'
              }}
            >
              {typeof kpis.delta7d === 'number'
                ? `${kpis.delta7d >= 0 ? '+' : ''}${kpis.delta7d.toFixed(1)}%`
                : '0.0%'}
            </div>
          </div>
          <div className="kpi-card kpi-accent-sky">
            <div className="kpi-header">
              <span>Gate Pass Rate</span>
              <span className="mono">{kpis.gateEvaluations || 0} runs</span>
            </div>
            <div className="kpi-num mono">
              {typeof kpis.gatePassRate === 'number' ? `${kpis.gatePassRate.toFixed(1)}%` : '—'}
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-header">
              <span>Resolution MTTR</span>
              <span className="mono">{kpis.driftVelocityPerDay ?? 0}/day</span>
            </div>
            <div className="kpi-num mono">
              {typeof kpis.mttrHours === 'number' ? `${kpis.mttrHours}h` : '—'}
            </div>
          </div>
        </section>
      )}

      {trendPoints.length > 0 && (
        <section className="card" aria-label="Snapshot Sync Score history trend">
          <div className="panel-header">
            <div>
              <h2 className="panel-title row-inline">
                <TrendingUp size={16} style={{ color: 'var(--accent)' }} /> Sync Score History Trend
              </h2>
              <div className="panel-sub">
                Historical parity across recorded snapshots ({trendPoints.length} sample{trendPoints.length === 1 ? '' : 's'} · green = clean/passed, red = gate blocked)
              </div>
            </div>
          </div>
          <TrendSparkline points={trendPoints} />
        </section>
      )}

      <div className="grid-2">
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
    </div>
  );
}
