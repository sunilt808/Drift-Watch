const { normalizeFormat } = require('./detectFormat');
const { parseEnv } = require('./parseEnv');
const { parseJson } = require('./parseJson');
const { parseYaml } = require('./parseYaml');
const { parseK8sManifest } = require('./parseK8s');

/**
 * Parse raw configuration text using the specified format.
 *
 * @param {string} rawText
 * @param {string} format
 * @returns {{ data: Record<string, unknown>, warnings: string[], format: 'env'|'json'|'yaml'|'k8s', typeInferred: boolean, forcedSecretKeys?: string[] }}
 */
function parseConfig(rawText, format) {
  const canonical = normalizeFormat(format);
  if (canonical === 'env') {
    return parseEnv(rawText);
  }
  if (canonical === 'json') {
    return parseJson(rawText);
  }
  if (canonical === 'k8s') {
    return parseK8sManifest(rawText);
  }
  return parseYaml(rawText);
}

module.exports = {
  parseConfig
};
