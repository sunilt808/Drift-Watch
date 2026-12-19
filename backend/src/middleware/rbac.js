const crypto = require('crypto');
const { AppError } = require('../utils/errors');

const VALID_ROLES = new Set(['devops', 'developer', 'viewer']);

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
function createActorContextMiddleware(apiTokens = []) {
  const tokens = Array.isArray(apiTokens) ? apiTokens.filter((t) => t && t.token) : [];

  return function actorContextMiddleware(req, _res, next) {
    if (tokens.length > 0) {
      const path = req.path || '';
      if (path === '/api/health' || path === '/api/ready') {
        req.actorRole = 'viewer';
        req.actorName = 'health-probe';
        req.authMode = 'token';
        return next();
      }

      const authHeader = String(req.header('Authorization') || '').trim();
      const match = /^Bearer\s+(.+)$/i.exec(authHeader);
      const presentedToken = match ? match[1].trim() : '';

      const matchedToken = presentedToken
        ? tokens.find((entry) => constantTimeTokenMatch(entry.token, presentedToken))
        : null;

      if (!matchedToken) {
        return next(
          new AppError(401, 'UNAUTHORIZED', 'Valid Bearer API token required for this workspace.')
        );
      }

      req.actorRole = VALID_ROLES.has(matchedToken.role) ? matchedToken.role : 'devops';
      req.actorName = String(matchedToken.actor || 'token-operator').slice(0, 60);
      req.authMode = 'token';
      return next();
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
