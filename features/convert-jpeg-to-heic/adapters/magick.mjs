/**
 * ImageMagick (magick) adapter — probe and convert for HEIC and AVIF.
 * Requires ImageMagick built with libheif delegate for HEIC support.
 */

import { Ok, Err } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { ErrorCode } from '../errors/codes.mjs';
import { runCmd, commandExists } from '../utils/process.mjs';

export const NAME = 'magick';
export const FORMATS = ['heic', 'avif'];

/**
 * Probe ImageMagick availability (does not test actual format support — that fails per-file).
 * @param {{ format: string }} opts
 * @returns {Promise<Result<{ codec: string }>>}
 */
export async function probe({ format }) {
  const exists = await commandExists('magick');
  if (!exists) {
    return Err(makeError(ErrorCode.BACKEND_NOT_FOUND, 'ImageMagick (magick) not found on PATH'));
  }
  const codec = format === 'heic' ? 'hevc-or-available' : 'av1-or-available';
  return Ok({ codec });
}

/**
 * Convert a single image using ImageMagick.
 * @param {{ inPath: string, outPath: string, quality: number, format: string, maxEdge: number }} opts
 * @returns {Promise<Result<{ tool: string, outputFormat: string, codec: string }>>}
 */
export async function convert({ inPath, outPath, quality, format, maxEdge }) {
  const args = [inPath];
  if (maxEdge && maxEdge > 0) args.push('-resize', `${maxEdge}x${maxEdge}>`);
  args.push('-quality', String(quality), outPath);

  const result = await runCmd('magick', args);
  if (result.error !== null) return result;

  const codec = format === 'heic' ? 'hevc-or-available' : 'av1-or-available';
  return Ok({ tool: 'imagemagick', outputFormat: format, codec });
}
