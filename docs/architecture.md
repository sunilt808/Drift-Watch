# Architecture & Layering

## Layering Rule
`routes → controllers → services → models` with a **pure-JavaScript core engine** (`parsers/`, `engine/`, `security/`):

- **Routes + Validators (`routes/`, `validators/`):** Bind HTTP routes, run upload middleware, and validate params/query/body using Zod schemas.
- **Controllers (`controllers/`):** Translate HTTP inputs into service calls and format responses through explicit serializer allow-lists. Never import Mongoose models directly.
- **Services (`services/`):** Coordinate persistence, per-project `hashKey` retrieval, snapshot versioning retries, and calls into the pure core engine.
- **Core Engine (`parsers/`, `engine/`, `security/`):** Pure functions with **zero** Express, filesystem, or Mongoose dependencies—fast, deterministic, and unit-tested in isolation.
- **Serializers (`serializers/`):** Explicit allow-list mappers ensuring internal fields (`hashKey`, `fingerprint`, `_id`, `__v`) never leak to HTTP responses.

## Component Architecture
```mermaid
flowchart LR
  UI[React + Vite Frontend] -- HTTP / JSON --> R[Express Routes + Zod]
  R --> C[Controllers]
  C --> S[Services]
  S --> P[Parsers + Flattener]:::pure
  S --> SEC[Classifier + HMAC + Mask]:::pure
  S --> E[Diff + Score + Findings + Patch]:::pure
  S --> DB[(MongoDB: projects, snapshots)]
  C --> SER[Allow-list Serializers]
  SER --> UI
  classDef pure fill:#e8f5e9,stroke:#2e7d32,color:#1b5e20
```

## Snapshot Upload & Drift Data Flow
```mermaid
sequenceDiagram
  participant UI as React UI
  participant API as Express API
  participant SEC as Security / Classifier
  participant ENG as Pure Engine
  participant DB as MongoDB

  UI->>API: POST /api/projects/:id/snapshots (file or text)
  API->>ENG: parse(raw, format) + flatten()
  API->>SEC: classify() + HMAC(projectKey+pepper, path:value) + mask()
  Note over API,SEC: Drop raw buffer & plaintext secrets from memory
  API->>DB: Insert immutable Snapshot (version N+1, unique index + retry)
  API-->>UI: 201 Snapshot summary (allow-listed fields only)
  UI->>API: GET /api/projects/:id/drift
  API->>DB: Load latest Snapshot per environment
  API->>ENG: diffMatrix() + syncScores() + evaluateRules()
  API-->>UI: 200 Matrix, Scores, Findings (no secret plaintext/fingerprints)
```

## Directory Layout
```text
driftwatch/
├── backend/
│   ├── src/
│   │   ├── config/        # Zod-validated env config & DB connector
│   │   ├── models/        # Project & Snapshot Mongoose schemas
│   │   ├── routes/        # Express route definitions
│   │   ├── controllers/   # HTTP request/response orchestration
│   │   ├── services/      # Business workflows & versioning
│   │   ├── parsers/       # .env, JSON, YAML parsers + recursive flattener
│   │   ├── security/      # Classifier, entropy, HMAC-SHA256, masker
│   │   ├── engine/        # Diff matrix, Sync Score, findings rules, patch generator
│   │   ├── serializers/   # Fail-closed response allow-list mappers
│   │   ├── validators/    # Zod request/env schemas
│   │   ├── middleware/    # multer memory upload, error handler, logger
│   │   └── utils/         # AppError, ParseError, constants
│   └── tests/
│       ├── unit/          # Pure parser, flattener, security & engine tests
│       ├── integration/   # Supertest + mongodb-memory-server API tests
│       ├── security/      # Canary leak, fail-closed serializer & DoS tests
│       └── fixtures/      # Edge-case .env, YAML, JSON, alias bomb, binary fixtures
├── frontend/
│   └── src/
│       ├── api/           # Fetch wrapper & typed ApiError
│       ├── components/    # UploadPanel, SummaryBar, DriftMatrix, FindingsPanel, FixModal, HistoryTimeline
│       ├── pages/         # ProjectListPage, ProjectDetailPage
│       ├── hooks/         # Async data/state hooks
│       └── styles/        # CSS variables & layout/component stylesheets
├── docs/                  # Architecture, ADRs, API, security, scoring, test docs
└── sample-data/           # Golden 3-format sample configs + EXPECTED_RESULTS.md
```
