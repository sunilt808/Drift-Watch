import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import ToastProvider from '../components/ToastProvider';
import ProjectListPage from '../pages/ProjectListPage';
import FindingsPanel from '../components/FindingsPanel';
import UploadPanel from '../components/UploadPanel';
import ContractsAliasesPanel from '../components/ContractsAliasesPanel';
import CommandPalette from '../components/CommandPalette';
import MatrixDrawer from '../components/MatrixDrawer';
import HistoryTimeline from '../components/HistoryTimeline';
import * as client from '../api/client';

vi.mock('../api/client', async () => {
  const actual = await vi.importActual('../api/client');
  return {
    ...actual,
    listProjects: vi.fn(),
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

    renderWithProviders(
      <>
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
      </>
    );

    await user.type(screen.getByPlaceholderText(/Jump to workspace/i), 'STRIPE_KEY');
    expect(screen.getByText('STRIPE_KEY')).toBeInTheDocument();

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
});
