import { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route, MemoryRouter } from 'react-router-dom';
import ToastProvider from '../components/ToastProvider';
import ProjectListPage from '../pages/ProjectListPage';
import ProjectDetailPage from '../pages/ProjectDetailPage';
import FindingsPanel from '../components/FindingsPanel';
import UploadPanel from '../components/UploadPanel';
import ContractsAliasesPanel from '../components/ContractsAliasesPanel';
import CommandPalette from '../components/CommandPalette';
import MatrixDrawer from '../components/MatrixDrawer';
import HistoryTimeline from '../components/HistoryTimeline';
import DriftMatrix from '../components/DriftMatrix';
import SummaryBar from '../components/SummaryBar';
import FixStudio from '../components/FixStudio';
import EnvironmentTopology from '../components/EnvironmentTopology';
import TelemetryCharts from '../components/TelemetryCharts';
import QuickDiffSandbox from '../components/QuickDiffSandbox';
import PromotionGatePanel from '../components/PromotionGatePanel';
import IntegrationsOpsPanel from '../components/IntegrationsOpsPanel';
import ErrorBoundary from '../components/ErrorBoundary';
import App from '../App';
import * as client from '../api/client';

vi.mock('../api/client', async () => {
  const actual = await vi.importActual('../api/client');
  return {
    ...actual,
    listProjects: vi.fn(),
    getProject: vi.fn(),
    getProjectDrift: vi.fn(),
    createProject: vi.fn(),
    deleteProject: vi.fn(),
    listDemoDatasets: vi.fn(),
    seedDemoProject: vi.fn(),
    updateFindingState: vi.fn(),
    pasteSnapshotText: vi.fn(),
    uploadSnapshotFile: vi.fn(),
    updateProjectPolicies: vi.fn(),
    importContractFile: vi.fn(),
    listSnapshots: vi.fn(),
    listAuditEvents: vi.fn(),
    recordCiHealOutcome: vi.fn(),
    runPromotionGate: vi.fn(),
    runCiHeal: vi.fn(),
    runCodeScan: vi.fn(),
    updateMonitorConfig: vi.fn(),
    runMonitorCheck: vi.fn(),
    compareLiveRuntime: vi.fn(),
    checkHealth: vi.fn(),
    getMetrics: vi.fn(),
    getFixPatch: vi.fn(),
    simulateRemediation: vi.fn(),
    getProjectTrends: vi.fn().mockResolvedValue({ points: [] }),
    getProjectKpis: vi.fn().mockResolvedValue(null),
    getKeyHistory: vi.fn().mockResolvedValue({ key: '', events: [] }),
    getRollbackPatch: vi.fn(),
    subscribeProjectEvents: vi.fn(() => ({ close: vi.fn() })),
    copyTextSafe: vi.fn().mockResolvedValue(true)
  };
});

function renderWithProviders(ui) {
  return render(
    <MemoryRouter>
      <ToastProvider>{ui}</ToastProvider>
    </MemoryRouter>
  );
}

describe('DriftWatch UI components', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('supports manual project creation alongside random and explicit sample dataset selection', async () => {
    const user = userEvent.setup();
    client.listProjects.mockResolvedValue({ projects: [] });
    client.listDemoDatasets.mockResolvedValue({
      datasets: [
        { key: 'payments-api', label: 'Payments API (.env / .json / .yaml)' },
        { key: 'auth-gateway', label: 'Auth Gateway (OAuth2 + Redis + Rate Limit)' },
        { key: 'ml-inference-worker', label: 'ML Inference Worker (K8s / GPU / Vector)' }
      ]
    });
    client.seedDemoProject.mockResolvedValue({
      datasetKey: 'auth-gateway',
      project: { id: 'p-auth', name: 'auth-gateway', environments: ['dev', 'staging', 'prod'] }
    });
    client.createProject.mockResolvedValue({
      project: { id: 'p-manual', name: 'custom-billing', environments: ['dev', 'prod'] }
    });

    renderWithProviders(<ProjectListPage />);
    await waitFor(() => expect(client.listProjects).toHaveBeenCalled());

    const select = screen.getByLabelText('Sample dataset selector');
    expect(select).toHaveValue('random');
    expect(screen.getByRole('button', { name: /Load Random Sample/i })).toBeInTheDocument();

    // Switch to auth-gateway and load sample
    await user.selectOptions(select, 'auth-gateway');
    await user.click(screen.getByRole('button', { name: /Load Sample \(auth-gateway\)/i }));
    await waitFor(() =>
      expect(client.seedDemoProject).toHaveBeenCalledWith({
        dataset: 'auth-gateway',
        exclude: ''
      })
    );

    // Open manual New Project form and verify manual workflow still works
    await user.click(screen.getByRole('button', { name: /New Project/i }));
    await user.type(screen.getByLabelText(/Project Name/i), 'custom-billing');
    const envBox = screen.getByLabelText(/Environments/i);
    await user.clear(envBox);
    await user.type(envBox, 'dev, prod');
    await user.click(screen.getByRole('button', { name: /Create Project/i }));
    await waitFor(() =>
      expect(client.createProject).toHaveBeenCalledWith({
        name: 'custom-billing',
        description: '',
        environments: ['dev', 'prod']
      })
    );
  });

  it('supports expiring mutes and renders MUTE EXPIRED badges in FindingsPanel', async () => {
    const user = userEvent.setup();
    client.updateFindingState.mockResolvedValue({});

    renderWithProviders(
      <FindingsPanel
        projectId="proj1"
        findings={[
          {
            ruleId: 'DEBUG_ENABLED_IN_PROD',
            severity: 'HIGH',
            key: 'DEBUG',
            environments: ['prod'],
            message: 'DEBUG is enabled in prod.',
            ackStatus: 'open',
            expiredMute: true,
            owner: 'sunil',
            ackReason: 'temp debug window'
          }
        ]}
        onSelectFinding={vi.fn()}
      />
    );

    expect(screen.getByText('MUTE EXPIRED')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Ack \/ Owner/i }));

    const selects = screen.getAllByRole('combobox');
    await user.selectOptions(selects[0], 'muted');
    const durationSelect = screen.getByLabelText('Mute expiry duration');
    await user.selectOptions(durationSelect, '24h');
    await user.click(screen.getByRole('button', { name: /Save Status/i }));

    await waitFor(() => expect(client.updateFindingState).toHaveBeenCalled());
    const payload = client.updateFindingState.mock.calls[0][1];
    expect(payload.status).toBe('muted');
    expect(typeof payload.expiresAt).toBe('string');
  });

  it('applies Org Policy Templates cleanly in ContractsAliasesPanel', async () => {
    const user = userEvent.setup();
    client.updateProjectPolicies.mockResolvedValue({});

    renderWithProviders(
      <ContractsAliasesPanel
        project={{
          id: 'proj1',
          name: 'billing',
          environments: ['dev', 'prod'],
          aliases: [],
          ignoredKeys: [],
          contractRules: [],
          bannedRules: []
        }}
        onUpdated={vi.fn()}
      />
    );

    await user.selectOptions(
      screen.getByLabelText('Org policy baseline template'),
      'k8s-strict-prod'
    );
    await user.click(screen.getByRole('button', { name: /Apply Org Template/i }));

    await waitFor(() => expect(client.updateProjectPolicies).toHaveBeenCalled());
    const saved = client.updateProjectPolicies.mock.calls[0][1];
    expect(saved.contractRules.some((r) => r.key === 'REPLICAS')).toBe(true);
    expect(saved.bannedRules.some((b) => b.key === '*')).toBe(true);
  });

  it('sends dedupe and enforce options from UploadPanel paste mode', async () => {
    const user = userEvent.setup();
    client.pasteSnapshotText.mockResolvedValue({
      deduplicated: true,
      snapshot: {
        id: 'snap1',
        environment: 'dev',
        version: 2,
        format: 'env',
        summary: { totalKeys: 1, secretCount: 0 }
      }
    });

    renderWithProviders(
      <UploadPanel
        project={{ id: 'proj1', environments: ['dev', 'prod'], gatePolicy: {} }}
        onUploaded={vi.fn()}
      />
    );

    await user.click(screen.getByRole('button', { name: /Paste Text/i }));
    await user.type(screen.getByLabelText(/Raw Config Text/i), 'PORT=3000');
    await user.click(screen.getByRole('checkbox', { name: /Enforce Promotion Gate/i }));
    await user.click(screen.getByRole('button', { name: /Save Snapshot/i }));

    await waitFor(() => expect(client.pasteSnapshotText).toHaveBeenCalled());
    expect(client.pasteSnapshotText.mock.calls[0][1]).toMatchObject({
      environment: 'dev',
      format: 'env',
      content: 'PORT=3000',
      enforce: true,
      dedupe: true
    });
    expect(screen.getByText(/Matched existing unchanged snapshot/i)).toBeInTheDocument();
  });

  it('filters commands/keys in CommandPalette and opens MatrixDrawer inspector actions', async () => {
    const user = userEvent.setup();
    const onSelectKey = vi.fn();
    const onOpenFixForKey = vi.fn();

    const { unmount } = renderWithProviders(
      <CommandPalette
        open
        onClose={vi.fn()}
        projects={[{ id: 'p1', name: 'payments-api', environments: ['dev', 'prod'] }]}
        currentDrift={{
          matrix: {
            rows: [{ key: 'STRIPE_KEY', rowStatus: 'missing', isSecret: true, secretState: 'partial' }]
          }
        }}
        onSelectKey={onSelectKey}
      />
    );

    const paletteInput = screen.getByPlaceholderText(/Jump to workspace/i);
    await waitFor(() => expect(paletteInput).toHaveFocus());
    await user.type(paletteInput, 'STRIPE_KEY');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /STRIPE_KEY/i })).toBeInTheDocument();
    expect(client.getActorContext().actor).toBe('local-operator');
    unmount();

    renderWithProviders(
      <MatrixDrawer
        row={{
          key: 'PORT',
          rowStatus: 'diff',
          isSecret: false,
          cells: { dev: { status: 'present', classification: 'plain', type: 'number', value: 3000 } }
        }}
        environments={['dev']}
        findings={[]}
        onClose={vi.fn()}
        onOpenFixForKey={onOpenFixForKey}
      />
    );

    await user.click(screen.getByRole('button', { name: /Open Fix Studio/i }));
    expect(onOpenFixForKey).toHaveBeenCalledWith('PORT');
  });

  it('records CI Healer outcome feedback in HistoryTimeline', async () => {
    const user = userEvent.setup();
    client.listSnapshots.mockResolvedValue({ snapshots: [], pagination: { page: 1, totalPages: 1, total: 0 } });
    client.listAuditEvents.mockResolvedValue({
      events: [
        {
          id: 'ev-heal-1',
          eventType: 'CI_HEAL_ANALYZED',
          status: 'warn',
          actor: 'github-actions',
          summary: 'CI Self-Healer [SAFE_AUTOFIX_PR] analyzed prod',
          createdAt: '2026-12-18T10:00:00.000Z',
          metadata: { decision: 'SAFE_AUTOFIX_PR', mode: 'fallback' }
        }
      ],
      pagination: { page: 1, totalPages: 1, total: 1 }
    });
    client.recordCiHealOutcome.mockResolvedValue({
      auditEvent: {
        id: 'ev-heal-1',
        eventType: 'CI_HEAL_ANALYZED',
        status: 'warn',
        actor: 'github-actions',
        summary: 'CI Self-Healer [SAFE_AUTOFIX_PR] analyzed prod',
        createdAt: '2026-12-18T10:00:00.000Z',
        metadata: { decision: 'SAFE_AUTOFIX_PR', mode: 'fallback', outcome: 'accurate' }
      }
    });

    renderWithProviders(<HistoryTimeline projectId="proj1" environments={['dev', 'prod']} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accurate' })).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Accurate' }));

    await waitFor(() =>
      expect(client.recordCiHealOutcome).toHaveBeenCalledWith('proj1', 'ev-heal-1', {
        outcome: 'accurate'
      })
    );
    expect(screen.getByText('Outcome: accurate')).toBeInTheDocument();
  });

  it('renders SummaryBar and DriftMatrix cells cleanly across secret, type-mismatch, and missing statuses', async () => {
    const user = userEvent.setup();
    const onSelectKey = vi.fn();
    const driftFixture = {
      projectId: 'p1',
      projectName: 'payments-api',
      environments: ['staging', 'prod'],
      latestVersions: {
        staging: { version: 1, format: 'yaml' },
        prod: { version: 1, format: 'json' }
      },
      scores: [{ pair: 'prod vs staging', target: 'prod', baseline: 'staging', score: 42.9, identicalCount: 1, diffCount: 1, mismatchCount: 1, missingCount: 1, unionCount: 4 }],
      summary: { totalKeys: 4, consistent: 1, valueDiff: 0, typeMismatch: 1, missing: 1, severityCounts: { HIGH: 1, MEDIUM: 1, LOW: 0, INFO: 1 } },
      findings: [{ key: 'STRIPE_KEY', severity: 'INFO', ruleId: 'SECRET_DETECTED', environments: ['prod'], message: 'masked' }],
      matrix: {
        rows: [
          {
            key: 'STRIPE_KEY',
            rowStatus: 'consistent',
            isSecret: true,
            secretState: 'same',
            cells: {
              staging: { status: 'present', classification: 'secret', type: 'string', preview: '••••abcd' },
              prod: { status: 'present', classification: 'secret', type: 'string', preview: '••••abcd' }
            }
          },
          {
            key: 'PORT',
            rowStatus: 'type-mismatch',
            isSecret: false,
            cells: {
              staging: { status: 'present', classification: 'plain', type: 'number', value: 3000 },
              prod: { status: 'present', classification: 'plain', type: 'string', value: '3000' }
            }
          },
          {
            key: 'NEW_FLAG',
            rowStatus: 'missing',
            isSecret: false,
            cells: {
              staging: { status: 'present', classification: 'plain', type: 'boolean', value: true },
              prod: { status: 'missing' }
            }
          }
        ]
      }
    };

    renderWithProviders(
      <>
        <SummaryBar drift={driftFixture} />
        <DriftMatrix
          drift={driftFixture}
          filter="all"
          onFilterChange={vi.fn()}
          search=""
          onSearchChange={vi.fn()}
          selectedKey={null}
          onSelectKey={onSelectKey}
        />
      </>
    );

    expect(screen.getByText(/42\.9%/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Secret same/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Missing/i).length).toBeGreaterThanOrEqual(1);
    await user.click(screen.getByText('PORT'));
    expect(onSelectKey).toHaveBeenCalledWith('PORT');
  });

  it('loads FixStudio patch output and shows ErrorBoundary & App sidebar sync recovery cleanly', async () => {
    const user = userEvent.setup();
    client.getFixPatch.mockResolvedValue({
      target: 'prod',
      baseline: 'staging',
      format: 'env',
      patch: '# Safe patch\nSTRIPE_WEBHOOK_SECRET=<REPLACE_ME>\nPORT=3000\n',
      placeholders: ['STRIPE_WEBHOOK_SECRET'],
      proposals: ['PORT'],
      conflicts: []
    });
    client.simulateRemediation.mockResolvedValue({
      beforeScore: 42.9,
      projectedScore: 57.1,
      delta: 14.2
    });

    const driftMock = {
      projectId: 'p1',
      projectName: 'payments-api',
      environments: ['staging', 'prod'],
      scores: [{ pair: 'prod vs staging', target: 'prod', baseline: 'staging', score: 42.9 }],
      matrix: {
        rows: [
          {
            key: 'STRIPE_WEBHOOK_SECRET',
            rowStatus: 'missing',
            isSecret: true,
            cells: { staging: { status: 'present', classification: 'secret' }, prod: { status: 'missing' } }
          },
          {
            key: 'PORT',
            rowStatus: 'type-mismatch',
            isSecret: false,
            cells: { staging: { status: 'present', type: 'number', value: 3000 }, prod: { status: 'present', type: 'string', value: '3000' } }
          }
        ]
      }
    };

    renderWithProviders(
      <FixStudio projectId="p1" environments={['staging', 'prod']} drift={driftMock} />
    );
    await waitFor(() => expect(screen.getByText(/<REPLACE_ME>/)).toBeInTheDocument());

    function Bomb() {
      throw new Error('Render crash test');
    }
    const spyErr = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(
        <ErrorBoundary>
          <Bomb />
        </ErrorBoundary>
      );
      expect(screen.getByRole('alert')).toHaveTextContent('Render crash test');
    } finally {
      spyErr.mockRestore();
    }

    client.checkHealth.mockResolvedValue({ status: 'ok', db: 'connected', authMode: 'local-demo' });
    client.listProjects.mockResolvedValue({ projects: [] });
    client.getMetrics.mockRejectedValueOnce(new Error('Metrics sync transient timeout')).mockResolvedValue({
      gatePassedCount: 0,
      gateBlockedCount: 0,
      auditEventsCount: 0,
      ciHealMetrics: { totalRuns: 0 }
    });

    renderWithProviders(<App />);
    await waitFor(() => expect(screen.getByText(/Metrics sync transient timeout/i)).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: /Retry Sync/i }));
    await waitFor(() =>
      expect(screen.queryByText(/Metrics sync transient timeout/i)).not.toBeInTheDocument()
    );
  });

  it('builds valid ?query strings for getFixPatch and compareSnapshotVersions URLs', async () => {
    const actualClient = await vi.importActual('../api/client');
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ patch: '' })
    });
    const origFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy;
    try {
      await actualClient.getFixPatch('p1', { target: 'prod', baseline: 'staging', format: 'env' });
      expect(fetchSpy.mock.calls[0][0]).toContain('/api/projects/p1/fix?');

      await actualClient.compareSnapshotVersions('p1', { environment: 'prod', from: 1, to: 2 });
      expect(fetchSpy.mock.calls[1][0]).toContain('/api/projects/p1/snapshots/compare?');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('renders EnvironmentTopology and TelemetryCharts with pair sync scores and emits navigation callbacks', async () => {
    const user = userEvent.setup();
    const onSelectEnvironment = vi.fn();
    const onInspectPair = vi.fn();
    const onInspectKey = vi.fn();

    const driftFixture = {
      environments: ['staging', 'prod'],
      latestVersions: {
        staging: { version: 1, format: 'yaml' },
        prod: { version: 2, format: 'json' }
      },
      scores: [
        {
          pair: 'prod vs staging',
          baseline: 'staging',
          target: 'prod',
          score: 42.9,
          identicalCount: 3,
          diffCount: 1,
          mismatchCount: 1,
          missingCount: 2,
          unionCount: 7
        }
      ],
      summary: {
        severityCounts: { HIGH: 2, MEDIUM: 1, LOW: 0, INFO: 1 }
      },
      findings: [
        { key: 'STRIPE_WEBHOOK_SECRET', severity: 'HIGH', ruleId: 'MISSING_IN_PROD' },
        { key: 'DEBUG', severity: 'MEDIUM', ruleId: 'DEBUG_ENABLED_IN_PROD' }
      ],
      matrix: {
        rows: [
          {
            key: 'STRIPE_WEBHOOK_SECRET',
            rowStatus: 'missing',
            cells: { staging: { status: 'present', classification: 'secret' }, prod: { status: 'missing' } }
          }
        ]
      }
    };

    renderWithProviders(
      <>
        <EnvironmentTopology
          drift={driftFixture}
          onSelectEnvironment={onSelectEnvironment}
          onInspectPair={onInspectPair}
        />
        <TelemetryCharts drift={driftFixture} onInspectKey={onInspectKey} />
      </>
    );

    expect(screen.getAllByText(/42\.9%/i).length).toBeGreaterThanOrEqual(1);
    await user.click(screen.getByRole('button', { name: /Inspect staging in Drift Matrix/i }));
    expect(onSelectEnvironment).toHaveBeenCalledWith('staging');

    await user.click(screen.getByRole('button', { name: /Fix staging → prod in Fix Studio/i }));
    expect(onInspectPair).toHaveBeenCalledWith({ baseline: 'staging', target: 'prod' });

    await user.click(screen.getByRole('button', { name: /STRIPE_WEBHOOK_SECRET/i }));
    expect(onInspectKey).toHaveBeenCalledWith('STRIPE_WEBHOOK_SECRET');
  });

  it('switches FindingsPanel between List View and 3-column Triage Board', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <FindingsPanel
        projectId="p1"
        findings={[
          { key: 'DEBUG', severity: 'HIGH', ruleId: 'DEBUG_PROD', environments: ['prod'], message: 'Debug on', ackStatus: 'open' },
          { key: 'PORT', severity: 'MEDIUM', ruleId: 'PORT_TYPE', environments: ['prod'], message: 'String port', ackStatus: 'acknowledged', owner: 'alice' },
          { key: 'LOG_LEVEL', severity: 'INFO', ruleId: 'LOG_INFO', environments: ['dev'], message: 'Verbose', ackStatus: 'muted' }
        ]}
        onSelectFinding={vi.fn()}
      />
    );

    await user.click(screen.getByRole('button', { name: /Triage Board/i }));
    expect(screen.getByText('Open Risks')).toBeInTheDocument();
    expect(screen.getByText('Acknowledged / Owned')).toBeInTheDocument();
    expect(screen.getByText('Muted / Waived')).toBeInTheDocument();
    expect(screen.getByText('DEBUG')).toBeInTheDocument();
    expect(screen.getByText('PORT')).toBeInTheDocument();
    expect(screen.getByText('LOG_LEVEL')).toBeInTheDocument();
  });

  it('switches FixStudio to Side-by-Side Diff and shows the live score meter', async () => {
    const user = userEvent.setup();
    client.getFixPatch.mockResolvedValue({
      target: 'prod',
      baseline: 'staging',
      format: 'env',
      patch: '# Safe patch\nSTRIPE_KEY=<REPLACE_ME>\nPORT=3000\n',
      placeholders: ['STRIPE_KEY'],
      proposals: ['PORT'],
      conflicts: []
    });
    client.simulateRemediation.mockResolvedValue({
      beforeScore: 42.9,
      projectedScore: 71.4,
      delta: 28.5
    });

    const driftMock = {
      environments: ['staging', 'prod'],
      matrix: {
        rows: [
          {
            key: 'STRIPE_KEY',
            rowStatus: 'missing',
            cells: { staging: { status: 'present', classification: 'secret', preview: '••••1234' }, prod: { status: 'missing' } }
          },
          {
            key: 'PORT',
            rowStatus: 'missing',
            cells: { staging: { status: 'present', type: 'number', value: 3000 }, prod: { status: 'missing' } }
          }
        ]
      }
    };

    renderWithProviders(<FixStudio projectId="p1" environments={['staging', 'prod']} drift={driftMock} />);
    await waitFor(() => expect(screen.getByLabelText('Projected sync score meter')).toBeInTheDocument());
    expect(screen.getByText('71.4%')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Side-by-Side Diff/i }));
    const splitDiff = screen.getByLabelText('Side-by-side patch diff');
    expect(screen.getByText('Proposed Addition / Mask')).toBeInTheDocument();
    expect(within(splitDiff).getByText('secret placeholder')).toBeInTheDocument();
    expect(within(splitDiff).getByText('3000 (number)')).toBeInTheDocument();
  });

  it('renders Sync Score Ring and all 6 preset rows in QuickDiffSandbox, and masks pasted secrets client-side', async () => {
    const user = userEvent.setup();
    renderWithProviders(<QuickDiffSandbox />);

    const resultsRegion = screen.getByRole('region', { name: /Sandbox diff results/i });
    expect(within(resultsRegion).getByRole('img', { name: /Sync score ring:/i })).toBeInTheDocument();
    expect(within(resultsRegion).getByText('PORT')).toBeInTheDocument();
    expect(within(resultsRegion).getByText('STRIPE_WEBHOOK_SECRET')).toBeInTheDocument();

    const leftArea = screen.getByLabelText(/Baseline/i);
    const rightArea = screen.getByLabelText(/Target/i);
    await user.clear(leftArea);
    await user.click(leftArea);
    await user.paste('PORT=3000\nSTRIPE_API_KEY=sk_live_CANARY_998877');
    await user.clear(rightArea);
    await user.click(rightArea);
    await user.paste('{"PORT":3000,"STRIPE_API_KEY":"sk_live_CANARY_998877"}');

    expect(within(resultsRegion).getByText('STRIPE_API_KEY')).toBeInTheDocument();
    expect(within(resultsRegion).getAllByText('Secret same').length).toBe(2);
    expect(within(resultsRegion).queryByText(/sk_live_CANARY_998877/)).not.toBeInTheDocument();
  });

  it('steps through DriftMatrix rows with ArrowDown after clicking a row', async () => {
    const user = userEvent.setup();
    const onSelectKey = vi.fn();
    const driftFixture = {
      environments: ['staging', 'prod'],
      latestVersions: { staging: { version: 1, format: 'yaml' }, prod: { version: 1, format: 'json' } },
      findings: [],
      matrix: {
        rows: [
          {
            key: 'ALPHA_KEY',
            rowStatus: 'value-diff',
            isSecret: false,
            cells: {
              staging: { status: 'present', type: 'string', value: 'a' },
              prod: { status: 'present', type: 'string', value: 'b' }
            }
          },
          {
            key: 'BETA_KEY',
            rowStatus: 'missing',
            isSecret: false,
            cells: {
              staging: { status: 'present', type: 'number', value: 1 },
              prod: { status: 'missing' }
            }
          }
        ]
      }
    };

    function Harness() {
      const [selected, setSelected] = useState(null);
      return (
        <DriftMatrix
          drift={driftFixture}
          filter="all"
          onFilterChange={vi.fn()}
          search=""
          onSearchChange={vi.fn()}
          selectedKey={selected}
          onSelectKey={(k) => {
            setSelected(k);
            onSelectKey(k);
          }}
        />
      );
    }

    renderWithProviders(<Harness />);
    await user.click(screen.getByText('ALPHA_KEY'));
    expect(onSelectKey).toHaveBeenLastCalledWith('ALPHA_KEY');

    await user.keyboard('{ArrowDown}');
    expect(onSelectKey).toHaveBeenLastCalledWith('BETA_KEY');
  });

  it('closes MatrixDrawer cleanly on tab switch and defaults App theme to light', async () => {
    const user = userEvent.setup();
    window.localStorage.removeItem('driftwatch_theme_v2');

    client.checkHealth.mockResolvedValue({ status: 'ok', db: 'connected', authMode: 'local-demo' });
    client.listProjects.mockResolvedValue({ projects: [] });
    client.getMetrics.mockResolvedValue({
      gatePassedCount: 0,
      gateBlockedCount: 0,
      auditEventsCount: 0,
      ciHealMetrics: { totalRuns: 0 }
    });

    const { unmount } = renderWithProviders(<App />);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    await user.click(screen.getByRole('button', { name: /Switch to dark theme/i }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    await user.click(screen.getByRole('button', { name: /Switch to light theme/i }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    unmount();

    client.getProject.mockResolvedValue({
      project: {
        id: 'p1',
        name: 'payments-api',
        environments: ['staging', 'prod'],
        latestSnapshots: { staging: { version: 1, format: 'yaml' }, prod: { version: 1, format: 'json' } }
      }
    });
    client.listSnapshots.mockResolvedValue({ snapshots: [] });
    client.listAuditEvents.mockResolvedValue({ events: [] });
    client.getProjectDrift.mockResolvedValue({
      projectId: 'p1',
      projectName: 'payments-api',
      environments: ['staging', 'prod'],
      latestVersions: { staging: { version: 1, format: 'yaml' }, prod: { version: 1, format: 'json' } },
      scores: [{ pair: 'prod vs staging', target: 'prod', baseline: 'staging', score: 50, identicalCount: 1, diffCount: 0, mismatchCount: 0, missingCount: 1, unionCount: 2 }],
      summary: { totalKeys: 2, consistent: 1, valueDiff: 0, typeMismatch: 0, missing: 1, severityCounts: { HIGH: 1, MEDIUM: 0, LOW: 0, INFO: 0 } },
      findings: [{ key: 'STRIPE_KEY', severity: 'HIGH', ruleId: 'MISSING_KEY', environments: ['prod'], message: 'Missing in prod', ackStatus: 'open' }],
      matrix: {
        counts: { totalKeys: 2 },
        rows: [
          {
            key: 'STRIPE_KEY',
            rowStatus: 'missing',
            isSecret: true,
            secretState: 'partial',
            cells: { staging: { status: 'present', classification: 'secret', type: 'string', preview: '••••1234', length: 12 }, prod: { status: 'missing' } }
          }
        ]
      }
    });

    render(
      <MemoryRouter initialEntries={['/projects/p1']}>
        <ToastProvider>
          <Routes>
            <Route path="/projects/:id" element={<ProjectDetailPage />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByRole('tab', { name: /Explorer/i })).toBeInTheDocument());
    await user.click(screen.getByRole('tab', { name: /Explorer/i }));
    await user.click(screen.getByText('STRIPE_KEY'));
    expect(screen.getByRole('dialog', { name: /Inspect key STRIPE_KEY/i })).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /Triage/i }));
    expect(screen.queryByRole('dialog', { name: /Inspect key STRIPE_KEY/i })).not.toBeInTheDocument();
  });

  it('flattens nested YAML blocks and force-masks Kubernetes Secret manifests without leaking plaintext in QuickDiffSandbox', async () => {
    const user = userEvent.setup();
    renderWithProviders(<QuickDiffSandbox />);

    const leftArea = screen.getByLabelText(/Baseline/i);
    const rightArea = screen.getByLabelText(/Target/i);
    const resultsRegion = screen.getByRole('region', { name: /Sandbox diff results/i });

    const yamlSecretCanary = 'yaml_nested_CANARY_secret_77';
    const k8sDataCanary = 'k8s_opaque_CANARY_data_99';
    const k8sStringDataCanary = 'k8s_stringdata_CANARY_55';
    const k8sBinaryCanary = 'k8s_binary_CANARY_33';

    const nestedYaml = [
      'database:',
      '  host: db.staging.internal',
      '  port: 5432',
      '  pool:',
      '    max: 10',
      'STRIPE_KEY: sk_live_SAME_CANARY_1111',
      `YAML_TOKEN: ${yamlSecretCanary}`
    ].join('\n');

    const k8sManifest = [
      'apiVersion: v1',
      'kind: ConfigMap',
      'metadata:',
      '  name: api-cm',
      'data:',
      '  database.host: db.prod.internal',
      '  database.port: 5432',
      '---',
      'apiVersion: v1',
      'kind: Secret',
      'metadata:',
      '  name: api-secret',
      'type: Opaque',
      'data:',
      `  STRIPE_KEY: ${btoa('sk_live_SAME_CANARY_1111')}`,
      `  YAML_TOKEN: ${btoa('different_secret_CANARY_88')}`,
      `  OPAQUE_CONN_BLOB: ${btoa(k8sDataCanary)}`,
      'stringData:',
      `  RUNTIME_CRED_ITEM: ${k8sStringDataCanary}`,
      'binaryData:',
      `  TLS_BUNDLE_ITEM: ${btoa(k8sBinaryCanary)}`
    ].join('\n');

    await user.clear(leftArea);
    await user.click(leftArea);
    await user.paste(nestedYaml);

    await user.clear(rightArea);
    await user.click(rightArea);
    await user.paste(k8sManifest);

    expect(screen.getByText(/yaml · 5 keys/i)).toBeInTheDocument();
    expect(screen.getByText(/k8s · 7 keys/i)).toBeInTheDocument();

    expect(within(resultsRegion).getByText('database.host')).toBeInTheDocument();
    expect(within(resultsRegion).getByText('database.port')).toBeInTheDocument();
    expect(within(resultsRegion).getByText('database.pool.max')).toBeInTheDocument();
    expect(within(resultsRegion).getByText('OPAQUE_CONN_BLOB')).toBeInTheDocument();
    expect(within(resultsRegion).getByText('RUNTIME_CRED_ITEM')).toBeInTheDocument();
    expect(within(resultsRegion).getByText('TLS_BUNDLE_ITEM')).toBeInTheDocument();

    // Identical secret across YAML and base64-decoded K8s Secret compares equal via hashed _fp;
    // differing secret reports Secret differs
    expect(within(resultsRegion).getAllByText('Secret same')).toHaveLength(2);
    expect(within(resultsRegion).getAllByText('Secret differs')).toHaveLength(2);

    // Plaintext secret values must never appear in the rendered diff DOM
    for (const canary of [
      'sk_live_SAME_CANARY_1111',
      'different_secret_CANARY_88',
      yamlSecretCanary,
      k8sDataCanary,
      k8sStringDataCanary,
      k8sBinaryCanary
    ]) {
      expect(resultsRegion.textContent).not.toContain(canary);
    }

    // K8s JSON Secret manifest also force-classifies and masks entries
    const k8sJsonSecret = JSON.stringify({
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: { name: 'json-secret' },
      data: { OPAQUE_CONN_BLOB: btoa(k8sDataCanary) },
      stringData: { JSON_K8S_ITEM: 'json_k8s_CANARY_88' }
    });
    await user.clear(rightArea);
    await user.click(rightArea);
    await user.paste(k8sJsonSecret);

    expect(screen.getByText(/k8s · 2 keys/i)).toBeInTheDocument();
    expect(within(resultsRegion).getByText('JSON_K8S_ITEM')).toBeInTheDocument();
    expect(resultsRegion.textContent).not.toContain(k8sDataCanary);
    expect(resultsRegion.textContent).not.toContain('json_k8s_CANARY_88');
  });

  it('evaluates BLOCKED/PASSED gates, saves policies, and renders scrubbed <REDACTED_...> pills in PromotionGatePanel', async () => {
    const user = userEvent.setup();
    const onAuditRecorded = vi.fn().mockResolvedValue(undefined);
    client.updateProjectPolicies.mockResolvedValue({});
    client.runPromotionGate
      .mockResolvedValueOnce({
        status: 'BLOCKED',
        baselineEnv: 'staging',
        targetEnv: 'prod',
        syncScore: 42.9,
        summary: { failedChecks: 2, totalChecks: 3 },
        policy: { minSyncScore: 80 },
        checks: [
          { id: 'min-score', label: 'Minimum Sync Score', passed: false, actual: '42.9% < 80%' },
          { id: 'high-risk', label: 'Zero HIGH Findings', passed: false, actual: '2 HIGH findings' },
          { id: 'secret-reuse', label: 'No Secret Reuse', passed: true, actual: '0 reused secrets' }
        ]
      })
      .mockResolvedValueOnce({
        status: 'PASSED',
        baselineEnv: 'staging',
        targetEnv: 'prod',
        syncScore: 95,
        summary: { failedChecks: 0, totalChecks: 2 },
        policy: { minSyncScore: 80 },
        checks: [
          { id: 'min-score', label: 'Minimum Sync Score', passed: true, actual: '95.0% >= 80%' },
          { id: 'high-risk', label: 'Zero HIGH Findings', passed: true, actual: '0 HIGH findings' }
        ]
      });

    client.runCiHeal.mockResolvedValue({
      decision: 'COMMENT_TICKET_ONLY',
      mode: 'gemini',
      category: 'infra_and_secret',
      risk: 'high',
      confidence: 'high',
      confidenceScore: 0.92,
      decisionReason: 'Terraform change and exposed credential require human sign-off.',
      redactedLog:
        'Error: terraform plan failed on prod.tf with password=<REDACTED_SECRET> and key=<REDACTED_STRIPE_KEY>',
      rootCause: 'Detected leaked <REDACTED_SECRET> in CI output.',
      verification: { beforeScore: 42.9, afterScore: 42.9, delta: 0 },
      auditHashes: { promptHash: 'sha256_prompt_0011223344', responseHash: 'sha256_resp_5566778899' },
      proposedActions: [
        { key: 'PORT', action: 'align_type', after: 3000, safeToAutoApply: true, reason: 'Align number type' },
        { key: 'STRIPE_KEY', action: 'rotate_secret', after: '<REPLACE_ME>', safeToAutoApply: false, reason: 'Rotate credential' }
      ],
      devopsSteps: ['Rotate exposed secret', 'Re-run promotion gate']
    });

    renderWithProviders(
      <PromotionGatePanel
        project={{
          id: 'proj1',
          name: 'payments-api',
          gatePolicy: {
            minSyncScore: 80,
            blockOnHigh: true,
            blockOnMediumInTarget: false,
            blockOnSecretReuse: true,
            enforceOnUpload: false,
            requiredKeys: ['PORT']
          }
        }}
        environments={['staging', 'prod']}
        onAuditRecorded={onAuditRecorded}
      />
    );

    expect(screen.getByLabelText(/Promote From \(Baseline\)/i)).toHaveValue('staging');
    expect(screen.getByLabelText(/Promote To \(Target\)/i)).toHaveValue('prod');

    // Toggle strict mode and save policy
    await user.click(screen.getByLabelText(/Strict Mode: also block on/i));
    const reqKeysInput = screen.getByLabelText(/Required Release Keys/i);
    await user.clear(reqKeysInput);
    await user.type(reqKeysInput, 'PORT, DB_HOST');
    await user.click(screen.getByRole('button', { name: /Save Policy/i }));

    await waitFor(() =>
      expect(client.updateProjectPolicies).toHaveBeenCalledWith('proj1', {
        gatePolicy: {
          minSyncScore: 80,
          blockOnHigh: true,
          blockOnMediumInTarget: true,
          blockOnSecretReuse: true,
          enforceOnUpload: false,
          requiredKeys: ['PORT', 'DB_HOST']
        }
      })
    );
    expect(screen.getByText(/Default promotion gate policy saved to MongoDB/i)).toBeInTheDocument();

    // Run gate -> BLOCKED
    await user.click(screen.getByRole('button', { name: /Run Promotion Gate/i }));
    await waitFor(() => expect(screen.getByText(/GATE BLOCKED: staging → prod/i)).toBeInTheDocument());
    expect(screen.getByText('BELOW THRESHOLD')).toBeInTheDocument();
    expect(screen.getByText(/## DriftWatch PR Gate: BLOCKED \(staging -> prod\)/i)).toBeInTheDocument();

    // Trigger CI Self-Healer with secret-containing CI log preset and verify <REDACTED_...> pills
    await user.click(screen.getByRole('button', { name: /Terraform \+ Secret/i }));
    await user.click(screen.getByRole('button', { name: /Run CI Self-Healer/i }));

    await waitFor(() =>
      expect(client.runCiHeal).toHaveBeenCalledWith('proj1', {
        target: 'prod',
        baseline: 'staging',
        rawFailureLog: 'Error: terraform plan failed on prod.tf with password=CanaryPass99'
      })
    );

    const scrubbedRegion = screen.getByRole('region', { name: /Scrubbed log output/i });
    expect(within(scrubbedRegion).getByText('<REDACTED_SECRET>')).toHaveClass('redacted-pill');
    expect(within(scrubbedRegion).getByText('<REDACTED_STRIPE_KEY>')).toHaveClass('redacted-pill');
    expect(screen.getByText('COMMENT_TICKET_ONLY')).toBeInTheDocument();
    expect(screen.getByText('AUTO-SAFE')).toBeInTheDocument();
    expect(screen.getByText('HUMAN / SECRET')).toBeInTheDocument();

    // Run gate again -> PASSED
    await user.click(screen.getByRole('button', { name: /Run Promotion Gate/i }));
    await waitFor(() => expect(screen.getByText(/GATE PASSED: staging → prod/i)).toBeInTheDocument());
    expect(screen.getByText('THRESHOLD MET')).toBeInTheDocument();
  });

  it('runs code scan, monitor policy/check, and live runtime probe in IntegrationsOpsPanel', async () => {
    const user = userEvent.setup();
    const onAuditRecorded = vi.fn().mockResolvedValue(undefined);

    client.runCodeScan.mockResolvedValue({
      scannedFiles: 1,
      referencedKeysCount: 6,
      coveredCount: 4,
      unusedConfiguredKeys: ['LEGACY_FLAG'],
      findings: [
        { severity: 'HIGH', key: 'BILLING_RETRY_MAX', message: 'Referenced in service.js but missing in prod' }
      ]
    });
    client.updateMonitorConfig.mockResolvedValue({});
    client.runMonitorCheck.mockResolvedValue({
      status: 'ALERT',
      signature: 'hmac_sig_abcdef0123456789',
      payload: { highCount: 2, syncScore: 42.9 }
    });
    client.compareLiveRuntime.mockResolvedValue({
      environment: 'prod',
      snapshotVersion: 3,
      inSync: false,
      inSyncCount: 5,
      totalKeys: 6,
      driftCount: 1,
      diffs: [{ status: 'value-diff', key: 'DEBUG', detail: 'Runtime true differs from snapshot false' }]
    });

    renderWithProviders(
      <IntegrationsOpsPanel
        project={{
          id: 'proj1',
          monitorConfig: { enabled: false, intervalMinutes: 15, webhookUrl: '' }
        }}
        environments={['staging', 'prod']}
        onAuditRecorded={onAuditRecorded}
      />
    );

    // 1. Code-to-Config snippet scan
    await user.click(screen.getByRole('button', { name: /Run Code-to-Config Scan/i }));
    await waitFor(() =>
      expect(client.runCodeScan).toHaveBeenCalledWith('proj1', {
        mode: 'snippets',
        snippets: [{ filename: 'service.js', content: expect.stringContaining('process.env.PORT') }]
      })
    );
    expect(screen.getByText('1 file(s) scanned')).toBeInTheDocument();
    expect(screen.getByText('BILLING_RETRY_MAX')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /1 unused key\(s\) \(inspect\)/i }));
    expect(screen.getByText('LEGACY_FLAG')).toBeInTheDocument();

    // 2. Monitor config update & manual check
    await user.click(screen.getByLabelText(/Enable background monitor policy/i));
    const hookInput = screen.getByLabelText(/Alert Webhook/i);
    await user.clear(hookInput);
    await user.type(hookInput, 'http://127.0.0.1/webhook');
    await user.click(screen.getByRole('button', { name: /Save Monitor Config/i }));

    await waitFor(() =>
      expect(client.updateMonitorConfig).toHaveBeenCalledWith('proj1', {
        enabled: true,
        intervalMinutes: 15,
        webhookUrl: 'http://127.0.0.1/webhook'
      })
    );
    expect(screen.getByText(/Monitor policy saved to MongoDB/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Run Monitor Check Now/i }));
    await waitFor(() => expect(client.runMonitorCheck).toHaveBeenCalledWith('proj1'));
    expect(screen.getByText(/2 HIGH finding\(s\)/i)).toBeInTheDocument();
    expect(screen.getByText(/hmac_sig_abcdef0/i)).toBeInTheDocument();

    // 3. Live runtime drift probe
    await user.click(screen.getByRole('button', { name: /Compare Live Runtime vs Snapshot/i }));
    await waitFor(() =>
      expect(client.compareLiveRuntime).toHaveBeenCalledWith('proj1', {
        environment: 'prod',
        runtimeValues: expect.objectContaining({ NODE_ENV: 'production', DB_PORT: 27017 })
      })
    );
    expect(screen.getByText(/5\/6 in sync/i)).toBeInTheDocument();
    expect(screen.getByText(/Runtime true differs from snapshot false/i)).toBeInTheDocument();
  });

  it('maps non-ok JSON and plain-text HTTP responses to ApiError in api/client.js', async () => {
    const actualClient = await vi.importActual('../api/client');
    const origFetch = globalThis.fetch;
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 422,
        text: async () =>
          JSON.stringify({
            error: {
              code: 'GATE_BLOCKED',
              message: 'Promotion gate blocked deployment',
              details: { failedChecks: 2 }
            }
          })
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 502,
        text: async () => 'Bad Gateway'
      });
    globalThis.fetch = fetchSpy;

    try {
      let jsonErr;
      try {
        await actualClient.runPromotionGate('proj1', { target: 'prod', baseline: 'staging' });
      } catch (err) {
        jsonErr = err;
      }
      expect(jsonErr).toBeInstanceOf(actualClient.ApiError);
      expect(jsonErr.name).toBe('ApiError');
      expect(jsonErr.status).toBe(422);
      expect(jsonErr.code).toBe('GATE_BLOCKED');
      expect(jsonErr.message).toBe('Promotion gate blocked deployment');
      expect(jsonErr.details).toEqual({ failedChecks: 2 });

      let textErr;
      try {
        await actualClient.checkHealth();
      } catch (err) {
        textErr = err;
      }
      expect(textErr).toBeInstanceOf(actualClient.ApiError);
      expect(textErr.status).toBe(502);
      expect(textErr.code).toBe('HTTP_ERROR');
      expect(textErr.message).toBe('Request failed with status 502');
      expect(textErr.details).toBeNull();

      // Verify Bearer Authorization header is attached cleanly when a session API token is set
      fetchSpy.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ projects: [] })
      });
      actualClient.setApiToken('prod-secret-token-xyz');
      await actualClient.listProjects();
      const sentHeaders = fetchSpy.mock.calls[2][1].headers;
      expect(sentHeaders.get('Authorization')).toBe('Bearer prod-secret-token-xyz');
      expect(sentHeaders.get('X-DriftWatch-Role')).toBeNull();
    } finally {
      actualClient.clearApiToken();
      globalThis.fetch = origFetch;
    }
  });

  it('switches App header control from local role selector to Bearer token input in token auth mode', async () => {
    const user = userEvent.setup();
    client.clearApiToken();
    client.checkHealth.mockResolvedValue({ status: 'ok', db: 'connected', authMode: 'token' });
    client.listProjects.mockResolvedValue({ projects: [] });
    client.getMetrics.mockResolvedValue(null);

    renderWithProviders(<App />);

    const tokenInput = await screen.findByLabelText(/Bearer API token/i);
    expect(screen.queryByLabelText('RBAC Role')).not.toBeInTheDocument();

    await user.type(tokenInput, 'tok_prod_session_123');
    await user.click(screen.getByRole('button', { name: /Unlock/i }));

    expect(client.getApiToken()).toBe('tok_prod_session_123');
    expect(await screen.findByRole('button', { name: /Clear session Bearer token/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Clear session Bearer token/i }));
    expect(client.getApiToken()).toBe('');
  });

  it('subscribes to SSE updates in ProjectDetailPage and refreshes on snapshot events', async () => {
    let handlers = null;
    const closeSpy = vi.fn();
    client.subscribeProjectEvents.mockImplementation((_pid, opts) => {
      handlers = opts;
      return { close: closeSpy };
    });
    client.getProject.mockResolvedValue({
      project: { id: 'p-sse', name: 'sse-demo', environments: ['staging', 'prod'], latestSnapshots: {} }
    });
    client.listSnapshots.mockResolvedValue({ snapshots: [] });
    client.listAuditEvents.mockResolvedValue({ events: [] });
    client.getProjectDrift.mockRejectedValue(
      new client.ApiError(409, 'INSUFFICIENT_SNAPSHOTS', 'Need at least 2 environments.')
    );

    const { unmount } = render(
      <MemoryRouter initialEntries={['/projects/p-sse']}>
        <ToastProvider>
          <Routes>
            <Route path="/projects/:id" element={<ProjectDetailPage />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    );

    expect(await screen.findByText('sse-demo')).toBeInTheDocument();
    expect(screen.getByText(/Connecting/i)).toBeInTheDocument();

    await act(async () => {
      handlers.onOpen();
    });
    expect(await screen.findByText('Live SSE')).toBeInTheDocument();

    const callsBefore = client.getProject.mock.calls.length;
    await act(async () => {
      handlers.onEvent('snapshot.created', { version: 2 });
    });
    await waitFor(() => {
      expect(client.getProject.mock.calls.length).toBeGreaterThan(callsBefore);
    });

    unmount();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('renders Config Time Machine history and sanitized rollback patch in MatrixDrawer without secret leaks', async () => {
    const user = userEvent.setup();
    client.getKeyHistory.mockResolvedValueOnce({
      key: 'STRIPE_API_KEY',
      events: [
        {
          environment: 'prod',
          version: 2,
          createdAt: '2026-12-20T10:00:00.000Z',
          eventType: 'rotated',
          classification: 'secret',
          secretRotated: true,
          previousValue: null,
          value: null,
          preview: '••••9e7b',
          actor: 'devops-ops'
        }
      ]
    });
    client.getRollbackPatch.mockResolvedValueOnce({
      environment: 'prod',
      fromVersion: 3,
      toVersion: 2,
      format: 'env',
      patch: 'LOG_LEVEL=info\nSTRIPE_API_KEY=<REPLACE_ME>'
    });

    const row = {
      key: 'STRIPE_API_KEY',
      rowStatus: 'diff-value',
      isSecret: true,
      secretState: 'rotated',
      cells: {
        staging: { status: 'present', type: 'string', classification: 'secret', preview: '••••1111' },
        prod: { status: 'present', type: 'string', classification: 'secret', preview: '••••9e7b' }
      }
    };

    renderWithProviders(
      <MatrixDrawer
        inline
        projectId="proj-tm-1"
        row={row}
        environments={['staging', 'prod']}
        findings={[]}
        onClose={vi.fn()}
      />
    );

    expect(await screen.findByText(/Config Time Machine/i)).toBeInTheDocument();
    expect(await screen.findByText('Rotated')).toBeInTheDocument();
    expect(screen.getByText(/••••9e7b \(HMAC secret/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Rollback v2/i }));
    expect(await screen.findByText(/Rollback prod v3 → v2/i)).toBeInTheDocument();
    expect(screen.getByText(/STRIPE_API_KEY=<REPLACE_ME>/)).toBeInTheDocument();
  });

  it('renders continuous Ops KPI strip and Sync Score History Trend SVG in TelemetryCharts', async () => {
    client.getProjectKpis.mockResolvedValueOnce({
      primaryPair: 'prod vs staging',
      currentScore: 88.5,
      delta7d: 45.6,
      gatePassRate: 75.0,
      gateEvaluations: 4,
      mttrHours: 1.5,
      driftVelocityPerDay: 0.25
    });
    client.getProjectTrends.mockResolvedValueOnce({
      points: [
        { id: 's1', pair: 'prod:staging', snapshotVersion: 1, score: 42.9, gateStatus: 'BLOCKED' },
        { id: 's2', pair: 'prod:staging', snapshotVersion: 2, score: 88.5, gateStatus: 'PASSED' }
      ]
    });

    renderWithProviders(
      <TelemetryCharts
        projectId="proj-kpi-1"
        drift={{
          scores: [{ pair: 'prod vs staging', score: 88.5, identicalCount: 6, diffCount: 1, mismatchCount: 0, missingCount: 0, unionCount: 7 }],
          findings: [],
          summary: { severityCounts: { HIGH: 0, MEDIUM: 1, LOW: 0, INFO: 1 } }
        }}
      />
    );

    expect(await screen.findByText('+45.6%')).toBeInTheDocument();
    expect(screen.getByText('75.0%')).toBeInTheDocument();
    expect(screen.getByText('1.5h')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Sync score trend across 2 snapshots/i })).toBeInTheDocument();
  });
});
