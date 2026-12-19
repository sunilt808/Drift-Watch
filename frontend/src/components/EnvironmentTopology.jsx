import { ArrowRight, GitBranch, Grid, Rocket, Wrench, Layers } from 'lucide-react';

function scoreTier(score) {
  if (score >= 80) return 'ok';
  if (score >= 50) return 'diff';
  return 'missing';
}

function tierColor(tier) {
  if (tier === 'ok') return 'var(--ok)';
  if (tier === 'diff') return 'var(--diff)';
  return 'var(--missing)';
}

export default function EnvironmentTopology({
  project,
  drift,
  onSelectEnvironment,
  onInspectPair,
  onOpenMatrix,
  onOpenGate,
  onOpenFix
}) {
  if (!drift) return null;

  const environments = drift.environments || [];
  const scores = drift.scores || [];
  const rows = drift.matrix?.rows || [];

  const nodeStats = environments.map((env) => {
    const meta = drift.latestVersions?.[env];
    const snapSummary = project?.latestSnapshots?.[env]?.summary;
    const presentCount =
      typeof snapSummary?.totalKeys === 'number'
        ? snapSummary.totalKeys
        : rows.filter((r) => r.cells?.[env] && r.cells[env].status !== 'missing').length;
    const secretCount =
      typeof snapSummary?.secretCount === 'number'
        ? snapSummary.secretCount
        : rows.filter((r) => r.cells?.[env]?.classification === 'secret').length;
    return {
      env,
      version: meta?.version ?? 1,
      format: meta?.format || 'env',
      presentCount,
      secretCount
    };
  });

  // Match sequential edges between adjacent environments when available
  const sequentialEdges = [];
  const sequentialPairsSeen = new Set();
  for (let i = 0; i < environments.length - 1; i += 1) {
    const fromEnv = environments[i];
    const toEnv = environments[i + 1];
    const match =
      scores.find((s) => s.baseline === fromEnv && s.target === toEnv) ||
      scores.find((s) => s.baseline === toEnv && s.target === fromEnv) ||
      null;
    if (match) sequentialPairsSeen.add(match.pair);
    sequentialEdges.push({
      id: `${fromEnv}->${toEnv}`,
      baseline: match?.baseline || fromEnv,
      target: match?.target || toEnv,
      scoreItem: match
    });
  }

  // Non-adjacent skip pairs (e.g. dev vs prod) to keep all pairs 1-click accessible without duplicating sequential edges
  const nonAdjacentPairs = scores.filter((s) => !sequentialPairsSeen.has(s.pair));

  const lowestScore = scores.length ? Math.min(...scores.map((s) => s.score)) : 100;
  const lowestTier = scoreTier(lowestScore);
  const recoverableCount = rows.filter((r) => r.rowStatus !== 'consistent').length;

  return (
    <section className="card" aria-label="Environment promotion topology">
      <div className="panel-header">
        <div>
          <h2 className="panel-title row-inline">
            <GitBranch size={16} style={{ color: 'var(--accent)' }} /> Environment Promotion Topology
          </h2>
          <div className="panel-sub">
            Click an environment node to open Drift Explorer, or click a pipeline edge to remediate that pair in Fix Studio
          </div>
        </div>
        <span className={`sev-badge ${lowestTier === 'ok' ? 'sev-INFO' : lowestTier === 'diff' ? 'sev-MEDIUM' : 'sev-HIGH'}`}>
          Lowest Pair Sync: {lowestScore.toFixed(1)}%
        </span>
      </div>

      <div className="topology-track" role="region" aria-label="Pipeline topology graph">
        {nodeStats.map((node, idx) => {
          const edge = sequentialEdges[idx];
          const edgeScore = edge?.scoreItem?.score;
          const edgeTier = typeof edgeScore === 'number' ? scoreTier(edgeScore) : 'diff';
          const edgeStroke = tierColor(edgeTier);

          return (
            <div key={node.env} className="topology-segment">
              <button
                type="button"
                className="topology-node"
                onClick={() => onSelectEnvironment?.(node.env)}
                aria-label={`Inspect ${node.env} in Drift Matrix`}
              >
                <div className="row-between" style={{ width: '100%' }}>
                  <span className="topology-env-name">{node.env}</span>
                  <span className={`chip mono env-chip env-fmt-${node.format}`} style={{ fontSize: '0.7rem' }}>
                    .{node.format}
                  </span>
                </div>
                <div className="row-between muted" style={{ width: '100%', fontSize: '0.76rem' }}>
                  <span className="mono">v{node.version}</span>
                  <span className="mono">{node.presentCount} keys</span>
                </div>
                <div className="row-between muted" style={{ width: '100%', fontSize: '0.72rem' }}>
                  <span>{node.secretCount} HMAC secrets</span>
                  <span style={{ color: 'var(--accent)', fontWeight: 600 }}>Explore →</span>
                </div>
              </button>

              {edge && (
                <div className="topology-edge-wrap">
                  <svg
                    className="topology-connector-svg topology-connector-svg-horiz"
                    viewBox="0 0 110 36"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path
                      d="M 4 18 C 34 18, 76 18, 100 18"
                      stroke={edgeStroke}
                      strokeWidth="2.5"
                      strokeDasharray={edgeTier === 'ok' ? undefined : '5 4'}
                    />
                    <path
                      d="M 96 12 L 105 18 L 96 24"
                      stroke={edgeStroke}
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>

                  <svg
                    className="topology-connector-svg-vert"
                    viewBox="0 0 24 22"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path
                      d="M 12 2 L 12 17"
                      stroke={edgeStroke}
                      strokeWidth="2.2"
                      strokeDasharray={edgeTier === 'ok' ? undefined : '4 3'}
                    />
                    <path
                      d="M 7 13 L 12 19 L 17 13"
                      stroke={edgeStroke}
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>

                  {edge.scoreItem ? (
                    <button
                      type="button"
                      className={`topology-edge-pill topology-edge-${edgeTier}`}
                      onClick={() =>
                        onInspectPair?.({
                          baseline: edge.scoreItem.baseline,
                          target: edge.scoreItem.target
                        })
                      }
                      title={`Fix ${edge.scoreItem.baseline} → ${edge.scoreItem.target} in Fix Studio`}
                      aria-label={`Fix ${edge.scoreItem.baseline} → ${edge.scoreItem.target} in Fix Studio`}
                    >
                      <span className="mono">{edge.scoreItem.score.toFixed(1)}% Sync</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="topology-edge-pill topology-edge-diff"
                      onClick={() => onInspectPair?.({ baseline: edge.baseline, target: edge.target })}
                    >
                      <span className="mono">Fix Pair</span>
                    </button>
                  )}

                  <svg
                    className="topology-connector-svg-vert"
                    viewBox="0 0 24 20"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path
                      d="M 12 1 L 12 15"
                      stroke={edgeStroke}
                      strokeWidth="2.2"
                      strokeDasharray={edgeTier === 'ok' ? undefined : '4 3'}
                    />
                    <path
                      d="M 7 11 L 12 17 L 17 11"
                      stroke={edgeStroke}
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {nonAdjacentPairs.length > 0 && (
        <div className="topology-skip-strip" aria-label="Direct cross-environment pair comparisons">
          <span className="muted" style={{ fontSize: '0.75rem', fontWeight: 600 }}>
            Direct skip-env pairs:
          </span>
          <div className="chips">
            {nonAdjacentPairs.map((item) => {
              const tier = scoreTier(item.score);
              return (
                <button
                  key={item.pair}
                  type="button"
                  className={`topology-skip-pill pair-edge-${tier}`}
                  onClick={() => onInspectPair?.({ baseline: item.baseline, target: item.target })}
                >
                  <Layers size={12} />
                  <strong>{item.pair}</strong>
                  <span className="mono">{item.score.toFixed(1)}%</span>
                  <span style={{ color: 'var(--accent)', fontWeight: 600 }} className="row-inline">
                    Fix <ArrowRight size={11} />
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="topology-footer">
        <div className="row-inline" style={{ flexWrap: 'wrap' }}>
          <span className="chip chip-accent mono">
            {recoverableCount} drifted key(s) actionable
          </span>
          <span className="muted" style={{ fontSize: '0.78rem' }}>
            Target readiness: 100.0% Sync with zero HIGH findings
          </span>
        </div>

        <div className="row-actions">
          {onOpenMatrix && (
            <button type="button" className="btn btn-sm" onClick={onOpenMatrix}>
              <Grid size={13} /> Inspect Drift Matrix
            </button>
          )}
          {onOpenGate && (
            <button type="button" className="btn btn-sm btn-accent" onClick={onOpenGate}>
              <Rocket size={13} /> Run Promotion Gate
            </button>
          )}
          {onOpenFix && (
            <button type="button" className="btn btn-sm btn-primary" onClick={() => onOpenFix()}>
              <Wrench size={13} /> Open Fix Studio
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
