# convert-jpeg-to-heic Architecture

## Directory Layout

```
features/convert-jpeg-to-heic/
├── index.mjs              Thin orchestrator — no business logic
├── adapters/              External tool integrations (one per encoder)
│   ├── sharp.mjs          libvips-based encoder (preferred)
│   ├── heif-enc.mjs       libheif CLI encoder
│   ├── magick.mjs         ImageMagick CLI encoder
│   └── sips.mjs           macOS built-in (last resort)
├── services/              Business logic
│   ├── backend-resolver.mjs    Data-driven adapter selection
│   ├── conversion-worker.mjs   Work list + worker builder (pool runs via `lib/common/async`)
│   ├── manifest.mjs            Manifest CRUD + disk scan + repair
│   └── selection.mjs           Target count + seeded shuffle (`lib/common/random`)
├── utils/                 Pure utilities (no business logic)
│   ├── config.mjs             CLI parsing → frozen config (`lib/common/cli`)
│   ├── guards.mjs             Domain validators
│   ├── fs.mjs                 Async filesystem ops
│   └── process.mjs            Spawn wrappers
├── errors/codes.mjs       Structured error codes (constants only)
└── docs/ARCHITECTURE.md   This file
```

Shared libs used by this feature:
- `lib/errors/*` for `Result` + stable error descriptors (`{ code, message, cause, meta }`)
- `lib/common/*` for CLI parsing, bounded pools, seeded randomness

## Dependency Graph

```
index.mjs
  ├── utils/config.mjs ───────────────► lib/common/cli.mjs + lib/errors/*
  ├── services/manifest.mjs ──────────► lib/manifest/* + utils/guards.mjs + utils/fs.mjs + lib/errors/*
  ├── services/selection.mjs ─────────► lib/common/random.mjs + lib/errors/*
  ├── services/backend-resolver.mjs ──► adapters/* + lib/errors/*
  ├── services/conversion-worker.mjs ─► utils/guards.mjs + utils/fs.mjs + services/manifest.mjs + lib/errors/*
  └── lib/common/async.mjs (runPool)
```

No circular dependencies. Adapters never import services. Services never import the orchestrator.

## Result Pattern

Monomorphic shape for V8 hidden class consistency:

```js
Ok(value)  → { ok: value, error: null }
Err(error) → { ok: null, error: { code, message, cause, meta } }
```

Callers check with `isErr(result)` and early-return:

```js
const r = await loadManifest(path);
if (isErr(r)) return r;  // propagate error
const manifest = r.ok;   // narrowed to success
```

`process.exit()` only in `index.mjs`. All other modules return `Err`.

## Error Codes

8 codes in `errors/codes.mjs`: INVALID_FORMAT, INVALID_COUNT, MANIFEST_NOT_FOUND,
OUTDIR_NOT_FOUND, MANIFEST_MALFORMED, BACKEND_NOT_FOUND, CONVERSION_FAILED, CMD_FAILED.

## Adding a New Backend

1. Create `adapters/my-encoder.mjs` exporting:
   - `NAME` (string)
   - `FORMATS` (string array, e.g. `['heic', 'avif']`)
   - `probe({ format, samplePath, config })` → `Result<{ codec }>`
   - `convert({ inPath, outPath, quality, format, maxEdge, deps })` → `Result<{ tool, outputFormat, codec }>`
2. Import it in `services/backend-resolver.mjs` and append to `ADAPTER_ORDER`.

## Key Optimizations

- **Async FS everywhere** — no sync I/O blocking the event loop
- **Single-pass manifest indexing** — one O(n) loop builds all Maps, Sets, and filtered arrays
- **Set<string> for disk files** — O(1) membership checks instead of array scans
- **Work-stealing pool** — simple atomic-index pattern, already optimal
- **Sharp resolved once** — heif-enc adapter receives sharp via `deps` parameter, no per-file dynamic import
- **Frozen config** — immutable after parse, explicit dependency injection
