# DriftWatch — Environment Configuration Drift & Secret Hygiene Detector

[![CI](https://github.com/sunilt808/driftwatch/actions/workflows/ci.yml/badge.svg)](https://github.com/sunilt808/driftwatch/actions/workflows/ci.yml)
![Node](https://img.shields.io/badge/node-22+-green)

> Compare `.env`, `JSON`, and `YAML` application configs across **dev / staging / prod**, inspect drift in a colour + icon matrix, catch risky production settings, and generate safe remediation patches — **without ever storing or returning raw secret values**.

---

## 1. The Problem
"Works in staging, breaks in prod" outages are frequently caused by a missing key, a type mismatch (`"3000"` vs `3000`), a leftover `localhost` / `http://` endpoint, or `DEBUG=true` in production. Because environment files are `.gitignore`d, pull-request reviews never catch configuration drift, and pasting raw files into ad-hoc diff tools risks exposing API keys and database credentials.

**DriftWatch** is a pre-deployment audit tool for application configuration files. It is *not* a Terraform/Vault replacement and does not connect to live cloud infrastructure.

---

## 2. Features & User Workflows
- **CI-Native PR Gate (Primary Prevention Path) & Phased Gemini CI Self-Healer:** Zero-DB CLI (`driftwatch scan --base ... --target ... --contract ... --fail-on high`) with exit codes `0`/`1`/`2` and PR Comment GitHub Action (`.github/workflows/driftwatch-gate.yml`) blocks high-risk drift *before* merge. When CI fails, `.github/workflows/ci-autofix.yml` + `POST /api/projects/:id/ci-heal` redact secrets/PII (including `password=`, `api_key=`, `github_pat_`, Slack `xoxb-`, Google `AIza`, PEM private keys, and JWT/Stripe/AWS tokens) on both inbound logs and all LLM output fields, wrap logs in `UNTRUSTED_CI_LOG_DATA`, compute SHA-256 `promptHash`/`responseHash` audit digests, verify post-heal scores against the resolved actions, and isolate privilege across a 2-job split (`diagnose` read-only, `execute_decision` gated by `HEAL_ALLOW_SAME_REPO_ONLY: "true"`):
  - **Single-Call Artifact Reuse & Safe Default (`shadow`):** `HEAL_PHASE` defaults to `shadow` (RCA comment/artifact only) until explicitly enabled (`reruns` or `pr_only`). The CLI runs Gemini once into `heal-plan.json` and reuses `--from-plan` for formatting and patching.
  - `AUTO_RERUN_FLAKE`: transient network/timeout/`429` flakes rerun automatically up to 2 attempts.
  - `SAFE_AUTOFIX_PR`: allowlisted non-secret fixes (`confidenceScore >= 0.85`, supporting structured nested JSON/YAML paths like `db.host` and optional `--allow-keys` / `patchableKeys`) apply on a clean `autofix/ci-*` branch, re-run lint + tests, and open a human-review PR (never pushing directly to `main`).
  - `COMMENT_TICKET_ONLY`: secrets, IAM/permissions, Terraform/K8s, OOM, or low confidence post an RCA comment/ticket without modifying files.
- **Multi-Format & Kubernetes Parsing:** Ingest `.env`, `.json`, `.yaml`/`.yml`, and Kubernetes `ConfigMap`/`Secret` manifests (`format: "k8s"`, base64 `Secret` values decoded in memory only and forced into HMAC secret storage).
- **Checked-In Contract Files, Org Policy Templates, Aliases & Ignored Keys:** Import `driftwatch.schema.json` or `.env.example`, apply 1-click **Org Policy Baseline Templates** (`Node Microservice Baseline`, `Kubernetes Strict Prod`, `Python ML Inference Worker`), define banned values (`DEBUG=true`, `localhost`), map cross-format key aliases (`db.host → DB_HOST`), and suppress noisy keys/array indices (`ignoredKeys`).
- **Code-to-Config Coverage (`EnvRadar`-style) & Variable Interpolation Check:** Scan source snippets or workspace code directories for `process.env.*`, `const { KEY } = process.env` / `import.meta.env` destructuring, and `os.getenv()` references (stripping `/* ... */` block comments cleanly) to flag keys used in code but missing in `prod`, plus `UNRESOLVED_VAR_REF` detection for undefined `${VAR}` interpolations.
- **Actionable Findings, Expiring Mutes & Audit Trail:** Surface duplicate `.env` / ingestion warnings in UI & API, assign owners (`open` / `acknowledged` / `muted` with `24h` / `7d` / `30d` expiration windows that automatically reopen to `open` when expired), copy GitHub Issue markdown, deduplicate unchanged snapshots optionally via `?dedupe=true` (`contentDigest`), and track every change in MongoDB `AuditEvent`.
- **Background Monitor Scheduler, Retry Backoff & Signed Webhook Alerts:** Built-in background monitor scheduler (`monitorScheduler.js`) evaluates enabled projects on interval and delivers `HMAC-SHA256` signed webhook payloads (`X-DriftWatch-Signature`) with jittered exponential backoff retries (up to 3 attempts), plus live runtime probes (`POST /api/projects/:id/live-compare`).
- **Interactive "What-If" Simulator, Comment-Preserving Patcher & Fix Studio:** Preview Sync Score deltas before deploying, export safe `.env`/`YAML`/`JSON` patches with `<REPLACE_ME>` secret placeholders, and use AST-backed `.env` / `eemeli/yaml` patching (`patchPreserve.js`) in CLI `--apply` to preserve existing comments and untouched keys.
- **Dual Auth Mode (Bearer Token + Local Demo RBAC), Outcome Telemetry & Observability:** Configure `DRIFTWATCH_API_TOKENS` for constant-time Bearer token authentication (`401 UNAUTHORIZED` when missing/invalid, leaving `/api/health` and `/api/ready` open for probes) or use localhost demo headers (`X-DriftWatch-Role: devops | developer | viewer` → `403` on writes for `viewer`). Includes `PATCH /api/projects/:id/ci-heal/:eventId/outcome` accuracy feedback (`rcaAccuracyRate`, `falseFixRate`, `rerunResolveRate`) on `/api/metrics` and the UI Audit Log.

### Core User Workflows
1. **Create a project manually** (`New Project`) **or seed one of 3 sample datasets** (`payments-api`, `auth-gateway`, `ml-inference-worker`, or `Random Sample` rotation).
2. **Upload or paste** `.env` / `.json` / `.yaml` / Kubernetes `ConfigMap`+`Secret` manifests (with optional `?enforce=true` gate blocking and `?dedupe=true` SHA-256 snapshot deduplication).
3. **Import Contracts / Org Policy Templates & Aliases** (`sample-data/driftwatch.schema.json`) or run **Code-to-Config Scan**.
4. **Run Promotion Gate** (`PASSED` / `BLOCKED`) and **Acknowledge / Assign / Temp-Mute** findings.
5. **Simulate fixes, generate safe patches**, re-upload `v2`, compare `v1` vs `v2`, record CI Healer accuracy outcomes, and export the Audit Report.

---

## 3. Technologies Used
| Layer | Stack |
|---|---|
| Frontend | React 18, Vite 6, React Router 7, Lucide icons, plain CSS with CSS variables |
| Backend | Node.js 22+, Express 4, Zod 4, `multer` (memoryStorage), `helmet`, `cors`, `morgan` (metadata-only), `express-rate-limit` |
| Database | MongoDB 8 + Mongoose 9 |
| Parsing | `dotenv` (parse only), `yaml` (eemeli, `maxAliasCount: 25`, `uniqueKeys: true`), native `JSON.parse` |
| Testing | Jest 30 (`jest-environment-node` host-builtin adapter), Supertest 7, `mongodb-memory-server` 12, Vitest 3 + React Testing Library 16 (`jsdom`) |
| Tooling | ESLint 9, Prettier 3, GitHub Actions CI (`ci.yml` + `npm audit --omit=dev`, `driftwatch-gate.yml`, `ci-autofix.yml`), Docker Compose (`mongo` + `full` API/Nginx profile) |
| AI Runtime Integration | Google **Gemini API** (`gemini-2.5-flash` over native `fetch` REST v1beta, strict deterministic fallback + safety gate) |
| AI Development Tool | **CodeZero (`frigga.code0`)** VS Code Extension |

---

## 4. Application Architecture & Security Model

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

- **Strict Layering (`routes → controllers → services → models`):** Controllers never touch Mongoose directly; the pure core engine (`backend/src/parsers`, `backend/src/security`, `backend/src/engine`) has zero Express or MongoDB imports.
- **Classified Fail-Closed Secret Storage:**
  - Non-secret entries store plaintext values.
  - Secret or ambiguous high-entropy entries store **only** a per-project keyed `HMAC-SHA256` fingerprint (`project.hashKey` with `select: false` + server `HASH_PEPPER`), length bucket/minimal mask (`••••f5d4` only when length ≥ 20), and boolean ingestion flags (`isLocalhost`, `isNonTlsHttp`, `isDebugFlag`, `hasLiveKeyPrefix`, etc.).
  - **Fail-closed serializers** allow-list every API response field so `hashKey`, `fingerprint`, and raw secret strings never leave the server.
- **`.env` Type Inference:** Entries from `.env` are flagged `typeInferred: true`; type mismatches (`⚠ Type`) are raised only between explicit typed formats (e.g., `YAML` number `3000` vs `JSON` string `"3000"`).

### Directory Structure
```text
driftwatch/
├── backend/
│   ├── src/          # config, models, routes, controllers, services, parsers, security, engine, serializers, validators, middleware
│   └── tests/        # unit/, integration/, security/ canary tests, fixtures/
├── frontend/
│   └── src/          # api/, components/, pages/, styles/
├── sample-data/      # dev.env, staging.yaml, prod.json, malformed.json, EXPECTED_RESULTS.md
├── docker-compose.yml
└── .github/workflows/ci.yml
```

---

## 5. Setup & Installation

**Prerequisites:** Node.js `22+`, npm `10+`, and either Docker or a local MongoDB instance.

```bash
git clone https://github.com/sunilt808/driftwatch.git
cd driftwatch
cp backend/.env.example backend/.env
# Edit backend/.env and set HASH_PEPPER to a random 32+ character string
docker compose up -d mongo   # or ensure your local mongod service is running on 127.0.0.1:27017
npm run install:all
```

---

## 6. How to Run

```bash
npm run dev          # Starts Express API (http://127.0.0.1:5000) and Vite UI (http://127.0.0.1:5173)
npm test             # Runs backend unit, API integration, and security canary tests
npm run test:frontend # Runs Vitest + React Testing Library component suite
npm run test:all     # Runs both backend (Jest) and frontend (Vitest) test suites
npm run lint         # Runs ESLint across backend and frontend
npm run build        # Builds frontend production bundle
npm run seed         # Seeds default sample project "payments-api" into MongoDB
```

Once running, open `http://127.0.0.1:5173` and click **Load Sample Data (payments-api)** to inspect the matrix immediately.

### CLI CI Gate (Primary Prevention Flow) & Docker Usage
```bash
# Primary CI/local PR gate — exits 0 (pass), 1 (gate blocked), 2 (usage/parse error):
node backend/bin/driftwatch.js scan \
  --base sample-data/staging.yaml \
  --target sample-data/prod.json \
  --contract sample-data/driftwatch.schema.json \
  --fail-on high \
  --format markdown

# Phased Gemini CI Self-Healer (defaults to shadow read-only; supports multi-target & --from-plan reuse):
node backend/bin/driftwatch.js heal \
  --base sample-data/staging.yaml \
  --target sample-data/prod.json \
  --contract sample-data/driftwatch.schema.json \
  --phase shadow \
  --format json > heal-plan.json

node backend/bin/driftwatch.js heal --from-plan heal-plan.json --format markdown

# Optional full-stack containerized launch (Mongo + API + Nginx UI on :8080):
docker compose --profile full up --build
```

### REST API Summary
| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/health` & `/api/ready` & `/api/metrics` | Liveness, Mongo readiness (`200`/`503`), and JSON metrics (intended for localhost/internal scraping) |
| `POST` / `GET` | `/api/projects` | Create or list projects |
| `GET` / `DELETE` | `/api/projects/:id` | Fetch project or cascade-delete project, snapshots, and audit events |
| `PUT` | `/api/projects/:id/policies` | Save key aliases, `ignoredKeys`, Config Contract rules, banned rules, and gate policy |
| `POST` | `/api/projects/:id/contracts/import` | Import `driftwatch.schema.json` or `.env.example` rules |
| `PUT` | `/api/projects/:id/findings/state` | Acknowledge/mute finding and assign owner |
| `GET` | `/api/projects/:id/audit-events` | Paginated MongoDB audit events |
| `POST` / `GET` | `/api/projects/:id/snapshots` | Upload/paste `.env`/JSON/YAML/K8s (supports optional `?enforce=true&baseline=<env>` gate block `422`) or paginated history |
| `GET` | `/api/projects/:id/snapshots/compare` | Compare two versions (`?environment&from&to`) |
| `GET` | `/api/projects/:id/drift` | Compute Drift Matrix, Sync Scores, Contract/Banned violations, and Findings |
| `GET` | `/api/projects/:id/fix` | Generate safe remediation patch (`?target&baseline&format`) |
| `POST` | `/api/projects/:id/gate` | Evaluate Promotion Gate & record audit event |
| `POST` | `/api/projects/:id/ci-heal` | Run scrubbed Gemini CI root-cause analysis & verified non-secret heal plan |
| `PATCH` | `/api/projects/:id/ci-heal/:eventId/outcome` | Record CI Healer accuracy feedback (`accurate`, `false_positive`, `pr_merged`, `rerun_resolved`) |
| `POST` | `/api/projects/:id/simulate` | Simulate "What-If" Sync Score impact |
| `POST` | `/api/projects/:id/code-scan` | Run Code-to-Config coverage scan |
| `PUT` / `POST` | `/api/projects/:id/monitor` & `/monitor/run` | Configure and run drift monitor with HMAC-signed alert payload (exponential backoff retry) |
| `POST` | `/api/projects/:id/live-compare` | Compare runtime env metadata/hashes against latest snapshot |
| `GET` | `/api/projects/:id/report` | Export sanitized Markdown Pre-Deployment Audit Report |
| `GET` / `POST` | `/api/demo/datasets` & `/api/demo/seed` | List 3 sample datasets (`payments-api`, `auth-gateway`, `ml-inference-worker`) or seed a named / random dataset |

---

## 7. Screenshots & Demonstration
> *Add screenshots and/or demo GIF captured from the running application before final submission:*
- Project List & Load Sample Data view
- Drift Matrix (`payments-api` showing `42.9%` `prod vs staging` Sync Score)
- Findings Panel & Safe Fix Patch Modal (`<REPLACE_ME>` placeholders)
- Snapshot upload validation (`422` parse error without secret echo)

---

## 8. Testing & Bugs Fixed
- **Backend Automated Test Suite (`npm run test:coverage`):** **10 suites, 64 tests passing** (`89.35%` statements, `94.63%` functions, `89.77%` lines):
  - Pure parser & flattener edge cases (`.env` comments/quotes/duplicates with line-override warnings/empty `A=`, BOM/CRLF, YAML anchors & alias bomb rejection `<1s`, K8s `ConfigMap`+`Secret` with strict base64 validation & multi-doc `stringData`, `null` preservation, 2,000-key & 12-depth caps)
  - Secret classifier precision/recall (`>= 95%` on 60-row corpus), per-project HMAC isolation, secret reuse, live-prefix detection, `UNRESOLVED_VAR_REF` interpolation checks, and golden `42.9%` Sync Score assertion
  - DevOps Contracts (`patchableKeys` allowlist), banned rules, alias canonicalization, `ignoredKeys` noise filtering, Code-to-Config AST destructuring & `/* */` block-comment-safe coverage, Promotion Gate (`PASSED`/`BLOCKED`), What-If Simulation, and 1,500-key `<1s` performance tests
  - CLI `--help` completeness, exit codes (`0`/`1`/`2`), default `shadow` guard, `--from-plan` reuse, `--allow-keys`, structured nested path writes (`db.host`, `servers[0].url`, prototype-pollution block), comment-preserving `.env` & `eemeli/yaml` AST patching (`patchPreserve.js`), multi-target `heal` coverage, and workflow YAML security assertions (`.github/workflows/ci-autofix.yml`)
  - AI CI Self-Healer redaction canaries (`password=`, `api_key=`, `github_pat_`, `xoxb-`, `AIza`, PEM private keys across logs + all Gemini output fields), `UNTRUSTED_CI_LOG_DATA` prompt-injection isolation, `confidenceScore < 0.85` / infra blocks, and post-heal simulation verification over resolved Gemini actions
  - API integration & concurrency tests (`400`/`401` Bearer token guard/`403` viewer RBAC deny/`404`/`409`/`413`/`415`/`422` optional `?enforce=true` upload gate block), multi-dataset demo catalog & random rotation, `?dedupe=true` snapshot deduplication (`200`), expiring finding mutes auto-reopening, monitor scheduler ticks, webhook exponential backoff retry attempts, CI Healer outcome accuracy feedback (`PATCH /ci-heal/:eventId/outcome`), compound unique index verification, parallel uploads producing `v1`, `v2`, `v3`, and escaped Markdown export
  - Security canary tests verifying zero `CANARY` leaks in MongoDB collections (`projects`, `snapshots`, `auditevents`), API responses, `422` errors, CLI outputs, fix patches, and captured `stdout`/`stderr`
- **Frontend Component Test Suite (`npm run test:frontend`):** **1 test file, 6 Vitest + React Testing Library tests passing** covering `ProjectListPage` (manual creation + random/preset dataset selector), `FindingsPanel` (expiring mutes + `MUTE EXPIRED` badge), `ContractsAliasesPanel` (Org Policy Templates), `UploadPanel` (`enforce` + `dedupe`), `CommandPalette` / `MatrixDrawer`, and `HistoryTimeline` (1-click CI Heal outcome tracking).
- **Production Dependency Audit (`npm audit --omit=dev`):** Upgraded `mongoose@^9`, `zod@^4`, and `react-router-dom@^7` with **0 vulnerabilities** across both `backend` and `frontend` production dependencies.
- **Notable Bugs Caught & Fixed:**
  1. Missing `/i` flag on `SECRET_KEY_RE` caused uppercase `.env` keys (`JWT_SECRET`, `STRIPE_API_KEY`) to miss key-name classification (`recall = 0.5`); fixed and locked with regression tests.
  2. CORS origin denial raised a generic `Error` (returning `500`) instead of `AppError(403, 'CORS_DENIED', ...)`; updated to return `403`.
  3. Canary leak test matched the English word `"fingerprint"` in informational prose rather than checking serialized JSON property keys (`"fingerprint":`); updated to recursive key inspection.
  4. Hardened CI Self-Healer & CLI against LLM output secret leaks (`proposedActions[].reason`), stale deterministic verification simulation, multi-call Gemini redundancy (`--from-plan` reuse), untrusted fork PR checkout tokens (2-job read-only/same-repo split + `shadow` default), skipped nested keys, and single-target truncation.
  5. Added Jest `HostBuiltinsNodeEnvironment` + Mongoose `runtimeAdapters: { os }` for clean `mongodb` v7 BSON handshake across Jest VM contexts.
  6. Fixed an infinite `useEffect` render loop in `HistoryTimeline.jsx` uncovered by Vitest (`initialSnapshots = []` inline default array reference + state setter calls when `comparableEnvs` was empty).

---

## 9. AI Development Experience — Code0 (`frigga.code0`)
> *Complete this section after running and verifying your 3–5 CodeZero (`frigga.code0`) tasks in VS Code (see your untracked local walkthrough in `tmp/CODE0_WALKTHROUGH.md`):*

- **Workflow:** {{2–3 sentences describing how you used CodeZero (`frigga.code0`) in VS Code and how you independently verified every change before committing.}}

| # | Task | Category | How CodeZero Helped | What I Independently Verified / Changed | Outcome |
|---|---|---|---|---|---|
| 1 | {{Task 1}} | {{Category}} | {{}} | {{}} | {{}} |
| 2 | {{Task 2}} | {{Category}} | {{}} | {{}} | {{}} |
| 3 | {{Task 3}} | {{Category}} | {{}} | {{}} | {{}} |
| 4 | {{Task 4}} | {{Category}} | {{}} | {{}} | {{}} |
| 5 | {{Task 5}} | {{Category}} | {{}} | {{}} | {{}} |

---

## 10. Known Limitations & Security Boundaries
- **Optional Token Auth vs Local-Demo RBAC:** When `DRIFTWATCH_API_TOKENS` is unset, role enforcement uses localhost header-trust demo headers (`X-DriftWatch-Role: devops | developer | viewer`, `X-DriftWatch-Actor`) rather than SSO cookies — set `DRIFTWATCH_API_TOKENS` (and bind to `127.0.0.1` or terminate TLS behind a gateway) before exposing beyond localhost. Health/readiness probes (`/api/health`, `/api/ready`) stay open while `/api/metrics`, `/api/projects`, and `/api/demo` enforce Bearer tokens when configured.
- Audits uploaded/pasted config files (plus optional opt-in live runtime hash probes via `/live-compare`) rather than connecting directly to remote cloud Secret Manager / KMS APIs.
- Heuristic secret classification can still produce occasional false positives or false negatives on unconventional key names and short custom strings.
- If **both** MongoDB snapshots and server keys (`HASH_PEPPER` + `Project.hashKey`) leak together, low-entropy secrets remain vulnerable to offline guessing.
- V8 JavaScript strings and buffers in request memory cannot be deterministically zero-wiped before garbage collection.
- Arrays are indexed (`servers[0]`); add noisy paths to **Ignored Keys** (`ignoredKeys`) or define cross-format mappings in **Contracts & Aliases** to suppress unwanted noise.
- Snapshot and audit queries are bounded by Zod pagination defaults (`limit` max `50`), though drift matrix evaluation operates in memory per snapshot (~2,000 keys cap per file).
- CI auto-healing only auto-opens PRs (`SAFE_AUTOFIX_PR`) for high-confidence, allowlisted non-secret config edits after sandbox lint + test verification; secrets, IAM/permissions, Terraform/K8s, and OOM failures strictly produce diagnosis comments (`COMMENT_TICKET_ONLY`).

---

## 11. Author
**Sunil T** — Built for the Frigga Cloud Labs Software Developer Intern Technical Assessment.
