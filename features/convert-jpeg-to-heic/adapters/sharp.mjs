/**
 * sharp adapter — probe and convert for HEIC (HEVC) and AVIF (AV1).
 * Preferred backend when sharp is installed with the right native codecs.
 */

import { Ok, Err, tryAsync } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { ErrorCode } from '../errors/codes.mjs';

export const NAME = 'sharp';
export const FORMATS = ['heic', 'avif'];

/** @type {object|null} Cached sharp module */
let _sharp = null;

/**
 * Lazily load the sharp module. Caches the result.
 * @returns {Promise<Result<object>>}
 */
export async function loadSharp() {
  if (_sharp) return Ok(_sharp);
  const result = await tryAsync(async () => {
    const mod = await import('sharp');
    return mod.default || mod;
  });
  if (result.error !== null) return result;
  _sharp = result.ok;
  return Ok(_sharp);
}

/**
 * Probe encoder availability by attempting to encode a tiny 1×1 image.
 * @param {{ format: string, samplePath?: string, config?: object }} opts
 * @returns {Promise<Result<{ codec: string }>>}
 */
export async function probe({ format }) {
  const loadResult = await loadSharp();
  if (loadResult.error !== null) return loadResult;
  const sharp = loadResult.ok;

  const base = sharp({
    create: { width: 1, height: 1, channels: 3, background: { r: 0, g: 0, b: 0 } },
  });

  if (format === 'heic') {
    if (!sharp?.format?.heif) return Err(makeError(ErrorCode.BACKEND_NOT_FOUND, 'sharp: heif format not available'));
    const result = await tryAsync(() => base.clone().heif({ quality: 50, compression: 'hevc' }).toBuffer());
    if (result.error !== null) return Err(makeError(ErrorCode.BACKEND_NOT_FOUND, `sharp HEIC probe failed: ${result.error.message}`, result.error.cause));
    return Ok({ codec: 'hevc' });
  }

  if (format === 'avif') {
    if (!sharp?.format?.avif && !sharp?.format?.heif) return Err(makeError(ErrorCode.BACKEND_NOT_FOUND, 'sharp: avif format not available'));
    const result = await tryAsync(() => base.clone().avif({ quality: 50 }).toBuffer());
    if (result.error !== null) return Err(makeError(ErrorCode.BACKEND_NOT_FOUND, `sharp AVIF probe failed: ${result.error.message}`, result.error.cause));
    return Ok({ codec: 'av1' });
  }

  return Err(makeError(ErrorCode.BACKEND_NOT_FOUND, `sharp: unknown format ${format}`));
}

/**
 * Convert a single image using sharp.
 * @param {{ inPath: string, outPath: string, quality: number, format: string, maxEdge: number, deps?: object }} opts
 * @returns {Promise<Result<{ tool: string, outputFormat: string, codec: string }>>}
 */
export async function convert({ inPath, outPath, quality, format, maxEdge }) {
  const loadResult = await loadSharp();
  if (loadResult.error !== null) return loadResult;
  const sharp = loadResult.ok;

  return tryAsync(async () => {
    let img = sharp(inPath, { failOn: 'none' }).rotate();
    if (maxEdge && maxEdge > 0) {
      img = img.resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true });
    }

    if (format === 'heic') {
      await img.heif({ quality, compression: 'hevc' }).toFile(outPath);
      return { tool: 'sharp', outputFormat: 'heic', codec: 'hevc' };
    }

    if (format === 'avif') {
      await img.avif({ quality }).toFile(outPath);
      return { tool: 'sharp', outputFormat: 'avif', codec: 'av1' };
    }

    throw new Error(`Unsupported format for sharp: ${format}`);
  });
}
