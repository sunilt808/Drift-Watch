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
const TOKEN_STORAGE_KEY = 'driftwatch_api_token_session';

export function getApiToken() {
  try {
    return window.sessionStorage.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setApiToken(token) {
  const clean = String(token || '').trim();
  try {
    if (clean) window.sessionStorage.setItem(TOKEN_STORAGE_KEY, clean);
    else window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage access restrictions
  }
  return clean;
}

export function clearApiToken() {
  return setApiToken('');
}

export function setActorContext({ role, actor }) {
  if (role) activeRole = role;
  if (actor) activeActor = actor;
}

export function getActorContext() {
  return { role: activeRole, actor: activeActor };
}

async function request(path, options = {}) {
  const headers = new Headers(options.headers || {});
  const token = getApiToken();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  } else {
    headers.set('X-DriftWatch-Role', activeRole);
    headers.set('X-DriftWatch-Actor', activeActor);
  }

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
 * Subscribe to project Server-Sent Events without placing Bearer tokens in URLs.
 * Uses native EventSource in local-demo mode and authenticated fetch streaming in token mode.
 *
 * @param {string} projectId
 * @param {{ events?: string[], onOpen?: () => void, onEvent?: (type: string, data: any) => void, onError?: (err?: unknown) => void }} handlers
 * @returns {{ close: () => void }}
 */
export function subscribeProjectEvents(projectId, handlers = {}) {
  const { events = ['snapshot.created', 'gate.evaluated', 'monitor.ran'], onOpen, onEvent, onError } = handlers;
  const url = `/api/projects/${projectId}/events`;
  const token = getApiToken();

  if (!token && typeof EventSource !== 'undefined') {
    const es = new EventSource(url);
    es.onopen = () => onOpen?.();
    es.onerror = (err) => onError?.(err);
    for (const evName of events) {
      es.addEventListener(evName, (msg) => {
        try {
          onEvent?.(evName, JSON.parse(msg.data));
        } catch {
          onEvent?.(evName, null);
        }
      });
    }
    return { close: () => es.close() };
  }

  if (typeof fetch !== 'function') {
    return { close: () => {} };
  }

  const controller = new AbortController();
  const headers = token
    ? { Authorization: `Bearer ${token}` }
    : { 'X-DriftWatch-Role': activeRole, 'X-DriftWatch-Actor': activeActor };

  fetch(url, { headers, signal: controller.signal })
    .then(async (res) => {
      if (!res.ok || !res.body) {
        onError?.(new Error(`SSE stream failed (${res.status})`));
        return;
      }
      onOpen?.();
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() || '';
        for (const block of blocks) {
          let evName = 'message';
          const dataLines = [];
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) evName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length > 0) {
            try {
              onEvent?.(evName, JSON.parse(dataLines.join('\n')));
            } catch {
              onEvent?.(evName, null);
            }
          }
        }
      }
    })
    .catch((err) => {
      if (err?.name !== 'AbortError') {
        onError?.(err);
      }
    });

  return { close: () => controller.abort() };
}

export function getProjectTrends(projectId, { pair = '', limit = 30 } = {}) {
  const qs = new URLSearchParams();
  if (pair) qs.set('pair', pair);
  if (limit) qs.set('limit', String(limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return request(`/api/projects/${projectId}/trends${suffix}`);
}

export function getProjectKpis(projectId) {
  return request(`/api/projects/${projectId}/kpis`);
}

export function getKeyHistory(projectId, key, opts = {}) {
  const params = typeof opts === 'number' ? { limit: opts } : opts || {};
  const qs = new URLSearchParams();
  if (params.environment) qs.set('environment', params.environment);
  if (params.limit) qs.set('limit', String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return request(`/api/projects/${projectId}/keys/${encodeURIComponent(key)}/history${suffix}`);
}

export function getRollbackPatch(projectId, { environment, toVersion, format = 'env' }) {
  const qs = new URLSearchParams({
    environment,
    toVersion: String(toVersion),
    format
  }).toString();
  return request(`/api/projects/${projectId}/fix/rollback?${qs}`);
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
