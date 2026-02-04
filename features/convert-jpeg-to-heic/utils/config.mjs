/**
 * CLI argument parsing and frozen config creation.
 * Replaces the global mutable constants from the original monolith.
 * Config is an explicit dependency passed to all services.
 */

import { Ok, Err } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { parseArgv, parseBool } from '../../../lib/common/cli.mjs';
import { ErrorCode } from '../errors/codes.mjs';

const VALID_FORMATS = ['auto', 'heic', 'avif'];

/**
 * Parse CLI arguments into a validated, frozen config object.
 * @param {string[]} argv - Typically process.argv
 * @returns {Result<Object>}
 */
export function parseCliConfig(argv) {
  const args = parseArgv(argv);

  const requestedFormat = (args.get('--format') || args.get('--outputFormat') || 'heic').toLowerCase();
  if (!VALID_FORMATS.includes(requestedFormat)) {
    return Err(makeError(
      ErrorCode.INVALID_FORMAT,
      `Invalid --format. Use one of: ${VALID_FORMATS.join(', ')} (got ${requestedFormat})`,
    ));
  }

  const verbose = parseBool(args.get('--verbose'), false) || parseBool(args.get('--debug'), false);

  const config = Object.freeze({
    manifestPath:     args.get('--manifest') || 'manifest.json',
    outDir:           args.get('--out') || 'images',
    quality:          Number(args.get('--quality') || 70),
    countArg:         args.get('--count'),
    countProvided:    args.has('--count'),
    overwrite:        parseBool(args.get('--overwrite'), false),
    removeOriginal:   parseBool(args.get('--removeOriginal'), true),
    backupManifest:   parseBool(args.get('--backupManifest'), true),
    verbose,
    dryRun:           parseBool(args.get('--dryRun'), false),
    seed:             args.get('--seed') || '',
    maxEdge:          Number(args.get('--maxEdge') || 0),
    concurrency:      Number(args.get('--concurrency') || 2),
    preferredBackend: (args.get('--backend') || 'auto').toLowerCase(),
    requestedFormat,
    logVerbose:       verbose ? (msg) => console.log(`[verbose] ${msg}`) : () => {},
  });

  return Ok(config);
}
