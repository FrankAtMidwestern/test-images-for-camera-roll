/**
 * Domain-focused validators and naming helpers for the conversion pipeline.
 * Boolean predicates for conditionals; Result-returning validators for service boundaries.
 */

import { Ok, Err } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { ErrorCode } from '../errors/codes.mjs';

// ---- Boolean predicates (inline use in if-statements) ----

/** @param {string} name @returns {boolean} */
export function isJpegFilename(name) {
  if (!name) return false;
  return /\.jpe?g$/i.test(name);
}

/** @param {string} mime @returns {boolean} */
export function isConvertedMime(mime) {
  if (!mime) return false;
  const m = String(mime).toLowerCase();
  return m === 'image/heic' || m === 'image/avif';
}

// ---- Naming helpers (pure, infallible) ----

/**
 * @param {string} name - JPEG filename
 * @param {'heic'|'avif'} format
 * @returns {string}
 */
export function convertedNameFromJpeg(name, format) {
  const ext = format === 'heic' ? '.heic' : '.avif';
  return name.replace(/\.(jpe?g)$/i, ext);
}

/**
 * @param {'heic'|'avif'} format
 * @returns {string}
 */
export function mimeForFormat(format) {
  if (format === 'heic') return 'image/heic';
  if (format === 'avif') return 'image/avif';
  return 'application/octet-stream';
}

// ---- Domain validators returning Result ----

/**
 * Validate that a buffer starts with JPEG magic bytes (0xFF 0xD8 0xFF).
 * @param {Buffer} buf
 * @returns {{ ok: { valid: boolean, reason: string|null }, error: null } | { ok: null, error: object }}
 */
export function validateJpegHeader(buf) {
  if (!buf || !Buffer.isBuffer(buf)) {
    return Err(makeError(ErrorCode.CONVERSION_FAILED, 'validateJpegHeader: input is not a Buffer'));
  }
  if (buf.length < 3) {
    return Ok({ valid: false, reason: `buffer too short (${buf.length} bytes)` });
  }
  const valid = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  return Ok({ valid, reason: valid ? null : 'magic bytes not JPEG' });
}
