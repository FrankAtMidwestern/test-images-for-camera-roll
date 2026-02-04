/**
 * macOS sips adapter — probe and convert for HEIC.
 * Last-resort backend; only available on macOS and unreliable in some environments.
 */

import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Ok, Err } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { ErrorCode } from '../errors/codes.mjs';
import { runCmd } from '../utils/process.mjs';
import { safeUnlink } from '../utils/fs.mjs';

export const NAME = 'sips';
export const FORMATS = ['heic'];

/**
 * Probe sips HEIC support: check platform, check --formats output, attempt a test write.
 * @param {{ format: string, samplePath: string }} opts
 * @returns {Promise<Result<{ codec: string }>>}
 */
export async function probe({ samplePath }) {
  if (os.platform() !== 'darwin') {
    return Err(makeError(ErrorCode.BACKEND_NOT_FOUND, 'sips is only available on macOS'));
  }

  const fmtResult = await runCmd('sips', ['--formats']);
  if (fmtResult.error !== null) return Err(makeError(ErrorCode.BACKEND_NOT_FOUND, `sips --formats failed: ${fmtResult.error.message}`));
  if (!/\bheic\b/i.test(fmtResult.ok.stdout)) {
    return Err(makeError(ErrorCode.BACKEND_NOT_FOUND, 'sips does not list HEIC as supported'));
  }

  const tmpOut = path.join(os.tmpdir(), `probe_${process.pid}_${crypto.randomBytes(4).toString('hex')}.heic`);
  const probeResult = await runCmd('sips', ['-s', 'format', 'heic', samplePath, '--out', tmpOut]);
  await safeUnlink(tmpOut);

  if (probeResult.error !== null) {
    return Err(makeError(ErrorCode.BACKEND_NOT_FOUND, `sips HEIC probe failed: ${probeResult.error.message}`, probeResult.error.cause));
  }
  return Ok({ codec: 'hevc-or-available' });
}

/**
 * Convert a single image using sips.
 * @param {{ inPath: string, outPath: string, quality: number, format: string }} opts
 * @returns {Promise<Result<{ tool: string, outputFormat: string, codec: string }>>}
 */
export async function convert({ inPath, outPath }) {
  const result = await runCmd('sips', ['-s', 'format', 'heic', inPath, '--out', outPath]);
  if (result.error !== null) return result;
  return Ok({ tool: 'sips', outputFormat: 'heic', codec: 'hevc-or-available' });
}
