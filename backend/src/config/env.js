const { z } = require('zod');

const VALID_ROLES = new Set(['devops', 'developer', 'viewer']);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  MONGO_URI: z.string().trim().min(1, 'MONGO_URI is required'),
  HASH_PEPPER: z
    .string()
    .min(32, 'HASH_PEPPER must be at least 32 characters long for HMAC secret isolation'),
  CORS_ORIGIN: z.string().default('http://127.0.0.1:5173,http://localhost:5173'),
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).optional(),
  GEMINI_API_KEY: z.string().trim().optional().default(''),
  GEMINI_MODEL: z.string().trim().min(1).default('gemini-3.5-flash-lite'),
  DRIFTWATCH_API_TOKENS: z.string().trim().optional().default(''),
  DRIFTWATCH_INGEST_TOKENS: z.string().trim().optional().default('')
});

function splitColonTriplet(entry) {
  const first = entry.indexOf(':');
  if (first === -1) return [entry.trim(), '', ''];
  const second = entry.indexOf(':', first + 1);
  if (second === -1) {
    return [entry.slice(0, first).trim(), entry.slice(first + 1).trim(), ''];
  }
  return [
    entry.slice(0, first).trim(),
    entry.slice(first + 1, second).trim(),
    entry.slice(second + 1).trim()
  ];
}

function parseApiTokens(raw = '') {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('[')) {
    try {
      const list = JSON.parse(trimmed);
      if (Array.isArray(list)) {
        return list
          .map((item) => ({
            token: String(item?.token || '').trim(),
            role: VALID_ROLES.has(String(item?.role || '').toLowerCase())
              ? String(item.role).toLowerCase()
              : 'devops',
            actor: String(item?.actor || 'token-operator').trim().slice(0, 60)
          }))
          .filter((item) => item.token.length > 0);
      }
    } catch {
      throw new Error('Invalid server configuration: DRIFTWATCH_API_TOKENS JSON array failed to parse');
    }
  }

  return trimmed
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [token, roleRaw = 'devops', actor = 'token-operator'] = splitColonTriplet(entry);
      const role = VALID_ROLES.has(roleRaw.toLowerCase()) ? roleRaw.toLowerCase() : 'devops';
      return { token, role, actor: (actor || 'token-operator').slice(0, 60) };
    })
    .filter((item) => item.token.length > 0);
}

function parseIngestTokens(raw = '') {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('[')) {
    try {
      const list = JSON.parse(trimmed);
      if (Array.isArray(list)) {
        return list
          .map((item) => ({
            token: String(item?.token || '').trim(),
            projectId: String(item?.projectId || '').trim(),
            actor: String(item?.actor || 'ci-ingest').trim().slice(0, 60)
          }))
          .filter((item) => item.token.length > 0 && item.projectId.length > 0);
      }
    } catch {
      throw new Error('Invalid server configuration: DRIFTWATCH_INGEST_TOKENS JSON array failed to parse');
    }
  }

  return trimmed
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [token, projectId = '', actor = 'ci-ingest'] = splitColonTriplet(entry);
      return {
        token,
        projectId,
        actor: (actor || 'ci-ingest').slice(0, 60)
      };
    })
    .filter((item) => item.token.length > 0 && item.projectId.length > 0);
}

/**
 * Validate and normalize runtime environment configuration.
 * Fails fast with actionable error messages if required secrets/URIs are missing.
 *
 * @param {Record<string, string | undefined>} [rawEnv]
 */
function loadConfig(rawEnv = process.env) {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid server configuration: ${issues}`);
  }

  const apiTokens = parseApiTokens(parsed.data.DRIFTWATCH_API_TOKENS);
  const ingestTokens = parseIngestTokens(parsed.data.DRIFTWATCH_INGEST_TOKENS);

  if (parsed.data.NODE_ENV === 'production' && apiTokens.length === 0) {
    throw new Error(
      'Invalid server configuration: DRIFTWATCH_API_TOKENS is required when NODE_ENV=production'
    );
  }

  const trustProxy =
    parsed.data.TRUST_PROXY !== undefined
      ? parsed.data.TRUST_PROXY
      : parsed.data.NODE_ENV === 'production'
        ? 1
        : 0;

  return {
    nodeEnv: parsed.data.NODE_ENV,
    host: parsed.data.HOST,
    port: parsed.data.PORT,
    mongoUri: parsed.data.MONGO_URI,
    hashPepper: parsed.data.HASH_PEPPER,
    corsOrigins: parsed.data.CORS_ORIGIN.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    trustProxy,
    geminiApiKey: parsed.data.GEMINI_API_KEY || '',
    geminiModel: parsed.data.GEMINI_MODEL,
    apiTokens,
    ingestTokens,
    authMode: apiTokens.length > 0 || ingestTokens.length > 0 ? 'token' : 'local-demo'
  };
}

module.exports = {
  loadConfig
};
