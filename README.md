# DriftWatch — Catch Config Mistakes & Secret Leaks Before Production

**Stop broken deployments before they happen.** Every week, teams ship outages caused by a single wrong environment variable (`DEBUG=true` in production, a `localhost` URL left in staging, or an expired API key).

**DriftWatch** compares configuration files across `dev`, `staging`, and `prod` (`.env`, JSON, YAML, and Kubernetes), computes a plain-English **Sync Score** (`0–100%`), flags security hazards, generates safe patches, and automatically blocks bad pull requests in CI — **without ever storing, logging, or exposing your raw passwords or API keys.**

> **Security Guarantee:** Secrets are immediately converted into one-way cryptographic fingerprints (`HMAC-SHA256`) and masked in the UI (`••••9e7b`). Drift comparison, rotation tracking, and rollback work cleanly without plaintext secrets.

### In 60 Seconds (For Reviewers & Recruiters)

| | What It Means |
| :--- | :--- |
| **Problem Solved** | Eliminates "worked in staging, crashed in prod" outages and accidental secret leaks across config formats. |
| **Tech Stack** | **MERN** (`MongoDB`, `Express 4`, `React 18 + Vite`, `Node.js 22`), Zod 4, Docker, & GitHub Actions CLI Gate (`driftwatch`). |
| **How It Works** | **1.** Upload or CLI-push configs → **2.** Inspect visual Parity Matrix, Trends & Findings → **3.** Export `<REPLACE_ME>` fix patches or fail bad PRs in CI. |
| **Quality & CI** | **`90/90` backend tests** (`92.11%` coverage) · **`23/23` UI tests** · **`0` prod vulnerabilities** · [Live GitHub Actions CI Passing](https://github.com/sunilt808/Drift-Watch/actions/runs/50513570363). |

| Dashboard Cockpit (`payments-api` @ `42.9%`) | Actionable Findings Triage Board |
| :---: | :---: |
| ![Workspace Cockpit](screenshots/03-cockpit.png) | ![Triage Board](screenshots/08-triage-board.png) |

**Quick Navigation:** [Features](#project-description--features) · [Tech & Architecture](#technologies-used--application-architecture) · [Setup & Run](#installation--execution-instructions) · [Full Walkthrough & CLI](#screenshots--short-demonstration) · [Tests & Limits](#testing--known-limitations) · [Code0 Experience](#code0-usage-experience-35-development-activities)

---

## Project Description & Features

Production outages and security incidents frequently happen when staging and production configurations drift out of sync (missing keys, `DEBUG=true` left enabled, localhost URIs shipped to prod, unrotated or reused secrets, or unsafe YAML/Kubernetes patches). DriftWatch closes this gap both in the interactive control-plane UI and directly inside CI/CD pipelines.

| Area | Implemented Features |
| :--- | :--- |
| **Parsers & Security** | Multi-format parsing (`.env`, JSON, YAML, Kubernetes `ConfigMap`/`Secret` with `data`, `stringData`, `binaryData`). Content-sniffed multi-document Kubernetes detection shared by CLI and API upload (`422` fail-closed on malformed `Secret` with zero content echo). Shared prototype-pollution-safe path setters and comment/format-preserving patch writers. |
| **Drift, Rules & Simulation** | Key-by-key alignment (`IDENTICAL`, `DIFF_VALUE`, `TYPE_MISMATCH`, `MISSING_IN_ENV`, `IGNORED`), canonical alias mapping, normalized Sync Score (`42.9%` on the golden `payments-api` fixture), checked-in contract validation (`driftwatch.schema.json` / `.env.example`), banned key/value rules, and non-persisted what-if `simulateFixImpact` (including adopted-secret equivalence). |
| **Continuous CI & DevOps (`F2`, `F8`)** | CLI `driftwatch scan` (`exit 0/1/2` gate), `driftwatch push` with project-scoped `DRIFTWATCH_INGEST_TOKENS`, root composite GitHub Action (`action.yml`), PR gate workflow (`.github/workflows/driftwatch-gate.yml`), and idempotent pre-commit installer (`driftwatch install-hook`). |
| **Live Stream, Trends & Hygiene (`F1`, `F3`, `F4`, `F5`)** | In-process allow-listed `eventBus` streaming SSE over `GET /api/projects/:id/events` + live UI auto-refresh pill; `ScoreSample` time-series + `/trends` & `/kpis` Cockpit KPI cards/sparkline; fingerprint-only Secret Rotation & Age Tracker (`STALE_SECRET`, `NEVER_ROTATED_SINCE_FIRST_SEEN`, `REUSED_SECRET`); Config Time Machine key history & sanitized `<REPLACE_ME>` rollback preview in `MatrixDrawer`, plus local `driftwatch history`. |
| **CI Failure Auto-Heal & Guardrails** | Deterministic log triage + optional Gemini RCA behind central regex & high-entropy secret scrubbing (`heal.js`), guardrailed phases (`shadow` default, `reruns`, `pr_only`), UTF-8/UTF-16LE plan handling (`--plan-out` / `--from-plan`), and SHA-pinned `.github/workflows/ci-autofix.yml` with `allow-autofix` label gate. |
| **Enterprise Hybrid UI (`frontend/`)** | Light-default **Enterprise Hybrid Control Plane** (`#131722` indigo-graphite rail, `#F3F5FA` canvas, `#FFFFFF` cards) + Warm Carbon dark toggle (`driftwatch_theme_v2`). Includes interactive **Cockpit** (`EnvironmentTopology`, `TelemetryCharts` + Ops KPIs + Sync Trend SVG), **Live SSE** auto-refresh pill, session-scoped Bearer token unlock UI when `authMode=token`, **Quick Diff Sandbox** (`/sandbox`), split-pane **Explorer** + **Config Time Machine** drawer, **Triage Board**, **Fix Studio**, **Gate & Heal**, and **Integrations & Ops**. |
| **API Docs & Live Demo (`F7`, `F9`)** | OpenAPI 3.1.0 spec (`GET /api/openapi.json`) + CSP-safe static reference (`GET /api/docs`) enforced by a 100% route-coverage test, plus scripted `npm run demo:live` / `npm run demo:reset` walkthroughs (disabled in `NODE_ENV=production`). |

---

## Technologies Used & Application Architecture

### Technologies Used

| Layer | Technologies & Packages |
| :--- | :--- |
| **Database (MongoDB)** | MongoDB 7+, `mongoose ^9.13.6`, `mongodb-memory-server ^12.1.0` (isolated integration tests) |
| **Backend (Node.js & Express)** | Node.js `>=22.0.0`, `express ^4.21.2`, `zod ^4.6.7`, `helmet ^8.0.0`, `cors ^2.8.5`, `express-rate-limit ^7.5.0`, `multer ^2.5.0`, `morgan ^1.10.0`, `yaml ^2.7.0`, `dotenv ^16.4.7` |
| **Frontend (React & Vite)** | `react ^18.3.1`, `react-dom ^18.3.1`, `react-router-dom ^7.18.8`, `vite ^6.1.0`, `lucide-react ^0.475.0`, `zod ^4.6.7` |
| **Testing & Quality** | `jest ^30.5.2`, `supertest ^7.0.0`, `vitest ^3.2.7`, `@testing-library/react ^16.3.3`, `@testing-library/user-event ^14.6.15`, `eslint ^9.20.1`, `prettier ^3.5.1` |
| **DevOps, CI & Docs** | Docker Compose & non-root Dockerfiles / Nginx (`frontend/nginx.conf`), GitHub Actions (`ci.yml`, `driftwatch-gate.yml`, `ci-autofix.yml`, `example-push.yml`), composite `action.yml`, OpenAPI 3.1 (`/api/docs`), optional `GEMINI_API_KEY` integration |

### Application Architecture

```mermaid
flowchart LR
  CI[CI / CLI: scan · push · heal] -- Scoped Bearer / Ingest Token --> API[Express 4 API + OpenAPI /api/docs]
  UI[React 18 + Vite UI] -- REST + RBAC --> API
  API --> MW[Rate Limits · Helmet · Zod 4 Validation · RBAC]
  MW --> SVC[Services: snapshot · drift · trends · ciHeal]
  SVC --> ENG[Pure Engine & Parsers: diff · score · rules · rotation · history · kpis · heal]
  SVC --> DB[(MongoDB: projects · snapshots · auditevents · scoresamples)]
  SVC --> BUS[In-Process EventBus]
  BUS -- SSE /api/projects/:id/events --> UI
  SVC -- Signed HMAC Webhook --> HOOK[Slack / Webhook Receiver]
```

* **Pure engine isolation:** `backend/src/engine/*`, `backend/src/parsers/*`, and `backend/src/security/*` contain zero Express or Mongoose imports, keeping math, redaction, parsing, and policy rules trivially unit-testable.
* **Single-load drift pipeline:** `computeProjectDriftInternal` in `backend/src/services/driftService.js` computes matrix, findings, and rotation hygiene once and is shared cleanly across `/drift`, Promotion Gate, and CI Heal diagnosis.

---

## Installation & Execution Instructions

### Prerequisites
* **Node.js 22+** and **npm 10+**
* **MongoDB 7+** locally or via Docker (`docker compose up -d mongo`)

### 1. Configure & Install

```bash
cp backend/.env.example backend/.env
# Edit backend/.env and set HASH_PEPPER to a random string (>= 32 chars)
npm run install:all
```

*(Alternatively install each package individually with `npm install`, `npm --prefix backend install`, and `npm --prefix frontend install`.)*

### 2. Run Locally (Development)

```bash
# Starts Express API (:5000) + Vite React UI (:5173)
npm run dev

# Optional: Seed the golden payments-api sample workspace into MongoDB
npm run seed
```

* **Frontend UI:** `http://127.0.0.1:5173` (Quick Diff Sandbox also at `http://127.0.0.1:5173/sandbox`)
* **API Health:** `http://127.0.0.1:5000/api/health`
* **API Reference (OpenAPI):** `http://127.0.0.1:5000/api/docs` (spec at `/api/openapi.json`)

### 3. Production Build & Verify in 30 Seconds

```bash
# Build Vite production bundle (frontend/dist)
npm run build

# End-to-end API smoke verification (seeds payments-api, asserts 42.9% sync & BLOCKED gate)
npm run smoke

# Watch scripted live API replay (dev/test only; disabled when NODE_ENV=production)
npm run demo:live
```

---

## Environment Variables (`backend/.env.example`)

| Variable | Default / Example | Purpose |
| :--- | :--- | :--- |
| `NODE_ENV` | `development` | Runtime mode (`production` enforces `DRIFTWATCH_API_TOKENS` at startup; exits `1` if missing) |
| `HOST` | `127.0.0.1` | Server bind interface |
| `PORT` | `5000` | Express HTTP port |
| `MONGO_URI` | `mongodb://127.0.0.1:27017/driftwatch` | MongoDB connection URI (or `MONGO_PORT=27018` for Compose host mapping) |
| `HASH_PEPPER` | *Required (>= 32 chars)* | Secret server pepper for per-project HMAC-SHA256 secret fingerprinting |
| `CORS_ORIGIN` | `http://127.0.0.1:5173,http://localhost:5173` | Allowed browser origins |
| `TRUST_PROXY` | `0` (dev/test) · `1` (`production`) | Express `trust proxy` hop count for `express-rate-limit` behind Nginx/Docker/ALB |
| `GEMINI_API_KEY` | *(optional)* | Enables Gemini LLM augmentation for CI Auto-Heal on already-scrubbed logs |
| `GEMINI_MODEL` | `gemini-2.5-flash` | Gemini model ID for `ciHealService` |
| `DRIFTWATCH_API_TOKENS` | `tok:devops:ci-runner,tok2:viewer:auditor` | Comma-separated `token:role:actor` or JSON array for Bearer RBAC |
| `DRIFTWATCH_INGEST_TOKENS` | `ingest_tok:<projectId>:github-actions` | Scoped CI tokens allowed **only** on `POST /api/projects/:id/snapshots` |

---

## CLI Reference (`driftwatch`)

Available via `node backend/bin/driftwatch.js` (or `npx driftwatch` after linking `backend/`):

```text
Usage:
  driftwatch scan --base <file> --target <file...> [--contract <schema.json|.env.example>] [--fail-on high|medium|low|none] [--format table|json|markdown] [--code <dir>] [--help]
  driftwatch heal --base <file> --target <file...> [--contract <schema.json|.env.example>] [--log <file>] [--phase shadow|reruns|pr_only] [--from-plan <heal-plan.json>] [--plan-out <heal-plan.json>] [--allow-keys <k1,k2>] [--apply] [--out <file>] [--format table|json|markdown] [--help]
  driftwatch push --project <id> --env <name> --file <path> --server <url> [--token-env DRIFTWATCH_TOKEN] [--baseline <env>] [--enforce] [--no-dedupe] [--insecure] [--format table|json] [--help]
  driftwatch history --file-a <path> --file-b <path> [--format table|json] [--help]
  driftwatch install-hook [--dir <repoDir>] [--force] [--help]
```

**Exit codes:** `0` = passed / synced / pushed · `1` = gate or `--fail-on` / `--enforce` blocked · `2` = usage, file, parse, or network error.

```bash
# Example: Golden payments-api CI gate (exits 1 at 42.9% Sync Score, 15 findings)
node backend/bin/driftwatch.js scan \
  --base sample-data/staging.yaml \
  --target sample-data/prod.json \
  --contract sample-data/driftwatch.schema.json \
  --fail-on high \
  --format markdown

# Example: CI Auto-Heal safe two-step workflow (UTF-8 plan export, then render/apply without re-calling LLM)
node backend/bin/driftwatch.js heal \
  --base sample-data/staging.yaml \
  --target sample-data/prod.json \
  --contract sample-data/driftwatch.schema.json \
  --phase shadow \
  --format json \
  --plan-out tmp/heal-plan.json

node backend/bin/driftwatch.js heal --from-plan tmp/heal-plan.json --format markdown
```

---

## Security, RBAC & Rate Limits

* **Fail-Closed Auth in Production:** When `NODE_ENV=production`, startup refuses to boot if `DRIFTWATCH_API_TOKENS` is empty. Local-demo `X-DriftWatch-Role` header fallback is permitted **only** in `development`/`test`.
* **Least-Privilege Tokens:**
  * API roles: `viewer` (read-only), `developer` (snapshots, drift, fixes, rules), `devops` (gate overrides, project delete, monitor/heal).
  * Scoped CI ingest (`DRIFTWATCH_INGEST_TOKENS`): verified with `crypto.timingSafeEqual`; strictly limited to `POST /api/projects/:id/snapshots` for its bound project (`403 FORBIDDEN` on every other route).
* **Bounded Rate Limits (`backend/src/middleware/upload.js`):**
  * General API: `200 req/min` (`10000` in `test`)
  * Heavy compute (`/drift`, `/report`, `/compare`, `/simulate`, `/fix`, `/gate`, `/code-scan`, `/monitor`, `/ci-heal`, `/live-compare`): `60 req/min` (`5000` in `test`)
  * Snapshot uploads: `60 req/min` (`1000` in `test`), `200 KB` max upload size (`MAX_UPLOAD_BYTES`)
* **Bounded SSE & Metrics:** `/api/projects/:id/events` enforces a cap of `20` concurrent streams per project (`429` beyond), and the React client streams SSE via authenticated `fetch` in token mode so Bearer tokens never appear in URLs or request logs. `/api/metrics` requires authentication when tokens are configured (or restricts to localhost) and aggregates over a bounded day window (`default 30`, `max 90`, `?format=prometheus` supported).
* **SSRF, ReDoS & Symlink Defenses:** Outbound alert webhooks (`schemas.js` + `driftService.js`) block loopback/private/link-local/IMDS IPs (`169.254.*`, `10.*`, `172.16-31.*`, `192.168.*`, `::ffff:*`, `.internal`, `.local`), embedded credentials, and HTTP redirects (`redirect: 'error'`, allowing `http://127.0.0.1` only outside `production`). Policy rule regexes reject nested-quantifier ReDoS/backreferences, workspace code scans skip non-regular/symlink entries, and Nginx static responses enforce `nosniff`, `DENY`, `no-referrer`, and `Permissions-Policy`.

---

## Repository Structure

```text
driftwatch/
├── action.yml                          # Root Composite GitHub Action wrapping CLI scan
├── .dockerignore                       # Excludes node_modules, .env, docs, logs & builds from container context
├── docker-compose.yml                  # Dev Mongo + hardened full stack profile
├── package.json                        # Root scripts: dev, test, test:all, smoke, demo:live, demo:reset, backfill:trends
├── sample-data/                        # Golden demo fixtures (dev.env, staging.yaml, prod.json, driftwatch.schema.json, malformed.json)
├── screenshots/                        # Verified live Google Chrome E2E captures embedded below
├── .github/workflows/
│   ├── ci.yml                          # Lint, coverage tests, frontend build, smoke test
│   ├── driftwatch-gate.yml             # PR drift gate using set +e exit capture & step summary
│   ├── ci-autofix.yml                  # SHA-pinned auto-heal workflow (shadow default + allow-autofix gate)
│   └── example-push.yml                # Reference pipeline integration using driftwatch push
├── backend/
│   ├── .env.example
│   ├── Dockerfile                      # Non-root hardened container with healthcheck
│   ├── bin/driftwatch.js               # CLI entrypoint (scan, heal, push, history, install-hook)
│   ├── src/
│   │   ├── app.js, server.js           # Express setup, OpenAPI docs mount, SIGTERM/SIGINT graceful shutdown
│   │   ├── config/                     # db.js, env.js
│   │   ├── controllers/                # driftController, projectController, snapshotController
│   │   ├── engine/                     # codeScan, contracts, diff, gate, heal, history, kpis, patch, patchPreserve, rotation, rules, score
│   │   ├── middleware/                 # errorHandler, rbac, requestContext, upload
│   │   ├── models/                     # AuditEvent, Project, ScoreSample, Snapshot
│   │   ├── openapi/spec.js             # OpenAPI 3.1.0 specification covering all routes
│   │   ├── parsers/                    # contractFile, detectFormat, flatten, index, parseEnv, parseJson, parseK8s, parseYaml
│   │   ├── routes/                     # demoRoutes, projectRoutes
│   │   ├── scripts/                    # backfillTrends, demoLive, seedDemo, smoke
│   │   ├── security/                   # classify, hmac, mask
│   │   ├── serializers/index.js        # Allow-list DTO serializers (no secret/pepper leaks)
│   │   ├── services/                   # ciHealService, demoService, driftService, eventBus, monitorScheduler, projectService, snapshotService, trendsService
│   │   ├── utils/                      # constants, errors
│   │   └── validators/schemas.js       # Zod 4 request/policy/contract schemas
│   └── tests/                          # Unit, security canary, API RBAC, CLI process, workflow YAML, & E2E tests
└── frontend/
    ├── Dockerfile                      # Non-root Nginx container serving Vite production bundle
    └── src/
        ├── App.jsx, main.jsx
        ├── api/client.js
        ├── components/                 # CommandPalette, ContractsAliasesPanel, DriftMatrix, EnvironmentTopology,
        │                               # ErrorBoundary, FindingsPanel, FixStudio, HistoryTimeline, IntegrationsOpsPanel,
        │                               # MatrixDrawer, MatrixRow, PromotionGatePanel, QuickDiffSandbox, StatusCell,
        │                               # SummaryBar, TelemetryCharts, ToastProvider, UploadPanel
        ├── hooks/useToast.js
        ├── pages/                      # ProjectDetailPage, ProjectListPage
        ├── styles/                     # app.css, tokens.css
        └── __tests__/                  # components.test.jsx, setup.js
```

---

## Screenshots & Short Demonstration

### Live CLI Gate & API Demo Output

```text
$ npm run scan:sample
DriftWatch Scan (staging vs prod) — Gate: BLOCKED (fail-on=high)
Sync Score [prod vs staging]: 42.9% (2 same, 8 diff, 1 type, 3 missing)
Findings: 5 HIGH, 7 MEDIUM, 3 INFO (15 total)  -> exit code 1

$ npm run demo:live
[demo:live] Step 1: Pushed clean staging v1 snapshot
[demo:live] Step 2: Pushed drifted prod v1 snapshot (triggers HIGH findings + Sync drop)
[demo:live] Step 3: Promotion Gate verdict = BLOCKED
[demo:live] Step 4: Pushed fixed prod v2 + rotated JWT_SECRET
[demo:live] Complete: gate=PASSED, monitor=OK, finalScore=88.5%, openFindings=1
```

### Live UI Walkthrough (`http://127.0.0.1:5173`)

| Control Plane Overview & Blueprints | Instant Diff Sandbox (Nested YAML + K8s Secret) |
| :---: | :---: |
| ![Projects Overview](screenshots/01-overview.png) | ![Quick Diff Sandbox](screenshots/02-sandbox.png) |

| Workspace Cockpit (`payments-api` @ `42.9%`) | Cross-Env Drift Matrix & Secret Inspector (`••••` HMAC) |
| :---: | :---: |
| ![Workspace Cockpit](screenshots/03-cockpit.png) | ![Explorer Split Pane](screenshots/04-explorer.png) |

| Fix Studio Side-by-Side Diff (`<REPLACE_ME>`) | Promotion Gate (`BLOCKED`) & Guardrailed CI Self-Healer |
| :---: | :---: |
| ![Fix Studio Side-by-Side Diff](screenshots/05-fix-studio.png) | ![Promotion Gate and CI Healer](screenshots/06-gate-heal.png) |

| Fail-Closed `422` Invalid K8s Secret Rejection (Zero Echo) | Actionable Findings 3-Column Triage Board |
| :---: | :---: |
| ![Fail-Closed 422 Secret Upload](screenshots/07-fail-closed-422.png) | ![Triage Board](screenshots/08-triage-board.png) |

---

## Testing & Known Limitations

### Automated & Live Browser Verification

| Check | Command | Observed Result |
| :--- | :--- | :--- |
| **Backend Lint** | `npm --prefix backend run lint` | Passed (exit `0`) |
| **Backend Test & Coverage** | `npm --prefix backend run test:coverage` | **12/12 suites**, **90/90 tests passed** (`92.11%` stmts · `74.34%` branch · `95.77%` funcs · `92.81%` lines) |
| **Backend Prod Audit** | `npm --prefix backend audit --omit=dev --audit-level=high` | **0 vulnerabilities** |
| **Frontend Lint** | `npm --prefix frontend run lint` | Passed (exit `0`) |
| **Frontend Test & Coverage** | `npm --prefix frontend run test:coverage` | **1/1 file (`components.test.jsx`), 23/23 tests passed** (`77.69%` stmts · `63.73%` branch · `39.00%` funcs · `77.69%` lines) |
| **Frontend Prod Build** | `npm --prefix frontend run build` | Passed (`1623` modules, `405.41 kB` JS bundle, `54.49 kB` CSS in `2.55s`) |
| **Frontend Prod Audit** | `npm --prefix frontend audit --omit=dev --audit-level=high` | **0 vulnerabilities** |
| **E2E API Smoke & Live Replay** | `npm run smoke`, `npm run demo:live` & live `:5000` probe | Smoke: `seeded=payments-api, sync=42.9%, gate=BLOCKED` · Live replay: `gate=PASSED, monitor=OK, finalScore=88.5%, openFindings=1` · Live `/kpis`, `/trends`, `/history`, `/rollback` (`<REPLACE_ME>`), & `/events` (`text/event-stream`) verified |
| **Live Browser E2E Suite** | Google Chrome DevTools (`1440×900`, 8 interactive flows) | **8/8 scenarios passed** (`0` uncaught JS/5xx errors; K8s `Secret` masking & fail-closed `422` verified; 8 live Chrome screenshots embedded above; subsequent SSE/KPI/Time-Machine UI panels verified in Vitest `23/23` & live `:5000` API probes) |
| **GitHub Actions CI (Live)** | Push workflow (`ci.yml` on `main`, Run `#50513570363`) | **Passed in `56s`** (live remote lint, audit, coverage, smoke, & Vite build on `c1056c3`) |
| **Docker Compose Full Stack** | `docker compose --profile full up --build -d --wait` | All 3 containers **`healthy`** (`mongo:8.0.11`, `api` uid `1000(node)`, `ui` uid `101(nginx)`); `:8080` verified security headers, `token` auth (`401`/`201`), `42.9%` drift, `<REPLACE_ME>` rollback, & `text/event-stream` SSE proxy; cleaned via `down -v --rmi all` |
| **CLI Real Gate & Heal** | `scan` + `heal --phase shadow --plan-out` + `heal --from-plan` | `scan` exit `1` (`42.9%`, `15` findings); `heal` exit `0` (`SAFE_AUTOFIX_PR`, `0.92`, projected `42.9% → 71.4%`) |

*(Note: root `npm test` executes backend Jest only; use `npm run test:all` or individual `--prefix frontend` commands for both workspaces.)*

### Known Limitations

1. **Single-Instance EventBus:** `eventBus.js` is in-process (`EventEmitter`); multi-replica API scaling requires replacing it with Redis Pub/Sub or MongoDB Change Streams.
2. **Auth Header Demo Mode & Ephemeral UI Token Storage:** When `DRIFTWATCH_API_TOKENS` is empty in `development`, header-based `X-DriftWatch-Role` accepts loopback requests only (`127.0.0.1` / `::1`) and fails closed in `production` or non-`dev`/`test` environments. In `token` mode, the UI stores the entered Bearer token only for the active tab via `sessionStorage`.
3. **Scrubber & Parser Boundaries:** Secret classification and log scrubbing rely on deterministic patterns plus high-entropy fallback (novel short/hex formats may require custom rule patterns); JSON array roots are unsupported.
4. **External Execution Scope:** Live GitHub Actions remote `ci.yml` ([Run #50513570363](https://github.com/sunilt808/Drift-Watch/actions/runs/50513570363)) and full multi-container Docker Compose runtime (`docker compose --profile full up --build`) both passed live; only live remote Gemini API inference (`GEMINI_API_KEY`) and automated `ci-autofix` PR writes remain tested deterministically and via mocked integration specs without live cloud LLM spend.

---

## Code0 Usage Experience (3–5 Development Activities)

### Experience Summary

Using the **`frigga.code0` (CodeZero)** VS Code extension was helpful for rapid repository-wide security/DevOps auditing (`Security Reviewer` / full-panel review) and starting targeted edits from VS Code's local repo context while coordinating via OpenRouter-backed agents. Its main operational constraints during development were **`asks first` command confirmation prompts** when no task plan was approved upfront, **context/token pressure** when continuing inside a large existing thread, and **free-tier provider rate/token ceilings** on OpenRouter—reinforcing the habit of starting fresh small chats, verifying every generated diff with ESLint and tests, and auditing JSX/type syntax before committing.

### Specific Development Activities

| # | Task | Category | How Code0 Helped | What I Independently Verified / Changed | Outcome |
| :-: | :--- | :--- | :--- | :--- | :--- |
| 1 | **5-Panel Repo Audit** (`docs/REVIEW_REPORT.md`) | Security / Architecture / QA | Audited backend, frontend, CI workflows, Docker, and README across 5 engineering roles; surfaced header-trust RBAC risk (`F-01`), `heal.js` redaction gaps (`F-03`), Docker pinning/healthchecks (`F-07`), missing `SIGTERM` shutdown (`F-08`), and README claim mismatches. | Reproduced real findings against source files (while filtering out false audit claims like existing `frontend` scripts/Dockerfile), then hardened `env.js`, `rbac.js`, `server.js`, `heal.js`, `docker-compose.yml`, workflows, and canary/K8s/CI tests. | Real audit findings resolved; backend suites expanded from `64` to `90` passing tests. |
| 2 | **Live SSE Connection Badge & Refresh** (`ProjectDetailPage.jsx`) | Feature / Realtime UI (`F1`) | Used CodeZero **`Bug Hunter`** mode to wire `subscribeProjectEvents` in a `useEffect` hook and render an SSE status indicator inside `console-header-actions`. | Code0 emitted TypeScript generic syntax (`useState<'connecting' \| ...>`) inside `.jsx`, referenced an undeclared `loadAllRef`, and used an unstyled class; fixed to valid JSX + declared `loadAllRef = useRef(loadAll)`, added `.sse-pill` CSS in `app.css`, and added a Vitest SSE lifecycle test (`21/21` green at that checkpoint). | Live SSE badge and auto-refresh merged cleanly without lint or test warnings. |
| 3 | **Scoped Multi-Task UI + Security Test Run** (`Bug Hunter` trial) | Dev Workflow & Guardrails | Tested batching `MatrixDrawer` key history, `TelemetryCharts` KPIs, and SSRF HTTP integration tests into a fresh prompt under `asks first` permission mode on OpenRouter `Auto (free)`. | Provider hit free-tier usage limits before applying file edits; ran `git status` and `git diff` to verify zero half-written changes on disk, then completed `MatrixDrawer` Time Machine, `TelemetryCharts` KPIs/Trend SVG, and `api.test.js` SSRF/ReDoS tests directly and verified all suites (`90` BE + `23` FE). | Clean fallback execution with `0` partial-edit regressions and verified full green suite. |
