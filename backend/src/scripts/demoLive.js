const DEMO_LIVE_NAME = 'live-release-demo';

async function apiRequest(baseUrl, path, { method = 'GET', body, token = '' } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const resp = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await resp.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { status: resp.status, ok: resp.ok, body: json };
}

async function resetLiveDemoProjects({ baseUrl = 'http://127.0.0.1:5000', token = '' } = {}) {
  const listed = await apiRequest(baseUrl, '/api/projects', { token });
  if (!listed.ok) {
    throw new Error(`Unable to list projects: HTTP ${listed.status}`);
  }
  const existing = (listed.body?.projects || []).find((p) => p.name === DEMO_LIVE_NAME);
  if (existing) {
    const del = await apiRequest(baseUrl, `/api/projects/${existing.id}`, {
      method: 'DELETE',
      token
    });
    if (!del.ok) {
      throw new Error(`Unable to reset existing live demo project: HTTP ${del.status}`);
    }
    return { deleted: true, id: existing.id };
  }
  return { deleted: false, id: null };
}

async function pause(ms) {
  if (ms > 0) {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }
}

/**
 * Scripted end-to-end demo scenario through the public REST API (zero direct DB writes).
 * Disabled when NODE_ENV=production.
 */
async function runLiveDemoScenario({
  baseUrl = 'http://127.0.0.1:5000',
  delayMs = 1200,
  token = '',
  log = console.log
} = {}) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Live demo replay is disabled when NODE_ENV=production.');
  }

  await resetLiveDemoProjects({ baseUrl, token });

  const created = await apiRequest(baseUrl, '/api/projects', {
    method: 'POST',
    token,
    body: {
      name: DEMO_LIVE_NAME,
      description: 'Live pipeline replay showing drift -> gate block -> fix -> secret rotation -> pass.',
      environments: ['staging', 'prod']
    }
  });
  if (!created.ok) {
    throw new Error(`Create project failed: HTTP ${created.status}`);
  }
  const projectId = created.body.project.id;
  log(`[demo:live] Created project ${DEMO_LIVE_NAME} (${projectId})`);
  await pause(delayMs);

  // 1. Push baseline staging snapshot
  await apiRequest(baseUrl, `/api/projects/${projectId}/snapshots`, {
    method: 'POST',
    token,
    body: {
      environment: 'staging',
      format: 'env',
      content: [
        'NODE_ENV=staging',
        'SERVICE_NAME=demo-release-api',
        'PORT=3000',
        'DEBUG=false',
        'LOG_LEVEL=info',
        'DB_HOST=db.internal',
        'DB_PORT=27017',
        'DB_POOL_MAX=20',
        'CACHE_TTL=300',
        'TIMEOUT_MS=5000',
        'MAX_RETRIES=3',
        'API_BASE_URL=https://staging.example.com',
        'JWT_SECRET=staging-rotated-secret-key-9911'
      ].join('\n')
    }
  });
  log('[demo:live] Step 1: Pushed clean staging v1 snapshot');
  await pause(delayMs);

  // 2. Push drifted prod v1 (DEBUG=true, non-TLS, type mismatch, reused secret, missing keys)
  await apiRequest(baseUrl, `/api/projects/${projectId}/snapshots`, {
    method: 'POST',
    token,
    body: {
      environment: 'prod',
      format: 'json',
      content: JSON.stringify({
        NODE_ENV: 'production',
        SERVICE_NAME: 'demo-release-api',
        PORT: '3000',
        DEBUG: true,
        LOG_LEVEL: 'debug',
        API_BASE_URL: 'http://localhost:3000',
        JWT_SECRET: 'staging-rotated-secret-key-9911'
      })
    }
  });
  log('[demo:live] Step 2: Pushed drifted prod v1 snapshot (triggers HIGH findings + Sync drop)');
  await pause(delayMs);

  // 3. Evaluate gate -> BLOCKED
  const blockedGate = await apiRequest(baseUrl, `/api/projects/${projectId}/gate`, {
    method: 'POST',
    token,
    body: { target: 'prod', baseline: 'staging' }
  });
  log(`[demo:live] Step 3: Promotion Gate verdict = ${blockedGate.body?.status}`);
  await pause(delayMs);

  // 4. Push remediated prod v2 (rotates secret + disables DEBUG + aligns PORT + TLS URL + restores baseline keys)
  await apiRequest(baseUrl, `/api/projects/${projectId}/snapshots`, {
    method: 'POST',
    token,
    body: {
      environment: 'prod',
      format: 'json',
      content: JSON.stringify({
        NODE_ENV: 'production',
        SERVICE_NAME: 'demo-release-api',
        PORT: 3000,
        DEBUG: false,
        LOG_LEVEL: 'info',
        DB_HOST: 'db.internal',
        DB_PORT: 27017,
        DB_POOL_MAX: 20,
        CACHE_TTL: 300,
        TIMEOUT_MS: 5000,
        MAX_RETRIES: 3,
        API_BASE_URL: 'https://api.example.com',
        JWT_SECRET: 'prod-unique-rotated-secret-key-v2'
      })
    }
  });
  log('[demo:live] Step 4: Pushed fixed prod v2 + rotated JWT_SECRET');
  await pause(delayMs);

  // 5. Evaluate gate again + run monitor check
  const passedGate = await apiRequest(baseUrl, `/api/projects/${projectId}/gate`, {
    method: 'POST',
    token,
    body: { target: 'prod', baseline: 'staging' }
  });
  const mon = await apiRequest(baseUrl, `/api/projects/${projectId}/monitor/run`, {
    method: 'POST',
    token,
    body: {}
  });
  const drift = await apiRequest(baseUrl, `/api/projects/${projectId}/drift`, { token });
  const kpis = await apiRequest(baseUrl, `/api/projects/${projectId}/kpis`, { token });

  const finalScore = drift.body?.scores?.[0]?.score ?? null;
  log(
    `[demo:live] Complete: gate=${passedGate.body?.status}, monitor=${mon.body?.status}, finalScore=${finalScore}%, openFindings=${kpis.body?.openFindings}`
  );

  return {
    projectId,
    blockedStatus: blockedGate.body?.status,
    finalGateStatus: passedGate.body?.status,
    finalScore,
    monitorStatus: mon.body?.status,
    openFindings: kpis.body?.openFindings,
    openBySeverity: kpis.body?.openBySeverity || { HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 }
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const isReset = args.includes('--reset');
  const baseUrl = process.env.DRIFTWATCH_SERVER || 'http://127.0.0.1:5000';
  const token = process.env.DRIFTWATCH_TOKEN || '';
  const speedMs = Number(process.env.DEMO_SPEED_MS || 1200);

  const task = isReset
    ? resetLiveDemoProjects({ baseUrl, token }).then((r) => console.log('Reset result:', r))
    : runLiveDemoScenario({ baseUrl, delayMs: speedMs, token });

  task.catch((err) => {
    console.error(`Demo script error: ${err.message}`);
    process.exit(1);
  });
}

module.exports = {
  DEMO_LIVE_NAME,
  runLiveDemoScenario,
  resetLiveDemoProjects
};

