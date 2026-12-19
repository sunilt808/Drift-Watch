const { compareFingerprints } = require('../security/hmac');

function isProdEnv(env) {
  return /^(?:prod|production)$/i.test(String(env || '').trim());
}

/**
 * Derive secret rotation history strictly from HMAC fingerprints across chronological
 * snapshots. Never reads raw secret values and never returns raw values or fingerprints.
 *
 * @param {Array<{ environment: string, version: number, createdAt: string|Date, entries: Array<object> }>} snapshots
 * @param {{ secretMaxAgeDays?: number, now?: Date|string|number }} [options]
 */
function analyzeSecretRotation(snapshots = [], { secretMaxAgeDays = 90, now = new Date() } = {}) {
  const nowMs = new Date(now).getTime();
  const maxAgeDays = Number.isFinite(Number(secretMaxAgeDays)) ? Number(secretMaxAgeDays) : 90;

  const byEnv = new Map();
  for (const snap of snapshots || []) {
    if (!snap || !snap.environment) continue;
    if (!byEnv.has(snap.environment)) {
      byEnv.set(snap.environment, []);
    }
    byEnv.get(snap.environment).push(snap);
  }

  const records = [];
  const findings = [];
  const envCountMap = new Map();

  for (const [environment, list] of byEnv.entries()) {
    const ordered = [...list].sort(
      (a, b) => (a.version || 0) - (b.version || 0) || new Date(a.createdAt || 0) - new Date(b.createdAt || 0)
    );
    envCountMap.set(environment, ordered.length);

    const keyStates = new Map();
    for (const snap of ordered) {
      const ts = snap.createdAt ? new Date(snap.createdAt) : new Date(nowMs);
      for (const entry of snap.entries || []) {
        if (entry.classification !== 'secret') continue;

        const existing = keyStates.get(entry.path);
        if (!existing) {
          keyStates.set(entry.path, {
            key: entry.path,
            environment,
            firstSeenAt: ts,
            lastRotatedAt: ts,
            rotationCount: 0,
            lastVersion: snap.version,
            _prevFingerprint: entry.fingerprint || ''
          });
          continue;
        }

        const sameSecret =
          Boolean(existing._prevFingerprint) &&
          Boolean(entry.fingerprint) &&
          compareFingerprints(existing._prevFingerprint, entry.fingerprint);

        if (!sameSecret && entry.fingerprint && existing._prevFingerprint) {
          existing.rotationCount += 1;
          existing.lastRotatedAt = ts;
        }
        existing.lastVersion = snap.version;
        if (entry.fingerprint) {
          existing._prevFingerprint = entry.fingerprint;
        }
      }
    }

    const latestSnap = ordered[ordered.length - 1];
    const latestSecretKeys = new Set(
      (latestSnap?.entries || []).filter((e) => e.classification === 'secret').map((e) => e.path)
    );

    for (const st of keyStates.values()) {
      if (!latestSecretKeys.has(st.key)) {
        continue;
      }

      const ageDays = Math.max(0, Math.floor((nowMs - st.lastRotatedAt.getTime()) / 86400000));
      const stale = ageDays >= maxAgeDays;
      const neverRotatedAcrossVersions = ordered.length >= 2 && st.rotationCount === 0;

      records.push({
        key: st.key,
        environment: st.environment,
        firstSeenAt: st.firstSeenAt.toISOString(),
        lastRotatedAt: st.lastRotatedAt.toISOString(),
        rotationCount: st.rotationCount,
        ageDays,
        stale,
        neverRotated: st.rotationCount === 0
      });

      if (stale) {
        findings.push({
          ruleId: 'STALE_SECRET',
          severity: isProdEnv(st.environment) ? 'HIGH' : 'MEDIUM',
          key: st.key,
          environments: [st.environment],
          message: `Secret "${st.key}" in ${st.environment} has not rotated for ${ageDays} day(s) (policy max ${maxAgeDays}d).`
        });
      } else if (neverRotatedAcrossVersions) {
        findings.push({
          ruleId: 'NEVER_ROTATED_SINCE_FIRST_SEEN',
          severity: 'INFO',
          key: st.key,
          environments: [st.environment],
          message: `Secret "${st.key}" in ${st.environment} has remained unchanged across ${ordered.length} snapshot version(s) since ${st.firstSeenAt.toISOString().slice(0, 10)}.`
        });
      }
    }
  }

  // Detect reused fingerprints across any two latest non-prod environments (prod reuse stays handled as HIGH)
  const latestByEnv = new Map();
  for (const [env, list] of byEnv.entries()) {
    const ordered = [...list].sort((a, b) => (a.version || 0) - (b.version || 0));
    latestByEnv.set(env, ordered[ordered.length - 1]);
  }

  const nonProdEnvs = [...latestByEnv.keys()].filter((env) => !isProdEnv(env));
  const nonProdSeenPairs = new Set();

  for (let i = 0; i < nonProdEnvs.length; i += 1) {
    for (let j = i + 1; j < nonProdEnvs.length; j += 1) {
      const envA = nonProdEnvs[i];
      const envB = nonProdEnvs[j];
      const snapA = latestByEnv.get(envA);
      const snapB = latestByEnv.get(envB);
      const mapB = new Map(
        (snapB?.entries || [])
          .filter((e) => e.classification === 'secret' && e.fingerprint && !e.flags?.isEmpty)
          .map((e) => [e.path, e])
      );

      for (const entryA of snapA?.entries || []) {
        if (entryA.classification !== 'secret' || !entryA.fingerprint || entryA.flags?.isEmpty) continue;
        const entryB = mapB.get(entryA.path);
        if (entryB && compareFingerprints(entryA.fingerprint, entryB.fingerprint)) {
          const dedupeKey = `${entryA.path}::${[envA, envB].sort().join(':')}`;
          if (nonProdSeenPairs.has(dedupeKey)) continue;
          nonProdSeenPairs.add(dedupeKey);
          findings.push({
            ruleId: 'REUSED_SECRET',
            severity: 'MEDIUM',
            key: entryA.path,
            environments: [envA, envB],
            message: `Secret "${entryA.path}" reuses the same HMAC fingerprint across ${envA} and ${envB}.`
          });
        }
      }
    }
  }

  records.sort((a, b) => a.key.localeCompare(b.key) || a.environment.localeCompare(b.environment));
  return {
    secretMaxAgeDays: maxAgeDays,
    records,
    findings
  };
}

module.exports = {
  analyzeSecretRotation
};

