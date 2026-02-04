/**
 * HTTP adapter: fetch with retries + rate limiting awareness.
 * Keeps all network edge cases near the boundary.
 */

import { Ok, Err } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { ErrorCode } from '../errors/codes.mjs';
import { truncate } from '../utils/logging.mjs';
import { sleep } from '../../../lib/common/async.mjs';

/**
 * @param {Headers} headers
 * @returns {Record<string, string>}
 */
export function headersToObject(headers) {
  const out = {};
  try {
    for (const [k, v] of headers.entries()) out[k] = v;
  } catch {}
  return out;
}

/**
 * @param {Record<string, string>} headersObj
 * @param {string[]} keys
 * @returns {Record<string, string>}
 */
export function pickHeaders(headersObj, keys) {
  const out = {};
  for (const k of keys) {
    if (headersObj[k] !== undefined) out[k] = headersObj[k];
  }
  return out;
}

/**
 * Retry-After can be seconds OR an HTTP-date.
 * @param {string|null} retryAfterHeader
 * @returns {number|null}
 */
export function parseRetryAfterMs(retryAfterHeader) {
  if (!retryAfterHeader) return null;
  const v = String(retryAfterHeader).trim();

  if (/^\d+$/.test(v)) return Number(v) * 1000;

  const t = Date.parse(v);
  if (!Number.isNaN(t)) return Math.max(0, t - Date.now());

  return null;
}

/**
 * @param {Response} res
 * @param {number} maxChars
 * @returns {Promise<string|undefined>}
 */
async function tryReadBodySnippet(res, maxChars) {
  try {
    const t = await res.text();
    return truncate(t, maxChars);
  } catch {
    return undefined;
  }
}

/**
 * @param {string|URL} url
 * @param {{
 *   headers?: Record<string,string>,
 *   maxRetries?: number,
 *   cooldownStore: { waitForCooldown: () => Promise<void>, setCooldown: (ms: number) => void },
 *   min429WaitMs?: number,
 *   verbose?: boolean,
 *   logWarn?: (message: string, ctx?: Record<string, unknown>) => void,
 * }} opts
 * @returns {Promise<Result<Response>>}
 */
export async function fetchWithRetry(url, opts) {
  if (!url) return Err(makeError(ErrorCode.HTTP_ERROR, 'fetchWithRetry: url is falsy'));
  if (!opts?.cooldownStore) {
    return Err(makeError(ErrorCode.HTTP_ERROR, 'fetchWithRetry: cooldownStore is required'));
  }

  const headers = opts.headers || {};
  const maxRetries = Number(opts.maxRetries) || 5;
  const min429WaitMs = Number(opts.min429WaitMs) || 0;
  const verbose = Boolean(opts.verbose);
  const logWarn = opts.logWarn || (() => {});

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await opts.cooldownStore.waitForCooldown();
      const res = await fetch(url, { headers });

      if (res.status === 429) {
        const allHeaders = headersToObject(res.headers);
        const headerSample = pickHeaders(allHeaders, [
          'retry-after',
          'date',
          'server',
          'via',
          'x-cache',
          'x-cache-status',
          'x-cache-lookup',
          'x-varnish',
          'x-request-id',
          'server-timing',
          'age',
          'content-type',
          'content-length',
        ]);
        const statusText = res.statusText || undefined;
        const retryAfter = res.headers.get('Retry-After');
        const contentType = allHeaders['content-type'];
        const contentLength = allHeaders['content-length'];
        const contentLengthNum = Number(contentLength ?? 0);
        const maxBodyChars = verbose ? 5000 : 600;
        const bodyChars =
          Number.isFinite(contentLengthNum) && contentLengthNum > 0
            ? Math.min(contentLengthNum, maxBodyChars)
            : maxBodyChars;

        const bodySnippet = await tryReadBodySnippet(res, bodyChars);
        let baseWait = parseRetryAfterMs(retryAfter);
        if (!baseWait || baseWait <= 0) baseWait = 10000;
        const jitter = Math.floor(Math.random() * 1000);
        const rawWaitMs = baseWait * attempt + jitter;
        const waitMs = min429WaitMs ? Math.max(rawWaitMs, min429WaitMs) : rawWaitMs;

        logWarn('429 Too Many Requests. Retrying...', {
          url: String(url),
          status: res.status,
          statusText,
          retryAfter: retryAfter ?? 'n/a',
          attempt,
          maxRetries,
          waitMs,
          waitS: Math.ceil(waitMs / 1000),
          ...(min429WaitMs ? { min429WaitMs } : {}),
          headers: verbose ? allHeaders : headerSample,
          contentType,
          contentLength,
          bodySnippet,
        });

        opts.cooldownStore.setCooldown(waitMs);
        if (attempt === maxRetries) {
          return Err(makeError(
            ErrorCode.RATE_LIMITED,
            `429 Too Many Requests after ${maxRetries} attempts`,
            { url: String(url), statusText, retryAfter, waitMs, headers: headerSample, bodySnippet },
          ));
        }

        await sleep(waitMs);
        continue;
      }

      if (res.status >= 500 && res.status < 600) {
        if (attempt === maxRetries) {
          return Err(makeError(
            ErrorCode.HTTP_ERROR,
            `HTTP ${res.status} after ${maxRetries} attempts`,
            { url: String(url), status: res.status, headers: verbose ? headersToObject(res.headers) : undefined },
          ));
        }

        logWarn('Transient server error. Retrying...', {
          url: String(url),
          status: res.status,
          statusText: res.statusText,
          attempt,
          maxRetries,
          waitMs: 1000 * attempt,
          headers: verbose ? headersToObject(res.headers) : undefined,
        });
        try {
          await res.body?.cancel?.();
        } catch {}
        await sleep(1000 * attempt);
        continue;
      }

      return Ok(res);
    } catch (e) {
      if (attempt === maxRetries) {
        return Err(makeError(ErrorCode.HTTP_ERROR, `Fetch failed after ${maxRetries} attempts`, { url: String(url), attempt, error: e }));
      }
      if (verbose) {
        logWarn('Fetch failed. Retrying...', {
          url: String(url),
          attempt,
          maxRetries,
          errName: e?.name,
          errMessage: e?.message,
        });
      }
      await sleep(1000 * attempt);
    }
  }

  return Err(makeError(ErrorCode.UNEXPECTED, 'fetchWithRetry: unexpected fallthrough'));
}
