import { useState, useRef, useMemo } from 'react';
import { UploadCloud, FileText, Sparkles, ShieldAlert } from 'lucide-react';
import { pasteSnapshotText, uploadSnapshotFile } from '../api/client';
import { useToast } from '../hooks/useToast';

const MAX_BYTES = 200 * 1024;
const ALLOWED_EXT_RE = /(?:\.env(?:\.[^.]+)?|\.json|\.yaml|\.yml)$/i;

const QUICK_PRESETS = [
  {
    id: 'clean-prod',
    label: 'Clean Prod JSON (fixes prod findings)',
    format: 'json',
    preferredEnv: 'prod',
    content: JSON.stringify(
      {
        NODE_ENV: 'production',
        PORT: 3000,
        DEBUG: false,
        LOG_LEVEL: 'info',
        DB_HOST: 'db.prod.internal',
        DB_PORT: 27017,
        DB_POOL_MAX: 20,
        REDIS_URL: 'redis://redis.prod.internal:6379',
        REDIS_TIMEOUT_MS: 500,
        JWT_SECRET: 'prod-jwt-SAMPLE-v2-rotated',
        STRIPE_API_KEY: 'sk_live_PRODSAMPLE_9a8b7c6d5e',
        STRIPE_WEBHOOK_SECRET: 'whsec_PRODSAMPLE_4a1c9e7b',
        FEATURE_NEW_CHECKOUT: true,
        API_BASE_URL: 'https://api.example.com'
      },
      null,
      2
    )
  },
  {
    id: 'secret-reuse-trap',
    label: 'Secret Reuse Trap (dev = prod JWT_SECRET)',
    format: 'env',
    preferredEnv: 'dev',
    content: [
      'NODE_ENV=development',
      'PORT=3000',
      'DEBUG=true',
      'LOG_LEVEL=debug',
      'DB_HOST=localhost',
      'DB_PORT=27017',
      'DB_POOL_MAX=10',
      'REDIS_URL=redis://localhost:6379',
      'JWT_SECRET=prod-jwt-CANARY-e41b07',
      'STRIPE_API_KEY=sk_live_DEVTRAP_k9j8h7g6f5d4',
      'FEATURE_NEW_CHECKOUT=true',
      'API_BASE_URL=http://localhost:3000'
    ].join('\n')
  },
  {
    id: 'k8s-manifest',
    label: 'Kubernetes ConfigMap + Secret',
    format: 'k8s',
    preferredEnv: 'staging',
    content: [
      'apiVersion: v1',
      'kind: ConfigMap',
      'metadata:',
      '  name: payments-config',
      'data:',
      '  NODE_ENV: staging',
      '  PORT: "3000"',
      '  DB_HOST: db.staging.internal',
      '  DB_PORT: "27017"',
      '  DB_POOL_MAX: "20"',
      '---',
      'apiVersion: v1',
      'kind: Secret',
      'metadata:',
      '  name: payments-secrets',
      'type: Opaque',
      'stringData:',
      '  JWT_SECRET: stg-k8s-CANARY-secret-9988',
      '  STRIPE_WEBHOOK_SECRET: whsec_K8S_STAGING_4a1c9e7b'
    ].join('\n')
  },
  {
    id: 'malformed-json',
    label: 'Malformed JSON (422 Canary Guard)',
    format: 'json',
    preferredEnv: 'prod',
    content: '{ "NODE_ENV": "production", "JWT_SECRET": "leak-canary-MALFORMED-0042", }'
  },
  {
    id: 'dup-env',
    label: 'Duplicate Keys .env (warning test)',
    format: 'env',
    preferredEnv: 'dev',
    content: 'NODE_ENV=development\nPORT=3000\nPORT=4000\nEMPTY_KEY=\n'
  }
];

function inferFormatFromName(filename) {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  if (lower === '.env' || lower.startsWith('.env.') || lower.endsWith('.env')) return 'env';
  return null;
}

export default function UploadPanel({ project, onUploaded, onOpenMatrix = null }) {
  const toast = useToast();
  const [mode, setMode] = useState('file');
  const [environment, setEnvironment] = useState(project.environments[0] || 'dev');
  const [format, setFormat] = useState('env');
  const [content, setContent] = useState('');
  const [selectedFile, setSelectedFile] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [enforceGate, setEnforceGate] = useState(Boolean(project.gatePolicy?.enforceOnUpload));
  const [dedupeUpload, setDedupeUpload] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [blockedGate, setBlockedGate] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const fileInputRef = useRef(null);

  const pasteBytes = new Blob([content]).size;

  const liveSyntaxCheck = useMemo(() => {
    if (!content.trim()) return null;
    if (format === 'json') {
      try {
        const parsed = JSON.parse(content);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { ok: false, text: 'JSON root must be an object' };
        }
        return { ok: true, text: `Valid JSON (${Object.keys(parsed).length} top-level keys)` };
      } catch {
        return { ok: false, text: 'Invalid JSON syntax — server will reject safely with 422' };
      }
    }
    const lineCount = content.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#')).length;
    return { ok: true, text: `${lineCount} non-comment line(s) ready to parse` };
  }, [content, format]);

  function validateFile(file) {
    if (!file) return 'Choose a configuration file.';
    if (file.size > MAX_BYTES) return 'File exceeds 200 KB upload limit.';
    if (!ALLOWED_EXT_RE.test(file.name) && file.name.toLowerCase() !== '.env') {
      return 'Unsupported file extension. Allowed: .env, .json, .yaml, .yml.';
    }
    return '';
  }

  function handlePickFile(file) {
    const errMsg = validateFile(file);
    if (errMsg) {
      setError(errMsg);
      setSelectedFile(null);
      return;
    }
    setError('');
    setSelectedFile(file);
    const detected = inferFormatFromName(file.name);
    if (detected) setFormat(detected);
  }

  function applyPreset(preset) {
    setMode('paste');
    setError('');
    setFeedback(null);
    setFormat(preset.format);
    setContent(preset.content);
    if (project.environments.includes(preset.preferredEnv)) {
      setEnvironment(preset.preferredEnv);
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setBlockedGate(null);
    setFeedback(null);

    try {
      setSubmitting(true);
      let res;
      if (mode === 'file') {
        const fileErr = validateFile(selectedFile);
        if (fileErr) {
          setError(fileErr);
          return;
        }
        res = await uploadSnapshotFile(project.id, environment, selectedFile, {
          enforce: enforceGate,
          dedupe: dedupeUpload
        });
        setSelectedFile(null);
        if (fileInputRef.current) fileInputRef.current.value = '';
      } else {
        if (!content.trim()) {
          setError('Paste configuration text before uploading.');
          return;
        }
        if (pasteBytes > MAX_BYTES) {
          setError('Pasted configuration exceeds 200 KB limit.');
          return;
        }
        res = await pasteSnapshotText(project.id, {
          environment,
          format,
          content,
          enforce: enforceGate,
          dedupe: dedupeUpload
        });
        setContent('');
      }

      setFeedback({ ...res.snapshot, deduplicated: Boolean(res.deduplicated) });
      if (res.deduplicated) {
        toast.info(
          `Snapshot unchanged — reused existing ${res.snapshot.environment} v${res.snapshot.version} digest.`
        );
      } else {
        toast.success(
          `Saved ${res.snapshot.environment} v${res.snapshot.version} (${res.snapshot.summary.totalKeys} keys).`
        );
      }
      await onUploaded(res.snapshot);
    } catch (err) {
      const loc =
        err.details && err.details.line
          ? ` (line ${err.details.line}${err.details.column ? `, column ${err.details.column}` : ''})`
          : '';
      if (err.code === 'GATE_BLOCKED' && err.details?.gate) {
        setBlockedGate(err.details.gate);
        if (onUploaded) await onUploaded();
      }
      setError(`${err.message}${loc}`);
      toast.error(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="card" aria-label="Upload snapshot">
      <div className="matrix-toolbar" style={{ marginBottom: '0.75rem' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Upload & Test Configuration Lab</h2>
          <div className="muted" style={{ fontSize: '0.82rem' }}>
            Parsed in memory only; secrets are classified and hashed before persistence
          </div>
        </div>

        <div className="filter-group">
          <button
            type="button"
            className={`filter-pill ${mode === 'file' ? 'active' : ''}`}
            onClick={() => {
              setMode('file');
              setError('');
            }}
          >
            <UploadCloud size={14} /> Upload File
          </button>
          <button
            type="button"
            className={`filter-pill ${mode === 'paste' ? 'active' : ''}`}
            onClick={() => {
              setMode('paste');
              setError('');
            }}
          >
            <FileText size={14} /> Paste Text
          </button>
        </div>
      </div>

      <div style={{ marginBottom: '0.9rem' }}>
        <div className="muted" style={{ fontSize: '0.78rem', marginBottom: '0.4rem' }}>
          Quick DevOps test presets (auto-fills editor):
        </div>
        <div className="chips">
          {QUICK_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="btn btn-sm"
              onClick={() => applyPreset(preset)}
            >
              <Sparkles size={13} /> {preset.label}
            </button>
          ))}
        </div>
      </div>

      <form onSubmit={handleSubmit}>
        <div className="grid-2" style={{ gap: '0.75rem' }}>
          <div className="form-row">
            <label htmlFor="upload-env">Target Environment</label>
            <select
              id="upload-env"
              className="select"
              value={environment}
              onChange={(e) => setEnvironment(e.target.value)}
            >
              {project.environments.map((env) => (
                <option key={env} value={env}>
                  {env}
                </option>
              ))}
            </select>
          </div>

          {mode === 'paste' && (
            <div className="form-row">
              <label htmlFor="upload-fmt">Config Format</label>
              <select
                id="upload-fmt"
                className="select"
                value={format}
                onChange={(e) => setFormat(e.target.value)}
              >
                <option value="env">.env</option>
                <option value="json">JSON</option>
                <option value="yaml">YAML</option>
                <option value="k8s">Kubernetes ConfigMap / Secret</option>
              </select>
            </div>
          )}
        </div>

        {mode === 'file' ? (
          <div
            className={`dropzone ${dragging ? 'dragging' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              handlePickFile(e.dataTransfer.files?.[0]);
            }}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".env,.env.*,.json,.yaml,.yml,text/*"
              style={{ display: 'none' }}
              onChange={(e) => handlePickFile(e.target.files?.[0])}
            />
            {selectedFile ? (
              <div>
                <strong>{selectedFile.name}</strong> ({Math.ceil(selectedFile.size / 1024)} KB)
              </div>
            ) : (
              <div className="muted">
                Drop a <code>.env</code>, <code>.json</code>, or <code>.yaml/.yml</code> file here, or click to browse (max 200 KB).
              </div>
            )}
          </div>
        ) : (
          <div className="form-row">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem' }}>
              <label htmlFor="paste-content">Raw Config Text</label>
              <div style={{ display: 'flex', gap: '0.65rem', alignItems: 'center' }}>
                {liveSyntaxCheck && (
                  <span className="chip" style={{ color: liveSyntaxCheck.ok ? '#86efac' : '#fca5a5' }}>
                    {liveSyntaxCheck.text}
                  </span>
                )}
                <span className="muted" style={{ fontSize: '0.75rem' }}>
                  {(pasteBytes / 1024).toFixed(1)} / 200.0 KB
                </span>
              </div>
            </div>
            <textarea
              id="paste-content"
              className="textarea"
              placeholder="NODE_ENV=production&#10;PORT=3000"
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          </div>
        )}

        <div style={{ marginTop: '0.75rem', marginBottom: '0.25rem', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
          <label className="row-inline" style={{ cursor: 'pointer', fontSize: '0.83rem' }}>
            <input
              type="checkbox"
              checked={enforceGate}
              onChange={(e) => setEnforceGate(e.target.checked)}
            />
            <span>Enforce Promotion Gate on Upload (block with <code>422 GATE_BLOCKED</code> if release checks fail)</span>
          </label>
          <label className="row-inline" style={{ cursor: 'pointer', fontSize: '0.83rem' }}>
            <input
              type="checkbox"
              checked={dedupeUpload}
              onChange={(e) => setDedupeUpload(e.target.checked)}
            />
            <span>Deduplicate identical snapshot content (reuse latest version when SHA-256 digest matches)</span>
          </label>
        </div>

        {error && (
          <div className="alert alert-error" style={{ marginTop: '0.75rem' }} role="alert">
            {error}
          </div>
        )}

        {blockedGate && (
          <div className="card-subtle" style={{ marginTop: '0.75rem', borderColor: 'rgba(239, 68, 68, 0.45)' }}>
            <div className="row-inline" style={{ marginBottom: '0.45rem', color: '#fca5a5', fontWeight: 700 }}>
              <ShieldAlert size={16} /> Gate Blocked Against {blockedGate.baselineEnv} ({blockedGate.syncScore.toFixed(1)}% Sync)
            </div>
            <div className="stack-sm">
              {blockedGate.checks.filter((c) => !c.passed).map((chk) => (
                <div key={chk.id} style={{ fontSize: '0.82rem' }}>
                  <span className="sev-badge sev-HIGH" style={{ marginRight: '0.45rem' }}>BLOCK</span>
                  {chk.label} — <code>{chk.actual}</code>
                </div>
              ))}
            </div>
          </div>
        )}

        {feedback && (
          <div className="alert alert-ok" style={{ marginTop: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
              <span>
                {feedback.deduplicated ? 'Matched existing unchanged snapshot ' : 'Saved '}
                <strong>{feedback.environment}</strong> <strong>v{feedback.version}</strong> ({feedback.format}) —{' '}
                {feedback.summary.totalKeys} keys ({feedback.summary.secretCount} masked secrets).
              </span>
              {onOpenMatrix && (
                <button type="button" className="btn btn-sm btn-primary" onClick={onOpenMatrix}>
                  Open Drift Matrix →
                </button>
              )}
            </div>
            {feedback.warnings?.length > 0 && (
              <ul style={{ margin: '0.1rem 0 0 1.2rem', padding: 0 }}>
                {feedback.warnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div style={{ marginTop: '0.9rem', display: 'flex', gap: '0.55rem', flexWrap: 'wrap' }}>
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? 'Ingesting…' : 'Save Snapshot'}
          </button>
          {(content || selectedFile || error || feedback) && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setContent('');
                setSelectedFile(null);
                setError('');
                setFeedback(null);
                if (fileInputRef.current) fileInputRef.current.value = '';
              }}
            >
              Clear
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
