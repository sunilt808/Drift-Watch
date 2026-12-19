function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function op(summary, tag, params = [], requestBody = null, responses = { 200: { description: 'OK' } }) {
  return {
    tags: [tag],
    summary,
    ...(params.length > 0 ? { parameters: params } : {}),
    ...(requestBody ? { requestBody } : {}),
    responses
  };
}

const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string', pattern: '^[0-9a-fA-F]{24}$' } };

/**
 * Build OpenAPI 3.1.0 specification covering all DriftWatch backend endpoints.
 */
function buildOpenApiSpec() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'DriftWatch API',
      version: '1.0.0',
      description:
        'Pre-deployment configuration drift, HMAC-only secret hygiene, promotion gate, SSE activity stream, trends/KPIs, and time-machine rollback API.'
    },
    servers: [{ url: 'http://127.0.0.1:5000', description: 'Local development API' }],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'API or project-scoped ingest token (when DRIFTWATCH_API_TOKENS / DRIFTWATCH_INGEST_TOKENS are enabled).'
        }
      }
    },
    security: [{ BearerAuth: [] }],
    paths: {
      '/api/health': {
        get: op('Health check including DB connectivity and authMode', 'System')
      },
      '/api/ready': {
        get: op('Readiness probe (returns 503 when MongoDB is disconnected)', 'System', [], null, {
          200: { description: 'Ready' },
          503: { description: 'MongoDB disconnected' }
        })
      },
      '/api/metrics': {
        get: op('Operational metrics & bounded CI healer telemetry (?days=1..90, ?format=prometheus)', 'System', [
          { name: 'days', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 90 } },
          { name: 'format', in: 'query', schema: { type: 'string', enum: ['json', 'prometheus'] } }
        ])
      },
      '/api/openapi.json': {
        get: op('OpenAPI 3.1 specification document', 'System')
      },
      '/api/docs': {
        get: op('Interactive HTML API reference page', 'System')
      },
      '/api/demo/datasets': {
        get: op('List available built-in sample datasets', 'Demo')
      },
      '/api/demo/seed': {
        post: op('Idempotently seed a named or random demo workspace', 'Demo', [], {
          content: { 'application/json': { schema: { type: 'object', properties: { dataset: { type: 'string' }, exclude: { type: 'string' } } } } }
        })
      },
      '/api/projects': {
        post: op('Create an audit project workspace', 'Projects', [], {
          required: true,
          content: { 'application/json': { schema: { type: 'object', required: ['name', 'environments'] } } }
        }, { 201: { description: 'Project created' } }),
        get: op('List all audit project workspaces with latest snapshot summaries', 'Projects')
      },
      '/api/projects/{id}': {
        get: op('Fetch project details and latest snapshot summaries', 'Projects', [idParam]),
        delete: op('Delete a project and cascade snapshots, score samples, and audit events', 'Projects', [idParam])
      },
      '/api/projects/{id}/policies': {
        put: op('Update aliases, ignored keys, contract rules, banned rules, or gate policy', 'Policies', [idParam])
      },
      '/api/projects/{id}/contracts/import': {
        post: op('Import driftwatch.schema.json or .env.example contract rules', 'Policies', [idParam])
      },
      '/api/projects/{id}/findings/state': {
        put: op('Acknowledge, assign owner, or set expiring mute on a finding', 'Findings', [idParam])
      },
      '/api/projects/{id}/monitor': {
        put: op('Configure scheduled drift monitor interval and signed webhook URL', 'Monitor', [idParam])
      },
      '/api/projects/{id}/audit-events': {
        get: op('List paginated immutable audit events for a project', 'Audit', [idParam])
      },
      '/api/projects/{id}/snapshots': {
        post: op('Ingest an immutable configuration snapshot (multipart upload or raw text JSON)', 'Snapshots', [
          idParam,
          { name: 'dedupe', in: 'query', schema: { type: 'boolean' } },
          { name: 'enforce', in: 'query', schema: { type: 'boolean' } },
          { name: 'baseline', in: 'query', schema: { type: 'string' } }
        ], {
          required: true,
          content: { 'application/json': { schema: { type: 'object' } } }
        }, {
          200: { description: 'Deduplicated unchanged snapshot' },
          201: { description: 'Snapshot created' },
          422: { description: 'Parse failure or promotion gate blocked' }
        }),
        get: op('List paginated snapshots for a project', 'Snapshots', [idParam])
      },
      '/api/projects/{id}/snapshots/compare': {
        get: op('Compare two immutable snapshot versions of an environment (secrets masked)', 'Snapshots', [
          idParam,
          { name: 'environment', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'from', in: 'query', required: true, schema: { type: 'integer' } },
          { name: 'to', in: 'query', required: true, schema: { type: 'integer' } }
        ])
      },
      '/api/projects/{id}/drift': {
        get: op('Compute cross-environment Drift Matrix, Sync Scores, Findings, and Secret Rotation status', 'Drift', [idParam])
      },
      '/api/projects/{id}/fix': {
        get: op('Generate safe remediation patch with <REPLACE_ME> placeholders for secrets', 'Remediation', [
          idParam,
          { name: 'target', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'baseline', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'format', in: 'query', schema: { type: 'string', enum: ['env', 'yaml', 'json'] } }
        ])
      },
      '/api/projects/{id}/fix/rollback': {
        get: op('Generate safe rollback patch reverting environment config to a historical version', 'Remediation', [
          idParam,
          { name: 'environment', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'toVersion', in: 'query', required: true, schema: { type: 'integer' } },
          { name: 'format', in: 'query', schema: { type: 'string', enum: ['env', 'yaml', 'json'] } }
        ])
      },
      '/api/projects/{id}/trends': {
        get: op('Fetch historical Sync Score trend points recorded per snapshot version', 'Analytics', [
          idParam,
          { name: 'pair', in: 'query', schema: { type: 'string' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200 } }
        ])
      },
      '/api/projects/{id}/kpis': {
        get: op('Compute current score, 7d delta, open findings, MTTR, gate pass rate, velocity, and top risky keys', 'Analytics', [idParam])
      },
      '/api/projects/{id}/keys/{key}/history': {
        get: op('Time Machine per-key chronological change timeline across snapshot versions', 'Analytics', [
          idParam,
          { name: 'key', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'environment', in: 'query', schema: { type: 'string' } }
        ])
      },
      '/api/projects/{id}/events': {
        get: op('Server-Sent Events live stream of allow-listed project activity events', 'Live', [idParam])
      },
      '/api/projects/{id}/gate': {
        post: op('Evaluate pre-deployment Promotion Gate against policy guardrails', 'Gate', [idParam])
      },
      '/api/projects/{id}/ci-heal': {
        post: op('Run scrubbed CI failure diagnosis and safe remediation plan', 'CI Heal', [idParam])
      },
      '/api/projects/{id}/ci-heal/{eventId}/outcome': {
        patch: op('Record operator feedback outcome for CI Healer RCA accuracy metrics', 'CI Heal', [
          idParam,
          { name: 'eventId', in: 'path', required: true, schema: { type: 'string' } }
        ])
      },
      '/api/projects/{id}/simulate': {
        post: op('What-If simulator predicting Sync Score delta for selected key adoptions/alignments', 'Remediation', [idParam])
      },
      '/api/projects/{id}/code-scan': {
        post: op('Scan code snippets or workspace directory for process.env usage coverage', 'Ops', [idParam])
      },
      '/api/projects/{id}/monitor/run': {
        post: op('Execute immediate drift monitor check and deliver HMAC-signed webhook alert', 'Monitor', [idParam])
      },
      '/api/projects/{id}/live-compare': {
        post: op('Compare runtime configuration values or HMAC fingerprints against stored snapshot', 'Ops', [idParam])
      },
      '/api/projects/{id}/report': {
        get: op('Generate sanitized Markdown pre-deployment audit report with secret rotation table', 'Audit', [idParam])
      }
    }
  };
}

function renderDocsHtml(spec = buildOpenApiSpec()) {
  const rows = [];
  for (const [pathKey, methods] of Object.entries(spec.paths)) {
    for (const [method, meta] of Object.entries(methods)) {
      const mUpper = method.toUpperCase();
      rows.push(
        `<tr><td><span class="m m-${mUpper.toLowerCase()}">${escapeHtml(mUpper)}</span></td><td><code>${escapeHtml(pathKey)}</code></td><td>${escapeHtml((meta.tags || []).join(', '))}</td><td>${escapeHtml(meta.summary || '')}</td></tr>`
      );
    }
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>DriftWatch API Documentation (OpenAPI 3.1)</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; margin: 0; background: #f3f5fa; color: #0f172a; line-height: 1.5; }
    header { background: #131722; color: #f8fafc; padding: 1.5rem 2rem; border-bottom: 1px solid #334155; }
    main { max-width: 1120px; margin: 1.5rem auto; padding: 0 1.25rem; }
    .card { background: #ffffff; border: 1px solid #dce2ee; border-radius: 10px; overflow: hidden; box-shadow: 0 8px 24px -12px rgba(15,23,42,0.12); }
    table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
    th, td { text-align: left; padding: 0.7rem 1rem; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
    th { background: #f8fafc; font-size: 0.76rem; text-transform: uppercase; letter-spacing: 0.05em; color: #475569; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.86rem; background: #eef2ff; color: #3730a3; padding: 0.15rem 0.4rem; border-radius: 4px; }
    .m { display: inline-block; min-width: 60px; text-align: center; font-weight: 700; font-size: 0.74rem; padding: 0.2rem 0.5rem; border-radius: 5px; }
    .m-get { background: #ecfdf5; color: #065f46; border: 1px solid #6ee7b7; }
    .m-post { background: #eef2ff; color: #3730a3; border: 1px solid #a5b4fc; }
    .m-put, .m-patch { background: #fffbeb; color: #92400e; border: 1px solid #fcd34d; }
    .m-delete { background: #fff1f2; color: #9f1239; border: 1px solid #fda4af; }
    a { color: #818cf8; }
  </style>
</head>
<body>
  <header>
    <h1 style="margin:0 0 0.35rem;font-size:1.35rem;">DriftWatch OpenAPI 3.1 Reference</h1>
    <div style="font-size:0.9rem;color:#cbd5e1;">Zero-secret configuration drift &amp; hygiene API · Raw JSON: <a href="/api/openapi.json">/api/openapi.json</a></div>
  </header>
  <main>
    <div class="card">
      <table>
        <thead><tr><th>Method</th><th>Path</th><th>Tag</th><th>Description</th></tr></thead>
        <tbody>${rows.join('\n')}</tbody>
      </table>
    </div>
  </main>
</body>
</html>`;
}

module.exports = {
  buildOpenApiSpec,
  renderDocsHtml
};

