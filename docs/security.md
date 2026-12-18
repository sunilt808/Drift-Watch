# Security & Threat Model

## Data-State Boundaries
| State | Plain Non-Secret Values | Secret / Ambiguous Values |
|---|---|---|
| Browser upload / paste | Sent over localhost HTTP | Sent over localhost HTTP; never stored in `localStorage` |
| Server request memory | Parsed & flattened in memory | Classified, hashed (`HMAC-SHA256`), masked; buffer reference dropped immediately |
| MongoDB (`snapshots`) | Stored in `entry.value` | `entry.value` omitted; stores `fingerprint` (HMAC), `preview`, `length`, and boolean `flags` only |
| Server logs | Project IDs, env names, counts | **Never** logs `req.body`, file buffers, raw config lines, or parse error content |
| API responses | Returned in matrix / proposals | **Never** returns `fingerprint`, `hashKey`, or raw secret values; shows secret status & minimal mask only |

## Secret Classification & HMAC Design
1. **Fail-closed classifier (`security/classify.js`):**
   - Key-name patterns (`SECRET`, `TOKEN`, `PASSWORD`, `PASS`, `PWD`, `API_KEY`, `PRIVATE_KEY`, `DSN`, `CREDENTIAL`, `AUTH`, `SIGNING`, etc.).
   - Value token prefixes & shapes (`AKIA...`, `sk_live_`, `sk_test_`, `whsec_`, `ghp_`, `gho_`, `xoxb-`, JWT `eyJ...`, PEM private key headers, URLs with `user:pass@`).
   - Shannon entropy `H(X) > 4.2` for strings with length `>= 20` (excluding plain URLs without credentials, hostnames, and file paths).
   - Ambiguous long high-entropy strings default to `secret`.
2. **Keyed HMAC (`security/hmac.js`):**
   - Key = `${project.hashKey}:${config.hashPepper}`, input = `${path}:${value}`.
   - Compared using `crypto.timingSafeEqual` when matching two fingerprints.
   - `project.hashKey` is marked `select: false` and never returned by any serializer.

## Controls & Hardening
- `multer.memoryStorage()` with `200 KB` max file size, `files: 1`, strict extension allow-list (`.env`, `.json`, `.yaml`, `.yml`), ignoring MIME `Content-Type` (`415` on reject).
- Paste-text JSON path also enforces the `200 KB` limit (`413` on exceed).
- YAML parsed with `yaml` library (`maxAliasCount: 25`, custom tags disallowed, single-document only, duplicate keys rejected as `422`).
- Flattener enforces max `2,000` keys and max depth `12`.
- Express security: `helmet`, strict CORS (`CORS_ORIGIN`), rate limit on upload endpoint, bound to `127.0.0.1`, central error handler mapping `ParseError` → `422` without echoing input text.

## Residual Risks (Documented Honestly)
- JavaScript strings/buffers in V8 memory cannot be deterministically zero-wiped before GC.
- If an attacker obtains **both** MongoDB snapshots **and** the server `HASH_PEPPER` + `Project.hashKey`, low-entropy secrets remain vulnerable to offline dictionary testing.
- Heuristic detection can still yield occasional false positives or false negatives on unconventional key names and short custom tokens.
- No user authentication is included (local pre-deployment tool bound to `127.0.0.1`).
