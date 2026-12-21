# DriftWatch

DriftWatch checks config files before deployment. It shows when staging and production don't match, when a required key is missing, and when a secret is reused or exposed.

Secrets are never stored as plain text. They become one-way fingerprints, so the app can compare them without showing the real value.

## Project Description & Features

- Reads `.env`, JSON, YAML, and Kubernetes config files.
- Gives each project a sync score from 0% to 100%.
- Finds missing keys, wrong types, `DEBUG=true` in prod, localhost links, and reused secrets.
- Shows a clear difference table, a findings list, and safe fix suggestions.
- Blocks a GitHub pull request when serious problems are found.
- Updates the browser live when new configs arrive.
- Explains CI failures on the pull request with an AI self-healer. It only suggests changes by default; automatic fix PRs need an explicit label.

## Technologies Used & Application Architecture

- **MongoDB** stores projects and config snapshots.
- **Express + Node.js** runs the API and checks.
- **React + Vite** builds the web dashboard.
- **GitHub Actions** runs tests and the PR gate.
- **Jest and Vitest** test the backend and frontend.

How it works:

1. Upload files from the web page or the command line.
2. The API hides secrets and saves the snapshots.
3. The comparison engine finds differences and risks.
4. Results appear in the dashboard; in CI, the gate can block the PR.

## Installation & Execution Instructions

You need Node.js 22+ and MongoDB, or use Docker.

```bash
cp backend/.env.example backend/.env   # set HASH_PEPPER to a long random string
npm run install:all
npm run dev                            # API on :5000, web page on :5173
npm run seed                           # optional sample project
```

- Web page: http://127.0.0.1:5173
- API health: http://127.0.0.1:5000/api/health
- API docs: http://127.0.0.1:5000/api/docs
- Build and check: `npm run build`, `npm run smoke`, `npm run demo:live`
- Docker: `docker compose --profile full up --build -d --wait`

To scan files without the web page:

```bash
npm run scan:sample
```

To try the self-healer locally:

```bash
node backend/bin/driftwatch.js heal \
  --base sample-data/staging.yaml --target sample-data/prod.json \
  --phase shadow --format markdown
```

For GitHub Actions, add these repository secrets:

- `GEMINI_API_KEY` — enables Gemini explanations of CI failures.
- `GEMINI_MODEL` — optional, defaults to `gemini-3.5-flash-lite`.

Without the key, the healer still explains failures using built-in rules. No secret values are sent to Gemini.

## Screenshots & Short Demonstration

The sample drifted config scores 42.9% and is blocked:

```text
Sync Score [prod vs staging]: 42.9%  ->  Gate: BLOCKED (exit 1)
```

The clean production config used for normal PR checks passes:

```text
Gate: PASSED (exit 0)
```

| Dashboard | Difference view |
| :---: | :---: |
| ![Overview](screenshots/01-overview.png) | ![Cockpit](screenshots/03-cockpit.png) |
| ![Diff sandbox](screenshots/02-sandbox.png) | ![Drift matrix](screenshots/04-explorer.png) |

| Fix screen | Gate and healer |
| :---: | :---: |
| ![Fix Studio](screenshots/05-fix-studio.png) | ![Gate and Healer](screenshots/06-gate-heal.png) |
| ![Findings](screenshots/08-triage-board.png) | ![Rejected upload](screenshots/07-fail-closed-422.png) |

## Testing & Known Limitations

| Check | Command | Result |
| :--- | :--- | :--- |
| Lint | `npm run lint` | Passed |
| Backend tests | `npm run test:coverage` | 90/90 passed |
| Frontend tests | `npm --prefix frontend run test:coverage` | 23/23 passed |
| Smoke test | `npm run smoke` | Passed |
| GitHub CI | [main run #50826687396](https://github.com/sunilt808/Drift-Watch/actions/runs/50826687396) | Passed |

Known limits: live updates work with one API server only; the simple development login is restricted to the local machine; unusual secret formats may need custom rules. Automatic fix PRs are off by default.

## Code0 Usage Experience

I used the Code0 VS Code extension to review code and draft fixes. I checked each suggestion myself with lint and tests, because prompts and free-tier limits sometimes left edits unfinished.

1. **Security review:** Code0 pointed out weak development login and missing log cleaning. I reproduced the issues, added safer token rules, and confirmed no secret text leaks in tests.
2. **Parser review:** Code0 found JSON/env edge cases and repeated database reads. I checked the parsers and shared one comparison method; the sample score stayed at 42.9%.
3. **Docker review:** Code0 flagged image pinning, non-root users, health checks, and shutdown handling. I fixed the real issues and verified all three containers start healthy.
4. **Live status badge:** Code0's Bug Hunter mode drafted the browser connection indicator. I corrected invalid syntax and added a test; the page passed lint and tests.
5. **Batched tasks:** Code0 tried three tasks at once but hit its free-tier limit. I checked that no files were half-edited, then completed and tested each task myself.
