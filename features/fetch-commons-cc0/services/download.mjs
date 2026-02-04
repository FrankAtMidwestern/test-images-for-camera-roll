/**
 * Download service: streams bytes to disk with a hard maxBytes limit.
 * Uses streams to avoid buffering large responses in memory.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';

import { Ok, Err } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { ErrorCode } from '../errors/codes.mjs';
import { headersToObject, fetchWithRetry } from '../adapters/http.mjs';
import { truncate } from '../utils/logging.mjs';
import { rmForce } from '../utils/fs.mjs';

/**
 * @param {string} u
 * @returns {string}
 */
export function safeExtFromUrl(u) {
  if (!u) return '';
  try {
    const p = new URL(u).pathname.toLowerCase();
    const ext = path.extname(p);
    if (ext && ext.length <= 5) return ext;
  } catch {}
  return '';
}

class ByteLimitTransform extends Transform {
  /** @param {number} maxBytes */
  constructor(maxBytes) {
    super();
    this.maxBytes = maxBytes;
    this.total = 0;
  }

  /** @param {Buffer} chunk @param {BufferEncoding} _enc @param {(err?: Error|null, data?: Buffer) => void} cb */
  _transform(chunk, _enc, cb) {
    this.total += chunk.length;
    if (this.total > this.maxBytes) {
      const err = new Error(`Too large after download (${this.total} bytes)`);
      // @ts-ignore - attach a lightweight code for callers
      err.code = 'E_TOO_LARGE_STREAM';
      cb(err);
      return;
    }
    cb(null, chunk);
  }
}

/**
 * @param {{
 *   url: string,
 *   outDir: string,
 *   tmpName: string,
 *   maxBytes: number,
 *   userAgent: string,
 *   cooldownStore: any,
 *   min429WaitMs: number,
 *   verbose: boolean,
 *   logWarn: (m: string, c?: any) => void,
 * }} opts
 * @returns {Promise<Result<{ tmpPath: string, bytes: number }>>}
 */
export async function downloadToTempFile(opts) {
  const url = opts?.url;
  const outDir = opts?.outDir;
  const tmpName = opts?.tmpName;
  const maxBytes = Number(opts?.maxBytes) || 0;

  if (!url) return Err(makeError(ErrorCode.DOWNLOAD_FAILED, 'downloadToTempFile: url is falsy'));
  if (!outDir) return Err(makeError(ErrorCode.DOWNLOAD_FAILED, 'downloadToTempFile: outDir is falsy'));
  if (!tmpName) return Err(makeError(ErrorCode.DOWNLOAD_FAILED, 'downloadToTempFile: tmpName is falsy'));
  if (!maxBytes || maxBytes <= 0) return Err(makeError(ErrorCode.DOWNLOAD_FAILED, 'downloadToTempFile: maxBytes must be > 0'));

  const tmpPath = path.join(outDir, tmpName);
  const partPath = `${tmpPath}.part-${process.pid}-${Math.random().toString(16).slice(2)}`;

  try {
    const resR = await fetchWithRetry(url, {
      headers: {
        'User-Agent': opts.userAgent,
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        Referer: 'https://commons.wikimedia.org/',
      },
      maxRetries: 5,
      cooldownStore: opts.cooldownStore,
      min429WaitMs: opts.min429WaitMs,
      verbose: opts.verbose,
      logWarn: opts.logWarn,
    });
    if (resR.error) return resR;
    const res = resR.ok;

    if (!res.ok) {
      const retryAfter = res.headers.get('Retry-After');
      const responseHeaders = opts.verbose ? headersToObject(res.headers) : undefined;
      let bodySnippet = '';
      try {
        const maxChars = opts.verbose ? 2000 : 200;
        bodySnippet = truncate(await res.text(), maxChars).trim();
      } catch {}
      return Err(makeError(
        ErrorCode.DOWNLOAD_FAILED,
        `Download failed: HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}${bodySnippet ? ` body=${bodySnippet}` : ''}`,
        { url, status: res.status, retryAfter, contentType: res.headers.get('content-type') ?? undefined, responseHeaders },
      ));
    }

    const len = Number(res.headers.get('content-length') ?? 0);
    if (len && len > maxBytes) {
      return Err(makeError(
        ErrorCode.DOWNLOAD_TOO_LARGE,
        `Too large by header (${len} bytes)`,
        { url, contentLength: len, maxBytes },
      ));
    }

    if (!res.body) {
      return Err(makeError(ErrorCode.DOWNLOAD_NO_BODY, 'No response body', { url }));
    }

    const bodyStream =
      typeof res.body.getReader === 'function'
        ? Readable.fromWeb(res.body)
        : res.body;

    const limiter = new ByteLimitTransform(maxBytes);
    await pipeline(bodyStream, limiter, fs.createWriteStream(partPath));

    // Atomic promote of part → tmp.
    await fsp.rename(partPath, tmpPath);

    return Ok({ tmpPath, bytes: limiter.total });
  } catch (e) {
    // Ensure no junk stays on disk.
    await rmForce(partPath);
    await rmForce(tmpPath);

    if (e?.code === 'E_TOO_LARGE_STREAM') {
      return Err(makeError(ErrorCode.DOWNLOAD_TOO_LARGE, e?.message ?? String(e), { url, maxBytes }));
    }

    return Err(makeError(ErrorCode.DOWNLOAD_FAILED, e?.message ?? String(e), { url, error: e }));
  } finally {
    // In case partPath exists (rename failed).
    await rmForce(partPath);
  }
}
