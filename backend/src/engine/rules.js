const { compareFingerprints } = require('../security/hmac');

const SEVERITY_ORDER = {
  HIGH: 0,
  MEDIUM: 1,
  LOW: 2,
  INFO: 3
};

/**
 * Check if an environment name represents production.
 *
 * @param {string} env
 * @returns {boolean}
 */
function isProdEnv(env) {
  return /^(?:prod|production)$/i.test(String(env || '').trim());
}

/**
 * Data-driven rule table producing risk findings without ever exposing secret values.
 */
const FINDING_RULES = [
  {
    id: 'MISSING_IN_PROD',
    severity: 'HIGH',
    evaluate({ rows, environments }) {
      const findings = [];
      const prodEnvs = environments.filter(isProdEnv);
      if (prodEnvs.length === 0) {
        return findings;
      }
      for (const row of rows) {
        for (const prodEnv of prodEnvs) {
          if (row.cells[prodEnv]?.status === 'missing') {
            const presentIn = environments.filter(
              (e) => e !== prodEnv && row.cells[e]?.status !== 'missing'
            );
            findings.push({
              ruleId: 'MISSING_IN_PROD',
              severity: 'HIGH',
              key: row.key,
              environments: [prodEnv],
              message: `Key "${row.key}" exists in ${presentIn.join(', ')} but is missing in ${prodEnv}.`
            });
          }
        }
      }
      return findings;
    }
  },
  {
    id: 'SECRET_IN_NON_SECRET_KEY',
    severity: 'HIGH',
    evaluate({ entriesByEnv, environments }) {
      const findings = [];
      const byKey = new Map();
      for (const env of environments) {
        for (const entry of entriesByEnv[env] || []) {
          if (entry.classification === 'secret' && !entry.flags?.isSecretNamed) {
            if (!byKey.has(entry.path)) {
              byKey.set(entry.path, []);
            }
            byKey.get(entry.path).push(env);
          }
        }
      }
      for (const [key, envs] of byKey.entries()) {
        findings.push({
          ruleId: 'SECRET_IN_NON_SECRET_KEY',
          severity: 'HIGH',
          key,
          environments: envs,
          message: `Secret-like value detected on non-secret-named key "${key}" in ${envs.join(', ')} (masked).`
        });
      }
      return findings;
    }
  },
  {
    id: 'LOCALHOST_IN_PROD',
    severity: 'MEDIUM',
    evaluate({ entriesByEnv, environments }) {
      const findings = [];
      for (const env of environments.filter(isProdEnv)) {
        for (const entry of entriesByEnv[env] || []) {
          if (entry.flags?.isLocalhost) {
            findings.push({
              ruleId: 'LOCALHOST_IN_PROD',
              severity: 'MEDIUM',
              key: entry.path,
              environments: [env],
              message: `Production key "${entry.path}" points to a loopback/localhost host in ${env}.`
            });
          }
        }
      }
      return findings;
    }
  },
  {
    id: 'NON_TLS_IN_PROD',
    severity: 'MEDIUM',
    evaluate({ entriesByEnv, environments }) {
      const findings = [];
      for (const env of environments.filter(isProdEnv)) {
        for (const entry of entriesByEnv[env] || []) {
          if (entry.flags?.isNonTlsHttp) {
            findings.push({
              ruleId: 'NON_TLS_IN_PROD',
              severity: 'MEDIUM',
              key: entry.path,
              environments: [env],
              message: `Production key "${entry.path}" uses non-TLS http:// in ${env}.`
            });
          }
        }
      }
      return findings;
    }
  },
  {
    id: 'DEBUG_IN_PROD',
    severity: 'MEDIUM',
    evaluate({ entriesByEnv, environments }) {
      const findings = [];
      for (const env of environments.filter(isProdEnv)) {
        for (const entry of entriesByEnv[env] || []) {
          if (entry.flags?.isDebugFlag) {
            findings.push({
              ruleId: 'DEBUG_IN_PROD',
              severity: 'MEDIUM',
              key: entry.path,
              environments: [env],
              message: `Debug mode is enabled for "${entry.path}" in ${env}.`
            });
          }
        }
      }
      return findings;
    }
  },
  {
    id: 'DEV_NODE_ENV_IN_PROD',
    severity: 'MEDIUM',
    evaluate({ entriesByEnv, environments }) {
      const findings = [];
      for (const env of environments.filter(isProdEnv)) {
        for (const entry of entriesByEnv[env] || []) {
          if (entry.flags?.isDevNodeEnv) {
            findings.push({
              ruleId: 'DEV_NODE_ENV_IN_PROD',
              severity: 'MEDIUM',
              key: entry.path,
              environments: [env],
              message: `NODE_ENV is set to development in ${env}.`
            });
          }
        }
      }
      return findings;
    }
  },
  {
    id: 'DEBUG_LOG_LEVEL_IN_PROD',
    severity: 'MEDIUM',
    evaluate({ entriesByEnv, environments }) {
      const findings = [];
      for (const env of environments.filter(isProdEnv)) {
        for (const entry of entriesByEnv[env] || []) {
          if (entry.flags?.isDebugLogLevel) {
            findings.push({
              ruleId: 'DEBUG_LOG_LEVEL_IN_PROD',
              severity: 'MEDIUM',
              key: entry.path,
              environments: [env],
              message: `LOG_LEVEL is set to debug in ${env}.`
            });
          }
        }
      }
      return findings;
    }
  },
  {
    id: 'TYPE_MISMATCH',
    severity: 'MEDIUM',
    evaluate({ rows, environments }) {
      const findings = [];
      for (const row of rows) {
        if (row.rowStatus !== 'type-mismatch') {
          continue;
        }
        const typedEnvs = environments.filter(
          (env) => row.cells[env] && row.cells[env].status !== 'missing' && !row.cells[env].typeInferred
        );
        const typeSummary = typedEnvs.map((env) => `${env}=${row.cells[env].type}`).join(', ');
        findings.push({
          ruleId: 'TYPE_MISMATCH',
          severity: 'MEDIUM',
          key: row.key,
          environments: typedEnvs,
          message: `Type mismatch on "${row.key}" (${typeSummary}).`
        });
      }
      return findings;
    }
  },
  {
    id: 'MISSING_IN_ENV',
    severity: 'LOW',
    evaluate({ rows, environments }) {
      const findings = [];
      const nonProdEnvs = environments.filter((env) => !isProdEnv(env));
      for (const row of rows) {
        for (const env of nonProdEnvs) {
          if (row.cells[env]?.status === 'missing') {
            findings.push({
              ruleId: 'MISSING_IN_ENV',
              severity: 'LOW',
              key: row.key,
              environments: [env],
              message: `Key "${row.key}" is missing in ${env}.`
            });
          }
        }
      }
      return findings;
    }
  },
  {
    id: 'SECRET_DETECTED',
    severity: 'INFO',
    evaluate({ entriesByEnv, environments }) {
      const findings = [];
      const byKey = new Map();

      for (const env of environments) {
        for (const entry of entriesByEnv[env] || []) {
          if (entry.classification === 'secret' && entry.flags?.isSecretNamed) {
            if (!byKey.has(entry.path)) {
              byKey.set(entry.path, { envs: [], hasLivePrefix: false, liveEnvs: [] });
            }
            const info = byKey.get(entry.path);
            info.envs.push(env);
            if (entry.flags?.hasLiveKeyPrefix) {
              info.hasLivePrefix = true;
              info.liveEnvs.push(env);
            }
          }
        }
      }

      for (const [key, info] of byKey.entries()) {
        const liveNote = info.hasLivePrefix
          ? ` Live key prefix flagged in ${info.liveEnvs.join(', ')}.`
          : '';
        findings.push({
          ruleId: 'SECRET_DETECTED',
          severity: 'INFO',
          key,
          environments: info.envs,
          message: `Secret "${key}" stored as masked HMAC fingerprint across ${info.envs.join(', ')}.${liveNote}`
        });
      }
      return findings;
    }
  },
  {
    id: 'SECRET_REUSE_ACROSS_ENVS',
    severity: 'HIGH',
    evaluate({ entriesByEnv, environments }) {
      const findings = [];
      const prodEnvs = environments.filter(isProdEnv);
      const nonProdEnvs = environments.filter((e) => !isProdEnv(e));
      if (prodEnvs.length === 0 || nonProdEnvs.length === 0) {
        return findings;
      }

      for (const prodEnv of prodEnvs) {
        const prodSecrets = (entriesByEnv[prodEnv] || []).filter(
          (e) => e.classification === 'secret' && e.fingerprint && !e.flags?.isEmpty
        );

        for (const prodEntry of prodSecrets) {
          const matchedNonProd = [];
          for (const otherEnv of nonProdEnvs) {
            const otherEntry = (entriesByEnv[otherEnv] || []).find(
              (e) => e.path === prodEntry.path && e.classification === 'secret'
            );
            if (otherEntry && compareFingerprints(prodEntry.fingerprint, otherEntry.fingerprint)) {
              matchedNonProd.push(otherEnv);
            }
          }
          if (matchedNonProd.length > 0) {
            findings.push({
              ruleId: 'SECRET_REUSE_ACROSS_ENVS',
              severity: 'HIGH',
              key: prodEntry.path,
              environments: [prodEnv, ...matchedNonProd],
              message: `Secret key "${prodEntry.path}" shares the exact same HMAC fingerprint between ${prodEnv} and ${matchedNonProd.join(', ')} (rotate ${prodEnv} credential).`
            });
          }
        }
      }
      return findings;
    }
  },
  {
    id: 'LIVE_KEY_IN_NON_PROD',
    severity: 'HIGH',
    evaluate({ entriesByEnv, environments }) {
      const findings = [];
      for (const env of environments.filter((e) => !isProdEnv(e))) {
        for (const entry of entriesByEnv[env] || []) {
          if (entry.flags?.hasLiveKeyPrefix) {
            findings.push({
              ruleId: 'LIVE_KEY_IN_NON_PROD',
              severity: 'HIGH',
              key: entry.path,
              environments: [env],
              message: `Production/live credential prefix detected on "${entry.path}" in non-prod environment "${env}".`
            });
          }
        }
      }
      return findings;
    }
  },
  {
    id: 'WEAK_SECRET_IN_PROD',
    severity: 'MEDIUM',
    evaluate({ entriesByEnv, environments }) {
      const findings = [];
      for (const env of environments.filter(isProdEnv)) {
        for (const entry of entriesByEnv[env] || []) {
          if (
            entry.classification === 'secret' &&
            typeof entry.length === 'number' &&
            entry.length > 0 &&
            entry.length < 16
          ) {
            findings.push({
              ruleId: 'WEAK_SECRET_IN_PROD',
              severity: 'MEDIUM',
              key: entry.path,
              environments: [env],
              message: `Secret "${entry.path}" in ${env} is short (${entry.length} chars; recommended >= 16 chars).`
            });
          }
        }
      }
      return findings;
    }
  },
  {
    id: 'UNRESOLVED_VAR_REF',
    severity: 'MEDIUM',
    evaluate({ entriesByEnv, environments }) {
      const IGNORED_REFS = new Set([
        'PATH',
        'HOME',
        'USER',
        'PWD',
        'SHELL',
        'TERM',
        'LANG',
        'TZ',
        'CI',
        'GITHUB_SHA',
        'GITHUB_REF',
        'GITHUB_RUN_ID'
      ]);
      const findings = [];
      const refRe = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

      for (const env of environments) {
        const entries = entriesByEnv[env] || [];
        const definedKeys = new Set(entries.map((e) => e.path));
        for (const entry of entries) {
          if (entry.classification === 'secret' || typeof entry.value !== 'string') continue;
          refRe.lastIndex = 0;
          let m;
          const seenRefs = new Set();
          while ((m = refRe.exec(entry.value)) !== null) {
            const refKey = m[1];
            if (IGNORED_REFS.has(refKey) || definedKeys.has(refKey) || seenRefs.has(refKey)) continue;
            seenRefs.add(refKey);
            findings.push({
              ruleId: 'UNRESOLVED_VAR_REF',
              severity: 'MEDIUM',
              key: entry.path,
              environments: [env],
              message: `Interpolation "\${${refKey}}" in "${entry.path}" (${env}) is undefined in "${env}".`
            });
          }
        }
      }
      return findings;
    }
  }
];

/**
 * Evaluate all findings rules (plus optional contract violations) and return sorted findings.
 *
 * @param {{ rows: Array<object>, entriesByEnv: Record<string, Array<object>>, environments: string[], extraFindings?: Array<object> }} context
 * @returns {{ findings: Array<object>, severityCounts: { HIGH: number, MEDIUM: number, LOW: number, INFO: number } }}
 */
function evaluateFindings(context) {
  const findings = [...(context.extraFindings || [])];
  for (const rule of FINDING_RULES) {
    findings.push(...rule.evaluate(context));
  }

  findings.sort((a, b) => {
    const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (sevDiff !== 0) {
      return sevDiff;
    }
    return a.key.localeCompare(b.key);
  });

  const severityCounts = { HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 };
  for (const finding of findings) {
    severityCounts[finding.severity] += 1;
  }

  return { findings, severityCounts };
}

module.exports = {
  evaluateFindings,
  FINDING_RULES,
  isProdEnv
};
