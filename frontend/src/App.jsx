import { useState, useEffect, useCallback, useRef } from 'react';
import { Routes, Route, Link, NavLink, useNavigate } from 'react-router-dom';
import {
  ShieldCheck,
  LayoutGrid,
  FolderKanban,
  Lock,
  UserCheck,
  Eye,
  Menu,
  X,
  Search
} from 'lucide-react';
import {
  checkHealth,
  listProjects,
  getMetrics,
  setActorContext,
  getActorContext
} from './api/client';
import { useToast } from './hooks/useToast';
import CommandPalette from './components/CommandPalette';
import ProjectListPage from './pages/ProjectListPage';
import ProjectDetailPage from './pages/ProjectDetailPage';

export default function App() {
  const navigate = useNavigate();
  const toast = useToast();
  const [health, setHealth] = useState({ status: 'checking', db: 'unknown' });
  const [metrics, setMetrics] = useState(null);
  const [sidebarProjects, setSidebarProjects] = useState([]);
  const [role, setRole] = useState(() => getActorContext().role);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  // Active project bridge for Command Palette tab/key jumps
  const [activeDrift, setActiveDrift] = useState(null);
  const detailActionsRef = useRef(null);

  const refreshSidebarProjects = useCallback(async () => {
    try {
      const [projRes, metRes] = await Promise.all([listProjects(), getMetrics()]);
      setSidebarProjects(projRes.projects || []);
      setMetrics(metRes);
    } catch {
      // Keep existing sidebar state if transient error occurs
    }
  }, []);

  useEffect(() => {
    let active = true;
    checkHealth()
      .then((res) => {
        if (active) setHealth(res);
      })
      .catch(() => {
        if (active) setHealth({ status: 'error', db: 'disconnected' });
      });
    refreshSidebarProjects();
    return () => {
      active = false;
    };
  }, [refreshSidebarProjects]);

  useEffect(() => {
    function onGlobalKeyDown(e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    }
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, []);

  function handleRoleChange(nextRole) {
    setRole(nextRole);
    setActorContext({ role: nextRole, actor: `sunil (${nextRole})` });
    toast.info(`Switched local demo role to "${nextRole}".`);
  }

  const isHealthy = health.status === 'ok' && health.db === 'connected';
  const isViewer = role === 'viewer';

  return (
    <div className="workspace-shell">
      {mobileMenuOpen && (
        <div className="sidebar-backdrop" onClick={() => setMobileMenuOpen(false)} aria-hidden="true" />
      )}

      <aside className={`sidebar ${mobileMenuOpen ? 'mobile-open' : ''}`} aria-label="Workspace navigation">
        <div>
          <div className="row-between" style={{ marginBottom: '0.25rem' }}>
            <Link to="/" className="sidebar-brand" onClick={() => setMobileMenuOpen(false)}>
              <div className="brand-icon">
                <ShieldCheck size={20} color="#38bdf8" />
              </div>
              <div>
                <div className="brand-title">DriftWatch</div>
                <div className="brand-sub">DevOps Release Console</div>
              </div>
            </Link>
            <button
              type="button"
              className="btn btn-sm btn-ghost mobile-menu-btn"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close menu"
            >
              <X size={16} />
            </button>
          </div>

          <div className="nav-section-label">Console</div>
          <nav className="nav-list">
            <NavLink
              to="/"
              end
              onClick={() => setMobileMenuOpen(false)}
              className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
            >
              <span className="row-inline">
                <LayoutGrid size={15} /> Workspaces
              </span>
              <span className="nav-count">{sidebarProjects.length}</span>
            </NavLink>
          </nav>

          {sidebarProjects.length > 0 && (
            <>
              <div className="nav-section-label">Projects</div>
              <nav className="nav-list">
                {sidebarProjects.map((proj) => {
                  const readyCount = proj.environments.filter(
                    (env) => Boolean(proj.latestSnapshots?.[env])
                  ).length;
                  return (
                    <NavLink
                      key={proj.id}
                      to={`/projects/${proj.id}`}
                      onClick={() => setMobileMenuOpen(false)}
                      className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                    >
                      <span className="row-inline truncate" style={{ minWidth: 0 }}>
                        <FolderKanban size={14} /> <span className="truncate">{proj.name}</span>
                      </span>
                      <span className="nav-count">
                        {readyCount}/{proj.environments.length}
                      </span>
                    </NavLink>
                  );
                })}
              </nav>
            </>
          )}
        </div>

        <div className="sidebar-footer">
          <div className="sidebar-card">
            <label
              htmlFor="rbac-role"
              className="row-inline"
              style={{
                fontSize: '0.73rem',
                fontWeight: 600,
                color: 'var(--text-secondary)',
                marginBottom: '0.35rem'
              }}
            >
              <UserCheck size={13} color="#38bdf8" /> Local Demo RBAC Role
            </label>
            <select
              id="rbac-role"
              className="select"
              style={{ padding: '0.38rem 0.55rem', fontSize: '0.79rem' }}
              value={role}
              onChange={(e) => handleRoleChange(e.target.value)}
            >
              <option value="devops">devops (read/write + gate)</option>
              <option value="developer">developer (read/write)</option>
              <option value="viewer">viewer (read-only 403 guard)</option>
            </select>
            <div className="muted" style={{ fontSize: '0.71rem', marginTop: '0.3rem' }}>
              Actor: <code>sunil</code> · Role: <code>{role}</code>
            </div>
          </div>

          {metrics && (
            <div className="sidebar-card muted row-between" style={{ fontSize: '0.72rem' }}>
              <span>Gates: {metrics.gatePassedCount} ok / {metrics.gateBlockedCount} blk</span>
              <span>{metrics.auditEventsCount} events</span>
            </div>
          )}

          <div className="security-badge">
            <Lock size={14} style={{ marginTop: '2px', flexShrink: 0 }} />
            <span>Zero-Raw-Secret Mode: HMAC-SHA256 fingerprints only</span>
          </div>

          <div
            className={`health-pill ${
              health.status === 'checking' ? '' : isHealthy ? 'ok' : 'err'
            }`}
            title="Live API and MongoDB connection status"
          >
            <span className="dot" />
            <span>
              API: {health.status} · DB: {health.db}
            </span>
          </div>
        </div>
      </aside>

      <div className="content-area">
        <header className="topbar">
          <div className="topbar-meta">
            <button
              type="button"
              className="btn btn-sm mobile-menu-btn"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu size={15} /> Menu
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setPaletteOpen(true)}
              aria-label="Open command palette"
            >
              <Search size={13} />
              <span>Quick Jump</span>
              <span className="kbd">Ctrl+K</span>
            </button>
            <span className="chip">Zero-Secret Pre-Deploy Audit</span>
          </div>

          <div className="topbar-meta">
            {metrics?.ciHealMetrics && (
              <span className="chip">
                AI Healer Runs: {metrics.ciHealMetrics.totalRuns}
                {typeof metrics.ciHealMetrics.rcaAccuracyRate === 'number'
                  ? ` · RCA ${(metrics.ciHealMetrics.rcaAccuracyRate * 100).toFixed(0)}%`
                  : ''}
              </span>
            )}
            <span className="chip">
              Auth: {health.authMode === 'token' ? 'Bearer Token' : 'Local Demo'}
            </span>
            <span className={`sev-badge ${isViewer ? 'sev-MEDIUM' : 'sev-INFO'}`}>
              {isViewer ? 'READ-ONLY DEMO' : `ROLE: ${role.toUpperCase()}`}
            </span>
          </div>
        </header>

        <main className="page-main">
          {isViewer && (
            <div className="alert alert-warn row-inline" role="status">
              <Eye size={16} />
              <span>
                <strong>Viewer Read-Only Mode active:</strong> Server-side RBAC intentionally blocks write actions with <code>403 FORBIDDEN</code>. Switch back to <code>devops</code> in the sidebar or via <code>Ctrl+K</code> to edit.
              </span>
            </div>
          )}

          <Routes>
            <Route
              path="/"
              element={<ProjectListPage onProjectsChange={setSidebarProjects} />}
            />
            <Route
              path="/projects/:id"
              element={
                <ProjectDetailPage
                  onProjectsChange={refreshSidebarProjects}
                  onDriftContextChange={setActiveDrift}
                  detailActionsRef={detailActionsRef}
                />
              }
            />
          </Routes>
        </main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        projects={sidebarProjects}
        currentDrift={activeDrift}
        onNavigateProject={(pid) => navigate(`/projects/${pid}`)}
        onSelectTab={(tabId) => detailActionsRef.current?.selectTab?.(tabId)}
        onSelectKey={(keyPath) => detailActionsRef.current?.inspectKey?.(keyPath)}
        onSwitchRole={handleRoleChange}
      />
    </div>
  );
}
