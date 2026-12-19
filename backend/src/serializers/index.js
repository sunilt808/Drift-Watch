/**
 * Fail-closed allow-list object picker. Rejects accidental serialization of
 * unexpected internal properties (such as hashKey or fingerprint).
 *
 * @param {object} source
 * @param {string[]} allowedKeys
 * @returns {object}
 */
function pickAllowedFields(source, allowedKeys) {
  const result = {};
  for (const key of allowedKeys) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      result[key] = source[key];
    }
  }
  return result;
}

/**
 * Serialize a Project record using an explicit field allow-list.
 *
 * @param {object} project
 * @param {Record<string, object>} [latestSnapshots]
 * @returns {object}
 */
function serializeProject(project, latestSnapshots = {}) {
  const plain = project.toObject ? project.toObject() : project;
  return pickAllowedFields(
    {
      id: String(plain._id || plain.id),
      name: plain.name,
      description: plain.description || '',
      environments: plain.environments,
      aliases: (plain.aliases || []).map((a) => pickAllowedFields(a, ['alias', 'canonical'])),
      ignoredKeys: Array.isArray(plain.ignoredKeys) ? plain.ignoredKeys : [],
      contractRules: (plain.contractRules || []).map((r) =>
        pickAllowedFields(r, [
          'key',
          'required',
          'expectedType',
          'minLength',
          'minNumber',
          'maxNumber',
          'allowedValues',
          'pattern',
          'environments'
        ])
      ),
      bannedRules: (plain.bannedRules || []).map((b) =>
        pickAllowedFields(b, ['key', 'valuePattern', 'environments', 'reason'])
      ),
      findingStates: (plain.findingStates || []).map((s) =>
        pickAllowedFields(s, ['key', 'ruleId', 'status', 'owner', 'reason', 'expiresAt', 'updatedAt'])
      ),
      gatePolicy: pickAllowedFields(plain.gatePolicy || {}, [
        'minSyncScore',
        'blockOnHigh',
        'blockOnMediumInTarget',
        'blockOnSecretReuse',
        'enforceOnUpload',
        'requiredKeys',
        'secretMaxAgeDays'
      ]),
      monitorConfig: pickAllowedFields(plain.monitorConfig || {}, [
        'enabled',
        'intervalMinutes',
        'webhookUrl',
        'lastCheckedAt',
        'lastStatus',
        'lastHighCount'
      ]),
      latestSnapshots,
      createdAt: plain.createdAt,
      updatedAt: plain.updatedAt
    },
    [
      'id',
      'name',
      'description',
      'environments',
      'aliases',
      'ignoredKeys',
      'contractRules',
      'bannedRules',
      'findingStates',
      'gatePolicy',
      'monitorConfig',
      'latestSnapshots',
      'createdAt',
      'updatedAt'
    ]
  );
}

/**
 * Serialize Snapshot summary metadata without raw entry secrets or fingerprints.
 *
 * @param {object} snapshot
 * @returns {object}
 */
function serializeSnapshotSummary(snapshot) {
  const plain = snapshot.toObject ? snapshot.toObject() : snapshot;
  return pickAllowedFields(
    {
      id: String(plain._id || plain.id),
      projectId: String(plain.projectId),
      environment: plain.environment,
      version: plain.version,
      format: plain.format,
      summary: {
        totalKeys: plain.summary?.totalKeys || 0,
        secretCount: plain.summary?.secretCount || 0,
        emptyCount: plain.summary?.emptyCount || 0,
        nullCount: plain.summary?.nullCount || 0,
        warningCount: plain.summary?.warningCount || 0,
        rulesVersion: plain.summary?.rulesVersion || '1.0.0'
      },
      warnings: Array.isArray(plain.warnings) ? plain.warnings : [],
      createdAt: plain.createdAt
    },
    ['id', 'projectId', 'environment', 'version', 'format', 'summary', 'warnings', 'createdAt']
  );
}

/**
 * Serialize drift computation output through explicit cell and row allow-lists.
 *
 * @param {object} drift
 * @returns {object}
 */
function serializeDriftResponse(drift) {
  const safeRows = (drift.matrix?.rows || []).map((row) => {
    const safeCells = {};
    for (const [env, cell] of Object.entries(row.cells || {})) {
      const isSecret = cell.classification === 'secret';
      safeCells[env] = pickAllowedFields(
        {
          status: cell.status,
          type: cell.type,
          typeInferred: Boolean(cell.typeInferred),
          classification: cell.classification,
          value: isSecret ? null : cell.value,
          preview: isSecret ? cell.preview : null,
          flags: cell.flags || null
        },
        ['status', 'type', 'typeInferred', 'classification', 'value', 'preview', 'flags']
      );
    }

    return pickAllowedFields(
      {
        key: row.key,
        rowStatus: row.rowStatus,
        isSecret: Boolean(row.isSecret),
        secretState: row.secretState || null,
        cells: safeCells
      },
      ['key', 'rowStatus', 'isSecret', 'secretState', 'cells']
    );
  });

  const safeFindings = (drift.findings || []).map((f) =>
    pickAllowedFields(f, [
      'ruleId',
      'severity',
      'key',
      'environments',
      'message',
      'ackStatus',
      'owner',
      'ackReason',
      'expiresAt',
      'expiredMute'
    ])
  );

  const safeRotation = drift.secretRotation
    ? {
        secretMaxAgeDays: Number(drift.secretRotation.secretMaxAgeDays || 90),
        records: (drift.secretRotation.records || []).map((rec) =>
          pickAllowedFields(rec, [
            'key',
            'environment',
            'firstSeenAt',
            'lastRotatedAt',
            'rotationCount',
            'ageDays',
            'stale',
            'neverRotated'
          ])
        )
      }
    : { secretMaxAgeDays: 90, records: [] };

  return pickAllowedFields(
    {
      projectId: String(drift.projectId),
      projectName: drift.projectName,
      environments: drift.environments,
      latestVersions: drift.latestVersions,
      ingestionWarnings: Array.isArray(drift.ingestionWarnings) ? drift.ingestionWarnings : [],
      matrix: {
        rows: safeRows,
        counts: drift.matrix.counts
      },
      scores: drift.scores,
      findings: safeFindings,
      secretRotation: safeRotation,
      summary: drift.summary
    },
    [
      'projectId',
      'projectName',
      'environments',
      'latestVersions',
      'ingestionWarnings',
      'matrix',
      'scores',
      'findings',
      'secretRotation',
      'summary'
    ]
  );
}

/**
 * Serialize remediation fix output.
 *
 * @param {object} fix
 * @returns {object}
 */
function serializeFixResponse(fix) {
  return pickAllowedFields(fix, [
    'target',
    'baseline',
    'format',
    'patch',
    'placeholders',
    'proposals',
    'conflicts'
  ]);
}

/**
 * Serialize version-to-version snapshot diff output through allow-lists.
 *
 * @param {object} cmp
 * @returns {object}
 */
function serializeVersionCompareResponse(cmp) {
  const safeCell = (cell) => {
    const isSecret = cell?.classification === 'secret';
    return pickAllowedFields(
      {
        status: cell.status,
        type: cell.type,
        typeInferred: Boolean(cell.typeInferred),
        classification: cell.classification,
        value: isSecret ? null : cell.value,
        preview: isSecret ? cell.preview : null
      },
      ['status', 'type', 'typeInferred', 'classification', 'value', 'preview']
    );
  };

  return pickAllowedFields(
    {
      environment: cmp.environment,
      fromVersion: cmp.fromVersion,
      toVersion: cmp.toVersion,
      counts: cmp.counts,
      changes: (cmp.changes || []).map((c) =>
        pickAllowedFields(
          {
            key: c.key,
            changeType: c.changeType,
            isSecret: Boolean(c.isSecret),
            before: safeCell(c.before),
            after: safeCell(c.after)
          },
          ['key', 'changeType', 'isSecret', 'before', 'after']
        )
      )
    },
    ['environment', 'fromVersion', 'toVersion', 'counts', 'changes']
  );
}

function serializeAuditEvent(event) {
  const plain = event.toObject ? event.toObject() : event;
  return pickAllowedFields(
    {
      id: String(plain._id || plain.id),
      projectId: String(plain.projectId),
      eventType: plain.eventType,
      status: plain.status,
      actor: plain.actor || 'local-operator',
      environment: plain.environment || '',
      summary: plain.summary,
      metadata: plain.metadata || {},
      createdAt: plain.createdAt
    },
    ['id', 'projectId', 'eventType', 'status', 'actor', 'environment', 'summary', 'metadata', 'createdAt']
  );
}

function serializeKeyHistoryResponse(res) {
  return pickAllowedFields(
    {
      key: res.key,
      events: (res.events || []).map((ev) => {
        const isSecret = ev.classification === 'secret';
        return pickAllowedFields(
          {
            environment: ev.environment,
            version: ev.version,
            createdAt: ev.createdAt,
            eventType: ev.eventType,
            classification: ev.classification,
            type: ev.type,
            secretRotated: Boolean(ev.secretRotated),
            previousValue: isSecret ? null : ev.previousValue,
            value: isSecret ? null : ev.value,
            preview: isSecret ? ev.preview || null : null,
            actor: ev.actor || 'local-operator'
          },
          [
            'environment',
            'version',
            'createdAt',
            'eventType',
            'classification',
            'type',
            'secretRotated',
            'previousValue',
            'value',
            'preview',
            'actor'
          ]
        );
      })
    },
    ['key', 'events']
  );
}

function serializeRollbackResponse(res) {
  return pickAllowedFields(res, [
    'environment',
    'fromVersion',
    'toVersion',
    'format',
    'patch',
    'restoredKeys',
    'placeholders',
    'removedKeys'
  ]);
}

module.exports = {
  pickAllowedFields,
  serializeProject,
  serializeSnapshotSummary,
  serializeDriftResponse,
  serializeFixResponse,
  serializeVersionCompareResponse,
  serializeAuditEvent,
  serializeKeyHistoryResponse,
  serializeRollbackResponse
};
