# Data Model & Indexes

## `Project` (`projects` collection)
| Field | Type | Notes |
|---|---|---|
| `name` | `String` | Required, trimmed, unique index |
| `description` | `String` | Optional, defaults to `""` |
| `environments` | `[String]` | Required, unique non-empty strings, length `>= 2` |
| `hashKey` | `String` | Server-only 32-byte hex random secret generated at creation; `select: false`; stripped in `toJSON` |
| `createdAt` / `updatedAt` | `Date` | Managed by Mongoose `timestamps: true` |

## `Snapshot` (`snapshots` collection, insert-only)
| Field | Type | Notes |
|---|---|---|
| `projectId` | `ObjectId` | Ref `Project`, required |
| `environment` | `String` | Required, must belong to `project.environments` |
| `version` | `Number` | Integer `>= 1`, monotonically incremented per `(projectId, environment)` |
| `format` | `String` | Enum `["env", "json", "yaml"]` |
| `entries` | `[Entry]` | Flattened canonical entries (secret values omitted!) |
| `warnings` | `[String]` | Non-fatal ingestion warnings (e.g., duplicate `.env` keys, case collisions) |
| `summary` | `Object` | `{ totalKeys, secretCount, emptyCount, nullCount, warningCount, rulesVersion }` |
| `createdAt` | `Date` | Immutable snapshot timestamp |

### Embedded `Entry` Subdocument
| Field | Type | Notes |
|---|---|---|
| `path` | `String` | Canonical dot/bracket path (e.g., `db.pool.max`, `servers[0]`) |
| `type` | `String` | Enum `["string", "number", "boolean", "null"]` |
| `typeInferred` | `Boolean` | `true` for `.env` entries, `false` for JSON/YAML |
| `classification` | `String` | Enum `["plain", "secret"]` |
| `value` | `Mixed` | Stored **only** when `classification === "plain"` (omitted for secrets) |
| `fingerprint` | `String` | Keyed `HMAC-SHA256` hex stored **only** when `classification === "secret"` (never serialized in API) |
| `preview` | `String` | Length bucket / minimal mask (e.g., `••••`, `sk_l••••f5d4`) for secrets |
| `length` | `Number` | Character length of stringified value |
| `flags` | `Object` | `{ isSecretNamed, hasSecretValuePattern, isHighEntropy, hasLiveKeyPrefix, isLocalhost, isNonTlsHttp, isDebugFlag, isDevNodeEnv, isDebugLogLevel, isEmpty }` |

## Indexes & Concurrency
- **Unique compound index on `Snapshot`:** `{ projectId: 1, environment: 1, version: -1 }` (`unique: true`).
- Version assignment queries the latest `(projectId, environment)` snapshot sorted by `version: -1`, increments `version = latest + 1`, and retries up to 3 times if a concurrent upload triggers Mongo duplicate-key error `11000`.
