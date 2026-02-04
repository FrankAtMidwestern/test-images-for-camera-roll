/**
 * Backend resolver — data-driven adapter selection.
 * Loops ADAPTER_ORDER × desired formats, probing each until one succeeds.
 * Adding a new backend = add an adapter file + append to ADAPTER_ORDER.
 */

import { Ok, Err, isErr } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { ErrorCode } from '../errors/codes.mjs';
import * as sharpAdapter from '../adapters/sharp.mjs';
import * as heifEncAdapter from '../adapters/heif-enc.mjs';
import * as magickAdapter from '../adapters/magick.mjs';
import * as sipsAdapter from '../adapters/sips.mjs';

const ADAPTER_ORDER = [sharpAdapter, heifEncAdapter, magickAdapter, sipsAdapter];

const BACKEND_NAME_MAP = {
  'sharp': sharpAdapter,
  'heifenc': heifEncAdapter,
  'heif-enc': heifEncAdapter,
  'magick': magickAdapter,
  'sips': sipsAdapter,
};

/**
 * Resolve an encoder backend for the requested format.
 *
 * @param {{ sampleInputPath: string, requestedFormat: string, preferredBackend: string, config: object }} opts
 * @returns {Promise<Result<{ adapter: object, format: string, codec: string, adapterName: string, deps: object }>>}
 */
export async function resolveBackend({ sampleInputPath, requestedFormat, preferredBackend, config }) {
  const desired = requestedFormat === 'auto' ? ['heic', 'avif'] : [requestedFormat];
  const attemptNotes = [];

  // Determine adapter order based on preference
  const adapterList = preferredBackend === 'auto'
    ? ADAPTER_ORDER
    : BACKEND_NAME_MAP[preferredBackend]
      ? [BACKEND_NAME_MAP[preferredBackend]]
      : [];

  if (adapterList.length === 0) {
    return Err(makeError(ErrorCode.BACKEND_NOT_FOUND, `Unknown backend: ${preferredBackend}`));
  }

  // Pre-resolve sharp for heif-enc pre-resize dependency
  let sharpModule = null;
  const sharpLoadResult = await sharpAdapter.loadSharp();
  if (!isErr(sharpLoadResult)) sharpModule = sharpLoadResult.ok;

  for (const format of desired) {
    for (const adapter of adapterList) {
      // Skip adapters that don't support this format
      if (!adapter.FORMATS.includes(format)) continue;

      const probeResult = await adapter.probe({ format, samplePath: sampleInputPath, config });

      if (isErr(probeResult)) {
        config.logVerbose(`${adapter.NAME} probe for ${format} failed: ${probeResult.error.message}`);
        attemptNotes.push(`${adapter.NAME}(${format}): ${probeResult.error.message}`);

        // If user pinned this backend, fail immediately
        if (preferredBackend !== 'auto') {
          return Err(makeError(
            ErrorCode.BACKEND_NOT_FOUND,
            `Backend ${preferredBackend} requested but failed: ${probeResult.error.message}`,
            probeResult.error,
          ));
        }
        continue;
      }

      return Ok({
        adapter,
        format,
        codec: probeResult.ok.codec,
        adapterName: adapter.NAME,
        deps: { sharp: sharpModule },
      });
    }
  }

  // No backend found — build a helpful error message
  if (requestedFormat === 'auto') {
    return Err(makeError(
      ErrorCode.BACKEND_NOT_FOUND,
      [
        'No usable encoder found for either HEIC or AVIF on this machine.',
        'Try one of:',
        '- Use sharp (AVIF is usually easiest): npm i sharp',
        '- Install ImageMagick (magick) with libheif/AVIF support',
        '- On macOS, ensure sips can actually write HEIC in this environment',
      ].join('\n'),
    ));
  }

  return Err(makeError(
    ErrorCode.BACKEND_NOT_FOUND,
    [
      `No usable encoder backend found for format=${requestedFormat}.`,
      '',
      'Tried:',
      attemptNotes.length ? `- ${attemptNotes.join('\n- ')}` : '- (no candidates)',
      '',
      'To enable HEIC conversion, install one of:',
      '- libheif CLI (heif-enc) with an HEVC encoder (x265/kvazaar)',
      '- ImageMagick (magick) with HEIC delegate (libheif)',
      '',
      'If you want to allow fallback, use --format=auto (will use AVIF if HEIC is unavailable).',
    ].join('\n'),
  ));
}
