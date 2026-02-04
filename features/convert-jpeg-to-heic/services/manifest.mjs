/**
 * Manifest service — load, validate, single-pass index, disk scan, repair, backup, write.
 * Cohesive module: all operations share the manifest object and index Maps.
 */

import path from 'node:path';
import crypto from 'node:crypto';
import { Ok, Err, isErr } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { ErrorCode } from '../errors/codes.mjs';
import { isJpegFilename, convertedNameFromJpeg, isConvertedMime, mimeForFormat } from '../utils/guards.mjs';
import { fileExists, readTextFile, safeCopyFile, readDir, looksLikeJpegFile } from '../utils/fs.mjs';
import { validateManifestRoot } from '../../../lib/manifest/validate.mjs';
import { writeManifestAtomicAuto } from '../../../lib/manifest/write-atomic.mjs';

// ---- Load & Validate ----

/**
 * Load manifest from disk. Returns parsed JSON or Err.
 * @param {string} manifestPath
 * @returns {Promise<Result<object>>}
 */
export async function loadManifest(manifestPath) {
  const existsResult = await fileExists(manifestPath);
  if (!existsResult.ok) return Err(makeError(ErrorCode.MANIFEST_NOT_FOUND, `Manifest not found: ${manifestPath}`));

  const textResult = await readTextFile(manifestPath);
  if (isErr(textResult)) return Err(makeError(ErrorCode.MANIFEST_NOT_FOUND, `Cannot read manifest: ${manifestPath}`, textResult.error));

  let data;
  try {
    data = JSON.parse(textResult.ok);
  } catch (e) {
    return Err(makeError(ErrorCode.MANIFEST_MALFORMED, `manifest.json is not valid JSON: ${e?.message ?? e}`, e));
  }

  const v = validateManifestRoot(data);
  if (v.error) return Err(makeError(ErrorCode.MANIFEST_MALFORMED, v.error.message, v.error));
  return Ok(v.ok.root);
}

// ---- Single-pass Index ----

/**
 * Build all lookup structures in a single O(n) pass over manifest.items.
 * Produces: byFilename Map, byOriginalFilename Map, originalFilenames Set,
 * originalsUsedByConverted Set, and pre-filtered jpegEntries array.
 *
 * @param {object} manifest - The manifest with items array
 * @returns {ManifestIndex}
 */
export function buildIndex(manifest) {
  const byFilename = new Map();
  const byOriginalFilename = new Map();
  const originalFilenames = new Set();
  const originalsUsedByConverted = new Set();
  const jpegEntries = [];

  for (let i = 0; i < manifest.items.length; i++) {
    const it = manifest.items[i];
    if (!it || typeof it.filename !== 'string') continue;

    // Index by current filename (first occurrence wins)
    if (!byFilename.has(it.filename)) byFilename.set(it.filename, { it, idx: i });

    // Index by original filename
    if (typeof it.originalFilename === 'string' && it.originalFilename) {
      originalFilenames.add(it.originalFilename);
      if (!byOriginalFilename.has(it.originalFilename)) {
        byOriginalFilename.set(it.originalFilename, { it, idx: i });
      }

      // Track originals already used by converted items
      if (isJpegFilename(it.originalFilename) && isConvertedMime(it.mime)) {
        originalsUsedByConverted.add(it.originalFilename);
      }
    }

    // Pre-filter JPEG entries during the same pass (avoids a second .map().filter())
    if (isJpegFilename(it.filename)) {
      jpegEntries.push({ it, idx: i });
    }
  }

  return { byFilename, byOriginalFilename, originalFilenames, originalsUsedByConverted, jpegEntries };
}

// ---- Disk Scan ----

/**
 * Scan output directory for files. Returns Set<string> for O(1) lookups,
 * plus arrays of JPEG filenames (by extension) and validated JPEGs (by magic bytes).
 *
 * @param {string} outDir
 * @param {object} config
 * @returns {Promise<Result<{ diskFileSet: Set<string>, diskJpegs: string[], diskValidJpegs: string[], totalFiles: number }>>}
 */
export async function scanDisk(outDir, config) {
  const existsResult = await fileExists(outDir);
  if (!existsResult.ok) return Err(makeError(ErrorCode.OUTDIR_NOT_FOUND, `Images directory not found: ${outDir}`));

  const dirResult = await readDir(outDir);
  if (isErr(dirResult)) return Err(makeError(ErrorCode.OUTDIR_NOT_FOUND, `Cannot read directory: ${outDir}`, dirResult.error));

  const diskFileSet = new Set();
  const diskJpegs = [];

  for (const d of dirResult.ok) {
    if (!d.isFile()) continue;
    if (d.name.startsWith('.')) continue;
    diskFileSet.add(d.name);
    if (isJpegFilename(d.name)) diskJpegs.push(d.name);
  }

  // Validate JPEG magic bytes sequentially (each is a single 3-byte read, negligible I/O)
  const diskValidJpegs = [];
  for (const fn of diskJpegs) {
    const probeResult = await looksLikeJpegFile(path.join(outDir, fn));
    if (isErr(probeResult)) continue;
    if (probeResult.ok.isJpeg) {
      diskValidJpegs.push(fn);
    } else {
      console.warn(`[WARN] Skipping non-JPEG data on disk: ${fn} (${probeResult.ok.reason})`);
    }
  }

  return Ok({ diskFileSet, diskJpegs, diskValidJpegs, totalFiles: diskFileSet.size });
}

// ---- Mismatch Detection ----

/**
 * Detect manifest vs. disk inconsistencies.
 * @param {{ jpegEntries: Array, diskFileSet: Set<string>, diskJpegs: string[], byFilename: Map, originalFilenames: Set }} index
 * @param {string} outDir
 * @returns {{ missingOnDisk: string[], missingButHasHeic: string[], missingButHasAvif: string[], orphanJpegs: string[] }}
 */
export function detectMismatches(index, outDir) {
  const { jpegEntries, diskFileSet, diskJpegs, byFilename, originalFilenames } = index;

  const missingOnDisk = [];
  const missingButHasHeic = [];
  const missingButHasAvif = [];

  for (const { it } of jpegEntries) {
    if (diskFileSet.has(it.filename)) continue;
    const heicCandidate = convertedNameFromJpeg(it.filename, 'heic');
    const avifCandidate = convertedNameFromJpeg(it.filename, 'avif');
    if (diskFileSet.has(heicCandidate)) missingButHasHeic.push(it.filename);
    else if (diskFileSet.has(avifCandidate)) missingButHasAvif.push(it.filename);
    else missingOnDisk.push(it.filename);
  }

  const orphanJpegs = [];
  for (const fn of diskJpegs) {
    if (byFilename.has(fn)) continue;
    if (originalFilenames.has(fn)) continue;
    orphanJpegs.push(fn);
  }

  return { missingOnDisk, missingButHasHeic, missingButHasAvif, orphanJpegs };
}

// ---- Repair ----

/**
 * Adopt existing converted files (HEIC/AVIF) into manifest when the JPEG source is missing.
 * @param {{ jpegEntries: Array }} index
 * @param {Set<string>} diskFileSet
 * @param {number} quality
 * @returns {Promise<{ adoptedHeic: number, adoptedAvif: number }>}
 */
export async function adoptExistingConversions(index, diskFileSet, quality) {
  if (!diskFileSet || typeof diskFileSet.has !== 'function') {
    return { adoptedHeic: 0, adoptedAvif: 0 };
  }
  let adoptedHeic = 0;
  let adoptedAvif = 0;
  const nowIso = new Date().toISOString();

  for (const { it } of index.jpegEntries) {
    const oldName = it.filename;
    if (diskFileSet.has(oldName)) continue;

    const heicName = convertedNameFromJpeg(oldName, 'heic');
    if (diskFileSet.has(heicName)) {
      it.originalFilename = it.originalFilename || oldName;
      it.originalMime = it.originalMime || it.mime || 'image/jpeg';
      it.filename = heicName;
      it.mime = 'image/heic';
      it.convertedAt = it.convertedAt || nowIso;
      it.conversionTool = it.conversionTool || 'adopt-existing';
      it.heicQuality = it.heicQuality || quality;
      it.heicCompression = it.heicCompression || 'unknown';
      adoptedHeic++;
      continue;
    }

    const avifName = convertedNameFromJpeg(oldName, 'avif');
    if (diskFileSet.has(avifName)) {
      it.originalFilename = it.originalFilename || oldName;
      it.originalMime = it.originalMime || it.mime || 'image/jpeg';
      it.filename = avifName;
      it.mime = 'image/avif';
      it.convertedAt = it.convertedAt || nowIso;
      it.conversionTool = it.conversionTool || 'adopt-existing';
      it.avifQuality = it.avifQuality || quality;
      adoptedAvif++;
      continue;
    }
  }

  return { adoptedHeic, adoptedAvif };
}

/**
 * Adopt orphan disk JPEGs into the manifest for tracking.
 * @param {string[]} orphanJpegs
 * @param {object} manifest
 * @param {Map} byFilename - Index to update
 * @returns {number} Count of adopted orphans
 */
export function adoptOrphanJpegs(orphanJpegs, manifest, byFilename) {
  let adopted = 0;
  const nowIso = new Date().toISOString();

  for (const fn of orphanJpegs) {
    if (byFilename.has(fn)) continue;
    const item = {
      filename: fn,
      sourceFile: null,
      sourcePageUrl: null,
      downloadUrl: null,
      mime: 'image/jpeg',
      width: null,
      height: null,
      licenseShortName: null,
      licenseUrl: null,
      artist: null,
      credit: null,
      description: null,
      dateTimeOriginal: null,
      originalFilename: fn,
      originalMime: 'image/jpeg',
      orphanAddedAt: nowIso,
      note: 'Added by convert script because file existed on disk but was missing from manifest.',
    };
    manifest.items.push(item);
    byFilename.set(fn, { it: item, idx: manifest.items.length - 1 });
    adopted++;
  }

  return adopted;
}

/**
 * Mark manifest entries whose referenced file is missing on disk.
 * @param {object} manifest
 * @param {string} outDir
 * @param {Set<string>} diskFileSet
 * @returns {Promise<number>} Count of entries marked
 */
export async function markMissingOnDisk(manifest, outDir, diskFileSet) {
  if (!diskFileSet || typeof diskFileSet.has !== 'function') return 0;
  let marked = 0;
  const nowIso = new Date().toISOString();

  for (const it of manifest.items) {
    if (!it || typeof it.filename !== 'string') continue;
    if (diskFileSet.has(it.filename)) continue;
    if (!it.missingOnDiskAt) {
      it.missingOnDiskAt = nowIso;
      it.missingOnDiskOutDir = outDir;
      it.missingOnDiskDetectedBy = 'convert-jpeg-to-heic';
      marked++;
    }
  }

  return marked;
}

// ---- Backup ----

/**
 * Backup manifest with collision-safe naming.
 * @param {string} manifestPath
 * @returns {Promise<Result<string>>} The backup file path
 */
export async function backupManifest(manifestPath) {
  let backupPath = `${manifestPath}.bak`;
  const exists = await fileExists(backupPath);
  if (exists.ok) {
    backupPath = `${manifestPath}.bak-${crypto.randomBytes(4).toString('hex')}`;
  }
  const result = await safeCopyFile(manifestPath, backupPath);
  if (isErr(result)) return result;
  return Ok(backupPath);
}

// ---- Write ----

/**
 * Update manifest entry in-place with conversion metadata.
 * @param {object} item - The manifest item to update
 * @param {{ srcJpegName: string, newName: string, format: string, quality: number, convMeta: { tool: string, codec: string } }} opts
 */
export function updateManifestEntry(item, { srcJpegName, newName, format, quality, convMeta }) {
  item.originalFilename = item.originalFilename || srcJpegName;
  item.originalMime = item.originalMime || item.mime || 'image/jpeg';
  item.filename = newName;
  item.mime = mimeForFormat(format);
  item.convertedAt = new Date().toISOString();
  item.conversionTool = convMeta.tool;
  item.convertedFormat = format;
  item.convertedCodec = convMeta.codec || null;
  if (format === 'heic') {
    item.heicQuality = quality;
    item.heicCompression = convMeta.codec || 'unknown';
  } else if (format === 'avif') {
    item.avifQuality = quality;
  }
}

/**
 * Write the final manifest with conversion stats.
 * @param {string} manifestPath
 * @param {object} manifest
 * @param {object} stats - Conversion statistics
 * @returns {Promise<Result<void>>}
 */
export async function writeManifest(manifestPath, manifest, stats) {
  manifest.count = manifest.items.length;

  // Remove legacy field
  if (manifest.convertedToHeic) delete manifest.convertedToHeic;

  manifest.conversion = {
    outputFormat: stats.effectiveFormat,
    outputCodec: stats.effectiveCodec,
    countRequested: stats.selectedCount,
    countConverted: stats.converted,
    countAdoptedExistingConverted: stats.adoptedRepair + stats.adoptedWorker,
    countAdoptedExistingConvertedFromRepairPass: stats.adoptedRepair,
    countAdoptedExistingConvertedFromSelection: stats.adoptedWorker,
    quality: stats.quality,
    backend: stats.backendName,
    removeOriginal: stats.removeOriginal,
    overwrite: stats.overwrite,
    seed: stats.seed || null,
    maxEdge: stats.maxEdge || null,
    mode: stats.mode,
    diskValidJpegsAtStart: stats.diskValidJpegsAtStart,
    adoptedOrphanDiskJpegs: stats.adoptedOrphans,
    markedMissingOnDisk: stats.markedMissing,
  };

  const writeResult = await writeManifestAtomicAuto(manifestPath, manifest, manifest.items, {
    prettySmallThresholdItems: 5000,
  });
  if (writeResult.error) {
    return Err(makeError(
      ErrorCode.CONVERSION_FAILED,
      `manifest write failed: ${writeResult.error.message}`,
      writeResult.error,
    ));
  }
  return Ok(undefined);
}
