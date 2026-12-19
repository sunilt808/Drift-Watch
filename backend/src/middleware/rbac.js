const crypto = require('crypto');
const { AppError } = require('../utils/errors');

const VALID_ROLES = new Set(['devops', 'developer', 'viewer']);
const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function isLoopbackAddress(ip = '') {
  const normalized = String(ip || '').trim().toLowerCase();
  return LOOPBACK_IPS.has(normalized) || normalized === 'localhost';
}

function constantTimeTokenMatch(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Authenticate requests via Bearer tokens when apiTokens are configured;
 * otherwise fall back to localhost demo header-trust mode.
 *
 * @param {Array<{ token: string, role: string, actor: string }>} [apiTokens]
 */
function createActorContextMiddleware(apiTokens = [], { nodeEnv = 'development', ingestTokens = [] } = {}) {
  const tokens = Array.isArray(apiTokens) ? apiTokens.filter((t) => t && t.token) : [];
  const scopedTokens = Array.isArray(ingestTokens)
    ? ingestTokens.filter((t) => t && t.token && t.projectId)
    : [];
  const requireTokens =
    tokens.length > 0 ||
    scopedTokens.length > 0 ||
    (nodeEnv !== 'development' && nodeEnv !== 'test');

  return function actorContextMiddleware(req, _res, next) {
    if (requireTokens) {
      const path = req.path || '';
      if (path === '/api/health' || path === '/api/ready') {
        req.actorRole = 'viewer';
        req.actorName = 'health-probe';
        req.authMode = tokens.length > 0 || scopedTokens.length > 0 ? 'token' : 'unconfigured-prod';
        return next();
      }

      if (tokens.length === 0 && scopedTokens.length === 0) {
        return next(
          new AppError(
            503,
            'AUTH_UNCONFIGURED',
            'DRIFTWATCH_API_TOKENS must be configured in production.'
          )
        );
      }

      const authHeader = String(req.header('Authorization') || '').trim();
      const match = /^Bearer\s+(.+)$/i.exec(authHeader);
      const presentedToken = match ? match[1].trim() : '';

      const matchedToken = presentedToken
        ? tokens.find((entry) => constantTimeTokenMatch(entry.token, presentedToken))
        : null;

      if (matchedToken) {
        req.actorRole = VALID_ROLES.has(matchedToken.role) ? matchedToken.role : 'devops';
        req.actorName = String(matchedToken.actor || 'token-operator').slice(0, 60);
        req.actorScope = 'full';
        req.authMode = 'token';
        return next();
      }

      const matchedIngest = presentedToken
        ? scopedTokens.find((entry) => constantTimeTokenMatch(entry.token, presentedToken))
        : null;

      if (matchedIngest) {
        const snapshotMatch = /^\/api\/projects\/([0-9a-fA-F]{24})\/snapshots$/.exec(path);
        if (req.method !== 'POST' || !snapshotMatch) {
          return next(
            new AppError(
              403,
              'FORBIDDEN',
              'Ingest-scoped token may only push snapshots via POST /api/projects/:id/snapshots.'
            )
          );
        }
        if (
          !constantTimeTokenMatch(
            snapshotMatch[1].toLowerCase(),
            String(matchedIngest.projectId).toLowerCase()
          )
        ) {
          return next(
            new AppError(403, 'FORBIDDEN', 'Ingest-scoped token cannot access another project.')
          );
        }
        req.actorRole = 'developer';
        req.actorScope = 'ingest';
        req.ingestProjectId = String(matchedIngest.projectId);
        req.actorName = String(matchedIngest.actor || 'ci-ingest').slice(0, 60);
        req.authMode = 'ingest-token';
        return next();
      }

      return next(
        new AppError(401, 'UNAUTHORIZED', 'Valid Bearer API token required for this workspace.')
      );
    }

    const path = req.path || '';
    if (nodeEnv === 'development' && path !== '/api/health' && path !== '/api/ready') {
      const remoteIp = req.ip || req.socket?.remoteAddress || '';
      if (!isLoopbackAddress(remoteIp)) {
        return next(
          new AppError(
            401,
            'UNAUTHORIZED',
            'Local demo header-trust mode allows loopback requests only; configure DRIFTWATCH_API_TOKENS for network access.'
          )
        );
      }
    }

    const rawRole = String(req.header('X-DriftWatch-Role') || 'devops')
      .trim()
      .toLowerCase();
    req.actorRole = VALID_ROLES.has(rawRole) ? rawRole : 'devops';
    req.actorName = String(req.header('X-DriftWatch-Actor') || 'local-operator')
      .trim()
      .slice(0, 60);
    req.authMode = 'local-demo';
    return next();
  };
}

const attachActorContext = createActorContextMiddleware([]);

function requireWriteAccess(req, _res, next) {
  if (req.actorRole === 'viewer') {
    return next(
      new AppError(403, 'FORBIDDEN', 'Role "viewer" has read-only permissions for this workspace.')
    );
  }
  return next();
}

module.exports = {
  createActorContextMiddleware,
  attachActorContext,
  requireWriteAccess
};
