import { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import MatrixRow from './MatrixRow';

const INITIAL_PAGE_SIZE = 100;

export default function DriftMatrix({
  drift,
  filter,
  onFilterChange,
  search,
  onSearchChange,
  selectedKey,
  onSelectKey
}) {
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_PAGE_SIZE);
  const scrollWrapRef = useRef(null);

  const prodEnvs = useMemo(
    () => drift.environments.filter((e) => /^(?:prod|production)$/i.test(e)),
    [drift.environments]
  );

  const findingKeys = useMemo(
    () => new Set(drift.findings.map((f) => f.key)),
    [drift.findings]
  );

  const filterCounts = useMemo(() => {
    const rows = drift.matrix.rows;
    return {
      drifted: rows.filter((r) => r.rowStatus !== 'consistent').length,
      all: rows.length,
      'missing-prod': rows.filter((r) => prodEnvs.some((p) => r.cells[p]?.status === 'missing')).length,
      'type-mismatch': rows.filter((r) => r.rowStatus === 'type-mismatch').length,
      secrets: rows.filter((r) => r.isSecret || findingKeys.has(r.key)).length
    };
  }, [drift.matrix.rows, prodEnvs, findingKeys]);

  const filterTabs = [
    { id: 'drifted', label: 'Drifted only', count: filterCounts.drifted },
    { id: 'all', label: 'All keys', count: filterCounts.all },
    { id: 'missing-prod', label: 'Missing in prod', count: filterCounts['missing-prod'] },
    { id: 'type-mismatch', label: 'Type mismatch', count: filterCounts['type-mismatch'] },
    { id: 'secrets', label: 'Secrets / risks', count: filterCounts.secrets }
  ];

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return drift.matrix.rows.filter((row) => {
      if (q && !row.key.toLowerCase().includes(q)) return false;
      if (filter === 'drifted') return row.rowStatus !== 'consistent';
      if (filter === 'missing-prod') return prodEnvs.some((p) => row.cells[p]?.status === 'missing');
      if (filter === 'type-mismatch') return row.rowStatus === 'type-mismatch';
      if (filter === 'secrets') return row.isSecret || findingKeys.has(row.key);
      return true;
    });
  }, [drift.matrix.rows, filter, search, prodEnvs, findingKeys]);

  const displayedRows = useMemo(
    () => filteredRows.slice(0, visibleLimit),
    [filteredRows, visibleLimit]
  );

  const stepRow = useCallback(
    (direction) => {
      if (displayedRows.length === 0) return;
      const currentIndex = displayedRows.findIndex((r) => r.key === selectedKey);
      let nextIndex = 0;
      if (direction === 'down') {
        nextIndex = currentIndex < 0 ? 0 : Math.min(displayedRows.length - 1, currentIndex + 1);
      } else {
        nextIndex = currentIndex <= 0 ? 0 : currentIndex - 1;
      }
      const nextRow = displayedRows[nextIndex];
      if (!nextRow) return;
      onSelectKey(nextRow.key);
      const tr = document.getElementById(`matrix-row-${nextRow.key}`);
      if (tr) {
        tr.focus({ preventScroll: false });
      }
    },
    [displayedRows, selectedKey, onSelectKey]
  );

  const handleTableKeyDown = useCallback(
    (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      if (displayedRows.length === 0) return;
      e.preventDefault();
      stepRow(e.key === 'ArrowDown' ? 'down' : 'up');
    },
    [displayedRows.length, stepRow]
  );

  useEffect(() => {
    function onWindowKeyDown(e) {
      if (e.defaultPrevented) return;
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      if (displayedRows.length === 0) return;

      const activeEl = document.activeElement;
      const tag = activeEl?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || activeEl?.isContentEditable) {
        return;
      }
      if (document.querySelector('[role="dialog"]')) {
        return;
      }
      const insideMatrix = Boolean(scrollWrapRef.current?.contains(activeEl));
      if (!insideMatrix && !selectedKey) {
        return;
      }
      e.preventDefault();
      stepRow(e.key === 'ArrowDown' ? 'down' : 'up');
    }

    window.addEventListener('keydown', onWindowKeyDown);
    return () => window.removeEventListener('keydown', onWindowKeyDown);
  }, [displayedRows.length, selectedKey, stepRow]);

  return (
    <section className="card" aria-label="Drift Matrix">
      <div className="panel-header">
        <div>
          <h2 className="panel-title">Cross-Environment Drift Matrix</h2>
          <div className="panel-sub">
            Showing {displayedRows.length} of {filteredRows.length} matching keys ({drift.matrix.rows.length} total) — select or use <span className="kbd">↑</span> <span className="kbd">↓</span> to inspect
          </div>
        </div>

        <input
          type="search"
          className="input"
          style={{ maxWidth: '240px' }}
          placeholder="Search key path..."
          aria-label="Search key path"
          value={search}
          onChange={(e) => {
            onSearchChange(e.target.value);
            setVisibleLimit(INITIAL_PAGE_SIZE);
          }}
        />
      </div>

      <div className="matrix-toolbar">
        <div className="filter-group" role="group" aria-label="Matrix filters">
          {filterTabs.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`filter-pill ${filter === f.id ? 'active' : ''}`}
              onClick={() => {
                onFilterChange(f.id);
                setVisibleLimit(INITIAL_PAGE_SIZE);
              }}
            >
              <span>{f.label}</span>
              <span className="tab-badge">{f.count}</span>
            </button>
          ))}
        </div>
      </div>

      <div ref={scrollWrapRef} className="matrix-scroll" onKeyDown={handleTableKeyDown}>
        <table className="matrix-table">
          <thead>
            <tr>
              <th className="matrix-key-col">Key Path</th>
              {drift.environments.map((env) => {
                const meta = drift.latestVersions?.[env];
                return (
                  <th key={env}>
                    {env}{' '}
                    {meta && (
                      <span className="muted mono" style={{ fontWeight: 400, fontSize: '0.7rem' }}>
                        (v{meta.version} · {meta.format})
                      </span>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {displayedRows.length === 0 ? (
              <tr>
                <td colSpan={drift.environments.length + 1}>
                  <div className="row-between" style={{ padding: '0.5rem 0' }}>
                    <span className="muted">No keys match the active filter or search term.</span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        onFilterChange('all');
                        onSearchChange('');
                      }}
                    >
                      Show All Keys
                    </button>
                  </div>
                </td>
              </tr>
            ) : (
              displayedRows.map((row) => (
                <MatrixRow
                  key={row.key}
                  row={row}
                  environments={drift.environments}
                  selected={row.key === selectedKey}
                  onSelect={(r) => onSelectKey(r.key)}
                />
              ))
            )}
          </tbody>
        </table>
      </div>

      {filteredRows.length > visibleLimit && (
        <div className="row-between" style={{ marginTop: '0.85rem' }}>
          <span className="muted" style={{ fontSize: '0.8rem' }}>
            Rendered {displayedRows.length} of {filteredRows.length} keys
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setVisibleLimit((prev) => prev + INITIAL_PAGE_SIZE)}
          >
            Load {Math.min(INITIAL_PAGE_SIZE, filteredRows.length - visibleLimit)} More Keys
          </button>
        </div>
      )}
    </section>
  );
}
