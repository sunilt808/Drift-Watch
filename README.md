# DriftWatch

Catch missing keys, unsafe config values, and secret reuse across `dev`, `staging`, and `prod` before deployment.

## Project Description & Features

DriftWatch compares `.env`, JSON, YAML, and Kubernetes configs, scores a 0–100% Sync Score, flags risky findings, previews safe fixes, and blocks bad PRs in CI. Secrets are converted to one-way HMAC fingerprints on ingest — raw values are never stored, logged, or shown.

- **Parsers & security:** `.env`/JSON/YAML/K8s `ConfigMap`/`Secret`; fail-closed K8s parsing (`422`, zero echo); prototype-pollution, SSRF, and ReDoS defenses.
- **Drift engine:** typed diff matrix, aliases, contract schemas, banned rules, secret rotation/history, and score simulation without editing saved snapshots.
- **CLI & CI:** `scan` / `heal` / `push` / `history` / `install-hook`; exit codes `0/1/2`; GitHub PR gate, composite action, and guarded Gemini-assisted RCA (`shadow` default, `allow-autofix` label gate).
- **Web UI:** diff sandbox, keyboard-navigable drift matrix, findings triage, side-by-side Fix Studio, gate/heal panel, KPIs/trends, per-key Time Machine, SSE live updates, light/dark themes.

## Technologies Used & Application Architecture

| Layer | Stack |
| :--- | :--- |
| Database | MongoDB 7+, Mongoose 9, `mongodb-memory-server` for isolated tests |
| Backend | Node.js 22, Express 4, Zod 4, Helmet, CORS, express-rate-limit, Multer, OpenAPI 3.1 |
| Frontend | React 18, Vite 6, React Router 7, Lucide, Vitest + Testing Library |
| Quality | Jest, Supertest, ESLint, Prettier, coverage thresholds |
| DevOps | Docker Compose (non-root images), GitHub Actions, `gemini-3.5-flash-lite` via `GEMINI_API_KEY` |

```text
CLI / UI → Express API (Zod + RBAC + rate limits) → services → pure engine & parsers → MongoDB
                                      ↘ EventBus → SSE → live UI
```

`backend/src/engine`, `backend/src/parsers`, and `backend/src/security` have no Express/Mongoose imports, so scoring, redaction, and policy logic stay unit-testable. A single drift pipeline is shared by `/drift`, the promotion gate, and CI heal.

## Installation & Execution Instructions

```bash
cp backend/.env.example backend/.env   # set HASH_PEPPER (>= 32 chars)
npm run install:all
npm run dev                            # API :5000 + UI :5173
npm run seed                           # optional payments-api demo workspace
```

- UI: http://127.0.0.1:5173 · Health: http://127.0.0.1:5000/api/health · API docs: http://127.0.0.1:5000/api/docs
- Build/smoke: `npm run build`, `npm run smoke`, `npm run demo:live`
- Docker: `docker compose --profile full up --build -d --wait` (UI on `:8080`)
- CLI: `node backend/bin/driftwatch.js scan --help`

Key `.env` values: `MONGO_URI`, `HASH_PEPPER`, `DRIFTWATCH_API_TOKENS` (required in production), optional `GEMINI_API_KEY` / `GEMINI_MODEL`.

## Screenshots & Short Demonstration

```text
$ npm run scan:sample
Sync Score [prod vs staging]: 42.9%  → Gate: BLOCKED (5 HIGH, exit 1)

$ node backend/bin/driftwatch.js scan --base sample-data/staging.yaml \
    --target sample-data/production.json --contract sample-data/driftwatch.schema.json --fail-on high
Gate: PASSED (0 HIGH, exit 0)  # used by DriftWatch PR Gate on normal PRs
```

| Overview & Diff Sandbox | Workspace & Drift Matrix |
| :---: | :---: |
| ![Overview](screenshots/01-overview.png) | ![Cockpit](screenshots/03-cockpit.png) |
| ![Sandbox](screenshots/02-sandbox.png) | ![Explorer](screenshots/04-explorer.png) |

| Fix Studio & Gate/Healer | Triage & Fail-Closed Upload |
| :---: | :---: |
| ![Fix Studio](screenshots/05-fix-studio.png) | ![Gate and Healer](screenshots/06-gate-heal.png) |
| ![Triage](screenshots/08-triage-board.png) | ![Fail-Closed 422](screenshots/07-fail-closed-422.png) |

## Testing & Known Limitations

| Check | Command | Result |
| :--- | :--- | :--- |
| Lint + audits | `npm run lint`, `npm --prefix {backend,frontend} audit --omit=dev --audit-level=high` | Passed; 0 prod vulnerabilities |
| Backend tests | `npm run test:coverage` | 90/90 tests, 12 suites (~92% statements) |
| Frontend tests | `npm --prefix frontend run test:coverage` | 23/23 tests |
| E2E smoke + build | `npm run smoke`, `npm run build` | Passed (42.9% drift, BLOCKED gate verified) |
| GitHub Actions | [main CI run #50826687396](https://github.com/sunilt808/Drift-Watch/actions/runs/50826687396) | Passed after PR #3 merge |

Known limitations: in-process EventBus needs Redis/Change Streams for multi-replica scaling; dev auth-header fallback is loopback-only and fails closed in production; novel short/hex secret formats may need custom patterns and JSON array roots are unsupported; auto-fix PR writes are opt-in (`pr_only` + `allow-autofix`) and otherwise run in `shadow`.

## Code0 Usage Experience (5 activities)

Used the `frigga.code0` VS Code extension for repo-wide audits and targeted fixes. Its `asks first` prompts, context limits, and OpenRouter free-tier ceilings made it necessary to start small chats and verify every diff independently with ESLint, Jest, and Vitest.

| # | Activity | How Code0 helped | What I independently verified / changed | Outcome |
| :-: | :--- | :--- | :--- | :--- |
| 1 | Security/RBAC & LLM redaction audit | Flagged header-trust RBAC, static tokens, and incomplete log scrubbing. | Reproduced in `rbac.js`, `env.js`, `heal.js`; enforced fail-closed prod tokens, loopback-only dev fallback, central scrubbing, SSRF/ReDoS guards. | Canary tests report 0 leaks. |
| 2 | Parser & engine audit | Found JSON/env edge cases and duplicate DB reads in gate evaluation. | Checked `parseJson.js`, `parseEnv.js`, `classify.js`, `driftService.js`; extracted shared `evaluateSnapshotPolicyBundle`. | Stable 42.9% golden score, fewer reads. |
| 3 | Docker & graceful shutdown audit | Identified unpinned image, non-root/healthcheck gaps, and missing signal handling. | Rejected false findings, pinned `mongo:8.0.11`, added `USER`, healthchecks, `TRUST_PROXY`, SIGTERM/SIGINT handling. | Full Compose stack boots 3/3 healthy. |
| 4 | Live SSE badge (`Bug Hunter`) | Wired `subscribeProjectEvents` into `ProjectDetailPage.jsx`. | Fixed invalid TS generics in JSX, undeclared ref, and missing CSS; added a Vitest SSE lifecycle test. | Badge/refresh merged lint-clean. |
| 5 | Batched multi-task trial | Attempted MatrixDrawer + KPIs + SSRF tests in one prompt. | Free-tier limit hit before edits; checked `git status`/`git diff`, then implemented and tested all three directly. | 90 BE + 23 FE tests green, 0 partial edits. |
