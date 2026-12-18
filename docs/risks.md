# Risk Register

| Risk | Owner | Mitigation |
|---|---|---|
| Raw secret leaked in DB, response, logs, or 422 parse errors | SE / QA | Classified ingestion drops raw secret strings before DB write; serializer allow-lists strip internal fields; request logger omits bodies; canary leak tests fail CI on any substring match |
| YAML alias bomb or oversized upload DoS | SE / DEV | 200 KB byte cap in multer + paste handler; `maxAliasCount: 25`; 2,000-key and 12-level depth caps in flattener |
| Concurrent uploads colliding on snapshot version | DEV | Compound unique index `{ projectId: 1, environment: 1, version: -1 }` with duplicate-key retry loop (max 3 attempts) |
| False type mismatches from `.env` string-only values | DA / DEV | Mark `.env` entries `typeInferred: true`; raise `type-mismatch` only when both compared entries are explicitly typed (`!typeInferred`) |
| `mongodb-memory-server` binary download flakiness in tests | DO | Verify download once during local setup and cache binary in GitHub Actions |
| UI matrix unreadable at narrow viewports | DEV | Sticky key column, horizontal scroll container, and icon + text + colour status cells |
