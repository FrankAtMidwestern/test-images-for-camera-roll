/**
 * Async filesystem utilities. All sync FS calls from the original monolith
 * are converted to async equivalents for event-loop hygiene.
 * Every function returns Result<T, ErrorDescriptor>.
 */

import { open, stat, access, rename, writeFile, readFile, unlink, copyFile, readdir, rm, constants } from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { Ok, Err, tryAsync } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { ErrorCode } from '../errors/codes.mjs';
import { validateJpegHeader } from './guards.mjs';

/**
 * Check if a file exists. Returns Ok(true) or Ok(false), never Err.
 * @param {string} filePath
 * @returns {Promise<{ ok: boolean, error: null }>}
 */
export async function fileExists(filePath) {
  try {
    await access(filePath, constants.F_OK);
    return Ok(true);
  } catch {
    return Ok(false);
  }
}

/**
 * Read the first N bytes of a file (for magic byte detection).
 * @param {string} filePath
 * @param {number} [maxBytes=16]
 * @returns {Promise<Result<Buffer>>}
 */
export async function readHeaderBytes(filePath, maxBytes = 16) {
  let fh;
  try {
    fh = await open(filePath, 'r');
    const buf = Buffer.alloc(maxBytes);
    const { bytesRead } = await fh.read(buf, 0, maxBytes, 0);
    return Ok(buf.subarray(0, bytesRead));
  } catch (e) {
    return Err(makeError(ErrorCode.CONVERSION_FAILED, `header read failed: ${filePath}: ${e?.message ?? e}`, e));
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

/**
 * Check if a file on disk looks like a valid JPEG (exists, is a file, size > 0, magic bytes).
 * @param {string} filePath
 * @returns {Promise<Result<{ isJpeg: boolean, reason: string|null }>>}
 */
export async function looksLikeJpegFile(filePath) {
  const existsResult = await fileExists(filePath);
  if (!existsResult.ok) return Ok({ isJpeg: false, reason: 'file does not exist' });

  let st;
  try {
    st = await stat(filePath);
  } catch (e) {
    return Ok({ isJpeg: false, reason: `stat failed: ${e?.message ?? e}` });
  }
  if (!st.isFile()) return Ok({ isJpeg: false, reason: 'not a file' });
  if (st.size <= 0) return Ok({ isJpeg: false, reason: '0 bytes' });

  const headerResult = await readHeaderBytes(filePath, 3);
  if (headerResult.error !== null) return Ok({ isJpeg: false, reason: `read failed: ${headerResult.error.message}` });

  const validation = validateJpegHeader(headerResult.ok);
  if (validation.error !== null) return Ok({ isJpeg: false, reason: validation.error.message });

  return Ok({ isJpeg: validation.ok.valid, reason: validation.ok.reason });
}

/**
 * Generate a collision-safe temp path for atomic writes.
 * Pure function, no IO.
 * @param {string} outPath
 * @returns {string}
 */
export function tmpPathForOutput(outPath) {
  const dir = path.dirname(outPath);
  const base = path.basename(outPath);
  const ext = path.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  const token = crypto.randomBytes(4).toString('hex');
  return path.join(dir, `${stem}.tmp-${token}${ext || ''}`);
}

/**
 * Write JSON atomically: write to temp file, then rename.
 * @param {string} filePath
 * @param {object} obj
 * @returns {Promise<Result<void>>}
 */
export async function atomicWriteJson(filePath, obj) {
  const tmp = `${filePath}.tmp-${crypto.randomBytes(6).toString('hex')}`;
  try {
    await writeFile(tmp, JSON.stringify(obj, null, 2), 'utf8');
    await rename(tmp, filePath);
    return Ok(undefined);
  } catch (e) {
    // Attempt cleanup of temp file
    try { await unlink(tmp); } catch {}
    return Err(makeError(ErrorCode.CONVERSION_FAILED, `atomic write failed: ${filePath}: ${e?.message ?? e}`, e));
  }
}

/**
 * Unlink a file, swallowing errors (for cleanup paths).
 * @param {string} filePath
 * @returns {Promise<void>}
 */
export async function safeUnlink(filePath) {
  try { await unlink(filePath); } catch {}
}

/**
 * Remove a file or directory, swallowing errors.
 * @param {string} filePath
 * @returns {Promise<void>}
 */
export async function safeRm(filePath) {
  try { await rm(filePath, { force: true }); } catch {}
}

/**
 * Copy a file safely.
 * @param {string} src
 * @param {string} dest
 * @returns {Promise<Result<void>>}
 */
export async function safeCopyFile(src, dest) {
  return tryAsync(() => copyFile(src, dest));
}

/**
 * Read a directory, returning file entries.
 * @param {string} dirPath
 * @returns {Promise<Result<import('node:fs').Dirent[]>>}
 */
export async function readDir(dirPath) {
  return tryAsync(() => readdir(dirPath, { withFileTypes: true }));
}

/**
 * Read a file as UTF-8 text.
 * @param {string} filePath
 * @returns {Promise<Result<string>>}
 */
export async function readTextFile(filePath) {
  return tryAsync(() => readFile(filePath, 'utf8'));
}

/**
 * Rename (move) a file.
 * @param {string} src
 * @param {string} dest
 * @returns {Promise<Result<void>>}
 */
export async function safeRename(src, dest) {
  return tryAsync(() => rename(src, dest));
}
