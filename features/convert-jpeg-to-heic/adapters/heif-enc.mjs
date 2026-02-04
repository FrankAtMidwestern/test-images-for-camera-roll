/**
 * heif-enc adapter — libheif CLI encoder for HEIC (HEVC).
 * Includes quality-flag fallback for builds that don't support -q.
 * Uses deps.sharp for pre-resize when maxEdge > 0 (resolved once at startup).
 */

import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { Ok, Err, tryAsync } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { ErrorCode } from '../errors/codes.mjs';
import { runCmd, commandExists } from '../utils/process.mjs';
import { fileExists, safeUnlink } from '../utils/fs.mjs';

export const NAME = 'heif-enc';
export const FORMATS = ['heic'];

/**
 * Run heif-enc with quality flag, falling back to no-quality if unsupported.
 * @param {{ inputPath: string, outputPath: string, quality: number }} opts
 * @returns {Promise<Result<{ usedQualityFlag: boolean }>>}
 */
async function runHeifEnc({ inputPath, outputPath, quality }) {
  const first = await runCmd('heif-enc', ['-q', String(quality), inputPath, outputPath]);
  if (first.error === null) return Ok({ usedQualityFlag: true });

  // Some builds don't support -q. Retry without it if the error looks like a usage issue.
  const msg = first.error.message || '';
  if (/(unknown|unrecognized) option|invalid option|usage:/i.test(msg)) {
    const second = await runCmd('heif-enc', [inputPath, outputPath]);
    if (second.error !== null) return second;
    return Ok({ usedQualityFlag: false });
  }

  return first;
}

/**
 * Probe heif-enc availability by attempting a test encode.
 * @param {{ format: string, samplePath: string, config?: object }} opts
 * @returns {Promise<Result<{ codec: string }>>}
 */
export async function probe({ samplePath }) {
  const exists = await commandExists('heif-enc');
  if (!exists) {
    return Err(makeError(ErrorCode.BACKEND_NOT_FOUND, 'heif-enc not found on PATH'));
  }

  const tmpOut = path.join(os.tmpdir(), `probe_${process.pid}_${crypto.randomBytes(4).toString('hex')}.heic`);
  const result = await runHeifEnc({ inputPath: samplePath, outputPath: tmpOut, quality: 50 });
  await safeUnlink(tmpOut);

  if (result.error !== null) {
    return Err(makeError(ErrorCode.BACKEND_NOT_FOUND, `heif-enc HEIC probe failed: ${result.error.message}`, result.error.cause));
  }
  return Ok({ codec: 'hevc' });
}

/**
 * Convert a single image using heif-enc.
 * @param {{ inPath: string, outPath: string, quality: number, format: string, maxEdge: number, deps?: { sharp?: object } }} opts
 * @returns {Promise<Result<{ tool: string, outputFormat: string, codec: string }>>}
 */
export async function convert({ inPath, outPath, quality, maxEdge, deps }) {
  let inputForHeifEnc = inPath;
  let tmpResized = null;

  // Pre-resize via sharp if maxEdge is set (sharp passed in via deps, resolved once at startup)
  if (maxEdge && maxEdge > 0 && deps?.sharp) {
    tmpResized = path.join(os.tmpdir(), `resize_${process.pid}_${crypto.randomBytes(4).toString('hex')}.jpg`);
    const resizeResult = await tryAsync(() =>
      deps.sharp(inPath, { failOn: 'none' })
        .rotate()
        .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 92 })
        .toFile(tmpResized),
    );
    if (resizeResult.error !== null) {
      await safeUnlink(tmpResized);
      return resizeResult;
    }
    inputForHeifEnc = tmpResized;
  }

  const result = await runHeifEnc({ inputPath: inputForHeifEnc, outputPath: outPath, quality });

  if (tmpResized) await safeUnlink(tmpResized);

  if (result.error !== null) return result;
  return Ok({ tool: 'heif-enc', outputFormat: 'heic', codec: 'hevc' });
}
