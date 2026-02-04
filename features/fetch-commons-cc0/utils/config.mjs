/**
 * CLI argument parsing and frozen config creation.
 * Config is the only input to the feature; everything else is injected via deps.
 */

import { Ok, Err } from "../../../lib/errors/result.mjs";
import { makeError } from "../../../lib/errors/error.mjs";
import { parseArgv, parseBool } from "../../../lib/common/cli.mjs";
import { ErrorCode } from "../errors/codes.mjs";
import {
  snapToThumbnailStep,
  WIKIMEDIA_THUMBNAIL_STEPS,
  isNonEmptyArray,
  isNonEmptyString,
} from "./guards.mjs";

const DEFAULT_CATEGORIES = Object.freeze([
  "Images_from_Pxhere",
  "Images_from_Pixnio",
  "Images_from_Pixabay",
]);

/**
 * Preserve historical semantics: any unknown provided value enables the flag.
 * @param {unknown} v
 * @param {boolean} defaultValue
 */
const parseBoolArg = (v, defaultValue = false) => parseBool(v, defaultValue, { unknown: "true" });

/**
 * Parse a numeric CLI arg with strict handling of empty strings and NaN.
 * Empty string, 0, and other falsy numeric values are treated as invalid when min > 0.
 * @param {Map<string,string>} args
 * @param {string} key
 * @param {number} defaultValue
 * @param {{ integer?: boolean, min?: number, max?: number }} [opts]
 * @returns {{ ok: number, error: null } | { ok: null, error: object }}
 */
function parseNumberArg(args, key, defaultValue, opts = {}) {
  if (!args.has(key)) return Ok(defaultValue);
  const raw = args.get(key);
  if (raw === "" || raw === undefined || raw === null) {
    return Err(makeError(ErrorCode.INVALID_CONFIG, `Missing value for ${key}`));
  }
  const n0 = Number(raw);
  if (!Number.isFinite(n0)) {
    return Err(
      makeError(
        ErrorCode.INVALID_CONFIG,
        `Invalid number for ${key} (got ${JSON.stringify(raw)})`,
      ),
    );
  }
  const n = opts.integer ? Math.trunc(n0) : n0;
  if (opts.min !== undefined && n < opts.min) {
    return Err(
      makeError(
        ErrorCode.INVALID_CONFIG,
        `${key} must be >= ${opts.min} (got ${n})`,
      ),
    );
  }
  if (opts.max !== undefined && n > opts.max) {
    return Err(
      makeError(
        ErrorCode.INVALID_CONFIG,
        `${key} must be <= ${opts.max} (got ${n})`,
      ),
    );
  }
  return Ok(n);
}

/**
 * Parse CLI arguments into a validated, frozen config object.
 * @param {string[]} argv - Typically process.argv
 * @returns {Result<Object>}
 */
export function parseCliConfig(argv) {
  if (!argv || !Array.isArray(argv) || argv.length < 2) {
    return Err(
      makeError(
        ErrorCode.INVALID_CONFIG,
        "parseCliConfig: argv must be process.argv-like",
      ),
    );
  }

  const args = parseArgv(argv);

  const resume = parseBoolArg(args.get("--resume"), false);
  const verbose =
    parseBoolArg(args.get("--verbose"), false) ||
    parseBoolArg(args.get("--debug"), false);

  const countR = parseNumberArg(args, "--count", 500, {
    integer: true,
    min: 0,
  });
  if (countR.error) return countR;

  const outDir = args.get("--out") ?? "images";
  if (!isNonEmptyString(outDir)) {
    return Err(
      makeError(
        ErrorCode.INVALID_CONFIG,
        `--out must be a non-empty string (got ${JSON.stringify(outDir)})`,
      ),
    );
  }

  const categoriesRaw = args.get("--categories");
  if (args.has("--categories") && !String(categoriesRaw ?? "").trim()) {
    return Err(
      makeError(ErrorCode.INVALID_CONFIG, "Missing value for --categories"),
    );
  }
  const categories = (
    categoriesRaw ? String(categoriesRaw) : DEFAULT_CATEGORIES.join(",")
  )
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!isNonEmptyArray(categories)) {
    return Err(
      makeError(
        ErrorCode.INVALID_CONFIG,
        "--categories must contain at least one category",
      ),
    );
  }

  const requestedMaxWidthR = parseNumberArg(args, "--maxWidth", 1920, {
    integer: true,
    min: 1,
  });
  if (requestedMaxWidthR.error) return requestedMaxWidthR;
  const requestedMaxWidth = requestedMaxWidthR.ok;
  const maxWidth = snapToThumbnailStep(requestedMaxWidth);

  const maxBytesR = parseNumberArg(args, "--maxBytes", 12_000_000, {
    integer: true,
    min: 1,
  });
  if (maxBytesR.error) return maxBytesR;

  const concurrencyR = parseNumberArg(args, "--concurrency", 2, {
    integer: true,
    min: 1,
    max: 32,
  });
  if (concurrencyR.error) return concurrencyR;

  const infoBatchSizeR = parseNumberArg(args, "--infoBatchSize", 10, {
    integer: true,
    min: 1,
    max: 50,
  });
  if (infoBatchSizeR.error) return infoBatchSizeR;

  const minDelayMsR = parseNumberArg(args, "--minDelayMs", 2000, {
    integer: true,
    min: 0,
    max: 600_000,
  });
  if (minDelayMsR.error) return minDelayMsR;

  const maxDelayMsR = parseNumberArg(args, "--maxDelayMs", 6000, {
    integer: true,
    min: 0,
    max: 600_000,
  });
  if (maxDelayMsR.error) return maxDelayMsR;

  const min429WaitMsR = parseNumberArg(args, "--min429WaitMs", 0, {
    integer: true,
    min: 0,
    max: 3_600_000,
  });
  if (min429WaitMsR.error) return min429WaitMsR;

  const throttleMinMs = minDelayMsR.ok;
  const throttleMaxMs = Math.max(throttleMinMs, maxDelayMsR.ok);

  // IMPORTANT: Wikimedia requires an informative User-Agent with contact info.
  if (
    args.has("--userAgent") &&
    !String(args.get("--userAgent") ?? "").trim()
  ) {
    return Err(
      makeError(ErrorCode.INVALID_CONFIG, "Missing value for --userAgent"),
    );
  }
  const userAgent =
    args.get("--userAgent") || "CoolResplashClone/1.0 (user@madeup.edu)";
  if (!isNonEmptyString(userAgent)) {
    return Err(
      makeError(
        ErrorCode.INVALID_CONFIG,
        "--userAgent must be a non-empty string",
      ),
    );
  }

  const allowedMime = new Set(["image/jpeg", "image/png"]);

  const config = Object.freeze({
    count: countR.ok,
    outDir,
    categories,
    resume,
    verbose,

    requestedMaxWidth,
    maxWidth,
    maxBytes: maxBytesR.ok,
    concurrency: concurrencyR.ok,
    imageInfoBatchSize: infoBatchSizeR.ok,

    throttleMinMs,
    throttleMaxMs,
    min429WaitMs: min429WaitMsR.ok,

    allowedMime,
    commonsApiUrl: "https://commons.wikimedia.org/w/api.php",
    userAgent,

    logVerbose: verbose ? (msg) => console.log(`[verbose] ${msg}`) : () => {},
    logDebug: verbose ? (msg) => console.log(`[debug] ${msg}`) : () => {},

    _wikiThumbnailSteps: WIKIMEDIA_THUMBNAIL_STEPS,
  });

  return Ok(config);
}
