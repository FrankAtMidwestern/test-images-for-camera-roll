#!/usr/bin/env node
/**
 * Fast manifest utilities (stats/query/subset/report).
 * Designed to be O(n) single-pass with optional Map/Set indexing when helpful.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

import { parseArgv, parseBool, getIntArg } from '../lib/common/cli.mjs';
import { runPool } from '../lib/common/async.mjs';
import { createSeededRng, reservoirSample, selectByPartialShuffle } from '../lib/common/random.mjs';
import { createScriptRunContext, printScriptError } from '../lib/errors/script-log.mjs';

import { validateManifestRoot } from '../lib/manifest/validate.mjs';
import { buildIndex } from '../lib/manifest/index.mjs';
import { orderByImgIndex } from '../lib/manifest/order.mjs';
import { writeManifestAtomicAuto } from '../lib/manifest/write-atomic.mjs';

const run = createScriptRunContext({ script: 'manifest-tools', argv: process.argv });

/**
 * @param {Map<string,string>} args
 * @param {string} key
 */
function getBoolFlag(args, key) {
  return parseBool(args.get(key), false, { unknown: 'true' });
}

function printHelp() {
  const lines = [
    'manifest-tools',
    '',
    'Usage:',
    '  node scripts/manifest-tools.mjs <command> [--flags]',
    '',
    'Commands:',
    '  stats                 Print dataset stats',
    '  query                 Filter items (prints filenames by default)',
    '  subset                Write a subset manifest (reservoir sampling when k << n)',
    '  remove                Remove items by filename (optionally delete files on disk)',
    '  report                Emit a JSON report (timings + counts)',
    '',
    'Common flags:',
    '  --manifest=manifest.json    Path to manifest (default: manifest.json)',
    '  --json                      Output JSON when supported',
    '',
    'Query flags:',
    '  --filename=IMG_0001.jpg     Exact filename lookup (O(1))',
    '  --sourceFile=File:...       Exact sourceFile lookup (O(1))',
    '  --mime=image/jpeg           Filter by mime',
    '  --licenseContains=cc0       Substring match on licenseShortName',
    '  --converted=true|false      Filter by presence of originalFilename',
    '  --limit=100                 Limit output count',
    '',
    'Subset flags:',
    '  --count=50                  Number of items to include',
    '  --seed=myseed               Deterministic selection',
    '  --out=subset.json           Output manifest path (default: manifest.subset.json)',
    '  --copyTo=dir                Optional: copy files into dir (bounded concurrency)',
    '  --imagesDir=images          Source images directory (default: images)',
    '  --concurrency=8             Copy concurrency (default: 8)',
    '',
    'Remove flags:',
    '  --filename=IMG_0001.jpg     Remove a single filename',
    '  --filenames=a,b,c           Remove a CSV list of filenames',
    '  --filenamesFile=path.txt    Remove one filename per line',
    '  --out=manifest.json         Optional: write to a different manifest path',
    '  --deleteFiles               Also delete files from --imagesDir (bounded concurrency)',
    '  --imagesDir=images          Images directory for --deleteFiles (default: images)',
    '  --concurrency=8             Delete concurrency (default: 8)',
    '  --dryRun                    Print what would change without writing/deleting',
    '',
  ];
  console.log(lines.join('\n'));
}

/**
 * @param {unknown} v
 * @returns {string|null}
 */
function normalizeBasename(v) {
  if (typeof v !== 'string') return null;
  const s0 = v.trim();
  if (!s0) return null;

  // Accept inputs like "images/IMG_0001.jpg" or "C:\\...\\IMG_0001.jpg".
  const cleaned = s0.replace(/\\/g, '/');
  const base = path.basename(cleaned);
  if (!base || base === '.' || base === '..') return null;
  return base;
}

/**
 * @param {string} csv
 * @returns {string[]}
 */
function splitCsv(csv) {
  if (!csv) return [];
  return csv
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * @param {string} manifestPath
 */
async function loadManifest(manifestPath) {
  run.addBreadcrumb('load_manifest_start', { manifestPath });
  const txt = await fs.readFile(manifestPath, 'utf8');
  run.addBreadcrumb('load_manifest_ok', { manifestPath, bytes: txt.length });
  const data = JSON.parse(txt);
  const v = validateManifestRoot(data);
  if (v.error) throw new Error(v.error.message);
  return v.ok;
}

async function cmdStats(manifestPath, args) {
  const wantJson = getBoolFlag(args, '--json');
  run.addBreadcrumb('cmd_stats_start', { manifestPath, json: wantJson });

  const { root, items } = await loadManifest(manifestPath);

  const byMime = new Map();
  const byLicense = new Map();
  let converted = 0;
  let missingOnDisk = 0;

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const mime = typeof it?.mime === 'string' && it.mime ? it.mime : 'unknown';
    byMime.set(mime, (byMime.get(mime) || 0) + 1);

    const lic = typeof it?.licenseShortName === 'string' && it.licenseShortName ? it.licenseShortName : 'unknown';
    byLicense.set(lic, (byLicense.get(lic) || 0) + 1);

    if (typeof it?.originalFilename === 'string' && it.originalFilename) converted += 1;
    if (it?.missingOnDiskAt) missingOnDisk += 1;
  }

  const json = {
    manifestPath,
    generatedAt: root?.generatedAt ?? null,
    updatedAt: root?.updatedAt ?? null,
    count: items.length,
    categories: Array.isArray(root?.categories) ? root.categories : null,
    convertedCount: converted,
    missingOnDiskCount: missingOnDisk,
    byMime: Object.fromEntries(Array.from(byMime.entries()).sort((a, b) => b[1] - a[1])),
    byLicense: Object.fromEntries(Array.from(byLicense.entries()).sort((a, b) => b[1] - a[1])),
    conversion: root?.conversion ?? null,
  };

  if (wantJson) {
    run.addBreadcrumb('cmd_stats_ok', { manifestPath, itemCount: items.length, json: true });
    console.log(JSON.stringify(json, null, 2));
    return;
  }

  console.log(`Manifest: ${manifestPath}`);
  console.log(`Items: ${items.length}`);
  console.log(`Converted: ${converted}`);
  console.log(`Missing on disk markers: ${missingOnDisk}`);
  console.log('By mime:');
  for (const [k, v] of Array.from(byMime.entries()).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k}: ${v}`);
  }

  run.addBreadcrumb('cmd_stats_ok', { manifestPath, itemCount: items.length, json: false });
}

async function cmdQuery(manifestPath, args) {
  const limit = Math.max(0, getIntArg(args, '--limit', 0));
  const wantJson = getBoolFlag(args, '--json');
  const filenameExact = args.get('--filename') || '';
  const sourceFileExact = args.get('--sourceFile') || '';

  run.addBreadcrumb('cmd_query_start', {
    manifestPath,
    limit,
    json: wantJson,
    filenameExact: Boolean(filenameExact),
    sourceFileExact: Boolean(sourceFileExact),
  });

  const { items } = await loadManifest(manifestPath);

  if (filenameExact || sourceFileExact) {
    const idx = buildIndex(items, { bySourceFile: Boolean(sourceFileExact) });
    let pos = -1;
    if (filenameExact) pos = idx.byFilename.get(filenameExact) ?? -1;
    else pos = idx.bySourceFile?.get(sourceFileExact) ?? -1;

    const hit = pos >= 0 ? [items[pos]] : [];
    run.addBreadcrumb('cmd_query_ok', {
      manifestPath,
      json: wantJson,
      mode: 'exact',
      by: filenameExact ? 'filename' : 'sourceFile',
      resultCount: hit.length,
    });
    if (wantJson) console.log(JSON.stringify(hit, null, 2));
    else if (hit.length) console.log(hit[0].filename);
    return;
  }

  const mime = String(args.get('--mime') || '').trim();
  const licenseContains = String(args.get('--licenseContains') || '').trim().toLowerCase();
  const convertedRaw = String(args.get('--converted') || '').trim().toLowerCase();
  const convertedFilter =
    convertedRaw === 'true' ? true : convertedRaw === 'false' ? false : null;

  const out = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it) continue;
    if (mime && it.mime !== mime) continue;
    if (licenseContains) {
      const lic = typeof it.licenseShortName === 'string' ? it.licenseShortName.toLowerCase() : '';
      if (!lic.includes(licenseContains)) continue;
    }
    if (convertedFilter !== null) {
      const isConverted = typeof it.originalFilename === 'string' && it.originalFilename.length > 0;
      if (isConverted !== convertedFilter) continue;
    }
    out.push(it);
    if (limit && out.length >= limit) break;
  }

  run.addBreadcrumb('cmd_query_ok', {
    manifestPath,
    json: wantJson,
    mode: 'scan',
    resultCount: out.length,
  });
  if (wantJson) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  for (let i = 0; i < out.length; i++) console.log(out[i].filename);
}

async function cmdSubset(manifestPath, args) {
  const count = getIntArg(args, '--count', 0);
  const seed = String(args.get('--seed') || '');
  const outPath = args.get('--out') || 'manifest.subset.json';
  const copyTo = String(args.get('--copyTo') || '').trim();
  const imagesDir = String(args.get('--imagesDir') || 'images');
  const concurrency = Math.max(1, Math.min(64, getIntArg(args, '--concurrency', 8)));

  run.addBreadcrumb('cmd_subset_start', {
    manifestPath,
    count,
    seed: seed || null,
    outPath,
    copyTo: copyTo || null,
    imagesDir: copyTo ? imagesDir : null,
    concurrency: copyTo ? concurrency : null,
  });

  const { root, items } = await loadManifest(manifestPath);

  if (count <= 0) {
    throw new Error('--count must be > 0');
  }

  const rnd = createSeededRng(seed);
  const n = items.length;

  const selectionAlgo = count * 4 < n ? 'reservoir' : 'partial_shuffle';
  const selected =
    selectionAlgo === 'reservoir'
      ? reservoirSample(items, count, rnd)
      : selectByPartialShuffle(items, count, rnd);

  const ordered = orderByImgIndex(selected);
  await fs.mkdir(path.dirname(outPath), { recursive: true });

  // Preserve root metadata; writer will update count/updatedAt/items.
  const rootMeta = {};
  for (const k of Object.keys(root)) {
    if (k === 'items' || k === 'count' || k === 'updatedAt') continue;
    const v = root[k];
    if (v === undefined) continue;
    rootMeta[k] = v;
  }

  run.addBreadcrumb('write_manifest_start', { outPath, itemCount: ordered.length });
  const w = await writeManifestAtomicAuto(outPath, rootMeta, ordered, { prettySmallThresholdItems: 5000 });
  if (w.error) throw new Error(w.error.message);
  run.addBreadcrumb('write_manifest_ok', { outPath, itemCount: ordered.length });

  if (copyTo) {
    await fs.mkdir(copyTo, { recursive: true });

    let copied = 0;
    let missing = 0;
    let errors = 0;

    run.addBreadcrumb('pool_start', { phase: 'copy', concurrency, total: ordered.length, imagesDir, copyTo });
    await runPool(
      ordered,
      async (it) => {
        const fn = it?.filename;
        if (typeof fn !== 'string' || !fn) return;
        const src = path.join(imagesDir, fn);
        const dst = path.join(copyTo, fn);
        try {
          await fs.copyFile(src, dst);
          copied += 1;
        } catch (e) {
          if (e?.code === 'ENOENT') missing += 1;
          else errors += 1;
        }
      },
      concurrency,
    );

    run.addBreadcrumb('pool_done', { phase: 'copy', concurrency, total: ordered.length, copied, missing, errors });
  }

  run.addBreadcrumb('cmd_subset_ok', {
    manifestPath,
    outPath,
    n,
    selectedCount: ordered.length,
    algo: selectionAlgo,
    copyTo: copyTo || null,
  });
  console.log(`Wrote subset manifest with ${ordered.length} item(s): ${outPath}`);
}

async function cmdRemove(manifestPath, args) {
  const dryRun = getBoolFlag(args, '--dryRun');
  const deleteFiles = getBoolFlag(args, '--deleteFiles');
  const imagesDir = String(args.get('--imagesDir') || 'images');
  const concurrency = Math.max(1, Math.min(64, getIntArg(args, '--concurrency', 8)));
  const outPath = String(args.get('--out') || manifestPath);

  const requested = new Set();

  const one = normalizeBasename(args.get('--filename'));
  if (one) requested.add(one);

  const csvRaw = String(args.get('--filenames') || '');
  if (csvRaw) {
    const parts = splitCsv(csvRaw);
    for (let i = 0; i < parts.length; i++) {
      const n = normalizeBasename(parts[i]);
      if (n) requested.add(n);
    }
  }

  const fileListPath = String(args.get('--filenamesFile') || '').trim();
  if (fileListPath) {
    const txt = await fs.readFile(fileListPath, 'utf8');
    const lines = txt.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const n = normalizeBasename(lines[i]);
      if (n) requested.add(n);
    }
  }

  if (requested.size === 0) {
    throw new Error('remove: provide --filename, --filenames, or --filenamesFile');
  }

  run.addBreadcrumb('cmd_remove_start', {
    manifestPath,
    outPath,
    dryRun,
    deleteFiles,
    requestedCount: requested.size,
    imagesDir: deleteFiles ? imagesDir : null,
    concurrency: deleteFiles ? concurrency : null,
  });

  const { root, items } = await loadManifest(manifestPath);

  const removedNames = new Set();
  let removedCount = 0;

  if (dryRun) {
    for (let i = 0; i < items.length; i++) {
      const fn = items[i]?.filename;
      if (typeof fn !== 'string' || !fn) continue;
      if (!requested.has(fn)) continue;
      removedCount += 1;
      removedNames.add(fn);
    }
  } else {
    // In-place compaction: O(n) time, O(1) extra memory.
    let w = 0;
    for (let r = 0; r < items.length; r++) {
      const it = items[r];
      const fn = it?.filename;
      if (typeof fn === 'string' && fn && requested.has(fn)) {
        removedCount += 1;
        removedNames.add(fn);
        continue;
      }
      items[w++] = it;
    }
    items.length = w;
  }

  const missing = [];
  for (const fn of requested) {
    if (!removedNames.has(fn)) missing.push(fn);
  }

  if (dryRun) {
    console.log(
      `Dry run: would remove ${removedCount} manifest entr${removedCount === 1 ? 'y' : 'ies'} ` +
        `for ${removedNames.size}/${requested.size} requested filename(s).`,
    );
    if (missing.length) {
      console.log(`Not found in manifest: ${missing.slice(0, 20).join(', ')}${missing.length > 20 ? ', ...' : ''}`);
    }
    if (deleteFiles) {
      console.log(`Dry run: would delete files from ${imagesDir} (concurrency=${concurrency}).`);
    }
    run.addBreadcrumb('cmd_remove_ok', {
      manifestPath,
      outPath,
      dryRun: true,
      removedCount,
      foundCount: removedNames.size,
      requestedCount: requested.size,
      missingCount: missing.length,
      deleteFiles,
    });
    return;
  }

  if (removedCount > 0) {
    run.addBreadcrumb('write_manifest_start', { outPath, itemCount: items.length });
    const w = await writeManifestAtomicAuto(outPath, root, items, { prettySmallThresholdItems: 5000 });
    if (w.error) throw new Error(w.error.message);
    run.addBreadcrumb('write_manifest_ok', { outPath, itemCount: items.length });
  }

  if (deleteFiles) {
    const names = Array.from(requested);
    let deleted = 0;
    let notFound = 0;
    let errors = 0;

    run.addBreadcrumb('pool_start', { phase: 'delete', concurrency, total: names.length, imagesDir });
    await runPool(
      names,
      async (fn) => {
        const p = path.join(imagesDir, fn);
        try {
          await fs.rm(p);
          deleted += 1;
        } catch (e) {
          if (e?.code === 'ENOENT') notFound += 1;
          else errors += 1;
        }
      },
      concurrency,
    );
    run.addBreadcrumb('pool_done', { phase: 'delete', concurrency, total: names.length, deleted, notFound, errors });

    console.log(`Deleted ${deleted} file(s) from ${imagesDir}. Missing=${notFound} errors=${errors}.`);
  }

  run.addBreadcrumb('cmd_remove_ok', {
    manifestPath,
    outPath,
    dryRun: false,
    removedCount,
    foundCount: removedNames.size,
    requestedCount: requested.size,
    missingCount: missing.length,
    deleteFiles,
  });
  console.log(
    `Removed ${removedCount} manifest entr${removedCount === 1 ? 'y' : 'ies'} ` +
      `for ${removedNames.size}/${requested.size} requested filename(s).`,
  );
  console.log(`Manifest out: ${outPath}`);
  if (missing.length) {
    console.log(`Not found in manifest: ${missing.slice(0, 20).join(', ')}${missing.length > 20 ? ', ...' : ''}`);
  }
}

async function cmdReport(manifestPath, args) {
  const wantOut = String(args.get('--out') || '').trim();
  run.addBreadcrumb('cmd_report_start', { manifestPath, out: wantOut || null });

  const t0 = process.hrtime.bigint();
  const txt = await fs.readFile(manifestPath, 'utf8');
  const t1 = process.hrtime.bigint();
  const data = JSON.parse(txt);
  const t2 = process.hrtime.bigint();

  const v = validateManifestRoot(data);
  if (v.error) throw new Error(v.error.message);
  const { root, items } = v.ok;
  const t3 = process.hrtime.bigint();

  const idx = buildIndex(items, { bySourceFile: true });
  const t4 = process.hrtime.bigint();

  const mem = process.memoryUsage();
  const report = {
    manifestPath,
    timingsMs: {
      readFile: Number(t1 - t0) / 1e6,
      jsonParse: Number(t2 - t1) / 1e6,
      validate: Number(t3 - t2) / 1e6,
      index: Number(t4 - t3) / 1e6,
    },
    counts: {
      items: items.length,
      byFilename: idx.byFilename.size,
      byOriginalFilename: idx.byOriginalFilename.size,
      bySourceFile: idx.bySourceFile?.size || 0,
    },
    rootMeta: {
      generatedAt: root?.generatedAt ?? null,
      updatedAt: root?.updatedAt ?? null,
      categories: Array.isArray(root?.categories) ? root.categories : null,
      conversion: root?.conversion ?? null,
    },
    memory: {
      rss: mem.rss,
      heapUsed: mem.heapUsed,
      heapTotal: mem.heapTotal,
    },
  };

  const outJson = JSON.stringify(report, null, 2);
  if (wantOut) {
    await fs.mkdir(path.dirname(wantOut), { recursive: true });
    await fs.writeFile(wantOut, outJson, 'utf8');
    run.addBreadcrumb('cmd_report_ok', { manifestPath, out: wantOut, wroteFile: true });
    console.log(`Wrote report: ${wantOut}`);
    return;
  }
  run.addBreadcrumb('cmd_report_ok', { manifestPath, out: null, wroteFile: false });
  console.log(outJson);
}

async function main() {
  const cmd = (process.argv[2] || '').toLowerCase();
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    printHelp();
    process.exit(0);
  }

  const args = parseArgv(process.argv, { startIndex: 3 });
  const manifestPath = args.get('--manifest') || 'manifest.json';
  const jsonOnly = getBoolFlag(args, '--json') || cmd === 'report';

  run.addBreadcrumb('main_start', { cmd, manifestPath, jsonOnly });

  if (cmd === 'stats') return cmdStats(manifestPath, args);
  if (cmd === 'query') return cmdQuery(manifestPath, args);
  if (cmd === 'subset') return cmdSubset(manifestPath, args);
  if (cmd === 'remove' || cmd === 'rm' || cmd === 'delete' || cmd === 'del') return cmdRemove(manifestPath, args);
  if (cmd === 'report') return cmdReport(manifestPath, args);

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(1);
}

main().catch((e) => {
  const cmd = (process.argv[2] || '').toLowerCase();
  const args = parseArgv(process.argv, { startIndex: 3 });
  const manifestPath = args.get('--manifest') || 'manifest.json';
  const jsonOnly = getBoolFlag(args, '--json') || cmd === 'report';
  printScriptError(e, run, {
    command: cmd || null,
    jsonOnly,
    meta: { manifestPath, flags: Array.from(args.entries()) },
  });
  process.exit(1);
});
