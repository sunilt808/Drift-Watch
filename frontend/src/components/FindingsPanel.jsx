import { useState, useMemo } from 'react';
import { ArrowRight, CheckCircle2, ClipboardCopy } from 'lucide-react';
import { updateFindingState, copyTextSafe } from '../api/client';
import { useToast } from '../hooks/useToast';

const SEVERITIES = ['ALL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];

export default function FindingsPanel({ projectId, findings, onSelectFinding, onRemediate, onStateUpdated, compact = false }) {
  const toast = useToast();
  const [sevFilter, setSevFilter] = useState('ALL');
  const [editingKey, setEditingKey] = useState(null);
  const [ownerInput, setOwnerInput] = useState('');
  const [reasonInput, setReasonInput] = useState('');
  const [statusInput, setStatusInput] = useState('acknowledged');
  const [muteDuration, setMuteDuration] = useState('7d');
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState('');
  const [copiedId, setCopiedId] = useState('');

  const counts = useMemo(() => {
    const map = { ALL: findings.length, HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 };
    for (const f of findings) {
      map[f.severity] = (map[f.severity] || 0) + 1;
    }
    return map;
  }, [findings]);

  const visible = useMemo(() => {
    if (sevFilter === 'ALL') return findings;
    return findings.filter((f) => f.severity === sevFilter);
  }, [findings, sevFilter]);

  async function handleSaveState(finding) {
    try {
      setSaving(true);
      setActionError('');
      let expiresAt = null;
      if (statusInput === 'muted' && muteDuration !== 'never') {
        const hours = muteDuration === '24h' ? 24 : muteDuration === '30d' ? 24 * 30 : 24 * 7;
        expiresAt = new Date(Date.now() + hours * 3600 * 1000).toISOString();
      }
      await updateFindingState(projectId, {
        key: finding.key,
        ruleId: finding.ruleId,
        status: statusInput,
        owner: ownerInput.trim(),
        reason: reasonInput.trim(),
        expiresAt
      });
      setEditingKey(null);
      toast.success(`Marked ${finding.key} (${finding.ruleId}) as ${statusInput}${expiresAt ? ` (${muteDuration})` : ''}.`);
      if (onStateUpdated) await onStateUpdated();
    } catch (err) {
      setActionError(err.message);
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleCopyIssue(finding, id) {
    const issueMd = [
      `### [${finding.severity}] Config Drift Finding: \`${finding.key}\``,
      '',
      `- **Rule:** \`${finding.ruleId}\``,
      `- **Environments:** ${finding.environments.join(', ')}`,
      `- **Detail:** ${finding.message}`,
      '',
      '#### Remediation Steps',
      '1. Inspect the Drift Matrix row and Fix Studio patch.',
      '2. Apply non-secret fix or rotate secret placeholder (`<REPLACE_ME>`).',
      '3. Re-upload snapshot and verify `driftwatch` Promotion Gate passes.'
    ].join('\n');
    const ok = await copyTextSafe(issueMd);
    if (ok) {
      setCopiedId(id);
      toast.success(`Copied GitHub Issue Markdown for ${finding.key}.`);
      setTimeout(() => setCopiedId(''), 1800);
    } else {
      setActionError('Clipboard write blocked by browser — copy from Matrix inspector instead.');
      toast.error('Clipboard access blocked by browser.');
    }
  }

  return (
    <section className="card" aria-label="Security and drift findings">
      <div className="matrix-toolbar" style={{ marginBottom: '0.75rem' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '1.08rem' }}>
            Actionable Risk & Hygiene Findings ({findings.length})
          </h2>
          <div className="muted" style={{ fontSize: '0.8rem' }}>
            Acknowledge/assign owners, copy GitHub Issue reports, or jump straight to the matrix key
          </div>
        </div>

        <div className="filter-group" role="group" aria-label="Severity filter">
          {SEVERITIES.map((sev) => (
            <button
              key={sev}
              type="button"
              className={`filter-pill ${sevFilter === sev ? 'active' : ''}`}
              onClick={() => setSevFilter(sev)}
            >
              <span>{sev}</span>
              <span className="tab-badge">{counts[sev] || 0}</span>
            </button>
          ))}
        </div>
      </div>

      {actionError && <div className="alert alert-error" style={{ marginBottom: '0.75rem' }}>{actionError}</div>}

      {visible.length === 0 ? (
        <div className="alert alert-ok">
          {findings.length === 0
            ? 'Zero drift or hygiene findings detected across snapshots.'
            : `No ${sevFilter} findings in this project.`}
        </div>
      ) : (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '0.55rem',
            maxHeight: compact ? '420px' : '660px',
            overflowY: 'auto'
          }}
        >
          {visible.map((finding, idx) => {
            const id = `${finding.ruleId}::${finding.key}`;
            const isEditing = editingKey === id;
            return (
              <div key={`${id}-${idx}`} className="card-subtle" style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                    <span className={`sev-badge sev-${finding.severity}`}>{finding.severity}</span>
                    <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '0.87rem' }}>
                      {finding.key}
                    </strong>
                    <span className="chip">{finding.ruleId}</span>
                    <span className="muted" style={{ fontSize: '0.78rem' }}>
                      [{finding.environments.join(', ')}]
                    </span>
                    {finding.ackStatus && finding.ackStatus !== 'open' && (
                      <span className="chip" style={{ borderColor: 'rgba(56, 189, 248, 0.5)', color: '#7dd3fc' }}>
                        {finding.ackStatus}{finding.owner ? ` · @${finding.owner}` : ''}
                        {finding.expiresAt && finding.ackStatus === 'muted'
                          ? ` · until ${new Date(finding.expiresAt).toLocaleDateString()}`
                          : ''}
                      </span>
                    )}
                    {finding.expiredMute && (
                      <span className="sev-badge sev-MEDIUM" title="Previous mute window expired and reopened automatically">
                        MUTE EXPIRED
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                    {projectId && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          setEditingKey(isEditing ? null : id);
                          setOwnerInput(finding.owner || '');
                          setReasonInput(finding.ackReason || '');
                          setStatusInput(finding.ackStatus || 'acknowledged');
                        }}
                      >
                        <CheckCircle2 size={13} /> {isEditing ? 'Cancel' : 'Ack / Owner'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => handleCopyIssue(finding, id)}
                    >
                      <ClipboardCopy size={13} /> {copiedId === id ? 'Copied Issue!' : 'Copy Issue'}
                    </button>
                    {onRemediate && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => onRemediate(finding)}
                      >
                        Remediate
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => onSelectFinding(finding)}
                    >
                      Matrix <ArrowRight size={13} />
                    </button>
                  </div>
                </div>

                <div className="muted" style={{ fontSize: '0.84rem' }}>
                  {finding.message}
                  {finding.ackReason && (
                    <span style={{ marginLeft: '0.5rem', color: '#bae6fd' }}>
                      — Note: {finding.ackReason}
                    </span>
                  )}
                </div>

                {isEditing && (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                      gap: '0.5rem',
                      marginTop: '0.35rem',
                      paddingTop: '0.55rem',
                      borderTop: '1px solid var(--border)'
                    }}
                  >
                    <select className="select" value={statusInput} onChange={(e) => setStatusInput(e.target.value)}>
                      <option value="open">open</option>
                      <option value="acknowledged">acknowledged</option>
                      <option value="muted">muted</option>
                    </select>
                    {statusInput === 'muted' && (
                      <select
                        aria-label="Mute expiry duration"
                        className="select"
                        value={muteDuration}
                        onChange={(e) => setMuteDuration(e.target.value)}
                      >
                        <option value="24h">Expires in 24 Hours</option>
                        <option value="7d">Expires in 7 Days</option>
                        <option value="30d">Expires in 30 Days</option>
                        <option value="never">Permanent Mute</option>
                      </select>
                    )}
                    <input
                      className="input"
                      placeholder="Owner (e.g. sunil)"
                      value={ownerInput}
                      onChange={(e) => setOwnerInput(e.target.value)}
                    />
                    <input
                      className="input"
                      placeholder="Reason / ticket ref"
                      value={reasonInput}
                      onChange={(e) => setReasonInput(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={saving}
                      onClick={() => handleSaveState(finding)}
                    >
                      {saving ? 'Saving…' : 'Save Status'}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
