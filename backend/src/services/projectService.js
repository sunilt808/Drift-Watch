const Project = require('../models/Project');
const Snapshot = require('../models/Snapshot');
const AuditEvent = require('../models/AuditEvent');
const { generateProjectHashKey } = require('../security/hmac');
const { parseContractFile } = require('../parsers/contractFile');
const { AppError } = require('../utils/errors');

async function createProject({ name, description = '', environments }) {
  const existing = await Project.findOne({ name: name.trim() }).lean();
  if (existing) {
    throw new AppError(409, 'CONFLICT', `A project named "${name.trim()}" already exists.`);
  }

  return Project.create({
    name: name.trim(),
    description: description.trim(),
    environments,
    hashKey: generateProjectHashKey()
  });
}

async function getLatestSnapshotMetaMap(projectId, environments) {
  const entries = await Promise.all(
    environments.map(async (env) => {
      const latest = await Snapshot.findOne({ projectId, environment: env })
        .sort({ version: -1 })
        .select('environment version format summary warnings createdAt')
        .lean();
      return [env, latest || null];
    })
  );

  const map = {};
  for (const [env, snap] of entries) {
    if (snap) {
      map[env] = {
        id: String(snap._id),
        environment: snap.environment,
        version: snap.version,
        format: snap.format,
        summary: snap.summary,
        warnings: snap.warnings,
        createdAt: snap.createdAt
      };
    } else {
      map[env] = null;
    }
  }
  return map;
}

async function listProjects() {
  const projects = await Project.find().sort({ updatedAt: -1 }).lean();
  return Promise.all(
    projects.map(async (project) => ({
      project,
      latestSnapshots: await getLatestSnapshotMetaMap(project._id, project.environments)
    }))
  );
}

async function getProjectById(projectId) {
  const project = await Project.findById(projectId).lean();
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }
  const latestSnapshots = await getLatestSnapshotMetaMap(project._id, project.environments);
  return { project, latestSnapshots };
}

async function deleteProject(projectId) {
  const deleted = await Project.findByIdAndDelete(projectId);
  if (!deleted) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }
  await Promise.all([
    Snapshot.deleteMany({ projectId }),
    AuditEvent.deleteMany({ projectId })
  ]);
  return { deleted: true, projectId: String(projectId) };
}

async function updateProjectPolicies(projectId, updates, actor = 'local-operator') {
  const project = await Project.findById(projectId);
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }

  if (updates.aliases !== undefined) project.aliases = updates.aliases;
  if (updates.ignoredKeys !== undefined) project.ignoredKeys = updates.ignoredKeys;
  if (updates.contractRules !== undefined) project.contractRules = updates.contractRules;
  if (updates.bannedRules !== undefined) project.bannedRules = updates.bannedRules;
  if (updates.gatePolicy !== undefined) project.gatePolicy = updates.gatePolicy;

  await project.save();

  await AuditEvent.create({
    projectId: project._id,
    eventType: 'POLICY_UPDATED',
    status: 'ok',
    actor,
    summary: `Updated policies (${project.aliases.length} aliases, ${project.ignoredKeys.length} ignored keys, ${project.contractRules.length} contracts, ${project.bannedRules.length} banned rules).`,
    metadata: {
      aliasCount: project.aliases.length,
      ignoredKeyCount: project.ignoredKeys.length,
      contractCount: project.contractRules.length,
      bannedCount: project.bannedRules.length
    }
  });

  const latestSnapshots = await getLatestSnapshotMetaMap(project._id, project.environments);
  return { project, latestSnapshots };
}

async function importContractRules({ projectId, kind, content, actor = 'local-operator' }) {
  const project = await Project.findById(projectId);
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }

  const parsed = parseContractFile(content, kind);
  project.contractRules = parsed.contractRules;
  if (parsed.bannedRules.length > 0 || kind === 'schema') {
    project.bannedRules = parsed.bannedRules;
  }
  await project.save();

  await AuditEvent.create({
    projectId: project._id,
    eventType: 'CONTRACT_IMPORTED',
    status: 'ok',
    actor,
    summary: `Imported ${kind} contract (${parsed.contractRules.length} rules, ${parsed.bannedRules.length} banned patterns).`,
    metadata: {
      kind,
      contractCount: parsed.contractRules.length,
      bannedCount: parsed.bannedRules.length
    }
  });

  const latestSnapshots = await getLatestSnapshotMetaMap(project._id, project.environments);
  return { project, latestSnapshots };
}

async function updateFindingState({
  projectId,
  key,
  ruleId,
  status,
  owner = '',
  reason = '',
  expiresAt = null,
  actor = 'local-operator'
}) {
  const project = await Project.findById(projectId);
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }

  const normalizedExpiresAt = status === 'muted' && expiresAt ? new Date(expiresAt) : null;
  const states = [...(project.findingStates || [])];
  const idx = states.findIndex((s) => s.key === key && s.ruleId === ruleId);
  const nextItem = {
    key,
    ruleId,
    status,
    owner,
    reason,
    expiresAt: normalizedExpiresAt,
    updatedAt: new Date()
  };
  if (idx >= 0) {
    states[idx] = nextItem;
  } else {
    states.push(nextItem);
  }
  project.findingStates = states;
  await project.save();

  await AuditEvent.create({
    projectId: project._id,
    eventType: 'FINDING_UPDATED',
    status: 'ok',
    actor,
    summary: `Marked finding ${ruleId} (${key}) as "${status}"${owner ? ` (owner: ${owner})` : ''}${normalizedExpiresAt ? ` until ${normalizedExpiresAt.toISOString()}` : ''}.`,
    metadata: {
      key,
      ruleId,
      status,
      owner,
      expiresAt: normalizedExpiresAt ? normalizedExpiresAt.toISOString() : null
    }
  });

  const latestSnapshots = await getLatestSnapshotMetaMap(project._id, project.environments);
  return { project, latestSnapshots };
}

async function updateMonitorConfig({ projectId, enabled, intervalMinutes, webhookUrl, actor = 'local-operator' }) {
  const project = await Project.findById(projectId);
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }

  project.monitorConfig = {
    ...(project.monitorConfig?.toObject ? project.monitorConfig.toObject() : project.monitorConfig || {}),
    enabled,
    intervalMinutes,
    webhookUrl: webhookUrl || ''
  };
  await project.save();

  await AuditEvent.create({
    projectId: project._id,
    eventType: 'POLICY_UPDATED',
    status: 'ok',
    actor,
    summary: `Updated drift monitor (enabled=${enabled}, interval=${intervalMinutes}m).`
  });

  const latestSnapshots = await getLatestSnapshotMetaMap(project._id, project.environments);
  return { project, latestSnapshots };
}

async function listAuditEvents(projectId, { eventType, page = 1, limit = 30 } = {}) {
  const project = await Project.findById(projectId).lean();
  if (!project) {
    throw new AppError(404, 'NOT_FOUND', 'Project not found.');
  }
  const filter = { projectId: project._id };
  if (eventType && eventType !== 'ALL') {
    const escaped = String(eventType).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.eventType = { $regex: `^${escaped}`, $options: 'i' };
  }
  const skip = (page - 1) * limit;
  const [items, total] = await Promise.all([
    AuditEvent.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    AuditEvent.countDocuments(filter)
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
  createProject,
  listProjects,
  getProjectById,
  deleteProject,
  updateProjectPolicies,
  importContractRules,
  updateFindingState,
  updateMonitorConfig,
  listAuditEvents,
  getLatestSnapshotMetaMap
};
