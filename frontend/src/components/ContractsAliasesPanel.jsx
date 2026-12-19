import { useState, useEffect } from 'react';
import { Plus, Trash2, Save, Sparkles, FileCode } from 'lucide-react';
import { updateProjectPolicies, importContractFile } from '../api/client';
import { useToast } from '../hooks/useToast';

const SAMPLE_SCHEMA_JSON = JSON.stringify(
  {
    $schema: 'https://driftwatch.local/schema/v1',
    keys: {
      NODE_ENV: { required: true, type: 'string', allowedValues: ['development', 'staging', 'production'] },
      PORT: { required: true, type: 'number', min: 1, max: 65535 },
      JWT_SECRET: { required: true, secret: true, minLength: 16 },
      API_BASE_URL: { required: true, perEnv: { prod: { pattern: '^https://' } } }
    },
    banned: [
      { key: 'DEBUG', valuePattern: '^true$', environments: ['prod', 'production'], reason: 'DEBUG must be disabled in production' },
      { key: '*', valuePattern: 'localhost|127\\.0\\.0\\.1', environments: ['prod', 'production'], reason: 'Loopback endpoints are banned in production' }
    ]
  },
  null,
  2
);

const ORG_POLICY_TEMPLATES = {
  'node-microservice': {
    label: 'Node Microservice Baseline',
    contractRules: [
      { key: 'NODE_ENV', required: true, expectedType: 'string', allowedValues: ['development', 'staging', 'production'], environments: [] },
      { key: 'PORT', required: true, expectedType: 'number', minNumber: 1, maxNumber: 65535, environments: [] },
      { key: 'JWT_SECRET', required: true, minLength: 16, environments: ['prod'] }
    ],
    bannedRules: [
      { key: 'DEBUG', valuePattern: '^true$', environments: ['prod'], reason: 'DEBUG=true forbidden in production' }
    ]
  },
  'k8s-strict-prod': {
    label: 'Kubernetes Strict Prod',
    contractRules: [
      { key: 'LOG_LEVEL', required: true, expectedType: 'string', allowedValues: ['info', 'warn', 'error'], environments: ['prod'] },
      { key: 'API_BASE_URL', required: true, expectedType: 'string', pattern: '^https://', environments: ['prod'] },
      { key: 'REPLICAS', required: true, expectedType: 'number', minNumber: 2, environments: ['prod'] }
    ],
    bannedRules: [
      { key: '*', valuePattern: 'localhost|127\\.0\\.0\\.1', environments: ['prod'], reason: 'Loopback endpoints invalid in Kubernetes pod specs' }
    ]
  },
  'python-ml-worker': {
    label: 'Python ML Inference Worker',
    contractRules: [
      { key: 'WORKERS', required: true, expectedType: 'number', minNumber: 1, maxNumber: 64, environments: [] },
      { key: 'MODEL_BUCKET_HOST', required: true, expectedType: 'string', pattern: '^https://', environments: ['prod'] }
    ],
    bannedRules: [
      { key: 'LOG_LEVEL', valuePattern: '^debug$', environments: ['prod'], reason: 'Debug logging degrades GPU inference throughput' }
    ]
  }
};

export default function ContractsAliasesPanel({ project, onUpdated }) {
  const toast = useToast();
  const [aliases, setAliases] = useState(project.aliases || []);
  const [ignoredKeys, setIgnoredKeys] = useState(project.ignoredKeys || []);
  const [rules, setRules] = useState(project.contractRules || []);
  const [bannedRules, setBannedRules] = useState(project.bannedRules || []);

  const [newAlias, setNewAlias] = useState('');
  const [newCanonical, setNewCanonical] = useState('');
  const [newIgnoreKey, setNewIgnoreKey] = useState('');

  const [ruleKey, setRuleKey] = useState('');
  const [ruleRequired, setRuleRequired] = useState(true);
  const [ruleType, setRuleType] = useState('');
  const [ruleMinLen, setRuleMinLen] = useState('');
  const [ruleMinNum, setRuleMinNum] = useState('');
  const [ruleMaxNum, setRuleMaxNum] = useState('');
  const [rulePattern, setRulePattern] = useState('');
  const [ruleAllowed, setRuleAllowed] = useState('');

  const [banKey, setBanKey] = useState('');
  const [banPattern, setBanPattern] = useState('');
  const [banEnvs, setBanEnvs] = useState('prod');
  const [banReason, setBanReason] = useState('');

  const [importKind, setImportKind] = useState('schema');
  const [importText, setImportText] = useState(SAMPLE_SCHEMA_JSON);
  const [selectedTemplate, setSelectedTemplate] = useState('node-microservice');

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');

  useEffect(() => {
    setAliases(project.aliases || []);
    setIgnoredKeys(project.ignoredKeys || []);
    setRules(project.contractRules || []);
    setBannedRules(project.bannedRules || []);
  }, [project.aliases, project.ignoredKeys, project.contractRules, project.bannedRules]);

  async function persistPolicies({
    nextAliases = aliases,
    nextIgnoredKeys = ignoredKeys,
    nextRules = rules,
    nextBanned = bannedRules,
    successText = 'Policies saved to MongoDB — Drift Matrix and Findings updated.'
  }) {
    try {
      setSaving(true);
      setError('');
      setSaved('');
      await updateProjectPolicies(project.id, {
        aliases: nextAliases,
        ignoredKeys: nextIgnoredKeys,
        contractRules: nextRules,
        bannedRules: nextBanned
      });
      setSaved(successText);
      toast.success(successText);
      if (onUpdated) await onUpdated();
    } catch (err) {
      setError(err.message);
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleAddAlias(e) {
    e.preventDefault();
    if (!newAlias.trim() || !newCanonical.trim()) {
      setError('Enter both source key path and canonical key.');
      return;
    }
    const next = [...aliases, { alias: newAlias.trim(), canonical: newCanonical.trim() }];
    setAliases(next);
    setNewAlias('');
    setNewCanonical('');
    await persistPolicies({
      nextAliases: next,
      successText: `Mapped alias "${newAlias.trim()}" -> "${newCanonical.trim()}" and updated drift matrix.`
    });
  }

  async function handleAddIgnoreKey(e) {
    e.preventDefault();
    const cleaned = newIgnoreKey.trim();
    if (!cleaned) return;
    if (ignoredKeys.includes(cleaned)) {
      setError(`Key "${cleaned}" is already ignored.`);
      return;
    }
    const next = [...ignoredKeys, cleaned];
    setIgnoredKeys(next);
    setNewIgnoreKey('');
    await persistPolicies({
      nextIgnoredKeys: next,
      successText: `Ignored "${cleaned}" in drift matrix and promotion gate.`
    });
  }

  async function handleAddRule(e) {
    e.preventDefault();
    if (!ruleKey.trim()) {
      setError('Contract Key Path is required.');
      return;
    }
    if (rulePattern.trim()) {
      try {
        new RegExp(rulePattern.trim());
      } catch {
        setError('Invalid regex pattern in Contract Rule.');
        return;
      }
    }
    const rule = {
      key: ruleKey.trim(),
      required: ruleRequired,
      ...(ruleType ? { expectedType: ruleType } : {}),
      ...(ruleMinLen !== '' ? { minLength: Number(ruleMinLen) } : {}),
      ...(ruleMinNum !== '' ? { minNumber: Number(ruleMinNum) } : {}),
      ...(ruleMaxNum !== '' ? { maxNumber: Number(ruleMaxNum) } : {}),
      ...(rulePattern.trim() ? { pattern: rulePattern.trim() } : {}),
      ...(ruleAllowed.trim() ? { allowedValues: ruleAllowed.split(',').map((s) => s.trim()).filter(Boolean) } : {})
    };
    const next = [...rules, rule];
    setRules(next);
    setRuleKey('');
    setRuleType('');
    setRuleMinLen('');
    setRuleMinNum('');
    setRuleMaxNum('');
    setRulePattern('');
    setRuleAllowed('');
    await persistPolicies({
      nextRules: next,
      successText: `Added contract rule for "${rule.key}" and re-evaluated drift.`
    });
  }

  async function handleAddBanned(e) {
    e.preventDefault();
    if (!banKey.trim() && !banPattern.trim()) {
      setError('Provide a key name or banned value regex.');
      return;
    }
    if (banPattern.trim()) {
      try {
        new RegExp(banPattern.trim());
      } catch {
        setError('Invalid regex pattern in Banned Rule.');
        return;
      }
    }
    const next = [
      ...bannedRules,
      {
        key: banKey.trim(),
        valuePattern: banPattern.trim(),
        environments: banEnvs.split(',').map((s) => s.trim()).filter(Boolean),
        reason: banReason.trim() || 'Banned configuration value'
      }
    ];
    setBannedRules(next);
    setBanKey('');
    setBanPattern('');
    setBanReason('');
    await persistPolicies({
      nextBanned: next,
      successText: 'Added banned key/value guardrail and re-evaluated drift.'
    });
  }

  async function applyHardeningPack() {
    const preset = [
      { key: 'PORT', required: true, expectedType: 'number', minNumber: 1, maxNumber: 65535, allowedValues: [], environments: [] },
      { key: 'JWT_SECRET', required: true, minLength: 16, allowedValues: [], environments: [] },
      { key: 'API_BASE_URL', required: true, pattern: '^https://', allowedValues: [], environments: ['prod'] },
      { key: 'NODE_ENV', required: true, allowedValues: ['development', 'staging', 'production'], environments: [] }
    ];
    const existingKeys = new Set(rules.map((r) => r.key));
    const added = preset.filter((p) => !existingKeys.has(p.key));
    const next = [...rules, ...added];
    setRules(next);
    await persistPolicies({
      nextRules: next,
      successText:
        added.length > 0
          ? `Applied ${added.length} Production Hardening rules and re-evaluated drift.`
          : 'All Production Hardening rules are already active.'
    });
  }

  async function applyOrgTemplate() {
    const tpl = ORG_POLICY_TEMPLATES[selectedTemplate];
    if (!tpl) return;
    const ruleMap = new Map(rules.map((r) => [r.key, r]));
    for (const r of tpl.contractRules) {
      ruleMap.set(r.key, r);
    }
    const nextRules = [...ruleMap.values()];
    const existingBans = new Set(bannedRules.map((b) => `${b.key}::${b.valuePattern}`));
    const nextBanned = [...bannedRules];
    for (const b of tpl.bannedRules) {
      if (!existingBans.has(`${b.key}::${b.valuePattern}`)) {
        nextBanned.push(b);
      }
    }
    setRules(nextRules);
    setBannedRules(nextBanned);
    await persistPolicies({
      nextRules,
      nextBanned,
      successText: `Applied "${tpl.label}" baseline template (${tpl.contractRules.length} schema rules, ${tpl.bannedRules.length} banned pattern(s)).`
    });
  }

  async function handleSaveAll() {
    await persistPolicies({
      successText: 'Contracts, banned rules, aliases, and ignored keys synced — Drift Matrix and Findings re-evaluated.'
    });
  }

  async function handleImportContract(e) {
    e.preventDefault();
    try {
      setSaving(true);
      setError('');
      setSaved('');
      await importContractFile(project.id, { kind: importKind, content: importText });
      setSaved(`Imported ${importKind} contract and updated project rules.`);
      toast.success(`Imported ${importKind} contract rules.`);
      if (onUpdated) await onUpdated();
    } catch (err) {
      setError(err.message);
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="stack-lg">
      <section className="card" aria-label="Policy baseline actions">
        <div className="panel-header" style={{ marginBottom: 0, paddingBottom: 0, borderBottom: 'none' }}>
          <div>
            <h2 className="panel-title">Config Contracts, Banned Rules & Key Aliases</h2>
            <div className="panel-sub">
              Enforce checked-in schemas (<code>driftwatch.schema.json</code> / <code>.env.example</code>), banned values, and cross-format aliases
            </div>
          </div>
          <div className="row-actions" style={{ maxWidth: '100%' }}>
            <select
              aria-label="Org policy baseline template"
              className="select"
              style={{ width: 'auto', minWidth: 0, maxWidth: '100%', flex: '1 1 200px' }}
              value={selectedTemplate}
              onChange={(e) => setSelectedTemplate(e.target.value)}
            >
              {Object.entries(ORG_POLICY_TEMPLATES).map(([id, tpl]) => (
                <option key={id} value={id}>{tpl.label}</option>
              ))}
            </select>
            <button type="button" className="btn" onClick={applyOrgTemplate} disabled={saving}>
              Apply Org Template
            </button>
            <button type="button" className="btn" onClick={applyHardeningPack}>
              <Sparkles size={14} /> Add Prod Hardening Pack
            </button>
            <button type="button" className="btn btn-primary" onClick={handleSaveAll} disabled={saving}>
              <Save size={14} /> {saving ? 'Saving…' : 'Save & Re-Audit'}
            </button>
          </div>
        </div>
      </section>

      {error && <div className="alert alert-error">{error}</div>}
      {saved && <div className="alert alert-ok">{saved}</div>}

      <section className="card" aria-label="Import checked-in contract file">
        <div className="panel-header">
          <div style={{ minWidth: 0 }}>
            <h3 className="panel-title row-inline">
              <FileCode size={16} style={{ color: 'var(--accent)', flexShrink: 0 }} /> Import Checked-In Contract
            </h3>
            <div className="panel-sub">
              Load <code>driftwatch.schema.json</code> or <code>.env.example</code> baseline definitions
            </div>
          </div>
          <div className="segmented-control">
            <button
              type="button"
              className={`filter-pill ${importKind === 'schema' ? 'active' : ''}`}
              onClick={() => {
                setImportKind('schema');
                setImportText(SAMPLE_SCHEMA_JSON);
              }}
            >
              driftwatch.schema.json
            </button>
            <button
              type="button"
              className={`filter-pill ${importKind === 'env-example' ? 'active' : ''}`}
              onClick={() => {
                setImportKind('env-example');
                setImportText('NODE_ENV=production\nPORT=3000\nDB_HOST=\nJWT_SECRET=\nSTRIPE_WEBHOOK_SECRET=\n');
              }}
            >
              .env.example
            </button>
          </div>
        </div>
        <form onSubmit={handleImportContract}>
          <textarea
            className="textarea"
            style={{ minHeight: '140px', marginBottom: '0.7rem' }}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
          />
          <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
            Import & Apply Contract Rules
          </button>
        </form>
      </section>

      <div className="grid-2">
        <div className="stack-lg">
          <section className="card" aria-label="Config contract rules">
            <div className="panel-header">
              <h3 className="panel-title">Schema Contract Rules ({rules.length})</h3>
            </div>
            <form onSubmit={handleAddRule} className="card-subtle" style={{ marginBottom: '0.9rem' }}>
              <div className="form-grid-2">
                <div className="form-row">
                  <label htmlFor="rule-key">Key Path</label>
                  <input id="rule-key" className="input mono" placeholder="PORT" value={ruleKey} onChange={(e) => setRuleKey(e.target.value)} />
                </div>
                <div className="form-row">
                  <label htmlFor="rule-type">Expected Type</label>
                  <select id="rule-type" className="select" value={ruleType} onChange={(e) => setRuleType(e.target.value)}>
                    <option value="">Any</option>
                    <option value="string">string</option>
                    <option value="number">number</option>
                    <option value="boolean">boolean</option>
                  </select>
                </div>
                <div className="form-row">
                  <label htmlFor="rule-min-len">Min Length</label>
                  <input id="rule-min-len" type="number" className="input" placeholder="16" value={ruleMinLen} onChange={(e) => setRuleMinLen(e.target.value)} />
                </div>
                <div className="form-row">
                  <label htmlFor="rule-pattern">Regex Pattern</label>
                  <input id="rule-pattern" className="input mono" placeholder="^https://" value={rulePattern} onChange={(e) => setRulePattern(e.target.value)} />
                </div>
                <div className="form-row">
                  <label htmlFor="rule-min-num">Min Number</label>
                  <input id="rule-min-num" type="number" className="input" placeholder="1" value={ruleMinNum} onChange={(e) => setRuleMinNum(e.target.value)} />
                </div>
                <div className="form-row">
                  <label htmlFor="rule-max-num">Max Number</label>
                  <input id="rule-max-num" type="number" className="input" placeholder="65535" value={ruleMaxNum} onChange={(e) => setRuleMaxNum(e.target.value)} />
                </div>
              </div>

              <div className="form-row">
                <label htmlFor="rule-allowed">Allowed Enum Values (comma-separated)</label>
                <input id="rule-allowed" className="input" placeholder="development, staging, production" value={ruleAllowed} onChange={(e) => setRuleAllowed(e.target.value)} />
              </div>

              <div className="row-between">
                <label className="checkbox-row">
                  <input type="checkbox" checked={ruleRequired} onChange={(e) => setRuleRequired(e.target.checked)} />
                  <span>Required key</span>
                </label>
                <button type="submit" className="btn btn-sm btn-primary">
                  <Plus size={13} /> Add Rule
                </button>
              </div>
            </form>

            {rules.length === 0 ? (
              <div className="alert alert-info">
                No contract rules defined yet. Click <strong>Add Prod Hardening Pack</strong> above or import <code>driftwatch.schema.json</code> to get started.
              </div>
            ) : (
              <div className="list-stack">
                {rules.map((r, idx) => (
                  <div key={`${r.key}-${idx}`} className="list-row row-nowrap">
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <strong className="mono" style={{ fontSize: '0.85rem' }}>{r.key}</strong>
                      <div className="muted mono" style={{ fontSize: '0.75rem', marginTop: '0.15rem' }}>
                        {r.required ? 'required · ' : ''}
                        {r.expectedType ? `type=${r.expectedType} · ` : ''}
                        {typeof r.minLength === 'number' ? `minLen=${r.minLength} · ` : ''}
                        {typeof r.minNumber === 'number' ? `min=${r.minNumber} · ` : ''}
                        {typeof r.maxNumber === 'number' ? `max=${r.maxNumber} · ` : ''}
                        {r.pattern ? `regex=/${r.pattern}/ · ` : ''}
                        {r.environments?.length ? `envs=[${r.environments.join(',')}] · ` : ''}
                        {r.allowedValues?.length ? `enum=[${r.allowedValues.join(',')}]` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      style={{ flexShrink: 0 }}
                      disabled={saving}
                      onClick={async () => {
                        const next = rules.filter((_, i) => i !== idx);
                        setRules(next);
                        await persistPolicies({ nextRules: next, successText: `Removed contract rule "${r.key}".` });
                      }}
                      aria-label={`Remove contract ${r.key}`}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <div className="stack-lg">
          <section className="card" aria-label="Banned config keys and values">
            <div className="panel-header">
              <h3 className="panel-title">Banned Key / Value Policies ({bannedRules.length})</h3>
            </div>
            <form onSubmit={handleAddBanned} className="card-subtle" style={{ marginBottom: '0.9rem' }}>
              <div className="form-grid-2">
                <div className="form-row">
                  <label htmlFor="ban-key">Key (* for any)</label>
                  <input id="ban-key" className="input mono" placeholder="DEBUG or *" value={banKey} onChange={(e) => setBanKey(e.target.value)} />
                </div>
                <div className="form-row">
                  <label htmlFor="ban-pat">Banned Value Regex</label>
                  <input id="ban-pat" className="input mono" placeholder="^true$ or localhost" value={banPattern} onChange={(e) => setBanPattern(e.target.value)} />
                </div>
                <div className="form-row">
                  <label htmlFor="ban-envs">Target Envs</label>
                  <input id="ban-envs" className="input" value={banEnvs} onChange={(e) => setBanEnvs(e.target.value)} />
                </div>
                <div className="form-row">
                  <label htmlFor="ban-reason">Reason</label>
                  <input id="ban-reason" className="input" placeholder="Forbidden in prod" value={banReason} onChange={(e) => setBanReason(e.target.value)} />
                </div>
              </div>
              <button type="submit" className="btn btn-sm btn-primary">
                <Plus size={13} /> Add Banned Rule
              </button>
            </form>

            {bannedRules.length === 0 ? (
              <div className="alert alert-info">
                No banned key/value rules configured. Add rules such as <code>DEBUG=^true$</code> for prod guardrails.
              </div>
            ) : (
              <div className="list-stack">
                {bannedRules.map((b, idx) => (
                  <div key={idx} className="list-row row-nowrap">
                    <div style={{ flex: 1, minWidth: 0, fontSize: '0.82rem', overflowWrap: 'anywhere' }}>
                      <code>{b.key || '*'}</code> matches <code>{b.valuePattern || '(any)'}</code> [{(b.environments || []).join(', ') || 'all'}] — {b.reason}
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      style={{ flexShrink: 0 }}
                      disabled={saving}
                      onClick={async () => {
                        const next = bannedRules.filter((_, i) => i !== idx);
                        setBannedRules(next);
                        await persistPolicies({ nextBanned: next, successText: 'Removed banned rule.' });
                      }}
                      aria-label={`Remove banned rule ${b.key || idx}`}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="card" aria-label="Cross-format key aliases">
            <div className="panel-header">
              <h3 className="panel-title">Key Aliases ({aliases.length})</h3>
            </div>
            <form onSubmit={handleAddAlias} className="card-subtle" style={{ marginBottom: '0.9rem' }}>
              <div className="form-grid-2">
                <div className="form-row">
                  <label htmlFor="alias-src">Source Key Path</label>
                  <input id="alias-src" className="input mono" placeholder="db.host" value={newAlias} onChange={(e) => setNewAlias(e.target.value)} />
                </div>
                <div className="form-row">
                  <label htmlFor="alias-dst">Canonical Key</label>
                  <input id="alias-dst" className="input mono" placeholder="DB_HOST" value={newCanonical} onChange={(e) => setNewCanonical(e.target.value)} />
                </div>
              </div>
              <button type="submit" className="btn btn-sm btn-primary">
                <Plus size={13} /> Add Alias Mapping
              </button>
            </form>

            {aliases.length === 0 ? (
              <div className="muted">No key aliases mapped (useful for mapping JSON <code>db.host</code> to <code>.env</code> <code>DB_HOST</code>).</div>
            ) : (
              <div className="list-stack">
                {aliases.map((a, idx) => (
                  <div key={`${a.alias}-${idx}`} className="list-row row-nowrap">
                    <span className="mono" style={{ flex: 1, minWidth: 0, fontSize: '0.84rem', overflowWrap: 'anywhere' }}>
                      {a.alias} → <strong>{a.canonical}</strong>
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      style={{ flexShrink: 0 }}
                      disabled={saving}
                      onClick={async () => {
                        const next = aliases.filter((_, i) => i !== idx);
                        setAliases(next);
                        await persistPolicies({ nextAliases: next, successText: `Removed alias "${a.alias}".` });
                      }}
                      aria-label={`Remove alias ${a.alias}`}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="card" aria-label="Ignored key paths">
            <div className="panel-header">
              <h3 className="panel-title">Ignored / Noisy Key Paths ({ignoredKeys.length})</h3>
            </div>
            <form onSubmit={handleAddIgnoreKey} className="card-subtle" style={{ marginBottom: '0.9rem' }}>
              <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'flex-end', flexWrap: 'wrap' }}>
                <div className="form-row" style={{ flex: '1 1 180px', minWidth: 0, marginBottom: 0 }}>
                  <label htmlFor="ignore-key-input">Key Path to Exclude from Matrix & Gate (e.g. array indices)</label>
                  <input
                    id="ignore-key-input"
                    className="input mono"
                    placeholder="servers[0] or metadata.buildTime"
                    value={newIgnoreKey}
                    onChange={(e) => setNewIgnoreKey(e.target.value)}
                  />
                </div>
                <button type="submit" className="btn btn-sm btn-primary">
                  <Plus size={13} /> Ignore Key
                </button>
              </div>
            </form>

            {ignoredKeys.length === 0 ? (
              <div className="muted">No keys ignored. Add noisy array indices (e.g. <code>servers[0]</code>) to suppress false drift.</div>
            ) : (
              <div className="chips">
                {ignoredKeys.map((k) => (
                  <span key={k} className="chip row-inline">
                    <code>{k}</code>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      style={{ padding: '0.1rem 0.28rem' }}
                      disabled={saving}
                      onClick={async () => {
                        const next = ignoredKeys.filter((item) => item !== k);
                        setIgnoredKeys(next);
                        await persistPolicies({ nextIgnoredKeys: next, successText: `Stopped ignoring "${k}".` });
                      }}
                      aria-label={`Stop ignoring ${k}`}
                    >
                      <Trash2 size={11} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
