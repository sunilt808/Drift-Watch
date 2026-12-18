# Test Strategy & Traceability

## Test Pyramid
1. **Unit Tests (`backend/tests/unit/`):** Pure parser, flattener, secret classifier, HMAC/masking, diff matrix, Sync Score, findings rules, and safe patch tests (no database).
2. **Integration Tests (`backend/tests/integration/`):** Supertest + `mongodb-memory-server` covering full project lifecycle, concurrent snapshot versioning, drift/fix contracts, demo seed, and error codes (`400`/`404`/`409`/`413`/`415`/`422`).
3. **Security & Canary Tests (`backend/tests/security/`):**
   - Upload canary secrets (`CANARY`), dump all MongoDB collections, inspect stdout/stderr logs, inspect every API response and `422` parse error, inspect generated fix patches → assert **zero** canary substrings appear anywhere.
   - Serializer fail-closed test ensuring unknown/sensitive fields (`hashKey`, `fingerprint`) are stripped.
   - YAML alias bomb rejected rapidly with `422`.

## Requirement Traceability
| Requirement / ADR | Test File | Assertion |
|---|---|---|
| 3-format parsing + duplicate `.env` warnings + YAML limits | `tests/unit/parsers.test.js` | Comments, quotes, `=`, empty `A=`, duplicate keys warning, malformed JSON/YAML, alias bomb |
| Recursive flattening + `null` vs `""` vs missing | `tests/unit/flatten.test.js` | Nested dot paths, arrays + `.length`, `null` preserved, 2000-key & depth caps |
| Classified secret detection + per-project HMAC + masking | `tests/unit/security.test.js` | Labelled precision/recall, per-project HMAC isolation, mask lengths |
| Matrix diff + golden `42.9%` Sync Score + findings + patch | `tests/unit/engine.test.js` | Matches `sample-data/EXPECTED_RESULTS.md` exactly |
| Full REST API + concurrency + Mongo indexes | `tests/integration/api.test.js` | Happy paths, all status codes, concurrent upload versioning `v1`..`vN`, cascade delete |
| Zero secret leak & serializer allow-list | `tests/security/canary.test.js` | Zero `CANARY` leaks in DB, responses, logs, errors, patches; YAML alias bomb <1s |
