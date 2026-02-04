/**
 * Manifest + disk scan services.
 * Owns filesystem IO and data-structure preparation for O(1) membership checks.
 */

import path from 'node:path';
import { Ok, Err } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { ErrorCode } from '../errors/codes.mjs';
import { parseImgIndexFromFilename } from '../utils/guards.mjs';
import { ensureDir, pathExists, readDirentsSafe, readJsonFile, statSafe } from '../utils/fs.mjs';
import { runPool } from '../../../lib/common/async.mjs';
import { orderByImgIndex } from '../../../lib/manifest/order.mjs';
import { validateManifestRoot } from '../../../lib/manifest/validate.mjs';
import { writeManifestAtomicAuto } from '../../../lib/manifest/write-atomic.mjs';

/**
 * Always scan the output dir to avoid overwriting existing IMG_####.* files.
 * @param {string} outDir
 * @param {any} state
 * @returns {Promise<Result<{ scanned: number, diskFileSet: Set<string> }>>}
 */
export async function scanOutDir(outDir, state) {
  if (!outDir) return Err(makeError(ErrorCode.OUTDIR_READ_FAILED, 'scanOutDir: outDir is falsy'));
  if (!state) return Err(makeError(ErrorCode.UNEXPECTED, 'scanOutDir: state is falsy'));

  const diskFileSet = new Set();

  const r = await readDirentsSafe(outDir);
  if (r.error) {
    // If it doesn't exist yet, create it and re-scan once.
    const mk = await ensureDir(outDir);
    if (mk.error) return mk;
    return Ok({ scanned: 0, diskFileSet });
  }

  for (const d of r.ok) {
    if (!d.isFile()) continue;
    if (d.name.startsWith('.')) continue;
    diskFileSet.add(d.name);
    const idx = parseImgIndexFromFilename(d.name);
    if (idx !== null) state.usedImgIndices.add(idx);
  }
  return Ok({ scanned: diskFileSet.size, diskFileSet });
}

/**
 * Load an existing manifest.json when --resume is enabled.
 * Fast path (default): existence-only via diskFileSet (no per-item stats).
 * Strict path (--verbose + --resume): also stat() and require size > 0 using bounded concurrency.
 * @param {string} manifestPath
 * @param {string} outDir
 * @param {any} state
 * @param {{ concurrency: number, diskFileSet: Set<string>, strictSizeCheck?: boolean }} opts
 * @returns {Promise<Result<{ loaded: number, missingIgnored: number, rootMeta: any }>>}
 */
export async function loadResumeManifest(manifestPath, outDir, state, opts) {
  if (!manifestPath) return Err(makeError(ErrorCode.MANIFEST_NOT_FOUND, 'loadResumeManifest: manifestPath is falsy'));
  if (!outDir) return Err(makeError(ErrorCode.OUTDIR_READ_FAILED, 'loadResumeManifest: outDir is falsy'));
  if (!state) return Err(makeError(ErrorCode.UNEXPECTED, 'loadResumeManifest: state is falsy'));
  if (!opts?.diskFileSet || typeof opts.diskFileSet.has !== 'function') {
    return Err(makeError(ErrorCode.OUTDIR_READ_FAILED, 'loadResumeManifest: diskFileSet is required'));
  }

  const exists = await pathExists(manifestPath);
  if (!exists) {
    return Err(makeError(ErrorCode.MANIFEST_NOT_FOUND, `Resume requested but manifest does not exist: ${manifestPath}`));
  }

  const jsonR = await readJsonFile(manifestPath);
  if (jsonR.error) return jsonR;

  const v = validateManifestRoot(jsonR.ok);
  if (v.error) {
    return Err(makeError(ErrorCode.MANIFEST_MALFORMED, v.error.message, v.error));
  }
  const { root, items } = v.ok;

  // Preserve only root metadata (avoid retaining a second large items array).
  const rootMeta = {};
  for (const k of Object.keys(root)) {
    if (k === 'items' || k === 'count' || k === 'updatedAt') continue;
    const rv = root[k];
    if (rv === undefined) continue;
    rootMeta[k] = rv;
  }

  let missingIgnored = 0;
  const diskFileSet = opts.diskFileSet;
  const strictSizeCheck = Boolean(opts.strictSizeCheck);

  if (!strictSizeCheck) {
    // Existence-only fast path (no per-item stats).
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const filename = item?.filename;
      if (typeof filename !== 'string' || filename.length === 0) continue;
      if (!diskFileSet.has(filename)) {
        missingIgnored += 1;
        continue;
      }

      state.manifest.push(item);
      if (typeof item?.sourceFile === 'string' && item.sourceFile.length > 0) {
        state.seenSourceFiles.add(item.sourceFile);
      }
      const idx = parseImgIndexFromFilename(filename);
      if (idx !== null) state.usedImgIndices.add(idx);
    }
    return Ok({ loaded: state.manifest.length, missingIgnored, rootMeta });
  }

  // Strict path: stat checks (file + size > 0). Uses bounded concurrency.
  const keep = new Array(items.length).fill(false);
  const c = Math.max(1, Math.min(32, Number(opts.concurrency) || 8));
  await runPool(
    items,
    async (item, i) => {
      const filename = item?.filename;
      if (typeof filename !== 'string' || filename.length === 0) return;
      if (!diskFileSet.has(filename)) {
        missingIgnored += 1;
        return;
      }
      const filePath = path.join(outDir, filename);
      const stR = await statSafe(filePath);
      if (stR.error || !stR.ok.isFile() || stR.ok.size <= 0) {
        missingIgnored += 1;
        return;
      }
      keep[i] = true;
    },
    c,
  );

  // Apply kept items in original order (stable).
  for (let i = 0; i < items.length; i++) {
    if (!keep[i]) continue;
    const item = items[i];
    const filename = item?.filename;
    if (typeof filename !== 'string' || filename.length === 0) continue;

    state.manifest.push(item);
    if (typeof item?.sourceFile === 'string' && item.sourceFile.length > 0) {
      state.seenSourceFiles.add(item.sourceFile);
    }
    const idx = parseImgIndexFromFilename(filename);
    if (idx !== null) state.usedImgIndices.add(idx);
  }

  return Ok({ loaded: state.manifest.length, missingIgnored, rootMeta });
}

/**
 * Compute next index once (O(k) where k is number of used indices).
 * @param {any} state
 */
export function initializeNextIndex(state) {
  if (!state) return 0;
  let next = state.nextImgIndex || 0;
  while (state.usedImgIndices.has(next)) next += 1;
  state.nextImgIndex = next;
  return next;
}

/**
 * @param {string} manifestPath
 * @param {any} previousRoot
 * @param {any[]} items
 * @param {string[]} categories
 * @returns {Promise<Result<void>>}
 */
export async function writeManifest(manifestPath, previousRoot, items, categories) {
  if (!manifestPath) return Err(makeError(ErrorCode.FILE_IO, 'writeManifest: manifestPath is falsy'));
  if (!items || !Array.isArray(items)) return Err(makeError(ErrorCode.FILE_IO, 'writeManifest: items must be an array'));
  if (!categories || !Array.isArray(categories) || categories.length === 0) {
    return Err(makeError(ErrorCode.FILE_IO, 'writeManifest: categories must be a non-empty array'));
  }

  const base = previousRoot && typeof previousRoot === 'object' && !Array.isArray(previousRoot) ? previousRoot : {};
  const root = {};
  for (const k of Object.keys(base)) {
    if (k === 'items' || k === 'count' || k === 'updatedAt') continue;
    const v = base[k];
    if (v === undefined) continue;
    root[k] = v;
  }
  if (typeof root.generatedAt !== 'string' || !root.generatedAt) {
    root.generatedAt = typeof base.generatedAt === 'string' && base.generatedAt ? base.generatedAt : new Date().toISOString();
  }
  root.categories = categories;

  const ordered = orderByImgIndex(items);
  const w = await writeManifestAtomicAuto(manifestPath, root, ordered, { prettySmallThresholdItems: 5000 });
  if (w.error) {
    return Err(makeError(ErrorCode.FILE_IO, w.error.message, w.error));
  }
  return Ok(undefined);
}
