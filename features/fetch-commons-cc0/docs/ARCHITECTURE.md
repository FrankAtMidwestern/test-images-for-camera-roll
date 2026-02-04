# fetch-commons-cc0 Architecture

## Directory Layout

```
features/fetch-commons-cc0/
├── index.mjs                Thin orchestrator (process boundary only)
├── adapters/                External integrations
│   ├── http.mjs             fetchWithRetry + 429/backoff helpers
│   └── commons-api.mjs      MediaWiki API client (maxlag handling)
├── services/                Business logic + I/O coordination
│   ├── manifest.mjs         Scan disk, resume, write manifest (atomic)
│   ├── titles.mjs           Category title harvesting (dedupe via Set)
│   ├── selection.mjs        Candidate filtering (single-pass)
│   ├── download.mjs         Stream download with hard maxBytes limit
│   └── finalize.mjs         Allocate IMG_#### name + commit to manifest
├── units-of-work/           Orchestrated flows (verb-named)
│   └── run-fetch-commons-cc0.uow.mjs
├── store/                   In-memory state + rate-limit stores
│   ├── cooldown-store.mjs
│   └── dataset-state.mjs
├── utils/                   Pure helpers (no business logic)
│   ├── config.mjs           CLI parsing → frozen config (`lib/common/cli`)
│   ├── guards.mjs           Fast type guards + domain helpers
│   ├── fs.mjs               Async FS helpers (no sync I/O)
│   └── logging.mjs          Log formatting helpers
├── errors/codes.mjs         Structured error codes (constants only)
```

Shared libs used by this feature:
- `lib/errors/*` for `Result` + stable error descriptors (`{ code, message, cause, meta }`)
- `lib/common/*` for CLI parsing, mutex/interval limiting, bounded pools, shuffle/chunking

## Result Pattern

Monomorphic shape for V8 hidden class consistency:

```js
Ok(value)  → { ok: value, error: null }
Err(error) → { ok: null, error: { code, message, cause, meta } }
```

Only `index.mjs` calls `process.exit()`. All other modules return `Err`.

## Key Optimizations

- **No sync I/O in hot paths:** async FS helpers, stream-based downloads.
- **Hard streaming byte limit:** aborts oversized responses mid-stream (saves bandwidth + time).
- **Set-backed indexes:** `seenSourceFiles` and `usedImgIndices` enable O(1) membership checks.
- **Single directory scan:** `diskFileSet: Set<string>` replaces per-item fs existence checks (no syscalls-in-loops).
- **Bounded concurrency:** worker pool + global interval limiter to avoid bursty request patterns.
- **Serialized commits:** a mutex guards filename allocation + manifest mutation for correctness.
- **Atomic manifest writes:** pretty JSON for small manifests; compact streaming writes for large (bounded memory).
