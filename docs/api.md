# REST API Contract

All errors follow one envelope:
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Human-readable explanation",
    "details": []
  }
}
```

## Endpoints

| Method | Path | Purpose | Status Codes |
|---|---|---|---|
| `GET` | `/api/health` | Service & Mongo connection check | `200` |
| `POST` | `/api/projects` | Create project (`name`, `description?`, `environments[>=2]`) | `201`, `400`, `409` |
| `GET` | `/api/projects` | List all projects + latest snapshot counts per env | `200` |
| `GET` | `/api/projects/:id` | Get single project + latest snapshot metadata per env | `200`, `400`, `404` |
| `DELETE` | `/api/projects/:id` | Delete project and cascade-delete all snapshots | `200`, `400`, `404` |
| `POST` | `/api/projects/:id/snapshots` | Upload file (`multipart/form-data` `file` + `environment`) or paste text (`{ environment, format, content }`) | `201`, `400`, `404`, `413`, `415`, `422` |
| `GET` | `/api/projects/:id/snapshots` | List snapshot versions (optional `?environment=prod`) | `200`, `400`, `404` |
| `GET` | `/api/projects/:id/drift` | Compute Drift Matrix, pairwise Sync Scores, and Findings | `200`, `400`, `404`, `409` |
| `GET` | `/api/projects/:id/fix` | Generate remediation patch (`?target=prod&baseline=staging&format=env`) | `200`, `400`, `404`, `409` |
| `POST` | `/api/demo/seed` | Idempotently seed `payments-api` with `sample-data/` (`dev.env`, `staging.yaml`, `prod.json`) | `200`, `201` |

## Error Code Mapping
- `400 VALIDATION_ERROR`: Invalid ObjectId, invalid request body/query, or unknown environment for project
- `404 NOT_FOUND`: Unknown route or project ID
- `409 CONFLICT` / `INSUFFICIENT_SNAPSHOTS`: Duplicate project name, or `<2` uploaded environments when calling `/drift` or missing target/baseline snapshot on `/fix`
- `413 PAYLOAD_TOO_LARGE`: File or pasted content exceeds `200 KB`
- `415 UNSUPPORTED_MEDIA_TYPE`: Extension/format outside `.env`, `.json`, `.yaml`, `.yml`
- `422 PARSE_ERROR`: Malformed JSON/YAML, duplicate YAML keys, multi-document YAML, alias limit exceeded, or key/depth limit exceeded (never echoes raw content)
- `500 INTERNAL_ERROR`: Unexpected server error with request ID only
