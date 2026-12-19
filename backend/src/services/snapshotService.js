const crypto = require('crypto');
const Project = require('../models/Project');
const Snapshot = require('../models/Snapshot');
const AuditEvent = require('../models/AuditEvent');
const { publishProjectEvent } = require('./eventBus');
const { parseConfig } = require('../parsers');
const { resolveCanonicalFormat } = require('../parsers/detectFormat');
const { flattenConfig } = require('../parsers/flatten');
const { classifyEntry } = require('../security/classify');
const { computeFingerprint } = require('../security/hmac');
const { maskSecret } = require('../security/mask');
const { AppError } = require('../utils/errors');
const { MAX_UPLOAD_BYTES, RULES_VERSION } = require('../utils/constants');

function computeSnapshotDigest(entries) {
  const canonical = [...entries]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((e) => ({
      path: e.path,
      type: e.type,
      classification: e.classification,
      token: e.classification === 'secret' ? e.fingerprint : e.value
    }));
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/**
 * Parse, flatten, classify, hash secrets, and store an immutable versioned snapshot.
 * Retries on duplicate version key errors so concurrent uploads produce sequential versions.
 *
 * @param {{ projectId: string, environment: string, format: string, rawContent: string, hashPepper: string, actor?: string, dedupe?: boolean }} params
 */
async function createSnapshot({
  projectId,
  environment,
  format,
  rawContent,
  hashPepper,
  actor = 'local-operator',
  dedupe = false
}) {
  if (Buffer.byteLength(rawContent || '', 'utf8') > MAX_UPLOAD_BYTES) {
    throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Configuration content exceeds the 200 KB limit.');
  }

  const project = await Project.findById(projectId).select('+hashKey');
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }

  const envName = environment.trim();
  if (!project.environments.includes(envName)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Environment "${envName}" is not configured for project "${project.name}".`
    );
  }

  const resolvedFormat = resolveCanonicalFormat(format, rawContent);
  const parsed = parseConfig(rawContent, resolvedFormat);
  const forcedSecrets = new Set(parsed.forcedSecretKeys || []);
  const flattened = flattenConfig(parsed.data, { typeInferred: parsed.typeInferred });
  const warnings = [...parsed.warnings, ...flattened.warnings];

  let secretCount = 0;
  let emptyCount = 0;
  let nullCount = 0;

  const entries = flattened.entries.map((item) => {
    const { classification: detectedClass, flags } = classifyEntry(item.path, item.value, item.type);
    const classification = forcedSecrets.has(item.path) ? 'secret' : detectedClass;

    if (flags.isEmpty) {
      emptyCount += 1;
    }
    if (item.type === 'null') {
      nullCount += 1;
    }

    if (classification === 'secret') {
      secretCount += 1;
      const masked = maskSecret(item.value);
      return {
        path: item.path,
        type: item.type,
        typeInferred: item.typeInferred,
        classification: 'secret',
        fingerprint: computeFingerprint(project.hashKey, hashPepper, item.path, item.value),
        preview: masked.preview,
        length: masked.length,
        flags: { ...flags, isSecretNamed: flags.isSecretNamed || forcedSecrets.has(item.path) }
      };
    }

    return {
      path: item.path,
      type: item.type,
      typeInferred: item.typeInferred,
      classification: 'plain',
      value: item.value,
      length: item.value === null ? 0 : String(item.value).length,
      flags
    };
  });

  const contentDigest = computeSnapshotDigest(entries);

  const summary = {
    totalKeys: entries.length,
    secretCount,
    emptyCount,
    nullCount,
    warningCount: warnings.length,
    rulesVersion: RULES_VERSION
  };

  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const latest = await Snapshot.findOne({ projectId: project._id, environment: envName })
      .sort({ version: -1 })
      .lean();

    if (dedupe && latest && latest.contentDigest && latest.contentDigest === contentDigest) {
      latest._deduplicated = true;
      return latest;
    }

    const nextVersion = (latest ? latest.version : 0) + 1;

    try {
      const snapshot = await Snapshot.create({
        projectId: project._id,
        environment: envName,
        version: nextVersion,
        format: parsed.format,
        entries,
        warnings,
        summary,
        contentDigest
      });
      await Project.updateOne({ _id: project._id }, { $set: { updatedAt: new Date() } });
      await AuditEvent.create({
        projectId: project._id,
        eventType: 'SNAPSHOT_INGESTED',
        status: warnings.length > 0 ? 'warn' : 'ok',
        actor,
        environment: envName,
        summary: `Ingested ${envName} v${nextVersion} (${parsed.format}) — ${entries.length} keys (${secretCount} masked secrets).`,
        metadata: {
          version: nextVersion,
          format: parsed.format,
          totalKeys: entries.length,
          secretCount,
          warningCount: warnings.length
        }
      });
      snapshot._deduplicated = false;
      publishProjectEvent(project._id, 'snapshot.created', {
        environment: envName,
        version: nextVersion,
        deduplicated: false,
        actor
      });
      return snapshot;
    } catch (err) {
      if (err && err.code === 11000 && attempt < maxAttempts) {
        continue;
      }
      throw err;
    }
  }

  throw new AppError(409, 'CONFLICT', 'Failed to allocate sequential snapshot version.');
}

/**
 * List snapshot history summaries for a project (optionally filtered by environment).
 *
 * @param {{ projectId: string, environment?: string }} params
 */
async function listSnapshots({ projectId, environment, page = 1, limit = 50 }) {
  const project = await Project.findById(projectId).lean();
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }

  const filter = { projectId };
  if (environment) {
    if (!project.environments.includes(environment)) {
      throw new AppError(400, 'VALIDATION_ERROR', `Unknown environment "${environment}".`);
    }
    filter.environment = environment;
  }

  const skip = (page - 1) * limit;
  const [items, total] = await Promise.all([
    Snapshot.find(filter)
      .select('-entries')
      .sort({ createdAt: -1, version: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Snapshot.countDocuments(filter)
  ]);

  return {
    items,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit))
    }
  };
}

module.exports = {
  createSnapshot,
  listSnapshots
};
