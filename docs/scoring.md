# Sync Score & Findings Specification

## Sync Score Formula
For any pair of target environment $T$ and baseline environment $B$:

1. Let $U = K_T \cup K_B$ be the union of canonical flattened keys across $T$ and $B$.
2. For each key $k \in U$, assign weight $w(k)$:
   - $w(k) = 1.0$: present in both $T$ and $B$, type-compatible, and equal (same plaintext value or identical HMAC fingerprint for secrets).
   - $w(k) = 0.5$: present in both $T$ and $B$, type-compatible, and values/fingerprints differ.
   - $w(k) = 0.0$: missing in $T$ or $B$, or non-inferred type mismatch (`!typeInferred` on both sides and `type_T !== type_B`).
3. Score:
   $$\text{Sync Score}(T, B) = \text{round}_1\left(\frac{\sum_{k \in U} w(k)}{|U|} \times 100\right)$$
   If $|U| = 0$, return `100`.

### `.env` Type Compatibility Rule (ADR D6)
- Entries parsed from `.env` have `typeInferred: true`.
- A `type-mismatch` is raised **only** when both compared entries come from typed formats (`typeInferred === false`) and have different types (`PORT`: `3000` number in `staging.yaml` vs `"3000"` string in `prod.json`).
- When either entry has `typeInferred: true`, equality compares canonical string representation (`String(a) === String(b)`), so `DB_PORT=27017` (`.env`) matches `DB_PORT: 27017` (`yaml`/`json`).

### Golden Worked Example (`prod` vs `staging` in `sample-data/`)
- Union $|U| = 14$ keys:
  - Identical (`w = 1.0`): `DB_PORT`, `DB_POOL_MAX` → `2 × 1.0 = 2.0`
  - Compatible type, different value/fingerprint (`w = 0.5`): `NODE_ENV`, `DEBUG`, `LOG_LEVEL`, `DB_HOST`, `REDIS_URL`, `JWT_SECRET`, `STRIPE_API_KEY`, `API_BASE_URL` → `8 × 0.5 = 4.0`
  - Type mismatch (`w = 0.0`): `PORT` (number `3000` vs string `"3000"`) → `0`
  - Missing in `prod` (`w = 0.0`): `FEATURE_NEW_CHECKOUT`, `REDIS_TIMEOUT_MS`, `STRIPE_WEBHOOK_SECRET` → `0`
- Sum = `6.0 / 14 = 0.42857...` → **`42.9%`**.

## Findings Rules & Severities
| Rule ID | Severity | Condition |
|---|---|---|
| `MISSING_IN_PROD` | `HIGH` | Key present in another environment and missing in a production environment (`prod`/`production`) |
| `SECRET_IN_NON_SECRET_KEY` | `HIGH` | Secret-like value detected (prefix/entropy/URL credentials) on a key whose name does not indicate a secret |
| `LOCALHOST_IN_PROD` | `MEDIUM` | Production plaintext value contains `localhost`, `127.0.0.1`, or `0.0.0.0` |
| `NON_TLS_IN_PROD` | `MEDIUM` | Production plaintext URL uses `http://` |
| `DEBUG_IN_PROD` | `MEDIUM` | Production `DEBUG` is truthy (`true` / `"true"` / `"1"`) |
| `DEV_NODE_ENV_IN_PROD` | `MEDIUM` | Production `NODE_ENV` is `development` |
| `DEBUG_LOG_LEVEL_IN_PROD` | `MEDIUM` | Production `LOG_LEVEL` is `debug` |
| `TYPE_MISMATCH` | `MEDIUM` | Explicit non-inferred type mismatch across environments |
| `MISSING_IN_ENV` | `LOW` | Key missing in a non-production environment |
| `SECRET_DETECTED` | `INFO` | Secret-classified key masked & HMAC-fingerprinted (notes `sk_live_` prefix flag when present, without revealing value) |
