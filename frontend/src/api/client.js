export class ApiError extends Error {
  constructor(status, code, message, details = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let activeRole = 'devops';
let activeActor = import.meta.env?.VITE_DEFAULT_ACTOR || 'local-operator';

export function setActorContext({ role, actor }) {
  if (role) activeRole = role;
  if (actor) activeActor = actor;
}

export function getActorContext() {
  return { role: activeRole, actor: activeActor };
}

async function request(path, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set('X-DriftWatch-Role', activeRole);
  headers.set('X-DriftWatch-Actor', activeActor);

  const res = await fetch(path, { ...options, headers });
  const text = await res.text();
  let data = null;

  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const err = data?.error;
    throw new ApiError(
      res.status,
      err?.code || 'HTTP_ERROR',
      err?.message || `Request failed with status ${res.status}`,
      err?.details || null
    );
  }

  return data;
}

export function checkHealth() {
  return request('/api/health');
}

export function getMetrics() {
  return request('/api/metrics');
}

export function listProjects() {
  return request('/api/projects');
}

export function createProject(payload) {
  return request('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

export function getProject(projectId) {
  return request(`/api/projects/${projectId}`);
}

export function deleteProject(projectId) {
  return request(`/api/projects/${projectId}`, { method: 'DELETE' });
}

export function uploadSnapshotFile(
  projectId,
  environment,
  file,
  { enforce = false, dedupe = false, baseline = '' } = {}
) {
  const form = new FormData();
  form.append('environment', environment);
  form.append('file', file);
  const qs = new URLSearchParams();
  if (enforce) qs.set('enforce', 'true');
  if (dedupe) qs.set('dedupe', 'true');
  if (baseline) qs.set('baseline', baseline);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return request(`/api/projects/${projectId}/snapshots${suffix}`, {
    method: 'POST',
    body: form
  });
}

export function pasteSnapshotText(
  projectId,
  { environment, format, content, enforce = false, dedupe = false, baseline = '' }
) {
  const qs = new URLSearchParams();
  if (enforce) qs.set('enforce', 'true');
  if (dedupe) qs.set('dedupe', 'true');
  if (baseline) qs.set('baseline', baseline);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return request(`/api/projects/${projectId}/snapshots${suffix}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ environment, format, content })
  });
}

export function listSnapshots(projectId, opts = '') {
  const params = typeof opts === 'string' ? { environment: opts } : opts || {};
  const qs = new URLSearchParams();
  if (params.environment && params.environment !== 'ALL') qs.set('environment', params.environment);
  if (params.page) qs.set('page', String(params.page));
  if (params.limit) qs.set('limit', String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return request(`/api/projects/${projectId}/snapshots${suffix}`);
}

export function compareSnapshotVersions(projectId, { environment, from, to }) {
  const qs = new URLSearchParams({
    environment,
    from: String(from),
    to: String(to)
  }).toString();
  return request(`/api/projects/${projectId}/snapshots/compare?${qs}`);
}

export function getProjectDrift(projectId) {
  return request(`/api/projects/${projectId}/drift`);
}

export function getFixPatch(projectId, { target, baseline, format }) {
  const qs = new URLSearchParams({ target, baseline, format }).toString();
  return request(`/api/projects/${projectId}/fix?${qs}`);
}

export function getAuditReport(projectId) {
  return request(`/api/projects/${projectId}/report`);
}

export function updateProjectPolicies(projectId, payload) {
  return request(`/api/projects/${projectId}/policies`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

export function importContractFile(projectId, payload) {
  return request(`/api/projects/${projectId}/contracts/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

export function updateFindingState(projectId, payload) {
  return request(`/api/projects/${projectId}/findings/state`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

export function runPromotionGate(projectId, payload) {
  return request(`/api/projects/${projectId}/gate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

export function runCiHeal(projectId, payload) {
  return request(`/api/projects/${projectId}/ci-heal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

export function recordCiHealOutcome(projectId, eventId, payload) {
  return request(`/api/projects/${projectId}/ci-heal/${eventId}/outcome`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

export function simulateRemediation(projectId, payload) {
  return request(`/api/projects/${projectId}/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

export function runCodeScan(projectId, payload) {
  return request(`/api/projects/${projectId}/code-scan`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

export function updateMonitorConfig(projectId, payload) {
  return request(`/api/projects/${projectId}/monitor`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

export function runMonitorCheck(projectId) {
  return request(`/api/projects/${projectId}/monitor/run`, { method: 'POST' });
}

export function compareLiveRuntime(projectId, payload) {
  return request(`/api/projects/${projectId}/live-compare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

export function listAuditEvents(projectId, opts = {}) {
  const qs = new URLSearchParams();
  if (opts.eventType && opts.eventType !== 'ALL') qs.set('eventType', opts.eventType);
  if (opts.page) qs.set('page', String(opts.page));
  if (opts.limit) qs.set('limit', String(opts.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return request(`/api/projects/${projectId}/audit-events${suffix}`);
}

export function listDemoDatasets() {
  return request('/api/demo/datasets');
}

export function seedDemoProject(options = {}) {
  return request('/api/demo/seed', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options || {})
  });
}

/**
 * Copy text safely across secure and localhost/non-clipboard environments.
 * Uses navigator.clipboard when permitted and falls back to textarea execCommand.
 *
 * @param {string} text
 * @returns {Promise<boolean>}
 */
export async function copyTextSafe(text) {
  const payload = String(text ?? '');
  if (!payload) return false;
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(payload);
      return true;
    } catch {
      // Fall through to legacy textarea copy fallback
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = payload;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return Boolean(ok);
  } catch {
    return false;
  }
}
