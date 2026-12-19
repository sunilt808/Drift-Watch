import { useState, useEffect, useMemo, useRef } from 'react';
import { Search, FolderKanban, KeyRound, Command, ArrowRight, UserCheck, GitCompare } from 'lucide-react';

export default function CommandPalette({
  open,
  onClose,
  projects = [],
  currentDrift = null,
  onNavigateProject,
  onOpenSandbox,
  onSelectTab,
  onSelectKey,
  onSwitchRole
}) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef(null);
  const prevFocusedRef = useRef(null);

  useEffect(() => {
    if (open) {
      prevFocusedRef.current = document.activeElement;
      setQuery('');
      setActiveIndex(0);
      const timer = setTimeout(() => inputRef.current?.focus(), 20);
      return () => clearTimeout(timer);
    }
    if (prevFocusedRef.current && typeof prevFocusedRef.current.focus === 'function') {
      prevFocusedRef.current.focus();
      prevFocusedRef.current = null;
    }
    return undefined;
  }, [open]);

  const items = useMemo(() => {
    const list = [];

    if (onOpenSandbox) {
      list.push({
        id: 'nav-sandbox',
        group: 'Tools',
        label: 'Open Instant Diff Sandbox (Client-Side)',
        hint: '.env / JSON / YAML',
        icon: GitCompare,
        run: () => onOpenSandbox()
      });
    }

    if (currentDrift?.matrix?.rows) {
      list.push(
        { id: 'tab-cockpit', group: 'Workspace Tabs', label: 'Switch to Cockpit Topology & Charts', icon: Command, run: () => onSelectTab?.('cockpit') },
        { id: 'tab-matrix', group: 'Workspace Tabs', label: 'Switch to Drift Explorer & Matrix', icon: Command, run: () => onSelectTab?.('matrix') },
        { id: 'tab-findings', group: 'Workspace Tabs', label: 'Switch to Findings Triage Board', icon: Command, run: () => onSelectTab?.('findings') },
        { id: 'tab-gate', group: 'Workspace Tabs', label: 'Switch to Promotion Gate & AI Healer', icon: Command, run: () => onSelectTab?.('gate') },
        { id: 'tab-fix', group: 'Workspace Tabs', label: 'Switch to Fix & What-If Studio', icon: Command, run: () => onSelectTab?.('fix') },
        { id: 'tab-contracts', group: 'Workspace Tabs', label: 'Switch to Contracts, Aliases & Policies', icon: Command, run: () => onSelectTab?.('contracts') },
        { id: 'tab-ops', group: 'Workspace Tabs', label: 'Switch to Code Scan & Live Ops', icon: Command, run: () => onSelectTab?.('ops') },
        { id: 'tab-upload', group: 'Workspace Tabs', label: 'Switch to Upload & Test Lab', icon: Command, run: () => onSelectTab?.('upload') },
        { id: 'tab-history', group: 'Workspace Tabs', label: 'Switch to Version Diff & Audit Log', icon: Command, run: () => onSelectTab?.('history') }
      );
      for (const row of currentDrift.matrix.rows.slice(0, 60)) {
        list.push({
          id: `key-${row.key}`,
          group: 'Config Keys',
          label: row.key,
          hint: row.isSecret ? `${row.rowStatus} · masked secret` : row.rowStatus,
          icon: KeyRound,
          run: () => onSelectKey?.(row.key)
        });
      }
    }

    for (const p of projects) {
      list.push({
        id: `proj-${p.id}`,
        group: 'Workspaces',
        label: `Open Project: ${p.name}`,
        hint: p.environments.join(', '),
        icon: FolderKanban,
        run: () => onNavigateProject?.(p.id)
      });
    }

    list.push(
      { id: 'role-devops', group: 'Demo RBAC Role', label: 'Switch Role → devops (read/write + gate)', icon: UserCheck, run: () => onSwitchRole?.('devops') },
      { id: 'role-dev', group: 'Demo RBAC Role', label: 'Switch Role → developer (read/write)', icon: UserCheck, run: () => onSwitchRole?.('developer') },
      { id: 'role-viewer', group: 'Demo RBAC Role', label: 'Switch Role → viewer (read-only 403)', icon: UserCheck, run: () => onSwitchRole?.('viewer') }
    );

    const q = query.trim().toLowerCase();
    if (!q) return list.slice(0, 14);
    return list
      .filter((it) => it.label.toLowerCase().includes(q) || (it.hint || '').toLowerCase().includes(q))
      .slice(0, 16);
  }, [query, projects, currentDrift, onNavigateProject, onOpenSandbox, onSelectTab, onSelectKey, onSwitchRole]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  function handleKeyDown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (items.length ? (prev + 1) % items.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (items.length ? (prev - 1 + items.length) % items.length : 0));
    } else if (e.key === 'Enter' && items[activeIndex]) {
      e.preventDefault();
      items[activeIndex].run();
      onClose();
    }
  }

  return (
    <div
      className="palette-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Quick command palette"
    >
      <div className="palette-panel" onClick={(e) => e.stopPropagation()} onKeyDown={handleKeyDown}>
        <div className="palette-search">
          <Search size={15} style={{ color: 'var(--muted)', flexShrink: 0 }} />
          <input
            ref={inputRef}
            className="palette-input"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-listbox"
            aria-activedescendant={items[activeIndex]?.id}
            placeholder="Jump to workspace, tab, config key, or switch RBAC role…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <span className="kbd">ESC</span>
        </div>

        <div id="palette-listbox" role="listbox" className="palette-results">
          {items.length === 0 ? (
            <div className="muted" style={{ padding: '1.25rem', textAlign: 'center' }}>
              No matching commands, projects, or keys.
            </div>
          ) : (
            items.map((item, idx) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  id={item.id}
                  role="option"
                  aria-selected={idx === activeIndex}
                  type="button"
                  className={`palette-item ${idx === activeIndex ? 'active' : ''}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    item.run();
                    onClose();
                  }}
                >
                  <div className="row-inline" style={{ minWidth: 0 }}>
                    <Icon size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                    <span className="truncate" style={{ fontWeight: 500 }}>{item.label}</span>
                  </div>
                  <div className="row-inline" style={{ flexShrink: 0 }}>
                    {item.hint && <span className="chip">{item.hint}</span>}
                    <span className="muted" style={{ fontSize: '0.7rem' }}>{item.group}</span>
                    <ArrowRight size={12} style={{ color: 'var(--muted)' }} />
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
