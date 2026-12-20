import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  ArrowLeft,
  RefreshCw,
  FileDown,
  LayoutDashboard,
  Grid,
  ShieldAlert,
  UploadCloud,
  Wrench,
  History,
  Rocket,
  Sliders,
  Radio,
  AlertTriangle
} from 'lucide-react';
import {
  getProject,
  listSnapshots,
  listAuditEvents,
  getProjectDrift,
  getAuditReport,
  updateProjectPolicies,
  subscribeProjectEvents
} from '../api/client';
import { useToast } from '../hooks/useToast';
import EnvironmentTopology from '../components/EnvironmentTopology';
import TelemetryCharts from '../components/TelemetryCharts';
import UploadPanel from '../components/UploadPanel';
import SummaryBar from '../components/SummaryBar';
import DriftMatrix from '../components/DriftMatrix';
import MatrixDrawer from '../components/MatrixDrawer';
import FindingsPanel from '../components/FindingsPanel';
import FixStudio from '../components/FixStudio';
import HistoryTimeline from '../components/HistoryTimeline';
import PromotionGatePanel from '../components/PromotionGatePanel';
import ContractsAliasesPanel from '../components/ContractsAliasesPanel';
import IntegrationsOpsPanel from '../components/IntegrationsOpsPanel';

export default function ProjectDetailPage({
  onProjectsChange,
  onDriftContextChange,
  detailActionsRef
}) {
  const { id } = useParams();
  const toast = useToast();
  const [project, setProject] = useState(null);
  const [snapshots, setSnapshots] = useState([]);
  const [auditEvents, setAuditEvents] = useState([]);
  const [drift, setDrift] = useState(null);
  const [driftNotice, setDriftNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [exporting, setExporting] = useState(false);

  const [sseState, setSseState] = useState('connecting');

  const [activeTab, setActiveTab] = useState('cockpit');
  const [snapshotSubTab, setSnapshotSubTab] = useState('upload');
  const [filter, setFilter] = useState('drifted');
  const [search, setSearch] = useState('');
  const [selectedKey, setSelectedKey] = useState(null);
  const [focusKey, setFocusKey] = useState(null);
  const [focusPair, setFocusPair] = useState(null);

  const [isDesktopSplit, setIsDesktopSplit] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 1200px)').matches
      : false
  );

  const tabsRef = useRef(null);
  const [tabScrollState, setTabScrollState] = useState({ left: false, right: false });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(min-width: 1200px)');
    const onChange = (e) => setIsDesktopSplit(e.matches);
    setIsDesktopSplit(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const selectTab = useCallback((tabId) => {
    if (tabId !== 'matrix') {
      setSelectedKey(null);
    }
    if (tabId === 'upload') {
      setActiveTab('snapshots');
      setSnapshotSubTab('upload');
      return;
    }
    if (tabId === 'history') {
      setActiveTab('snapshots');
      setSnapshotSubTab('history');
      return;
    }
    setActiveTab(tabId);
  }, []);

  const updateTabScroll = useCallback(() => {
    const el = tabsRef.current;
    if (!el) return;
    const left = el.scrollLeft > 4;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setTabScrollState((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right }
    );
  }, []);

  useEffect(() => {
    updateTabScroll();
    const el = tabsRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(updateTabScroll);
    ro.observe(el);
    window.addEventListener('resize', updateTabScroll);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', updateTabScroll);
    };
  }, [updateTabScroll, project]);

  const loadAll = useCallback(async () => {
    try {
      setLoading(true);
      setLoadError('');
      const [projRes, snapRes, auditRes] = await Promise.all([
        getProject(id),
        listSnapshots(id, { page: 1, limit: 20 }),
        listAuditEvents(id, { page: 1, limit: 20 })
      ]);
      setProject(projRes.project);
      setSnapshots(snapRes.snapshots || []);
      setAuditEvents(auditRes.events || []);

      try {
        const driftRes = await getProjectDrift(id);
        setDrift(driftRes);
        setDriftNotice('');
        if (onDriftContextChange) onDriftContextChange(driftRes);
      } catch (driftErr) {
        if (driftErr.status === 409) {
          setDrift(null);
          setDriftNotice(driftErr.message);
          if (onDriftContextChange) onDriftContextChange(null);
          setActiveTab((prev) =>
            ['cockpit', 'matrix', 'findings', 'fix', 'gate'].includes(prev) ? 'snapshots' : prev
          );
          setSnapshotSubTab('upload');
        } else {
          throw driftErr;
        }
      }
    } catch (err) {
      setLoadError(err.message);
    } finally {
      setLoading(false);
    }
  }, [id, onDriftContextChange]);

  const loadAllRef = useRef(loadAll);
  useEffect(() => {
    loadAllRef.current = loadAll;
  }, [loadAll]);

  useEffect(() => {
    loadAll();
    return () => {
      if (onDriftContextChange) onDriftContextChange(null);
    };
  }, [loadAll, onDriftContextChange]);

  // SSE subscription for project events; reconnects on id change, closed on unmount.
  useEffect(() => {
    if (!id) return undefined;
    setSseState('connecting');
    const sub = subscribeProjectEvents(id, {
      events: ['snapshot.created', 'gate.evaluated', 'monitor.ran'],
      onOpen: () => setSseState('live'),
      onEvent: (type) => {
        if (type === 'snapshot.created' || type === 'gate.evaluated' || type === 'monitor.ran') {
          loadAllRef.current();
          if (onProjectsChange) onProjectsChange();
        }
      },
      onError: () => setSseState('reconnecting')
    });
    return () => sub.close();
  }, [id, onProjectsChange]);

  async function handleRefreshWithSidebar() {
    await loadAll();
    if (onProjectsChange) onProjectsChange();
  }

  const handleInspectKey = useCallback((keyPath) => {
    setActiveTab('matrix');
    setFilter('all');
    setSearch('');
    setSelectedKey(keyPath);
    setTimeout(() => {
      const el = document.getElementById(`matrix-row-${keyPath}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.focus({ preventScroll: true });
      }
    }, 60);
  }, []);

  const handleSelectFinding = useCallback(
    (finding) => {
      handleInspectKey(finding.key);
    },
    [handleInspectKey]
  );

  useEffect(() => {
    if (!detailActionsRef) return;
    detailActionsRef.current = {
      selectTab,
      inspectKey: handleInspectKey
    };
  }, [detailActionsRef, selectTab, handleInspectKey]);

  function handleOpenFix(key = null, pair = null) {
    setSelectedKey(null);
    setFocusKey(key);
    setFocusPair(pair);
    setActiveTab('fix');
  }

  async function handleQuickIgnoreKey(keyPath) {
    if (!project) return;
    try {
      setActionError('');
      const nextIgnored = [...new Set([...(project.ignoredKeys || []), keyPath])];
      await updateProjectPolicies(project.id, { ignoredKeys: nextIgnored });
      toast.success(`Ignored "${keyPath}" across Drift Matrix and Gate.`);
      setSelectedKey(null);
      await handleRefreshWithSidebar();
    } catch (err) {
      setActionError(err.message);
      toast.error(err.message);
    }
  }

  async function handleExportReport() {
    try {
      setExporting(true);
      setActionError('');
      const report = await getAuditReport(id);
      const blob = new Blob([report.markdown], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = report.filename || 'driftwatch-audit-report.md';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success(`Exported ${report.filename || 'audit-report.md'}.`);
    } catch (err) {
      setActionError(err.message);
      toast.error(err.message);
    } finally {
      setExporting(false);
    }
  }

  const drawerRow = useMemo(
    () => (drift?.matrix?.rows || []).find((r) => r.key === selectedKey) || null,
    [drift, selectedKey]
  );

  if (loading && !project) {
    return (
      <div className="stack-lg" aria-busy="true">
        <div className="skeleton" style={{ height: '96px' }} />
        <div className="summary-meta-grid">
          {[1, 2].map((n) => (
            <div key={n} className="skeleton" style={{ height: '110px' }} />
          ))}
        </div>
        <div className="skeleton" style={{ height: '320px' }} />
      </div>
    );
  }

  if (loadError && !project) {
    return (
      <div className="stack-md">
        <Link to="/" className="btn" style={{ alignSelf: 'flex-start' }}>
          <ArrowLeft size={15} /> All Projects
        </Link>
        <div className="alert alert-error" role="alert">
          {loadError}
        </div>
      </div>
    );
  }

  if (!project) return null;

  const activeEnvCount = Object.values(project.latestSnapshots || {}).filter(Boolean).length;

  const tabs = [
    {
      id: 'cockpit',
      label: 'Cockpit',
      title: 'Topology & Telemetry Cockpit',
      icon: LayoutDashboard,
      badge: null,
      disabled: !drift
    },
    {
      id: 'matrix',
      label: 'Explorer',
      title: 'Drift Explorer & Matrix',
      icon: Grid,
      badge: drift ? drift.matrix.counts.totalKeys : 0,
      disabled: !drift
    },
    {
      id: 'findings',
      label: 'Triage',
      title: 'Findings & Triage Board',
      icon: ShieldAlert,
      badge: drift ? drift.findings.length : 0,
      disabled: !drift
    },
    {
      id: 'gate',
      label: 'Gate & Heal',
      title: 'Promotion Gate & AI Self-Healer',
      icon: Rocket,
      badge: null,
      disabled: activeEnvCount < 2
    },
    {
      id: 'fix',
      label: 'Fix Studio',
      title: 'Fix & What-If Studio',
      icon: Wrench,
      badge: null,
      disabled: activeEnvCount < 2
    },
    {
      id: 'contracts',
      label: 'Policies',
      title: 'Contracts, Aliases & Banned Policies',
      icon: Sliders,
      badge:
        (project.contractRules?.length || 0) +
        (project.bannedRules?.length || 0) +
        (project.aliases?.length || 0) +
        (project.ignoredKeys?.length || 0),
      disabled: false
    },
    {
      id: 'ops',
      label: 'Live Ops',
      title: 'Code Scan & Live Ops',
      icon: Radio,
      badge: null,
      disabled: activeEnvCount < 1
    },
    {
      id: 'snapshots',
      label: 'Snapshots & Diff',
      title: 'Ingest Snapshots, Version Diff & Audit Log',
      icon: History,
      badge: snapshots.length,
      disabled: false
    }
  ];

  return (
    <div className="stack-lg">
      <header className="console-header">
        <div className="console-header-copy">
          <Link to="/" className="breadcrumb-link">
            <ArrowLeft size={13} /> All Projects
          </Link>
          <h1>{project.name}</h1>
          {project.description && (
            <p className="workspace-subtitle">{project.description}</p>
          )}
          <div className="chips" style={{ marginTop: '0.55rem' }}>
            {project.environments.map((env) => {
              const meta = project.latestSnapshots?.[env];
              const fmtClass = meta?.format ? `env-fmt-${meta.format}` : '';
              return (
                <span key={env} className={`chip mono env-chip ${fmtClass}`} style={{ fontSize: '0.72rem' }}>
                  {env}: {meta ? `v${meta.version} · ${meta.format}` : 'pending'}
                </span>
              );
            })}
          </div>
        </div>

        <div className="console-header-actions">
          <span
            className={`sse-pill sse-${sseState}`}
            role="status"
            title={`Live Server-Sent Events stream status: ${sseState}`}
          >
            <span className="sse-dot" aria-hidden="true" />
            <span>
              {sseState === 'live'
                ? 'Live SSE'
                : sseState === 'connecting'
                  ? 'Connecting…'
                  : 'Reconnecting…'}
            </span>
          </span>
          <button type="button" className="btn" onClick={handleRefreshWithSidebar} disabled={loading}>
            <RefreshCw size={14} className={loading ? 'dw-spin' : ''} /> Refresh
          </button>
          <button
            type="button"
            className="btn"
            disabled={!drift || exporting}
            onClick={handleExportReport}
          >
            <FileDown size={14} /> {exporting ? 'Exporting…' : 'Export Audit Markdown'}
          </button>
          {activeTab !== 'gate' && (
            <button
              type="button"
              className="btn btn-accent"
              disabled={activeEnvCount < 2}
              onClick={() => selectTab('gate')}
            >
              <Rocket size={14} /> Promotion Gate
            </button>
          )}
        </div>
      </header>

      <div
        className={`workspace-tabs-wrap ${tabScrollState.left ? 'can-scroll-left' : ''} ${
          tabScrollState.right ? 'can-scroll-right' : ''
        }`}
      >
        <nav
          ref={tabsRef}
          className="workspace-tabs"
          role="tablist"
          aria-label="Project workspace views"
          onScroll={updateTabScroll}
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                disabled={tab.disabled}
                title={tab.disabled ? 'Upload snapshots for at least 2 environments to unlock' : tab.title}
                className={`workspace-tab ${isActive ? 'active' : ''}`}
                onClick={() => selectTab(tab.id)}
              >
                <Icon size={14} />
                <span>{tab.label}</span>
                {tab.badge !== null && <span className="tab-badge">{tab.badge}</span>}
              </button>
            );
          })}
        </nav>
      </div>

      {actionError && (
        <div className="alert alert-error row-between" role="alert">
          <span>{actionError}</span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setActionError('')}>
            Dismiss
          </button>
        </div>
      )}

      {driftNotice && (
        <div className="alert alert-warn" role="status">
          {driftNotice}
        </div>
      )}

      {drift?.ingestionWarnings?.length > 0 && (
        <div className="alert alert-warn" role="status">
          <div className="row-inline" style={{ fontWeight: 700, marginBottom: '0.3rem' }}>
            <AlertTriangle size={15} />
            <span>Ingestion & Parse Warnings ({drift.ingestionWarnings.length})</span>
          </div>
          <ul style={{ margin: '0 0 0 1.25rem', padding: 0 }}>
            {drift.ingestionWarnings.map((w, idx) => (
              <li key={idx}>
                <strong>[{w.environment}{w.version ? ` v${w.version}` : ''}]</strong> {w.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div key={activeTab} className="tab-panel-enter stack-lg">
        {activeTab === 'cockpit' && drift && (
          <>
            <EnvironmentTopology
              project={project}
              drift={drift}
              onSelectEnvironment={() => {
                setFilter('all');
                selectTab('matrix');
              }}
              onInspectPair={(pair) => handleOpenFix(null, pair)}
              onOpenMatrix={() => selectTab('matrix')}
              onOpenGate={() => selectTab('gate')}
              onOpenFix={() => handleOpenFix()}
            />
            <SummaryBar drift={drift} hidePairs />
            <TelemetryCharts projectId={project.id} drift={drift} onInspectKey={handleInspectKey} />
          </>
        )}

        {activeTab === 'matrix' && drift && (
          <>
            <SummaryBar drift={drift} />
            <div className={drawerRow && isDesktopSplit ? 'inspector-split' : ''}>
              <DriftMatrix
                drift={drift}
                filter={filter}
                onFilterChange={setFilter}
                search={search}
                onSearchChange={setSearch}
                selectedKey={selectedKey}
                onSelectKey={setSelectedKey}
              />
              {drawerRow && isDesktopSplit && (
                <MatrixDrawer
                  inline
                  projectId={project.id}
                  row={drawerRow}
                  environments={drift?.environments || []}
                  findings={drift?.findings || []}
                  onClose={() => setSelectedKey(null)}
                  onOpenFixForKey={handleOpenFix}
                  onIgnoreKey={handleQuickIgnoreKey}
                />
              )}
            </div>
          </>
        )}

        {activeTab === 'findings' && drift && (
          <>
            <SummaryBar drift={drift} />
            <FindingsPanel
              projectId={project.id}
              findings={drift.findings}
              onSelectFinding={handleSelectFinding}
              onRemediate={(f) => handleOpenFix(f?.key || null)}
              onStateUpdated={handleRefreshWithSidebar}
            />
          </>
        )}

        {activeTab === 'gate' && drift && (
          <PromotionGatePanel
            project={project}
            environments={drift.environments}
            onAuditRecorded={handleRefreshWithSidebar}
          />
        )}

        {activeTab === 'fix' && drift && (
          <FixStudio
            projectId={project.id}
            environments={drift.environments}
            drift={drift}
            focusKey={focusKey}
            focusPair={focusPair}
            onJumpToGate={() => selectTab('gate')}
          />
        )}

        {activeTab === 'contracts' && (
          <ContractsAliasesPanel project={project} onUpdated={handleRefreshWithSidebar} />
        )}

        {activeTab === 'ops' && (
          <IntegrationsOpsPanel
            project={project}
            environments={project.environments}
            onAuditRecorded={handleRefreshWithSidebar}
          />
        )}

        {activeTab === 'snapshots' && (
          <div className="stack-lg">
            <div className="snapshots-subbar">
              <div className="segmented-control" role="group" aria-label="Snapshots workspace views">
                <button
                  type="button"
                  aria-pressed={snapshotSubTab === 'upload'}
                  className={`filter-pill ${snapshotSubTab === 'upload' ? 'active' : ''}`}
                  onClick={() => setSnapshotSubTab('upload')}
                >
                  <UploadCloud size={13} /> Ingest Config Snapshot
                </button>
                <button
                  type="button"
                  aria-pressed={snapshotSubTab === 'history'}
                  className={`filter-pill ${snapshotSubTab === 'history' ? 'active' : ''}`}
                  onClick={() => setSnapshotSubTab('history')}
                >
                  <History size={13} /> Version Diff & Audit Log ({snapshots.length})
                </button>
              </div>
            </div>

            {snapshotSubTab === 'upload' ? (
              <UploadPanel
                project={project}
                onUploaded={handleRefreshWithSidebar}
                onOpenMatrix={drift ? () => selectTab('matrix') : null}
              />
            ) : (
              <HistoryTimeline
                projectId={project.id}
                environments={project.environments}
                initialSnapshots={snapshots}
                initialAuditEvents={auditEvents}
              />
            )}
          </div>
        )}
      </div>

      {activeTab === 'matrix' && !isDesktopSplit && (
        <MatrixDrawer
          projectId={project.id}
          row={drawerRow}
          environments={drift?.environments || []}
          findings={drift?.findings || []}
          onClose={() => setSelectedKey(null)}
          onOpenFixForKey={handleOpenFix}
          onIgnoreKey={handleQuickIgnoreKey}
        />
      )}
    </div>
  );
}
