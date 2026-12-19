import { useState, useEffect, useCallback, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Sparkles,
  Plus,
  Trash2,
  ArrowRight,
  FolderGit2,
  Layers,
  Lock,
  Activity,
  Shuffle,
  Rocket,
  UploadCloud,
  ShieldCheck,
  Wrench,
  Terminal,
  Copy,
  Check,
  GitCompare
} from 'lucide-react';
import {
  listProjects,
  createProject,
  deleteProject,
  listDemoDatasets,
  seedDemoProject,
  copyTextSafe
} from '../api/client';
import { useToast } from '../hooks/useToast';
import QuickDiffSandbox from '../components/QuickDiffSandbox';

const SAMPLE_BLUEPRINTS = [
  {
    dataset: 'payments-api',
    title: 'Payments API',
    accentClass: 'blueprint-card-rose',
    badgeClass: 'sev-badge sev-HIGH',
    badgeText: '42.9% Sync · Gate Blocked',
    formats: [
      { label: '.env', cls: 'env-fmt-env' },
      { label: '.yaml', cls: 'env-fmt-yaml' },
      { label: '.json', cls: 'env-fmt-json' }
    ],
    summary:
      'Detects DEBUG=true, unencrypted http:// endpoints, and missing STRIPE_WEBHOOK_SECRET before prod release.',
    ctaLabel: 'Launch Payments API'
  },
  {
    dataset: 'auth-gateway',
    title: 'Auth Gateway',
    accentClass: 'blueprint-card-amber',
    badgeClass: 'sev-badge sev-MEDIUM',
    badgeText: 'Secret Reuse Trap',
    formats: [
      { label: 'OAuth2', cls: 'env-fmt-json' },
      { label: 'Redis', cls: 'env-fmt-yaml' },
      { label: 'Rate Limit', cls: 'env-fmt-env' }
    ],
    summary:
      'Catches shared JWT_SECRET across dev and prod via HMAC-SHA256 matching alongside TLS and Redis drift.',
    ctaLabel: 'Launch Auth Gateway'
  },
  {
    dataset: 'ml-inference-worker',
    title: 'ML Inference Worker',
    accentClass: 'blueprint-card-indigo',
    badgeClass: 'sev-badge sev-TYPE',
    badgeText: 'K8s Manifest Sniff',
    formats: [
      { label: 'ConfigMap', cls: 'env-fmt-k8s' },
      { label: 'Secret', cls: 'env-fmt-k8s' },
      { label: 'YAML', cls: 'env-fmt-yaml' }
    ],
    summary:
      'Parses Kubernetes kind: Secret stringData/binaryData manifests and enforces REPLICAS contract thresholds.',
    ctaLabel: 'Launch ML Worker'
  }
];

const PIPELINE_STEPS = [
  {
    icon: UploadCloud,
    wellClass: 'icon-sky',
    title: '1. Multi-Format & K8s Ingest',
    detail: 'Parse .env, JSON, YAML, and Kubernetes ConfigMap/Secret manifests in memory.'
  },
  {
    icon: Lock,
    wellClass: 'icon-cyan',
    title: '2. HMAC-SHA256 Zero-Secret Matrix',
    detail: 'Fingerprint secret values with per-project HMAC keys; never store plaintext secrets.'
  },
  {
    icon: ShieldCheck,
    wellClass: 'icon-indigo',
    title: '3. Promotion Gate & Self-Healer',
    detail: 'Block HIGH severity drift, secret reuse, or banned values in CI and triage root causes.'
  },
  {
    icon: Wrench,
    wellClass: 'icon-emerald',
    title: '4. AST-Safe <REPLACE_ME> Patches',
    detail: 'Generate multi-format remediation patches with type alignment and score simulation.'
  }
];

const CLI_GATE_COMMAND =
  'node backend/bin/driftwatch.js scan --base sample-data/staging.yaml --target sample-data/prod.json --contract sample-data/driftwatch.schema.json --fail-on high';

const CLI_PREVIEW_LINES = [
  { type: 'comment', text: '# Zero-DB CI Gate check across staging YAML & prod JSON' },
  { type: 'kv', text: 'node backend/bin/driftwatch.js scan \\' },
  { type: 'kv', text: '  --base sample-data/staging.yaml --target sample-data/prod.json \\' },
  { type: 'kv', text: '  --contract sample-data/driftwatch.schema.json --fail-on high' }
];

export default function ProjectListPage({ onProjectsChange }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [envInput, setEnvInput] = useState('dev, staging, prod');
  const [formError, setFormError] = useState('');
  const [creating, setCreating] = useState(false);
  const [datasets, setDatasets] = useState([
    { key: 'payments-api', label: 'Payments API (.env / .json / .yaml)' },
    { key: 'auth-gateway', label: 'Auth Gateway (OAuth2 + Redis + Rate Limit)' },
    { key: 'ml-inference-worker', label: 'ML Inference Worker (K8s / GPU / Vector)' }
  ]);
  const [selectedDataset, setSelectedDataset] = useState('random');
  const [lastSeededKey, setLastSeededKey] = useState('');
  const [seeding, setSeeding] = useState(false);
  const [seedingTarget, setSeedingTarget] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [copiedCli, setCopiedCli] = useState(false);
  const [overviewMode, setOverviewMode] = useState('overview');

  const load = useCallback(async () => {
    try {
      setLoading(true);
      setError('');
      const [projRes, demoRes] = await Promise.all([
        listProjects(),
        listDemoDatasets().catch(() => null)
      ]);
      const items = projRes.projects || [];
      setProjects(items);
      if (demoRes?.datasets?.length) {
        setDatasets(demoRes.datasets);
      }
      if (onProjectsChange) onProjectsChange(items);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [onProjectsChange]);

  useEffect(() => {
    load();
  }, [load]);

  const stats = useMemo(() => {
    let totalEnvs = 0;
    let totalVersions = 0;
    let totalSecrets = 0;
    for (const p of projects) {
      totalEnvs += p.environments.length;
      for (const env of p.environments) {
        const snap = p.latestSnapshots?.[env];
        if (snap) {
          totalVersions += snap.version || 1;
          totalSecrets += snap.summary?.secretCount || 0;
        }
      }
    }
    return {
      projectCount: projects.length,
      totalEnvs,
      totalVersions,
      totalSecrets
    };
  }, [projects]);

  async function launchSample(datasetKey, excludeKey = '', sourceLabel = 'preset') {
    try {
      setSeeding(true);
      setSeedingTarget(datasetKey);
      setError('');
      const res = await seedDemoProject({
        dataset: datasetKey,
        exclude: excludeKey
      });
      setLastSeededKey(res.datasetKey || res.project?.name || '');
      if (onProjectsChange) {
        const listRes = await listProjects();
        onProjectsChange(listRes.projects || []);
      }
      toast.success(`Loaded "${res.project.name}" (${sourceLabel}) with 3 environment snapshots.`);
      navigate(`/projects/${res.project.id}`);
    } catch (err) {
      setError(err.message);
      toast.error(err.message);
    } finally {
      setSeeding(false);
      setSeedingTarget('');
    }
  }

  async function handleSeedDemo() {
    await launchSample(
      selectedDataset,
      selectedDataset === 'random' ? lastSeededKey : '',
      selectedDataset === 'random' ? 'random pick' : 'preset'
    );
  }

  async function handleCopyCli() {
    const ok = await copyTextSafe(CLI_GATE_COMMAND);
    if (ok) {
      setCopiedCli(true);
      toast.success('Copied CLI Gate command to clipboard.');
      setTimeout(() => setCopiedCli(false), 1800);
    } else {
      toast.error('Clipboard access blocked by browser.');
    }
  }

  async function handleCreate(e) {
    e.preventDefault();
    setFormError('');

    const envs = envInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    if (name.trim().length < 2) {
      setFormError('Project name must be at least 2 characters.');
      return;
    }
    if (envs.length < 2) {
      setFormError('Provide at least 2 comma-separated environment names.');
      return;
    }

    try {
      setCreating(true);
      const res = await createProject({
        name: name.trim(),
        description: description.trim(),
        environments: envs
      });
      setName('');
      setDescription('');
      setShowCreate(false);
      if (onProjectsChange) {
        const listRes = await listProjects();
        onProjectsChange(listRes.projects || []);
      }
      toast.success(`Created project "${res.project.name}".`);
      navigate(`/projects/${res.project.id}`);
    } catch (err) {
      setFormError(err.message);
      toast.error(err.message);
    } finally {
      setCreating(false);
    }
  }

  async function handleConfirmDelete(projectId) {
    try {
      setDeletingId(projectId);
      setError('');
      await deleteProject(projectId);
      setConfirmDeleteId(null);
      toast.success('Deleted project and all associated snapshots.');
      await load();
    } catch (err) {
      setError(err.message);
      toast.error(err.message);
      setConfirmDeleteId(null);
    } finally {
      setDeletingId(null);
    }
  }

  const visibleProjects = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.description || '').toLowerCase().includes(q) ||
        p.environments.some((e) => e.toLowerCase().includes(q))
    );
  }, [projects, searchTerm]);

  return (
    <div className="page-stack">
      <header className="workspace-header">
        <div className="workspace-header-copy">
          <h1>Configuration Workspaces</h1>
          <p className="workspace-subtitle">
            Compare cross-environment configs, gate high-severity drift, and generate{' '}
            <code>&lt;REPLACE_ME&gt;</code> patches with zero plaintext secrets.
          </p>
        </div>

        <div className="workspace-header-actions">
          <div className="sample-control-group">
            <select
              aria-label="Sample dataset selector"
              className="select sample-select"
              value={selectedDataset}
              onChange={(e) => setSelectedDataset(e.target.value)}
            >
              <option value="random">Random Sample (Rotate All 3)</option>
              {datasets.map((d) => (
                <option key={d.key} value={d.key}>
                  {d.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleSeedDemo}
              disabled={seeding}
            >
              {selectedDataset === 'random' ? <Shuffle size={15} /> : <Sparkles size={15} />}
              {seeding && seedingTarget === selectedDataset
                ? 'Loading Sample...'
                : selectedDataset === 'random'
                  ? 'Load Random Sample'
                  : `Load Sample (${selectedDataset})`}
            </button>
          </div>
          <button type="button" className="btn btn-accent" onClick={() => setShowCreate((v) => !v)}>
            <Plus size={15} /> {showCreate ? 'Hide Form' : 'New Project'}
          </button>
        </div>
      </header>

      <div className="overview-mode-bar" role="group" aria-label="Overview view mode">
        <div className="segmented-control">
          <button
            type="button"
            aria-pressed={overviewMode === 'overview'}
            className={`filter-pill ${overviewMode === 'overview' ? 'active' : ''}`}
            onClick={() => setOverviewMode('overview')}
          >
            <FolderGit2 size={13} /> Workspaces & Blueprints
          </button>
          <button
            type="button"
            aria-pressed={overviewMode === 'sandbox'}
            className={`filter-pill ${overviewMode === 'sandbox' ? 'active' : ''}`}
            onClick={() => setOverviewMode('sandbox')}
          >
            <GitCompare size={13} /> Instant Diff Sandbox
          </button>
        </div>
        <span className="overview-sandbox-note row-inline">
          <Lock size={12} style={{ color: 'var(--ok)' }} /> Client-Side Sandbox · Zero DB
        </span>
      </div>

      {overviewMode === 'sandbox' ? (
        <QuickDiffSandbox />
      ) : (
        <>
          <section className="metric-ribbon" aria-label="Workspace metrics">
        <div className="metric-cell metric-cell-sky">
          <div className="metric-cell-head">
            <span>Projects Monitored</span>
            <span className="icon-well icon-sky">
              <FolderGit2 size={15} />
            </span>
          </div>
          <div className="metric-cell-value">{stats.projectCount}</div>
          <div className="metric-cell-sub">Isolated per-project HMAC keys</div>
        </div>

        <div className="metric-cell metric-cell-indigo">
          <div className="metric-cell-head">
            <span>Environments Configured</span>
            <span className="icon-well icon-indigo">
              <Layers size={15} />
            </span>
          </div>
          <div className="metric-cell-value">{stats.totalEnvs}</div>
          <div className="metric-cell-sub">Cross-format (.env / YAML / JSON)</div>
        </div>

        <div className="metric-cell metric-cell-emerald">
          <div className="metric-cell-head">
            <span>Snapshot Versions</span>
            <span className="icon-well icon-emerald">
              <Activity size={15} />
            </span>
          </div>
          <div className="metric-cell-value">{stats.totalVersions}</div>
          <div className="metric-cell-sub">Immutable versioned records</div>
        </div>

        <div className="metric-cell metric-cell-cyan">
          <div className="metric-cell-head">
            <span>Secrets HMAC-Protected</span>
            <span className="icon-well icon-cyan">
              <Lock size={15} />
            </span>
          </div>
          <div className="metric-cell-value">{stats.totalSecrets}</div>
          <div className="metric-cell-sub">Zero plaintext values stored</div>
        </div>
      </section>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {showCreate && (
        <section className="card" aria-label="Create project">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">Create Audit Workspace</h2>
              <div className="panel-sub">Define environment targets for cross-format drift tracking</div>
            </div>
          </div>
          <form onSubmit={handleCreate}>
            <div className="grid-2" style={{ gap: '0.85rem' }}>
              <div className="form-row">
                <label htmlFor="proj-name">Project Name</label>
                <input
                  id="proj-name"
                  className="input"
                  placeholder="e.g. billing-service"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div className="form-row">
                <label htmlFor="proj-envs">Environments (comma-separated, min 2)</label>
                <input
                  id="proj-envs"
                  className="input"
                  value={envInput}
                  onChange={(e) => setEnvInput(e.target.value)}
                />
              </div>
            </div>
            <div className="form-row">
              <label htmlFor="proj-desc">Description (optional)</label>
              <input
                id="proj-desc"
                className="input"
                placeholder="Short service summary"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            {formError && (
              <div className="alert alert-error" style={{ marginBottom: '0.75rem' }} role="alert">
                {formError}
              </div>
            )}

            <button type="submit" className="btn btn-primary" disabled={creating}>
              <Plus size={15} /> {creating ? 'Creating…' : 'Create Project'}
            </button>
          </form>
        </section>
      )}

      <section className="card" aria-label="Projects list">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Active Workspaces ({projects.length})</h2>
            <div className="panel-sub">
              Open a workspace to inspect its Drift Matrix, Promotion Gate, Risk Findings, and Fix Studio
            </div>
          </div>
          {projects.length > 0 && (
            <input
              type="search"
              className="input"
              style={{ maxWidth: '240px' }}
              placeholder="Filter workspaces…"
              aria-label="Filter workspaces"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          )}
        </div>

        {loading ? (
          <div className="projects-grid" aria-busy="true">
            {[1, 2, 3].map((n) => (
              <div key={n} className="skeleton" style={{ height: '154px' }} />
            ))}
          </div>
        ) : projects.length === 0 ? (
          <div className="card-subtle">
            <p style={{ margin: 0 }}>
              <strong>No active workspaces yet.</strong> Launch one of the interactive stack blueprints below, use <strong>Load Random Sample</strong> above, or click <strong>New Project</strong>.
            </p>
          </div>
        ) : visibleProjects.length === 0 ? (
          <div className="alert alert-info row-between">
            <span>No workspaces match &ldquo;{searchTerm}&rdquo;.</span>
            <button type="button" className="btn btn-sm" onClick={() => setSearchTerm('')}>
              Reset Filter
            </button>
          </div>
        ) : (
          <div className="projects-grid">
            {visibleProjects.map((project) => {
              const uploadedCount = project.environments.filter(
                (env) => Boolean(project.latestSnapshots?.[env])
              ).length;
              const allReady = uploadedCount === project.environments.length;
              const isConfirming = confirmDeleteId === project.id;
              const isDeleting = deletingId === project.id;
              return (
                <article key={project.id} className="project-card">
                  <div>
                    <div className="project-card-top">
                      <div style={{ minWidth: 0 }}>
                        <Link to={`/projects/${project.id}`} className="project-card-title">
                          {project.name}
                        </Link>
                        {project.description && (
                          <div className="muted" style={{ fontSize: '0.8rem', marginTop: '0.2rem' }}>
                            {project.description}
                          </div>
                        )}
                      </div>
                      <span className={`chip ${allReady ? 'chip-ok' : 'chip-warn'}`} style={{ flexShrink: 0 }}>
                        {uploadedCount}/{project.environments.length} ready
                      </span>
                    </div>

                    <div className="chips" style={{ marginTop: '0.75rem' }}>
                      {project.environments.map((env) => {
                        const snap = project.latestSnapshots?.[env];
                        const fmtClass = snap?.format ? `env-fmt-${snap.format}` : '';
                        return (
                          <span key={env} className={`chip mono env-chip ${fmtClass}`} style={{ fontSize: '0.72rem' }}>
                            {env}: {snap ? `v${snap.version} · ${snap.summary.totalKeys} keys` : 'pending'}
                          </span>
                        );
                      })}
                    </div>
                  </div>

                  <div className="project-card-footer">
                    <Link to={`/projects/${project.id}`} className="btn btn-primary btn-sm">
                      Open Console <ArrowRight size={14} />
                    </Link>
                    {isConfirming ? (
                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={isDeleting}
                          onClick={() => handleConfirmDelete(project.id)}
                        >
                          {isDeleting ? 'Deleting…' : 'Confirm Delete'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={isDeleting}
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        aria-label={`Delete ${project.name}`}
                        onClick={() => setConfirmDeleteId(project.id)}
                      >
                        <Trash2 size={13} /> Delete
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="card" aria-label="Sample stack blueprints">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Sample Stack Blueprints</h2>
            <div className="panel-sub">
              One-click pre-configured drift audits demonstrating cross-format diffs, HMAC secret detection, and K8s manifest parsing
            </div>
          </div>
        </div>

        <div className="blueprint-grid">
          {SAMPLE_BLUEPRINTS.map((bp) => {
            const isLaunching = seeding && seedingTarget === bp.dataset;
            return (
              <article key={bp.dataset} className={`blueprint-card ${bp.accentClass}`}>
                <div className="stack-sm">
                  <div className="row-between" style={{ alignItems: 'flex-start' }}>
                    <h3 style={{ margin: 0, fontSize: '0.98rem', fontWeight: 700 }}>{bp.title}</h3>
                    <span className={bp.badgeClass} style={{ marginBottom: 0 }}>
                      {bp.badgeText}
                    </span>
                  </div>

                  <div className="chips">
                    {bp.formats.map((f) => (
                      <span key={f.label} className={`chip mono env-chip ${f.cls}`} style={{ fontSize: '0.71rem' }}>
                        {f.label}
                      </span>
                    ))}
                  </div>

                  <p className="muted" style={{ margin: 0, fontSize: '0.8rem', lineHeight: 1.5 }}>
                    {bp.summary}
                  </p>
                </div>

                <div style={{ borderTop: '1px solid var(--border)', paddingTop: '0.72rem' }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={seeding}
                    onClick={() => launchSample(bp.dataset, '', 'blueprint')}
                  >
                    <Rocket size={13} /> {isLaunching ? 'Launching…' : bp.ctaLabel}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <div className="grid-2">
        <section className="card" aria-label="End-to-end drift guardrail flow">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">End-to-End Drift Guardrail Flow</h2>
              <div className="panel-sub">
                Zero-plaintext config lifecycle from snapshot ingestion to CI-verified remediation
              </div>
            </div>
          </div>

          <div className="list-stack">
            {PIPELINE_STEPS.map((step) => {
              const Icon = step.icon;
              return (
                <div key={step.title} className="list-row">
                  <div className="pipeline-step-row">
                    <span className={`icon-well ${step.wellClass}`}>
                      <Icon size={15} />
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: '0.86rem', color: 'var(--text)' }}>
                        {step.title}
                      </div>
                      <div className="muted" style={{ fontSize: '0.79rem', marginTop: '0.15rem' }}>
                        {step.detail}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="card" aria-label="CLI and CI gate quickstart">
          <div className="panel-header cli-panel-header">
            <div style={{ flex: '1 1 220px', minWidth: 0 }}>
              <h2 className="panel-title row-inline">
                <Terminal size={15} style={{ color: 'var(--accent)' }} /> CLI & CI Gate Quickstart
              </h2>
              <div className="panel-sub">
                Run zero-DB promotion checks locally or inside CI pipelines
              </div>
            </div>
            <button type="button" className="btn btn-sm btn-accent" style={{ flexShrink: 0 }} onClick={handleCopyCli}>
              {copiedCli ? <Check size={13} /> : <Copy size={13} />}
              {copiedCli ? 'Copied!' : 'Copy CLI'}
            </button>
          </div>

          <div className="stack-md">
            <div className="patch-viewer" role="region" aria-label="CLI scan command">
              {CLI_PREVIEW_LINES.map((line, idx) => (
                <div key={idx} className="patch-line">
                  <span className="patch-ln">{idx + 1}</span>
                  <span className={line.type === 'comment' ? 'patch-comment' : 'patch-kv'}>
                    {line.text}
                  </span>
                </div>
              ))}
            </div>

            <div className="chips" aria-label="CLI exit codes">
              <span className="muted" style={{ fontSize: '0.75rem', fontWeight: 600 }}>Exit codes:</span>
              <span className="sev-badge sev-INFO">0 pass</span>
              <span className="sev-badge sev-HIGH">1 gate blocked</span>
              <span className="sev-badge sev-MEDIUM">2 error</span>
            </div>
          </div>
        </section>
      </div>
        </>
      )}
    </div>
  );
}
