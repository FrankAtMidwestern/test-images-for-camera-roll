/**
 * Atomic manifest writes with bounded memory:
 * - pretty JSON for small manifests
 * - compact streaming JSON for large manifests (backpressure-aware)
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { once } from 'node:events';

import { Ok, Err } from '../errors/result.mjs';
import { makeError } from '../errors/error.mjs';

export const WriteErrorCode = Object.freeze({
  INVALID_ARGS: 'MANIFEST_WRITE_INVALID_ARGS',
  FILE_IO: 'MANIFEST_WRITE_FILE_IO',
});

/**
 * @param {import('node:fs').WriteStream} stream
 * @param {string} chunk
 */
async function writeChunk(stream, chunk) {
  if (!chunk) return;
  if (stream.write(chunk)) return;
  await once(stream, 'drain');
}

/**
 * Normalize root object for writing while preserving unknown keys.
 * We always:
 * - omit existing root.items/root.count/root.updatedAt (writer controls these)
 * - set updatedAt and count explicitly
 *
 * @param {any} rootObj
 * @param {number} count
 * @param {string} updatedAt
 */
function computeRootForWrite(rootObj, count, updatedAt) {
  const root = rootObj && typeof rootObj === 'object' && !Array.isArray(rootObj) ? rootObj : {};
  const keys = Object.keys(root);
  const out = {};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k === 'items' || k === 'count' || k === 'updatedAt') continue;
    const v = root[k];
    if (v === undefined) continue;
    out[k] = v;
  }
  out.updatedAt = updatedAt;
  out.count = count;
  return out;
}

/**
 * Stream compact JSON: {"k":v,...,"items":[...]}
 *
 * @param {string} tmpPath
 * @param {any} rootObj
 * @param {any[]} items
 * @param {string} updatedAt
 */
async function streamWriteCompact(tmpPath, rootObj, items, updatedAt) {
  const root = computeRootForWrite(rootObj, items.length, updatedAt);
  const keys = Object.keys(root);

  const stream = fs.createWriteStream(tmpPath, { encoding: 'utf8' });
  await once(stream, 'open');

  try {
    await writeChunk(stream, '{');

    let firstProp = true;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = root[k];
      const s = JSON.stringify(v);
      // JSON.stringify(undefined) yields undefined; skip.
      if (s === undefined) continue;
      await writeChunk(stream, `${firstProp ? '' : ','}${JSON.stringify(k)}:${s}`);
      firstProp = false;
    }

    await writeChunk(stream, `${firstProp ? '' : ','}"items":[`);

    // Batch item writes to reduce syscall overhead.
    let buf = '';
    const flush = async () => {
      if (!buf) return;
      await writeChunk(stream, buf);
      buf = '';
    };

    for (let i = 0; i < items.length; i++) {
      const itemStr = JSON.stringify(items[i]) ?? 'null';
      if (i === 0) buf += itemStr;
      else buf += `,${itemStr}`;

      if (buf.length >= 64 * 1024) await flush();
    }
    await flush();

    await writeChunk(stream, ']}');
    stream.end();
    await once(stream, 'finish');
  } finally {
    stream.destroy();
  }
}

/**
 * Write manifest atomically. Auto-select pretty vs compact based on item count.
 *
 * @param {string} manifestPath
 * @param {any} rootObj
 * @param {any[]} items
 * @param {{ prettySmallThresholdItems?: number }} [opts]
 * @returns {Promise<Result<void>>}
 */
export async function writeManifestAtomicAuto(manifestPath, rootObj, items, opts = {}) {
  if (!manifestPath || typeof manifestPath !== 'string') {
    return Err(makeError(WriteErrorCode.INVALID_ARGS, 'writeManifestAtomicAuto: manifestPath must be a string'));
  }
  if (!items || !Array.isArray(items)) {
    return Err(makeError(WriteErrorCode.INVALID_ARGS, 'writeManifestAtomicAuto: items must be an array'));
  }

  const prettySmallThresholdItems = Number.isFinite(opts.prettySmallThresholdItems) ? opts.prettySmallThresholdItems : 5000;
  const updatedAt = new Date().toISOString();

  const dir = path.dirname(manifestPath);
  const base = path.basename(manifestPath);
  const token = crypto.randomBytes(6).toString('hex');
  const tmpPath = path.join(dir, `${base}.tmp-${process.pid}-${token}`);

  try {
    // Ensure destination directory exists (one syscall per write; negligible, improves DX).
    await fsp.mkdir(dir, { recursive: true });

    if (items.length <= prettySmallThresholdItems) {
      const root = computeRootForWrite(rootObj, items.length, updatedAt);
      // Pretty output for small manifests (human-friendly).
      const payload = { ...root, items };
      await fsp.writeFile(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    } else {
      // Compact streaming output for large manifests (bounded memory).
      await streamWriteCompact(tmpPath, rootObj, items, updatedAt);
    }

    try {
      // POSIX rename overwrites atomically; Windows rename does not overwrite.
      await fsp.rename(tmpPath, manifestPath);
    } catch (e) {
      const code = e?.code;
      if (code === 'EEXIST' || code === 'EPERM' || code === 'ENOTEMPTY') {
        try {
          await fsp.rm(manifestPath, { force: true });
        } catch {}
        await fsp.rename(tmpPath, manifestPath);
      } else {
        throw e;
      }
    }
    return Ok(undefined);
  } catch (e) {
    try {
      await fsp.rm(tmpPath, { force: true });
    } catch {}
    return Err(makeError(WriteErrorCode.FILE_IO, `writeManifestAtomicAuto: failed to write ${manifestPath}`, e));
  }
}
