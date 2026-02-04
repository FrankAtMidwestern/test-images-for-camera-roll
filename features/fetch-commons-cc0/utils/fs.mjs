/**
 * Async filesystem helpers (no sync I/O).
 */

import fs from 'node:fs/promises';
import { Ok, Err } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { ErrorCode } from '../errors/codes.mjs';

/**
 * @param {string} dir
 * @returns {Promise<Result<void>>}
 */
export async function ensureDir(dir) {
  if (!dir) return Err(makeError(ErrorCode.OUTDIR_CREATE_FAILED, 'ensureDir: dir is falsy'));
  try {
    await fs.mkdir(dir, { recursive: true });
    return Ok(undefined);
  } catch (e) {
    return Err(makeError(ErrorCode.OUTDIR_CREATE_FAILED, `Failed to create dir: ${dir}`, e));
  }
}

/**
 * @param {string} p
 * @returns {Promise<boolean>}
 */
export async function pathExists(p) {
  if (!p) return false;
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {string} dir
 * @returns {Promise<Result<string[]>>}
 */
export async function readDirSafe(dir) {
  if (!dir) return Err(makeError(ErrorCode.OUTDIR_READ_FAILED, 'readDirSafe: dir is falsy'));
  try {
    return Ok(await fs.readdir(dir));
  } catch (e) {
    return Err(makeError(ErrorCode.OUTDIR_READ_FAILED, `Failed to read dir: ${dir}`, e));
  }
}

/**
 * Read directory entries with type information.
 * @param {string} dir
 * @returns {Promise<Result<import('node:fs').Dirent[]>>}
 */
export async function readDirentsSafe(dir) {
  if (!dir) return Err(makeError(ErrorCode.OUTDIR_READ_FAILED, 'readDirentsSafe: dir is falsy'));
  try {
    return Ok(await fs.readdir(dir, { withFileTypes: true }));
  } catch (e) {
    return Err(makeError(ErrorCode.OUTDIR_READ_FAILED, `Failed to read dir: ${dir}`, e));
  }
}

/**
 * @param {string} filePath
 * @returns {Promise<Result<unknown>>}
 */
export async function readJsonFile(filePath) {
  if (!filePath) return Err(makeError(ErrorCode.FILE_IO, 'readJsonFile: path is falsy'));
  try {
    const txt = await fs.readFile(filePath, 'utf8');
    try {
      return Ok(JSON.parse(txt));
    } catch (e) {
      return Err(makeError(ErrorCode.MANIFEST_MALFORMED, `Invalid JSON in ${filePath}`, e));
    }
  } catch (e) {
    return Err(makeError(ErrorCode.FILE_IO, `Failed to read file: ${filePath}`, e));
  }
}

/**
 * Write JSON to a temp file and rename into place (atomic on same filesystem).
 * @param {string} filePath
 * @param {unknown} data
 * @param {{ spaces?: number }} [opts]
 * @returns {Promise<Result<string>>} - ok: tmpPath used
 */
export async function writeJsonAtomic(filePath, data, opts = {}) {
  if (!filePath) return Err(makeError(ErrorCode.FILE_IO, 'writeJsonAtomic: path is falsy'));
  const spaces = Number.isFinite(opts.spaces) ? opts.spaces : 2;
  const tmpPath = `${filePath}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
  try {
    await fs.writeFile(tmpPath, JSON.stringify(data, null, spaces), 'utf8');
    try {
      await fs.rm(filePath, { force: true });
    } catch {}
    await fs.rename(tmpPath, filePath);
    return Ok(tmpPath);
  } catch (e) {
    try {
      await fs.rm(tmpPath, { force: true });
    } catch {}
    return Err(makeError(ErrorCode.FILE_IO, `Failed to write file: ${filePath}`, e));
  }
}

/**
 * @param {string} filePath
 * @returns {Promise<Result<import('node:fs').Stats>>}
 */
export async function statSafe(filePath) {
  if (!filePath) return Err(makeError(ErrorCode.FILE_IO, 'statSafe: path is falsy'));
  try {
    const st = await fs.stat(filePath);
    return Ok(st);
  } catch (e) {
    return Err(makeError(ErrorCode.FILE_IO, `Failed to stat file: ${filePath}`, e));
  }
}

/**
 * @param {string} filePath
 * @returns {Promise<void>}
 */
export async function rmForce(filePath) {
  if (!filePath) return;
  try {
    await fs.rm(filePath, { force: true });
  } catch {}
}
