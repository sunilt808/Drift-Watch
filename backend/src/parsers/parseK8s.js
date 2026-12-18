const YAML = require('yaml');
const { ParseError } = require('../utils/errors');
const { YAML_MAX_ALIAS_COUNT } = require('../utils/constants');
const { stripBom } = require('./parseEnv');

/**
 * Parse single or multi-document Kubernetes ConfigMap / Secret YAML manifests.
 * Secret base64 payloads are decoded in memory only and flagged via `forcedSecretKeys`
 * so downstream ingestion guarantees zero plaintext Secret storage.
 *
 * @param {string} rawText
 * @returns {{ data: Record<string, string>, warnings: string[], format: 'k8s', typeInferred: true, forcedSecretKeys: string[] }}
 */
function parseK8sManifest(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new ParseError('Kubernetes manifest cannot be empty.', 1, 1);
  }

  const clean = stripBom(rawText);
  const docs = YAML.parseAllDocuments(clean, {
    uniqueKeys: true,
    customTags: [],
    strict: true,
    prettyErrors: false
  });

  if (!docs || docs.length === 0) {
    throw new ParseError('No YAML documents found in Kubernetes manifest.');
  }

  const data = {};
  const warnings = [];
  const forcedSecretKeys = new Set();
  let processedManifests = 0;

  for (const doc of docs) {
    if (doc.errors && doc.errors.length > 0) {
      const pos = doc.errors[0].linePos?.[0];
      throw new ParseError('Invalid YAML syntax in Kubernetes manifest.', pos?.line ?? null, pos?.col ?? null);
    }

    let obj;
    try {
      obj = doc.toJS({ maxAliasCount: YAML_MAX_ALIAS_COUNT });
    } catch {
      throw new ParseError(`Kubernetes YAML alias expansion exceeded limit (${YAML_MAX_ALIAS_COUNT}).`);
    }

    if (!obj || typeof obj !== 'object') {
      continue;
    }

    const kind = String(obj.kind || '');
    if (kind !== 'ConfigMap' && kind !== 'Secret') {
      throw new ParseError('Kubernetes manifest kind must be ConfigMap or Secret.');
    }

    processedManifests += 1;
    const isK8sSecret = kind === 'Secret';

    if (obj.data && typeof obj.data === 'object') {
      for (const [k, v] of Object.entries(obj.data)) {
        if (Object.prototype.hasOwnProperty.call(data, k)) {
          warnings.push(`Duplicate key "${k}" across Kubernetes manifest documents.`);
        }
        if (isK8sSecret) {
          forcedSecretKeys.add(k);
          if (typeof v === 'string') {
            const cleanB64 = v.replace(/\s+/g, '');
            if (
              cleanB64.length > 0 &&
              !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(cleanB64)
            ) {
              throw new ParseError(`Invalid base64 encoding for Kubernetes Secret key "${k}".`);
            }
            data[k] = Buffer.from(cleanB64, 'base64').toString('utf8');
          } else {
            data[k] = String(v ?? '');
          }
        } else {
          data[k] = String(v ?? '');
        }
      }
    }

    if (obj.stringData && typeof obj.stringData === 'object') {
      for (const [k, v] of Object.entries(obj.stringData)) {
        if (Object.prototype.hasOwnProperty.call(data, k)) {
          warnings.push(`Duplicate key "${k}" across Kubernetes manifest documents.`);
        }
        if (isK8sSecret) {
          forcedSecretKeys.add(k);
        }
        data[k] = String(v ?? '');
      }
    }
  }

  if (processedManifests === 0) {
    throw new ParseError('No ConfigMap or Secret documents found in Kubernetes manifest.');
  }

  return {
    data,
    warnings,
    format: 'k8s',
    typeInferred: true,
    forcedSecretKeys: [...forcedSecretKeys]
  };
}

module.exports = {
  parseK8sManifest
};
