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
  Shuffle
} from 'lucide-react';
import {
  listProjects,
  createProject,
  deleteProject,
  listDemoDatasets,
  seedDemoProject
} from '../api/client';
import { useToast } from '../hooks/useToast';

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
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');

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

  async function handleSeedDemo() {
    try {
      setSeeding(true);
      setError('');
      const res = await seedDemoProject({
        dataset: selectedDataset,
        exclude: selectedDataset === 'random' ? lastSeededKey : ''
      });
      setLastSeededKey(res.datasetKey || res.project?.name || '');
      if (onProjectsChange) {
        const listRes = await listProjects();
        onProjectsChange(listRes.projects || []);
      }
      toast.success(`Loaded "${res.project.name}" (${selectedDataset === 'random' ? 'random pick' : 'preset'}) with 3 environment snapshots.`);
      navigate(`/projects/${res.project.id}`);
    } catch (err) {
      setError(err.message);
      toast.error(err.message);
    } finally {
      setSeeding(false);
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <section className="hero-banner">
        <div style={{ maxWidth: '720px' }}>
          <h1>Configuration Drift & Secret Hygiene Console</h1>
          <div className="muted">
            Audit <code>.env</code>, <code>JSON</code>, and <code>YAML</code> snapshots across environments, quantify Sync Score drift, catch production misconfigurations, and generate safe placeholder patches—with zero raw secrets persisted.
          </div>
        </div>
        <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" className="btn" onClick={() => setShowCreate((v) => !v)}>
            <Plus size={16} /> {showCreate ? 'Hide Form' : 'New Project'}
          </button>
          <select
            aria-label="Sample dataset selector"
            className="select"
            style={{ width: 'auto', minWidth: '215px', paddingBlock: '0.48rem' }}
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
            {selectedDataset === 'random' ? <Shuffle size={16} /> : <Sparkles size={16} />}
            {seeding
              ? 'Loading Sample…'
              : selectedDataset === 'random'
                ? 'Load Random Sample'
                : `Load Sample (${selectedDataset})`}
          </button>
        </div>
      </section>

      <section className="kpi-grid" aria-label="Workspace metrics">
        <div className="kpi-card">
          <div className="kpi-header">
            <span>Projects Monitored</span>
            <FolderGit2 size={15} color="#38bdf8" />
          </div>
          <div className="kpi-num">{stats.projectCount}</div>
          <div className="muted" style={{ fontSize: '0.78rem' }}>Isolated per-project HMAC keys</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-header">
            <span>Environments Configured</span>
            <Layers size={15} color="#818cf8" />
          </div>
          <div className="kpi-num">{stats.totalEnvs}</div>
          <div className="muted" style={{ fontSize: '0.78rem' }}>Cross-format (.env / YAML / JSON)</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-header">
            <span>Snapshot Versions</span>
            <Activity size={15} color="#22c55e" />
          </div>
          <div className="kpi-num">{stats.totalVersions}</div>
          <div className="muted" style={{ fontSize: '0.78rem' }}>Immutable versioned records</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-header">
            <span>Secrets HMAC-Protected</span>
            <Lock size={15} color="#38bdf8" />
          </div>
          <div className="kpi-num">{stats.totalSecrets}</div>
          <div className="muted" style={{ fontSize: '0.78rem' }}>Zero plaintext values stored</div>
        </div>
      </section>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {showCreate && (
        <section className="card" aria-label="Create project">
          <h2 style={{ marginTop: 0, fontSize: '1.08rem' }}>Create New Audit Project</h2>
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
              <Plus size={16} /> {creating ? 'Creating…' : 'Create Project'}
            </button>
          </form>
        </section>
      )}

      <section className="card" aria-label="Projects list">
        <div className="matrix-toolbar" style={{ marginBottom: '0.9rem' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Active Audit Workspaces ({projects.length})</h2>
            <div className="muted" style={{ fontSize: '0.82rem' }}>
              Select a workspace to inspect its Drift Matrix, Risk Findings, Fix Patch Studio, and Version History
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
              <div key={n} className="skeleton" style={{ height: '165px' }} />
            ))}
          </div>
        ) : projects.length === 0 ? (
          <div className="card-subtle">
            <p style={{ marginTop: 0 }}>
              <strong>No projects yet.</strong> Click <strong>Load Sample Data (payments-api)</strong> above to inspect a full 3-environment drift audit in one click, or click <strong>New Project</strong>.
            </p>
          </div>
        ) : visibleProjects.length === 0 ? (
          <div className="alert alert-info" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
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
              const isConfirming = confirmDeleteId === project.id;
              const isDeleting = deletingId === project.id;
              return (
                <div key={project.id} className="project-card">
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                      <div>
                        <Link to={`/projects/${project.id}`} style={{ fontWeight: 700, fontSize: '1.08rem', color: 'var(--text)' }}>
                          {project.name}
                        </Link>
                        {project.description && (
                          <div className="muted" style={{ fontSize: '0.82rem', marginTop: '0.2rem' }}>
                            {project.description}
                          </div>
                        )}
                      </div>
                      <span className="chip">
                        {uploadedCount}/{project.environments.length} envs ready
                      </span>
                    </div>

                    <div className="chips" style={{ marginTop: '0.8rem' }}>
                      {project.environments.map((env) => {
                        const snap = project.latestSnapshots?.[env];
                        return (
                          <span key={env} className="chip">
                            {env}: {snap ? `v${snap.version} · ${snap.summary.totalKeys} keys` : 'pending'}
                          </span>
                        );
                      })}
                    </div>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', borderTop: '1px solid var(--border)', paddingTop: '0.75rem', flexWrap: 'wrap' }}>
                    <Link to={`/projects/${project.id}`} className="btn btn-primary btn-sm">
                      Open Audit Console <ArrowRight size={14} />
                    </Link>
                    {isConfirming ? (
                      <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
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
                        <Trash2 size={14} /> Delete
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
