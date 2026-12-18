const projectService = require('../services/projectService');
const {
  objectIdSchema,
  createProjectSchema,
  updatePoliciesSchema,
  importContractSchema,
  updateFindingStateSchema,
  monitorUpdateSchema,
  auditListQuerySchema
} = require('../validators/schemas');
const { serializeProject, serializeAuditEvent } = require('../serializers');

async function createProject(req, res, next) {
  try {
    const body = createProjectSchema.parse(req.body);
    const project = await projectService.createProject(body);
    const latestSnapshots = {};
    for (const env of project.environments) {
      latestSnapshots[env] = null;
    }
    res.status(201).json({ project: serializeProject(project, latestSnapshots) });
  } catch (err) {
    next(err);
  }
}

async function listProjects(_req, res, next) {
  try {
    const items = await projectService.listProjects();
    res.json({
      projects: items.map(({ project, latestSnapshots }) => serializeProject(project, latestSnapshots))
    });
  } catch (err) {
    next(err);
  }
}

async function getProject(req, res, next) {
  try {
    const id = objectIdSchema.parse(req.params.id);
    const { project, latestSnapshots } = await projectService.getProjectById(id);
    res.json({ project: serializeProject(project, latestSnapshots) });
  } catch (err) {
    next(err);
  }
}

async function deleteProject(req, res, next) {
  try {
    const id = objectIdSchema.parse(req.params.id);
    const result = await projectService.deleteProject(id);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

async function updatePolicies(req, res, next) {
  try {
    const id = objectIdSchema.parse(req.params.id);
    const body = updatePoliciesSchema.parse(req.body);
    const { project, latestSnapshots } = await projectService.updateProjectPolicies(
      id,
      body,
      req.actorName
    );
    res.json({ project: serializeProject(project, latestSnapshots) });
  } catch (err) {
    next(err);
  }
}

async function importContract(req, res, next) {
  try {
    const id = objectIdSchema.parse(req.params.id);
    const body = importContractSchema.parse(req.body);
    const { project, latestSnapshots } = await projectService.importContractRules({
      projectId: id,
      kind: body.kind,
      content: body.content,
      actor: req.actorName
    });
    res.json({ project: serializeProject(project, latestSnapshots) });
  } catch (err) {
    next(err);
  }
}

async function updateFindingState(req, res, next) {
  try {
    const id = objectIdSchema.parse(req.params.id);
    const body = updateFindingStateSchema.parse(req.body);
    const { project, latestSnapshots } = await projectService.updateFindingState({
      projectId: id,
      ...body,
      actor: req.actorName
    });
    res.json({ project: serializeProject(project, latestSnapshots) });
  } catch (err) {
    next(err);
  }
}

async function updateMonitorConfig(req, res, next) {
  try {
    const id = objectIdSchema.parse(req.params.id);
    const body = monitorUpdateSchema.parse(req.body);
    const { project, latestSnapshots } = await projectService.updateMonitorConfig({
      projectId: id,
      ...body,
      actor: req.actorName
    });
    res.json({ project: serializeProject(project, latestSnapshots) });
  } catch (err) {
    next(err);
  }
}

async function listAuditEvents(req, res, next) {
  try {
    const id = objectIdSchema.parse(req.params.id);
    const query = auditListQuerySchema.parse(req.query);
    const { items, pagination } = await projectService.listAuditEvents(id, query);
    res.json({ events: items.map(serializeAuditEvent), pagination });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  createProject,
  listProjects,
  getProject,
  deleteProject,
  updatePolicies,
  importContract,
  updateFindingState,
  updateMonitorConfig,
  listAuditEvents
};
