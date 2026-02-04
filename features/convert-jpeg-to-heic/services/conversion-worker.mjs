/**
 * Conversion worker — pool execution and per-item conversion logic.
 * The pool is the original 10-line work-stealing pattern (already optimal).
 * buildWorker() creates a per-item handler that adopts, converts, or skips.
 */

import path from 'node:path';
import { isErr } from '../../../lib/errors/result.mjs';
import { isJpegFilename, convertedNameFromJpeg, mimeForFormat } from '../utils/guards.mjs';
import { fileExists, looksLikeJpegFile, tmpPathForOutput, safeUnlink, safeRm, safeRename } from '../utils/fs.mjs';
import { updateManifestEntry } from './manifest.mjs';

// ---- Per-item Worker ----

/**
 * Build the selected work list from filenames mapped to manifest entries.
 * @param {Set<string>} selectedFilenames
 * @param {{ byFilename: Map, byOriginalFilename: Map }} index
 * @returns {Array<{ it: object, idx: number }>}
 */
export function buildWorkList(selectedFilenames, index) {
  const selected = [];
  const selectedIdx = new Set();

  for (const fn of selectedFilenames) {
    const ref = index.byFilename.get(fn) || index.byOriginalFilename.get(fn);
    if (!ref) {
      console.warn(`[WARN] Selected file is missing from manifest index: ${fn}`);
      continue;
    }
    if (selectedIdx.has(ref.idx)) continue;
    selectedIdx.add(ref.idx);
    selected.push(ref);
  }

  return selected;
}

/**
 * Build a worker function for the conversion pool.
 *
 * @param {{
 *   resolvedBackend: { adapter: object, format: string, codec: string, adapterName: string, deps: object },
 *   config: object,
 *   onProgress: (stats: { converted: number, adopted: number, skipped: number, total: number }) => void,
 * }} opts
 * @returns {{ worker: (ref: { it: object, idx: number }, i: number) => Promise<void>, stats: { converted: number, adopted: number, skipped: number } }}
 */
export function buildWorker({ resolvedBackend, config, onProgress }) {
  const { adapter, format: effectiveFormat, deps } = resolvedBackend;
  const stats = { converted: 0, adopted: 0, skipped: 0 };

  async function worker({ it }, _i) {
    const currentName = it.filename;

    // Determine the JPEG source name
    const srcJpegName = isJpegFilename(currentName)
      ? currentName
      : (typeof it.originalFilename === 'string' && isJpegFilename(it.originalFilename))
        ? it.originalFilename
        : null;

    if (!srcJpegName) {
      stats.skipped++;
      console.log(`\n[SKIP] No JPEG source for item (filename=${JSON.stringify(currentName)} originalFilename=${JSON.stringify(it.originalFilename ?? null)})`);
      return;
    }

    const newName = convertedNameFromJpeg(srcJpegName, effectiveFormat);
    const inPath = path.join(config.outDir, srcJpegName);
    const outPath = path.join(config.outDir, newName);
    const currentPath = path.join(config.outDir, currentName);

    const willReplaceExistingOutput =
      currentName !== srcJpegName && currentName !== newName && (await fileExists(currentPath)).ok;

    const maybeRemoveOldOutput = async () => {
      if (willReplaceExistingOutput) await safeRm(currentPath);
    };

    // Adopt helper for existing outputs
    const adoptItem = async (toolName) => {
      it.originalFilename = it.originalFilename || srcJpegName;
      it.originalMime = it.originalMime || it.mime || 'image/jpeg';
      it.filename = newName;
      it.mime = mimeForFormat(effectiveFormat);
      it.convertedAt = it.convertedAt || new Date().toISOString();
      it.conversionTool = it.conversionTool || toolName;
      if (effectiveFormat === 'heic') {
        it.heicQuality = it.heicQuality || config.quality;
        it.heicCompression = it.heicCompression || 'unknown';
      } else if (effectiveFormat === 'avif') {
        it.avifQuality = it.avifQuality || config.quality;
      }
      await maybeRemoveOldOutput();
      stats.adopted++;
    };

    // Case 1: JPEG missing but output exists → adopt
    const inExists = (await fileExists(inPath)).ok;
    const outExists = (await fileExists(outPath)).ok;

    if (!inExists && outExists && !config.overwrite) {
      await adoptItem('adopt-existing');
      onProgress({ ...stats, total: -1 });
      return;
    }

    // Case 2: JPEG missing entirely → skip
    if (!inExists) {
      stats.skipped++;
      console.log(`\n[SKIP] Missing file on disk: ${srcJpegName}`);
      return;
    }

    // Validate JPEG magic bytes
    const probeResult = await looksLikeJpegFile(inPath);
    if (isErr(probeResult) || !probeResult.ok.isJpeg) {
      stats.skipped++;
      const reason = isErr(probeResult) ? probeResult.error.message : probeResult.ok.reason;
      console.log(`\n[SKIP] Not a valid JPEG: ${srcJpegName} (${reason})`);
      return;
    }

    // Case 3: Output already exists (no overwrite) → adopt + optionally remove original
    if (outExists && !config.overwrite) {
      if (config.removeOriginal) await safeUnlink(inPath);
      await adoptItem('adopt-existing');
      onProgress({ ...stats, total: -1 });
      return;
    }

    // Case 4: Convert
    const tmpOut = tmpPathForOutput(outPath);
    const convResult = await adapter.convert({
      inPath,
      outPath: tmpOut,
      quality: config.quality,
      format: effectiveFormat,
      maxEdge: config.maxEdge,
      deps,
    });

    if (isErr(convResult)) {
      await safeUnlink(tmpOut);
      stats.skipped++;
      console.log(`\n[FAIL] ${srcJpegName} -> ${newName} (item filename=${JSON.stringify(currentName)}): ${convResult.error.code}: ${convResult.error.message}`);
      if (config.verbose && convResult.error.cause?.stack) console.log(convResult.error.cause.stack);
      return;
    }

    // Atomic move tmp → final
    const renameResult = await safeRename(tmpOut, outPath);
    if (isErr(renameResult)) {
      await safeUnlink(tmpOut);
      stats.skipped++;
      console.log(`\n[FAIL] ${srcJpegName}: rename failed: ${renameResult.error.message}`);
      return;
    }

    // Remove original if configured
    if (config.removeOriginal) await safeUnlink(inPath);

    // Remove old output if upgrading formats
    await maybeRemoveOldOutput();

    // Update manifest entry
    updateManifestEntry(it, {
      srcJpegName,
      newName,
      format: effectiveFormat,
      quality: config.quality,
      convMeta: convResult.ok,
    });

    stats.converted++;
    onProgress({ ...stats, total: -1 });
  }

  return { worker, stats };
}
