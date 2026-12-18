const { AppError } = require('../utils/errors');

const VALID_ROLES = new Set(['devops', 'developer', 'viewer']);

function attachActorContext(req, _res, next) {
  const rawRole = String(req.header('X-DriftWatch-Role') || 'devops')
    .trim()
    .toLowerCase();
  req.actorRole = VALID_ROLES.has(rawRole) ? rawRole : 'devops';
  req.actorName = String(req.header('X-DriftWatch-Actor') || 'local-operator')
    .trim()
    .slice(0, 60);
  next();
}

function requireWriteAccess(req, _res, next) {
  if (req.actorRole === 'viewer') {
    return next(
      new AppError(403, 'FORBIDDEN', 'Role "viewer" has read-only permissions for this workspace.')
    );
  }
  return next();
}

module.exports = {
  attachActorContext,
  requireWriteAccess
};
