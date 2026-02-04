#!/usr/bin/env node
/**
 * Orchestrator — thin entry point that parses config, calls services in sequence,
 * and handles errors at the process boundary. No business logic lives here.
 */

import path from 'node:path';
import { isErr } from '../../lib/errors/result.mjs';
import { parseCliConfig } from './utils/config.mjs';
import {
  loadManifest, buildIndex, scanDisk, detectMismatches,
  adoptExistingConversions, adoptOrphanJpegs, markMissingOnDisk,
  backupManifest, writeManifest,
} from './services/manifest.mjs';
import { resolveTargetCount, selectCandidates } from './services/selection.mjs';
import { resolveBackend } from './services/backend-resolver.mjs';
import { runPool } from '../../lib/common/async.mjs';
import { buildWorkList, buildWorker } from './services/conversion-worker.mjs';

function fatal(msg) {
  console.error(msg);
  process.exit(1);
}

async function main() {
  // 1. Parse CLI config
  const configResult = parseCliConfig(process.argv);
  if (isErr(configResult)) fatal(configResult.error.message);
  const config = configResult.ok;

  // 2. Load + validate manifest
  const manifestResult = await loadManifest(config.manifestPath);
  if (isErr(manifestResult)) fatal(manifestResult.error.message);
  const manifest = manifestResult.ok;

  // 3. Scan disk
  const scanResult = await scanDisk(config.outDir, config);
  if (isErr(scanResult)) fatal(scanResult.error.message);
  const scan = scanResult.ok;

  // 4. Build single-pass index
  const index = buildIndex(manifest);

  // Attach disk data to index for mismatch detection
  const fullIndex = { ...index, diskFileSet: scan.diskFileSet, diskJpegs: scan.diskJpegs };

  // 5. Detect mismatches
  const mismatches = detectMismatches(fullIndex, config.outDir);

  // 6. Report
  if (config.verbose) {
    console.log(
      `Config out="${config.outDir}" manifest="${config.manifestPath}" ` +
      `quality=${config.quality} concurrency=${config.concurrency} overwrite=${config.overwrite} removeOriginal=${config.removeOriginal} ` +
      `seed=${config.seed ? JSON.stringify(config.seed) : 'null'} maxEdge=${config.maxEdge || 0} dryRun=${config.dryRun}`,
    );
  }

  console.log(
    `Found ${scan.totalFiles} files in ${config.outDir} (${scan.diskJpegs.length} JPEGs by extension, ${scan.diskValidJpegs.length} valid JPEGs).`,
  );

  if (mismatches.missingOnDisk.length > 0) {
    console.warn(
      `[WARN] ${mismatches.missingOnDisk.length} JPEG manifest entries are missing on disk (example: ${JSON.stringify(mismatches.missingOnDisk.slice(0, 3))}${mismatches.missingOnDisk.length > 3 ? ', ...' : ''}).`,
    );
  }
  if (mismatches.missingButHasHeic.length > 0) {
    console.warn(
      `[WARN] ${mismatches.missingButHasHeic.length} JPEG manifest entries are missing on disk but have a .heic present (example: ${JSON.stringify(mismatches.missingButHasHeic.slice(0, 3))}${mismatches.missingButHasHeic.length > 3 ? ', ...' : ''}).`,
    );
  }
  if (mismatches.missingButHasAvif.length > 0) {
    console.warn(
      `[WARN] ${mismatches.missingButHasAvif.length} JPEG manifest entries are missing on disk but have a .avif present (example: ${JSON.stringify(mismatches.missingButHasAvif.slice(0, 3))}${mismatches.missingButHasAvif.length > 3 ? ', ...' : ''}).`,
    );
  }
  if (mismatches.orphanJpegs.length > 0) {
    console.warn(
      `[WARN] ${mismatches.orphanJpegs.length} JPEGs exist on disk but are not referenced by manifest.json (example: ${JSON.stringify(mismatches.orphanJpegs.slice(0, 3))}${mismatches.orphanJpegs.length > 3 ? ', ...' : ''}).`,
    );
  }

  // 7. Early exit: no valid JPEGs
  if (scan.diskValidJpegs.length === 0) {
    console.log('No valid JPEGs found on disk. Nothing to do.');
    return;
  }

  // 8. Filter eligible + resolve count
  const eligible = scan.diskValidJpegs.filter((fn) => !index.originalsUsedByConverted.has(fn));
  if (eligible.length === 0) {
    console.log('All JPEGs on disk appear to be originals for already-converted items. Nothing to do.');
    return;
  }

  const countResult = resolveTargetCount({
    countArg: config.countArg,
    countProvided: config.countProvided,
    candidatesCount: eligible.length,
  });
  if (isErr(countResult)) fatal(countResult.error.message);
  const { count: targetCount, mode } = countResult.ok;

  if (targetCount <= 0) {
    console.log('Target conversion count is 0. Nothing to do.');
    return;
  }

  // 9. Select candidates
  const { selectedFilenames } = selectCandidates({
    eligible,
    targetCount,
    seed: config.seed,
  });

  console.log(
    `Will convert ${selectedFilenames.size} JPEGs to ${config.requestedFormat.toUpperCase()} (from ${eligible.length} eligible JPEGs on disk; mode=${mode}).`,
  );
  if (config.requestedFormat === 'auto') {
    console.log('Auto format: prefers HEIC if an encoder is available, otherwise falls back to AVIF.');
  }

  // 10. Dry run exit
  if (config.dryRun) {
    config.logVerbose(`Dry run selected examples: ${JSON.stringify(Array.from(selectedFilenames).slice(0, 5))}`);
    if (mismatches.orphanJpegs.length > 0) {
      console.log(`Dry run note: would add ${mismatches.orphanJpegs.length} orphan disk JPEG(s) to manifest so they can be tracked.`);
    }
    console.log('Dry run: exiting without converting.');
    return;
  }

  // 11. Repair pass
  const { adoptedHeic, adoptedAvif } = await adoptExistingConversions(index, scan.diskFileSet, config.quality);
  if (adoptedHeic > 0 || adoptedAvif > 0) {
    const parts = [];
    if (adoptedHeic > 0) parts.push(`${adoptedHeic} .heic`);
    if (adoptedAvif > 0) parts.push(`${adoptedAvif} .avif`);
    console.log(`[repair] Adopted existing converted files into manifest: ${parts.join(', ')}.`);
  }

  const adoptedOrphans = adoptOrphanJpegs(mismatches.orphanJpegs, manifest, index.byFilename);
  if (adoptedOrphans > 0) {
    console.log(`[repair] Added ${adoptedOrphans} orphan disk JPEG(s) to manifest.`);
  }

  const markedMissing = await markMissingOnDisk(manifest, config.outDir, scan.diskFileSet);
  if (markedMissing > 0) {
    console.warn(`[WARN] Marked ${markedMissing} manifest entries as missing on disk (missingOnDiskAt=...).`);
  }

  // 12. Resolve backend
  const sampleInputPath = path.join(config.outDir, eligible[0]);
  const backendResult = await resolveBackend({
    sampleInputPath,
    requestedFormat: config.requestedFormat,
    preferredBackend: config.preferredBackend,
    config,
  });
  if (isErr(backendResult)) fatal(backendResult.error.message);
  const resolvedBackend = backendResult.ok;

  if (config.requestedFormat === 'auto' && resolvedBackend.format !== 'heic') {
    console.warn(`[WARN] HEIC encoding not available on this machine; falling back to ${resolvedBackend.format.toUpperCase()}.`);
  }
  console.log(`Using backend: ${resolvedBackend.adapterName} (format=${resolvedBackend.format}, codec=${resolvedBackend.codec})`);

  // 13. Backup manifest
  if (config.backupManifest) {
    const backupResult = await backupManifest(config.manifestPath);
    if (!isErr(backupResult)) console.log(`Backed up manifest to ${backupResult.ok}`);
  }

  // 14. Build work list + run conversion pool
  const workList = buildWorkList(selectedFilenames, index);

  const { worker, stats } = buildWorker({
    resolvedBackend,
    config,
    onProgress: ({ converted, adopted, skipped }) => {
      process.stdout.write(`\rConverted ${converted}/${workList.length} (adopted ${adopted}, skipped ${skipped})`);
    },
  });

  await runPool(workList, worker, config.concurrency);

  // 15. Write updated manifest
  console.log('\nWriting updated manifest.json...');
  const writeResult = await writeManifest(config.manifestPath, manifest, {
    effectiveFormat: resolvedBackend.format,
    effectiveCodec: resolvedBackend.codec,
    selectedCount: workList.length,
    converted: stats.converted,
    adoptedRepair: adoptedHeic + adoptedAvif,
    adoptedWorker: stats.adopted,
    quality: config.quality,
    backendName: resolvedBackend.adapterName,
    removeOriginal: config.removeOriginal,
    overwrite: config.overwrite,
    seed: config.seed,
    maxEdge: config.maxEdge,
    mode,
    diskValidJpegsAtStart: scan.diskValidJpegs.length,
    adoptedOrphans,
    markedMissing,
  });
  if (isErr(writeResult)) fatal(`Failed to write manifest: ${writeResult.error.message}`);

  console.log(
    `Done. Converted ${stats.converted} files to ${resolvedBackend.format.toUpperCase()} (adopted ${adoptedHeic + adoptedAvif + stats.adopted}). Skipped ${stats.skipped}.`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
