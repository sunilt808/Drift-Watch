# Golden dataset — expected results

Files: `dev.env` (strings), `staging.yaml` (typed), `prod.json` (typed), `malformed.json` (must be rejected, must NOT echo its canary).
Secrets are fake canaries containing the word `CANARY`: the tests must assert none of them appears in MongoDB, logs, error bodies or API responses.

## Matrix (3 envs, 14 distinct keys)
| Status | Count | Keys |
|---|---|---|
| Same everywhere | 1 | DB_PORT |
| Value differs | 9 | NODE_ENV, DEBUG, LOG_LEVEL, DB_HOST, DB_POOL_MAX (dev=10, stg/prod=20), REDIS_URL, JWT_SECRET (secret), STRIPE_API_KEY (secret), API_BASE_URL |
| Type mismatch | 1 | PORT (staging number 3000 vs prod string "3000"; dev is .env so type is inferred, no mismatch raised on dev) |
| Missing in ≥1 env | 3 | FEATURE_NEW_CHECKOUT (missing in prod), REDIS_TIMEOUT_MS (missing in dev & prod), STRIPE_WEBHOOK_SECRET (missing in dev & prod) |

## Sync Score prod vs staging (weights 1 / 0.5 / 0)
Union = 14 keys · identical (DB_PORT, DB_POOL_MAX) = 2 × 1.0 · same type different value (NODE_ENV, DEBUG, LOG_LEVEL, DB_HOST, REDIS_URL, JWT_SECRET, STRIPE_API_KEY, API_BASE_URL) = 8 × 0.5 = 4.0 · PORT mismatch + 3 missing = 0
**Sum = 6.0 → 6.0 / 14 = 42.9 %** ← unit/integration tests assert this exact value.

## Expected findings for `prod`
| Severity | Finding | Key |
|---|---|---|
| HIGH | Key present in baseline/other env, missing in prod | STRIPE_WEBHOOK_SECRET, REDIS_TIMEOUT_MS, FEATURE_NEW_CHECKOUT |
| MEDIUM | localhost in prod | REDIS_URL |
| MEDIUM | non-TLS http:// in prod | API_BASE_URL |
| MEDIUM | DEBUG=true in prod | DEBUG |
| MEDIUM | LOG_LEVEL=debug in prod | LOG_LEVEL |
| MEDIUM | Type mismatch staging vs prod | PORT |
| INFO | Secret-like values (masked, never shown) | JWT_SECRET, STRIPE_API_KEY (+ `sk_live_` prefix flagged) |

## Parser edge-case mini fixtures (created in `backend/tests/fixtures/`)
`empty-values.env` (`A=`, `B=""`, `C` absent) · `duplicates.env` (`X=1`/`X=2` → warning) · `comments.env` (`K=v # c`, `Q="a#b"`) · `nested.yaml` (maps, lists, null, anchors) · `alias-bomb.yaml` (must reject fast) · `binary.exe` (415).
