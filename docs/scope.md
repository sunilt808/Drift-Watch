# DriftWatch — Scope (MoSCoW)

## MUST (Core MVP)
- Multi-format parsing (`.env`, `.json`, `.yaml`/`.yml`) with structured `ParseError` (no content echo)
- Deterministic recursive flattener (`db.pool.max`, `servers[0]`, `servers.length`) distinguishing `missing`, `null`, and `""`
- Classified secret storage (`plain` vs `secret` via key-name regex, token prefixes, credentials-in-URL, and Shannon entropy)
- Per-project `hashKey` (`select: false`) + `HASH_PEPPER` keyed `HMAC-SHA256` fingerprints, length buckets, and minimal masks
- Union-of-keys **Drift Matrix**, pairwise **Sync Score**, **Findings** rules engine, and safe **Fix Patch** generator
- Express API with Zod validation, multer memory upload (200 KB cap, extension allow-list), central error handler (`400`/`404`/`409`/`413`/`415`/`422`/`500`), serializer allow-lists
- MongoDB persistence (`Project`, versioned `Snapshot` with unique compound index + duplicate-key retry)
- React + Vite frontend with **Load Sample Data** button, upload/paste panel, Drift Matrix, Summary Bar, Findings Panel, Fix Modal, and History Timeline
- Unit, integration, and security canary-leak test suites

## SHOULD
- Matrix search and status filters (*All*, *Drifted only*, *Missing in prod*, *Secrets/risks*), row detail drawer
- Per-environment snapshot history list with warning/entry counts
- Findings jump-to-key interaction and copy/download patch buttons

## COULD
- Docker Compose setup for local MongoDB
- GitHub Actions CI workflow (lint + backend tests + frontend build)

## WON'T (Documented Limitations / Future Roadmap)
- User authentication / RBAC (application binds to `127.0.0.1` for local pre-deploy auditing)
- Live cloud/CI/Git connectors or Vault/KMS secret decryption
- Semantic key-name mapping (`DB_HOST` vs `db.host`) or order-insensitive array diffing
- Severity-weighted global drift index
- TypeScript rewrite
