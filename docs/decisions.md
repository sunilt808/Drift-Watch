# Architecture Decision Records (ADRs)

| # | Topic | Decision | Rationale |
|---|---|---|---|
| D1 | Secret storage | **Classified storage, fail-closed.** Non-secret -> plaintext; secret/ambiguous -> keyed HMAC-SHA256 fingerprint + length bucket + tiny mask; **never plaintext secrets**. | Plain SHA-256 is brute-forceable on low-entropy values; HMAC-all breaks readable diffs and fix proposals; metadata-only cannot detect whether two secrets differ. |
| D2 | HMAC key | **Per-project random `hashKey`** generated at creation (`select: false`, never serialized) combined with server env `HASH_PEPPER`. | Prevents cross-project correlation of identical secret values. |
| D3 | Ambiguous values | **Treat as secret** (fail closed). | A false negative risks storing a secret in plaintext; a false positive only masks a long random string. |
| D4 | YAML parser | **`yaml` (eemeli)** with `maxAliasCount: 25`, custom tags disabled, duplicate keys rejected, single-document only. | YAML 1.2 compliant, structured line/col errors, explicit protection against alias bombs. |
| D5 | `.env` parser | **`dotenv.parse` only** + line scanner for duplicate-key warnings. | Never mutates `process.env`; preserves empty `KEY=` as `""`. |
| D6 | Types in `.env` | **Strings marked `typeInferred: true`.** Type mismatch raised only when both compared entries are non-inferred typed formats. | Prevents false type-mismatch noise when comparing `.env` against JSON/YAML (`DB_PORT=27017` vs `27017`), while still catching JSON vs YAML mismatches (`"3000"` vs `3000`). |
| D7 | Arrays | **Indexed (`servers[0]`) + `.length` marker.** | Deterministic, flat, and easy to reason about (reordering shows as diff; documented limitation). |
| D8 | Scoring | **Two metrics:** (a) pairwise **Sync Score** (`1` identical, `0.5` same/compatible type different value, `0` missing or non-inferred type mismatch across all union keys `U`), and (b) **Findings counts by severity**. | Matches `sample-data/EXPECTED_RESULTS.md` (`6.0 / 14 = 42.9%` for `prod` vs `staging`) and keeps percentages grounded in concrete counts. |
| D9 | Diff timing | **On-demand** from latest snapshot per environment; persist snapshot entries + summary only. | Eliminates stale cached findings whenever a new snapshot version arrives. |
| D10 | Validation | **Zod** request schemas + startup env validation. | Single source of truth for request validation and API documentation. |
| D11 | Upload | **`multer` memoryStorage**, 200 KB cap, extension allow-list (`.env`, `.json`, `.yaml`, `.yml`), ignore `Content-Type`, plus paste-text JSON endpoint. | Raw secret-bearing files never touch disk. |
| D12 | Fix patch | **Placeholders (`<REPLACE_ME>`) for secrets**; non-secret baseline values emitted as proposals; conflicts commented only. | Safe remediation without exposing secrets across environments. |
| D13 | Language | **JavaScript** (Node 22+ CommonJS backend, React Vite ESM frontend). | Fast iteration with JSDoc types and zero build-step friction in Jest. |
| D14 | UI styling | **Plain CSS + CSS variables** (no heavy component framework). | Zero lock-in, accessible contrast, full control over sticky matrix layout. |
| D15 | Auth | **Out of scope**; bind backend to `127.0.0.1` and document as a limitation. | Focuses sprint budget on core engine, security hygiene, and tests. |
| D16 | Test DB | **`mongodb-memory-server`** for integration and security tests. | Fast, isolated, zero external DB setup required for `npm test`. |
