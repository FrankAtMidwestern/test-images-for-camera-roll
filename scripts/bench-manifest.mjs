#!/usr/bin/env node
/**
 * Synthetic manifest benchmark (index + order + write).
 *
 * Use with:
 *   node --prof scripts/bench-manifest.mjs
 *   node --trace-gc scripts/bench-manifest.mjs
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseArgv, getStrArg, getIntArg } from '../lib/common/cli.mjs';
import { buildIndex } from '../lib/manifest/index.mjs';
import { orderByImgIndex } from '../lib/manifest/order.mjs';
import { writeManifestAtomicAuto } from '../lib/manifest/write-atomic.mjs';
import { createScriptRunContext, printScriptError } from '../lib/errors/script-log.mjs';

const run = createScriptRunContext({ script: 'bench-manifest', argv: process.argv });
let lastSizes = null;
let lastOutDir = null;

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT_DIR = path.join(PROJECT_ROOT, 'tmp', 'manifest-bench');

/**
 * @param {string} s
 */
function parseSizes(s) {
  return s
    .split(',')
    .map((x) => Number(x.trim()))
    .filter((n) => Number.isFinite(n) && n > 0)
    .map((n) => Math.trunc(n));
}

/**
 * @param {number} i
 * @param {number} width
 */
function padInt(i, width) {
  const s = String(i);
  if (s.length >= width) return s;
  return '0'.repeat(width - s.length) + s;
}

function hrMs(startNs, endNs) {
  return Number(endNs - startNs) / 1e6;
}

async function main() {
  const args = parseArgv(process.argv);
  const sizes = parseSizes(getStrArg(args, '--sizes', '10000,100000'));
  const outDirArg = String(args.get('--outDir') || '').trim();
  const outDir = outDirArg ? (path.isAbsolute(outDirArg) ? outDirArg : path.join(PROJECT_ROOT, outDirArg)) : DEFAULT_OUT_DIR;
  const prettyThresholdItems = getIntArg(args, '--prettyThresholdItems', 5000);

  lastSizes = sizes;
  lastOutDir = outDir;

  await fs.mkdir(outDir, { recursive: true });

  for (let s = 0; s < sizes.length; s++) {
    const n = sizes[s];

    // Generate items with stable shape.
    const items = new Array(n);
    for (let i = 0; i < n; i++) {
      const ext = i % 10 === 0 ? '.png' : '.jpg';
      items[i] = {
        filename: `IMG_${padInt(i, 6)}${ext}`,
        sourceFile: `File:Bench_${i}.jpg`,
        sourcePageUrl: null,
        downloadUrl: null,
        mime: ext === '.png' ? 'image/png' : 'image/jpeg',
        width: 1920,
        height: 1280,
        licenseShortName: 'CC0',
        licenseUrl: null,
        artist: null,
        credit: null,
        description: null,
        dateTimeOriginal: null,
      };
    }

    const rootMeta = {
      generatedAt: new Date().toISOString(),
      categories: ['Bench'],
    };

    const t0 = process.hrtime.bigint();
    const idx = buildIndex(items, { bySourceFile: true, jpegPositions: true });
    const t1 = process.hrtime.bigint();

    const ordered = orderByImgIndex(items);
    const t2 = process.hrtime.bigint();

    const outPath = path.join(outDir, `manifest-bench-${n}.json`);
    const w0 = process.hrtime.bigint();
    const w = await writeManifestAtomicAuto(outPath, rootMeta, ordered, { prettySmallThresholdItems: prettyThresholdItems });
    const w1 = process.hrtime.bigint();

    if (w.error) {
      console.error(`[${n}] write failed: ${w.error.message}`);
      process.exitCode = 1;
      continue;
    }

    const mem = process.memoryUsage();
    console.log(
      JSON.stringify(
        {
          n,
          timingsMs: {
            index: hrMs(t0, t1),
            order: hrMs(t1, t2),
            write: hrMs(w0, w1),
          },
          indexSizes: {
            byFilename: idx.byFilename.size,
            byOriginalFilename: idx.byOriginalFilename.size,
            bySourceFile: idx.bySourceFile?.size || 0,
            jpegPositions: idx.jpegPositions?.length || 0,
            maxImgIndex: idx.maxImgIndex,
          },
          memory: {
            rss: mem.rss,
            heapUsed: mem.heapUsed,
            heapTotal: mem.heapTotal,
          },
          outPath,
        },
        null,
        2,
      ),
    );
  }
}

main().catch((e) => {
  printScriptError(e, run, {
    command: 'bench',
    jsonOnly: true,
    meta: { sizes: lastSizes, outDir: lastOutDir },
  });
  process.exit(1);
});
