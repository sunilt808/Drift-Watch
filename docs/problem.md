# DriftWatch — Problem Statement, Personas & User Workflows

## Problem Statement
1. Configuration files (`.env`, `.json`, `.yaml`) are intentionally `.gitignore`d, so code review never sees environment drift between `dev`, `staging`, and `prod`.
2. Production outages ("works in staging, breaks in prod") routinely stem from missing keys, type mismatches (`"3000"` vs `3000`), leftover `localhost` / non-TLS `http://` URLs, or `DEBUG=true` flags.
3. Teams often paste configs into ad-hoc diff tools or Slack, exposing plaintext API keys, database URLs, and JWT secrets.
4. Different services and environments use mixed formats (`.env` locally, `YAML` in staging, `JSON` in production), making manual comparison tedious and error-prone.
5. **DriftWatch** is a pre-deployment audit aid that parses mixed-format configs, displays a colour + icon **Drift Matrix**, computes pairwise **Sync Scores** and **risk findings**, and generates safe placeholder fix patches—without ever storing or returning raw secrets.

## Target Personas
- **Backend Developer (Pre-Release):** Verifies that newly added feature flags, timeouts, and credentials exist across all target environments before promoting a release.
- **DevOps / Release Engineer:** Audits `staging` vs `prod` snapshots for `localhost` endpoints, `http://` URLs, debug flags, and type mismatches.
- **Newly Onboarded Engineer:** Checks which config keys a microservice expects across environments without needing raw production secrets.

## Core User Workflows
1. **Create Project:** Define a project name and target environments (minimum 2, e.g., `dev`, `staging`, `prod`).
2. **Upload / Paste Snapshot:** Upload `.env`, `.json`, or `.yaml`/`.yml` files (or paste text) per environment to create immutable versioned snapshots (`v1`, `v2`, ...).
3. **Inspect Drift Matrix & Findings:** View cross-environment cell states (`✓ same`, `≠ differs`, `∅ missing`, `🔒 secret`, `⚠ type mismatch`), pairwise Sync Scores, and severity-ranked findings.
4. **Generate Safe Fix Patch:** Generate a remediation snippet in the target format with proposals for non-secrets and `<REPLACE_ME>` placeholders for secrets.
5. **Re-upload & Verify:** Upload an updated config version (`v2`), verify the Drift Matrix updates automatically, and confirm Sync Score improves.
