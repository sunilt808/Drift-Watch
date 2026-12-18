/**
 * Apply project-level key alias mappings so differently named keys across formats
 * (e.g. "db.host" -> "DB_HOST") normalize onto canonical keys before diffing.
 *
 * @param {Array<object>} entries
 * @param {Array<{ alias: string, canonical: string }>} [aliases]
 * @returns {{ entries: Array<object>, aliasWarnings: string[] }}
 */
function applyKeyAliases(entries, aliases = []) {
  if (!Array.isArray(aliases) || aliases.length === 0) {
    return { entries: entries || [], aliasWarnings: [] };
  }

  const aliasMap = new Map();
  for (const item of aliases) {
    if (item?.alias && item?.canonical && item.alias !== item.canonical) {
      aliasMap.set(item.alias.trim(), item.canonical.trim());
    }
  }

  if (aliasMap.size === 0) {
    return { entries: entries || [], aliasWarnings: [] };
  }

  const byCanonical = new Map();
  const aliasWarnings = [];

  for (const entry of entries || []) {
    const canonicalPath = aliasMap.get(entry.path) || entry.path;
    const mapped =
      canonicalPath !== entry.path
        ? { ...entry, originalPath: entry.path, path: canonicalPath }
        : entry;

    if (byCanonical.has(canonicalPath)) {
      aliasWarnings.push(
        `Alias mapping "${entry.path}" -> "${canonicalPath}" collided with an existing key.`
      );
      continue;
    }
    byCanonical.set(canonicalPath, mapped);
  }

  const normalized = [...byCanonical.values()].sort((a, b) => a.path.localeCompare(b.path));
  return { entries: normalized, aliasWarnings };
}

/**
 * Evaluate custom Config Contract rules across every environment snapshot.
 * Never returns or logs raw secret values in violation messages.
 *
 * @param {Record<string, Array<object>>} entriesByEnv
 * @param {string[]} environments
 * @param {Array<object>} [contractRules]
 * @returns {Array<object>}
 */
function evaluateContractRules(entriesByEnv, environments, contractRules = []) {
  if (!Array.isArray(contractRules) || contractRules.length === 0) {
    return [];
  }

  const violations = [];
  const envMaps = {};
  for (const env of environments) {
    envMaps[env] = new Map((entriesByEnv[env] || []).map((e) => [e.path, e]));
  }

  for (const rule of contractRules) {
    const targetEnvs =
      rule.environments && rule.environments.length > 0
        ? environments.filter((e) => rule.environments.includes(e))
        : environments;

    for (const env of targetEnvs) {
      const entry = envMaps[env]?.get(rule.key);

      if (rule.required && (!entry || entry.type === 'null' || entry.flags?.isEmpty)) {
        violations.push({
          ruleId: 'CONTRACT_REQUIRED',
          severity: 'HIGH',
          key: rule.key,
          environments: [env],
          message: `Contract violation: required key "${rule.key}" is missing or empty in ${env}.`
        });
        continue;
      }

      if (!entry || entry.type === 'null') {
        continue;
      }

      if (rule.expectedType && !entry.typeInferred && entry.type !== rule.expectedType) {
        violations.push({
          ruleId: 'CONTRACT_TYPE',
          severity: 'MEDIUM',
          key: rule.key,
          environments: [env],
          message: `Contract violation: "${rule.key}" expected type ${rule.expectedType} in ${env}, got ${entry.type}.`
        });
      }

      if (typeof rule.minLength === 'number' && (entry.length || 0) < rule.minLength) {
        violations.push({
          ruleId: 'CONTRACT_MIN_LENGTH',
          severity: entry.classification === 'secret' ? 'HIGH' : 'MEDIUM',
          key: rule.key,
          environments: [env],
          message: `Contract violation: "${rule.key}" in ${env} length (${entry.length || 0}) is below minimum ${rule.minLength}.`
        });
      }

      if (entry.classification === 'secret') {
        continue;
      }

      const rawVal = entry.value;
      if (typeof rule.minNumber === 'number' || typeof rule.maxNumber === 'number') {
        const num = Number(rawVal);
        if (Number.isNaN(num)) {
          violations.push({
            ruleId: 'CONTRACT_RANGE',
            severity: 'MEDIUM',
            key: rule.key,
            environments: [env],
            message: `Contract violation: "${rule.key}" in ${env} must be numeric.`
          });
        } else {
          if (typeof rule.minNumber === 'number' && num < rule.minNumber) {
            violations.push({
              ruleId: 'CONTRACT_RANGE',
              severity: 'MEDIUM',
              key: rule.key,
              environments: [env],
              message: `Contract violation: "${rule.key}" in ${env} (${num}) is below min ${rule.minNumber}.`
            });
          }
          if (typeof rule.maxNumber === 'number' && num > rule.maxNumber) {
            violations.push({
              ruleId: 'CONTRACT_RANGE',
              severity: 'MEDIUM',
              key: rule.key,
              environments: [env],
              message: `Contract violation: "${rule.key}" in ${env} (${num}) exceeds max ${rule.maxNumber}.`
            });
          }
        }
      }

      if (Array.isArray(rule.allowedValues) && rule.allowedValues.length > 0) {
        const strVal = String(rawVal);
        if (!rule.allowedValues.includes(strVal)) {
          violations.push({
            ruleId: 'CONTRACT_ENUM',
            severity: 'MEDIUM',
            key: rule.key,
            environments: [env],
            message: `Contract violation: "${rule.key}" in ${env} is not in allowed values [${rule.allowedValues.join(', ')}].`
          });
        }
      }

      if (rule.pattern) {
        try {
          const re = new RegExp(rule.pattern);
          if (!re.test(String(rawVal))) {
            violations.push({
              ruleId: 'CONTRACT_PATTERN',
              severity: 'MEDIUM',
              key: rule.key,
              environments: [env],
              message: `Contract violation: "${rule.key}" in ${env} failed regex pattern /${rule.pattern}/.`
            });
          }
        } catch {
          // Invalid regex rejected at validator boundary; skip safely
        }
      }
    }
  }

  return violations;
}

/**
 * Evaluate banned key names or banned value patterns (e.g. DEBUG=true or localhost in prod).
 * Never emits raw secret values.
 *
 * @param {Record<string, Array<object>>} entriesByEnv
 * @param {string[]} environments
 * @param {Array<{ key?: string, valuePattern?: string, environments?: string[], reason?: string }>} [bannedRules]
 */
function evaluateBannedRules(entriesByEnv, environments, bannedRules = []) {
  if (!Array.isArray(bannedRules) || bannedRules.length === 0) {
    return [];
  }

  const findings = [];
  for (const rule of bannedRules) {
    const targetEnvs =
      rule.environments && rule.environments.length > 0
        ? environments.filter((e) => rule.environments.includes(e))
        : environments;

    let valueRe = null;
    if (rule.valuePattern) {
      try {
        valueRe = new RegExp(rule.valuePattern, 'i');
      } catch {
        continue;
      }
    }

    for (const env of targetEnvs) {
      for (const entry of entriesByEnv[env] || []) {
        const keyMatches = !rule.key || rule.key === '*' || entry.path === rule.key;
        if (!keyMatches) continue;

        if (!valueRe) {
          findings.push({
            ruleId: 'BANNED_CONFIG_KEY',
            severity: 'HIGH',
            key: entry.path,
            environments: [env],
            message: `${rule.reason || 'Banned key'} ("${entry.path}" in ${env}).`
          });
          continue;
        }

        if (entry.classification !== 'secret' && valueRe.test(String(entry.value ?? ''))) {
          findings.push({
            ruleId: 'BANNED_CONFIG_VALUE',
            severity: 'HIGH',
            key: entry.path,
            environments: [env],
            message: `${rule.reason || 'Banned value'} ("${entry.path}" in ${env}).`
          });
        }
      }
    }
  }

  return findings;
}

module.exports = {
  applyKeyAliases,
  evaluateContractRules,
  evaluateBannedRules
};
