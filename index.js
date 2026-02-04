#!/usr/bin/env node
/**
 * Repo CLI entrypoint.
 *
 * Usage:
 *   node . fetch   [args...]   -> scripts/fetch-commons-cc0.mjs
 *   node . convert [args...]   -> scripts/convert-jpeg-to-heic.mjs
 *   node . help
 *
 * We keep this as a tiny dispatcher so the repo has a single obvious entrypoint,
 * while still allowing each script to keep its own flags and behavior.
 */

const path = require("node:path");
const { spawn } = require("node:child_process");

const SCRIPTS = {
  fetch: "fetch-commons-cc0.mjs",
  download: "fetch-commons-cc0.mjs",
  convert: "convert-jpeg-to-heic.mjs",
  heic: "convert-jpeg-to-heic.mjs",
};

function printHelp() {
  const lines = [
    "test-images-for-camera-roll",
    "",
    "Commands:",
    "  fetch    Download CC0/public-domain images from Wikimedia Commons and write manifest.json",
    "  convert  Convert JPEGs in images/ to HEIC (and update manifest.json)",
    "  help     Show the full terminal manual",
    "",
    "Examples:",
    "  node . fetch --count=50 --out=images",
    "  node . convert --backend=heifenc --count=10",
    "",
    "Notes:",
    "  - All flags after the command are passed through to the underlying script unchanged.",
    "  - See README.md for command flags and troubleshooting.",
    "  - Run: node . help  (for the full manual).",
  ];
  console.log(lines.join("\n"));
}

function printManual() {
  const lines = [
    "TEST-IMAGES-FOR-CAMERA-ROLL(1)",
    "",
    "NAME",
    "  test-images-for-camera-roll - generate image datasets + manifests for camera roll/gallery testing",
    "",
    "SYNOPSIS",
    "  node . <command> [args...]",
    "  node . help",
    "",
    "DESCRIPTION",
    "  This repository contains scripts to:",
    "  - Download CC0/public-domain images from Wikimedia Commons into an output folder (default: images/)",
    "  - Generate/maintain a manifest.json with license + attribution metadata",
    "  - Convert JPEGs to HEIC (HEVC) and update the manifest accordingly",
    "",
    "COMMANDS",
    "  fetch",
    "    Download images and write manifest.json",
    "",
    "    Examples:",
    "      node . fetch --count=50 --out=images",
    "      node . fetch --count=100 --concurrency=1 --minDelayMs=4000 --maxDelayMs=8000 --out=images",
    "",
    "    Notes:",
    "    - Wikimedia rate limits aggressively (HTTP 429). Keep concurrency low and delays non-trivial.",
    "    - Thumbnails must use Wikimedia cached step sizes (the fetch script snaps maxWidth automatically).",
    "    - Resume mid-run with --resume to avoid re-downloading existing IMG_####.* files.",
    "",
    "  convert",
    "    Convert JPEGs in images/ to HEIC and update manifest.json",
    "",
    "    Defaults:",
    "    - Converts ~half of eligible JPEGs on disk (unless you pass --count).",
    "    - Output format defaults to HEIC. Use --format=heic|auto|avif.",
    "",
    "    HEIC prerequisites (recommended):",
    "      brew install libheif x265",
    "",
    "    Examples:",
    "      node . convert --backend=heifenc",
    "      node . convert --count=1 --backend=heifenc --removeOriginal=false --verbose",
    "",
    "FILES",
    "  images/",
    "    Default output directory for downloaded images.",
    "",
    "  manifest.json",
    "    Dataset manifest with items[]. The scripts update this file atomically.",
    "",
    "TROUBLESHOOTING",
    "  HTTP 429 Too Many Requests",
    "    - Reduce --concurrency (1 is safest).",
    "    - Increase delays: --minDelayMs/--maxDelayMs.",
    "    - Consider a 429 floor: --min429WaitMs=30000 (fetch script).",
    "",
    "  HEIC conversion fails",
    "    - If you see: heifsave: Unsupported compression",
    "      Your local sharp build can’t encode HEVC. Install and use heif-enc:",
    "        brew install libheif x265",
    "        node . convert --backend=heifenc",
    "",
    "SEE ALSO",
    "  README.md",
    "",
  ];
  console.log(lines.join("\n"));
}

function runScript(scriptFile, passThroughArgs) {
  const scriptPath = path.join(__dirname, "scripts", scriptFile);
  const child = spawn(process.execPath, [scriptPath, ...passThroughArgs], {
    stdio: "inherit",
  });
  child.on("close", (code, signal) => {
    if (signal) {
      process.exitCode = 1;
      return;
    }
    process.exitCode = code ?? 0;
  });
  child.on("error", (err) => {
    console.error(err?.message || String(err));
    process.exitCode = 1;
  });
}

const argv = process.argv.slice(2);
const cmd = (argv[0] || "").toLowerCase();

if (!cmd || cmd === "--help" || cmd === "-h") {
  printHelp();
  process.exit(0);
}

if (cmd === "help" || cmd === "man") {
  printManual();
  process.exit(0);
}

if (cmd.startsWith("-")) {
  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(1);
}

const scriptFile = SCRIPTS[cmd];
if (!scriptFile) {
  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(1);
}

runScript(scriptFile, argv.slice(1));
