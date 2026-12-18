import { useState, useEffect, useCallback, useMemo } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  ArrowLeft,
  RefreshCw,
  FileDown,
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
  updateProjectPolicies
} from '../api/client';
import { useToast } from '../hooks/useToast';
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

  const [activeTab, setActiveTab] = useState('matrix');
  const [filter, setFilter] = useState('drifted');
  const [search, setSearch] = useState('');
  const [selectedKey, setSelectedKey] = useState(null);
  const [focusKey, setFocusKey] = useState(null);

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
            ['matrix', 'findings', 'fix', 'gate'].includes(prev) ? 'upload' : prev
          );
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

  useEffect(() => {
    loadAll();
    return () => {
      if (onDriftContextChange) onDriftContextChange(null);
    };
  }, [loadAll, onDriftContextChange]);

  async function handleRefreshWithSidebar() {
    await loadAll();
    if (onProjectsChange) onProjectsChange();
  }

  const handleSelectFinding = useCallback((finding) => {
    setActiveTab('matrix');
    setFilter('all');
    setSearch('');
    setSelectedKey(finding.key);
    setTimeout(() => {
      const el = document.getElementById(`matrix-row-${finding.key}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.focus({ preventScroll: true });
      }
    }, 60);
  }, []);

  useEffect(() => {
    if (!detailActionsRef) return;
    detailActionsRef.current = {
      selectTab: (tabId) => setActiveTab(tabId),
      inspectKey: (keyPath) => {
        setActiveTab('matrix');
        setFilter('all');
        setSearch('');
        setSelectedKey(keyPath);
      }
    };
  }, [detailActionsRef]);

  function handleOpenFix(key = null) {
    setFocusKey(key);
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
        <div className="skeleton" style={{ height: '128px' }} />
        <div className="summary-grid">
          {[1, 2, 3].map((n) => (
            <div key={n} className="skeleton" style={{ height: '115px' }} />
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
          <ArrowLeft size={15} /> Back to Projects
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
      id: 'matrix',
      label: 'Overview & Matrix',
      icon: Grid,
      badge: drift ? drift.matrix.counts.totalKeys : 0,
      disabled: !drift
    },
    {
      id: 'gate',
      label: 'Promotion Gate',
      icon: Rocket,
      badge: null,
      disabled: activeEnvCount < 2
    },
    {
      id: 'findings',
      label: 'Findings & Risks',
      icon: ShieldAlert,
      badge: drift ? drift.findings.length : 0,
      disabled: !drift
    },
    {
      id: 'contracts',
      label: 'Contracts & Aliases',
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
      label: 'Code Scan & Live Ops',
      icon: Radio,
      badge: null,
      disabled: activeEnvCount < 1
    },
    {
      id: 'upload',
      label: 'Upload & Test Lab',
      icon: UploadCloud,
      badge: null,
      disabled: false
    },
    {
      id: 'fix',
      label: 'Fix & What-If Studio',
      icon: Wrench,
      badge: null,
      disabled: activeEnvCount < 2
    },
    {
      id: 'history',
      label: 'Audit Log & Diff',
      icon: History,
      badge: snapshots.length,
      disabled: false
    }
  ];

  return (
    <div className="stack-lg">
      <div className="hero-banner" style={{ padding: '1.15rem 1.35rem' }}>
        <div>
          <div style={{ marginBottom: '0.35rem' }}>
            <Link to="/" className="muted row-inline">
              <ArrowLeft size={14} /> All Projects
            </Link>
          </div>
          <h1 style={{ fontSize: '1.4rem' }}>{project.name}</h1>
          {project.description && <div className="muted">{project.description}</div>}
          <div className="chips" style={{ marginTop: '0.55rem' }}>
            {project.environments.map((env) => {
              const meta = project.latestSnapshots?.[env];
              return (
                <span key={env} className="chip">
                  {env}: {meta ? `v${meta.version} · ${meta.format}` : 'pending'}
                </span>
              );
            })}
          </div>
        </div>

        <div className="row-actions">
          <button type="button" className="btn" onClick={loadAll} disabled={loading}>
            <RefreshCw size={15} /> Refresh
          </button>
          <button
            type="button"
            className="btn"
            disabled={!drift || exporting}
            onClick={handleExportReport}
          >
            <FileDown size={15} /> {exporting ? 'Exporting…' : 'Export Audit Report (.md)'}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={activeEnvCount < 2}
            onClick={() => setActiveTab('gate')}
          >
            <Rocket size={15} /> Promotion Gate
          </button>
        </div>
      </div>

      <nav className="workspace-tabs" aria-label="Project workspace views">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              disabled={tab.disabled}
              title={tab.disabled ? 'Upload snapshots for at least 2 environments to unlock' : tab.label}
              className={`workspace-tab ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              <Icon size={15} />
              <span>{tab.label}</span>
              {tab.badge !== null && <span className="tab-badge">{tab.badge}</span>}
            </button>
          );
        })}
      </nav>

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
            <AlertTriangle size={16} />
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

      {activeTab === 'matrix' && drift && (
        <>
          <SummaryBar drift={drift} />
          <DriftMatrix
            drift={drift}
            filter={filter}
            onFilterChange={setFilter}
            search={search}
            onSearchChange={setSearch}
            selectedKey={selectedKey}
            onSelectKey={setSelectedKey}
          />
          <FindingsPanel
            projectId={project.id}
            findings={drift.findings}
            onSelectFinding={handleSelectFinding}
            onRemediate={(f) => handleOpenFix(f?.key || null)}
            onStateUpdated={handleRefreshWithSidebar}
            compact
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

      {activeTab === 'upload' && (
        <UploadPanel
          project={project}
          onUploaded={handleRefreshWithSidebar}
          onOpenMatrix={drift ? () => setActiveTab('matrix') : null}
        />
      )}

      {activeTab === 'fix' && drift && (
        <FixStudio
          projectId={project.id}
          environments={drift.environments}
          drift={drift}
          focusKey={focusKey}
          onJumpToGate={() => setActiveTab('gate')}
        />
      )}

      {activeTab === 'history' && (
        <HistoryTimeline
          projectId={project.id}
          environments={project.environments}
          initialSnapshots={snapshots}
          initialAuditEvents={auditEvents}
        />
      )}

      <MatrixDrawer
        row={drawerRow}
        environments={drift?.environments || []}
        findings={drift?.findings || []}
        onClose={() => setSelectedKey(null)}
        onOpenFixForKey={handleOpenFix}
        onIgnoreKey={handleQuickIgnoreKey}
      />
    </div>
  );
}
