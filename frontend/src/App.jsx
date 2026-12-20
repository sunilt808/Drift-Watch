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
  Search,
  Activity,
  Shield,
  Sun,
  Moon,
  GitCompare
} from 'lucide-react';
import {
  checkHealth,
  listProjects,
  getMetrics,
  setActorContext,
  getActorContext,
  getApiToken,
  setApiToken,
  clearApiToken
} from './api/client';
import { useToast } from './hooks/useToast';
import CommandPalette from './components/CommandPalette';
import QuickDiffSandbox from './components/QuickDiffSandbox';
import ProjectListPage from './pages/ProjectListPage';
import ProjectDetailPage from './pages/ProjectDetailPage';

const THEME_STORAGE_KEY = 'driftwatch_theme_v2';

function readInitialTheme() {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage access errors
  }
  return 'light';
}

function BrandGlyph() {
  return <ShieldCheck size={17} strokeWidth={2.2} aria-hidden="true" />;
}

export default function App() {
  const navigate = useNavigate();
  const toast = useToast();
  const [health, setHealth] = useState({ status: 'checking', db: 'unknown' });
  const [metrics, setMetrics] = useState(null);
  const [sidebarProjects, setSidebarProjects] = useState([]);
  const [sidebarError, setSidebarError] = useState('');
  const [role, setRole] = useState(() => getActorContext().role);
  const [actorName, setActorName] = useState(() => getActorContext().actor);
  const [hasApiToken, setHasApiToken] = useState(() => Boolean(getApiToken()));
  const [tokenInput, setTokenInput] = useState('');
  const [theme, setTheme] = useState(readInitialTheme);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 960px)').matches
      : false
  );
  const [paletteOpen, setPaletteOpen] = useState(false);

  // Active project bridge for Command Palette tab/key jumps
  const [activeDrift, setActiveDrift] = useState(null);
  const detailActionsRef = useRef(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'light' ? '#F3F5FA' : '#111318');
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage access errors
    }
  }, [theme]);

  const refreshSidebarProjects = useCallback(async () => {
    const [projRes, metRes] = await Promise.allSettled([listProjects(), getMetrics()]);
    const errors = [];
    if (projRes.status === 'fulfilled') {
      setSidebarProjects(projRes.value.projects || []);
    } else {
      errors.push(projRes.reason?.message || 'Unable to sync workspaces.');
    }
    if (metRes.status === 'fulfilled') {
      setMetrics(metRes.value);
    } else {
      errors.push(metRes.reason?.message || 'Unable to sync telemetry.');
    }
    setSidebarError(errors.join(' · '));
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(max-width: 960px)');
    const onChange = (e) => setIsMobileViewport(e.matches);
    setIsMobileViewport(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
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
    const nextActor = `${getActorContext().actor.split(' ')[0] || 'local-operator'} (${nextRole})`;
    setActorName(nextActor);
    setActorContext({ role: nextRole, actor: nextActor });
    toast.info(`Switched local demo role to "${nextRole}".`);
  }

  function handleApplyApiToken(e) {
    e.preventDefault();
    const saved = setApiToken(tokenInput);
    if (!saved) {
      toast.warn('Enter a Bearer API token.');
      return;
    }
    setHasApiToken(true);
    setTokenInput('');
    toast.success('Session Bearer token stored (memory/sessionStorage only).');
    refreshSidebarProjects();
  }

  function handleClearApiToken() {
    clearApiToken();
    setHasApiToken(false);
    setTokenInput('');
    toast.info('Session Bearer token cleared.');
    refreshSidebarProjects();
  }

  function toggleTheme() {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }

  const isHealthy = health.status === 'ok' && health.db === 'connected';
  const isTokenMode = health.authMode === 'token';
  const isViewer = !isTokenMode && role === 'viewer';
  const hideOffscreenSidebar = isMobileViewport && !mobileMenuOpen;

  return (
    <div className="workspace-shell">
      {mobileMenuOpen && (
        <div className="sidebar-backdrop" onClick={() => setMobileMenuOpen(false)} aria-hidden="true" />
      )}

      <aside
        className={`sidebar ${mobileMenuOpen ? 'mobile-open' : ''}`}
        aria-label="Workspace navigation"
        aria-hidden={hideOffscreenSidebar ? 'true' : undefined}
        inert={hideOffscreenSidebar ? '' : undefined}
      >
        <div className="sidebar-top">
          <div className="sidebar-brand-row">
            <Link to="/" className="sidebar-brand" onClick={() => setMobileMenuOpen(false)}>
              <div className="brand-icon">
                <BrandGlyph />
              </div>
              <div style={{ minWidth: 0 }}>
                <div className="brand-title">DriftWatch</div>
                <div className="brand-sub">Config Drift Plane</div>
              </div>
            </Link>
            <button
              type="button"
              className="btn btn-sm btn-ghost mobile-menu-btn"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close menu"
            >
              <X size={15} />
            </button>
          </div>

          <div className="nav-section-label">Control Plane</div>
          <nav className="nav-list">
            <NavLink
              to="/"
              end
              onClick={() => setMobileMenuOpen(false)}
              className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
            >
              <span className="row-inline">
                <LayoutGrid size={14} /> Overview
              </span>
              <span className="nav-count">{sidebarProjects.length}</span>
            </NavLink>
            <NavLink
              to="/sandbox"
              onClick={() => setMobileMenuOpen(false)}
              className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
            >
              <span className="row-inline">
                <GitCompare size={14} /> Diff Sandbox
              </span>
            </NavLink>
          </nav>

          {sidebarProjects.length > 0 && (
            <>
              <div className="nav-section-label">Workspaces</div>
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
                        <FolderKanban size={13} style={{ flexShrink: 0 }} />
                        <span className="truncate">{proj.name}</span>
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
          {metrics && (
            <div className="sidebar-telemetry" aria-label="Gate and audit telemetry">
              <div className="sidebar-stat-row">
                <span className="row-inline"><Shield size={12} /> Gates</span>
                <span className="sidebar-stat-val">
                  {metrics.gatePassedCount} pass / {metrics.gateBlockedCount} block
                </span>
              </div>
              <div className="sidebar-stat-row">
                <span className="row-inline"><Activity size={12} /> Audit events</span>
                <span className="sidebar-stat-val">{metrics.auditEventsCount}</span>
              </div>
            </div>
          )}

          <div className="security-badge" title="Secrets are hashed with HMAC-SHA256; zero plaintext values stored">
            <Lock size={12} style={{ flexShrink: 0 }} />
            <span>HMAC-SHA256 · Zero-Secret</span>
          </div>

          <div
            className={`health-pill ${
              health.status === 'checking' ? '' : isHealthy ? 'ok' : 'err'
            }`}
            title={`API: ${health.status} · DB: ${health.db} · Auth: ${health.authMode === 'token' ? 'Bearer Token' : 'Local Demo'}`}
          >
            <span className="row-inline">
              <span className="dot" />
              <span>{health.status === 'checking' ? 'API Checking…' : isHealthy ? 'API Online' : 'Disconnected'}</span>
            </span>
            <span className="mono" style={{ fontSize: '0.68rem', opacity: 0.9 }}>
              DB {health.db}
            </span>
          </div>
        </div>
      </aside>

      <div className="content-area">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="btn btn-sm mobile-menu-btn"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu size={15} />
            </button>
            <button
              type="button"
              className="command-trigger"
              onClick={() => setPaletteOpen(true)}
              aria-label="Open command palette"
            >
              <Search size={13} style={{ flexShrink: 0 }} />
              <span className="cmd-text-full">Search keys, tabs, projects…</span>
              <span className="cmd-text-compact">Search…</span>
              <span className="kbd">Ctrl+K</span>
            </button>
          </div>

          <div className="topbar-right">
            {metrics?.ciHealMetrics && (
              <span className="chip hide-tablet" title="AI Healer runs and RCA accuracy">
                Healer {metrics.ciHealMetrics.totalRuns} runs
                {typeof metrics.ciHealMetrics.rcaAccuracyRate === 'number'
                  ? ` · ${(metrics.ciHealMetrics.rcaAccuracyRate * 100).toFixed(0)}%`
                  : ''}
              </span>
            )}

            {isTokenMode ? (
              hasApiToken ? (
                <div className="rbac-inline" title="Session Bearer token active">
                  <span className="rbac-label">
                    <Lock size={13} /> <span>Token Auth</span>
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={handleClearApiToken}
                    aria-label="Clear session Bearer token"
                  >
                    Sign out
                  </button>
                </div>
              ) : (
                <form className="rbac-inline" onSubmit={handleApplyApiToken}>
                  <label htmlFor="api-token-input" className="rbac-label">
                    <Lock size={13} />
                  </label>
                  <input
                    id="api-token-input"
                    type="password"
                    className="token-inline-input"
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder="Bearer API token"
                    aria-label="Bearer API token"
                    autoComplete="off"
                  />
                  <button type="submit" className="btn btn-sm btn-primary">
                    Unlock
                  </button>
                </form>
              )
            ) : (
              <div className="rbac-inline" title={`Active actor: ${actorName}`}>
                <label htmlFor="rbac-role" className="rbac-label">
                  <UserCheck size={13} /> <span>Role</span>
                </label>
                <select
                  id="rbac-role"
                  aria-label="RBAC Role"
                  className="rbac-select"
                  value={role}
                  onChange={(e) => handleRoleChange(e.target.value)}
                >
                  <option value="devops">devops</option>
                  <option value="developer">developer</option>
                  <option value="viewer">viewer</option>
                </select>
              </div>
            )}

            <button
              type="button"
              className="theme-toggle"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={theme === 'dark' ? 'Switch to Enterprise Light theme' : 'Switch to Warm Carbon Dark theme'}
            >
              {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
              <span className="theme-toggle-label">{theme === 'dark' ? 'Light' : 'Dark'}</span>
            </button>
          </div>
        </header>

        <main className="page-main">
          {sidebarError && (
            <div className="alert alert-warn row-between" role="status">
              <span>Workspace sync warning: {sidebarError}</span>
              <button type="button" className="btn btn-sm" onClick={refreshSidebarProjects}>
                Retry Sync
              </button>
            </div>
          )}
          {isViewer && (
            <div className="alert alert-warn row-inline" role="status">
              <Eye size={15} style={{ flexShrink: 0 }} />
              <span>
                <strong>Viewer Read-Only Mode active:</strong> Server-side RBAC blocks write actions with <code>403 FORBIDDEN</code>. Switch back to <code>devops</code> in the header or via <code>Ctrl+K</code> to edit.
              </span>
            </div>
          )}

          <Routes>
            <Route
              path="/"
              element={<ProjectListPage onProjectsChange={setSidebarProjects} />}
            />
            <Route
              path="/sandbox"
              element={
                <div className="page-stack">
                  <header className="workspace-header">
                    <div className="workspace-header-copy">
                      <h1>Instant Config Diff Sandbox</h1>
                      <p className="workspace-subtitle">
                        Parse and compare arbitrary <code>.env</code>, <code>JSON</code>, or <code>YAML</code> configurations in browser memory with live secret masking.
                      </p>
                    </div>
                  </header>
                  <QuickDiffSandbox />
                </div>
              }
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
        onOpenSandbox={() => navigate('/sandbox')}
        onSelectTab={(tabId) => detailActionsRef.current?.selectTab?.(tabId)}
        onSelectKey={(keyPath) => detailActionsRef.current?.inspectKey?.(keyPath)}
        onSwitchRole={handleRoleChange}
      />
    </div>
  );
}
