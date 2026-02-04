/**
 * Logging helpers. Pure formatting + IO wrappers.
 * Designed for good context under rate limiting / flaky IO.
 */

/**
 * @returns {string}
 */
export function isoNow() {
  return new Date().toISOString();
}

/**
 * @param {unknown} s
 * @param {number} [maxLen]
 * @returns {string}
 */
export function truncate(s, maxLen = 400) {
  const str = String(s ?? '');
  if (str.length <= maxLen) return str;
  return `${str.slice(0, maxLen)}...`;
}

/**
 * @param {unknown} v
 * @param {number} [maxLen]
 * @returns {string}
 */
export function safeJsonStringify(v, maxLen = 400) {
  const seen = new WeakSet();
  try {
    const json = JSON.stringify(
      v,
      (_k, value) => {
        if (typeof value === 'bigint') return value.toString();
        if (typeof value === 'object' && value !== null) {
          if (seen.has(value)) return '[Circular]';
          seen.add(value);
        }
        return value;
      },
      0,
    );
    return truncate(json, maxLen);
  } catch {
    return truncate(String(v), maxLen);
  }
}

/**
 * Quote a value for logs with truncation.
 * @param {unknown} v
 * @param {boolean} verbose
 * @returns {string}
 */
export function q(v, verbose) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'string') return JSON.stringify(truncate(v, verbose ? 10000 : 400));
  return safeJsonStringify(v, verbose ? 20000 : 1200);
}

/**
 * Create log helpers bound to verbosity.
 * @param {{ verbose: boolean }} opts
 */
export function createLoggers(opts) {
  const verbose = Boolean(opts?.verbose);

  /**
   * @param {string} message
   * @param {Record<string, unknown>} [ctx]
   */
  function logWarn(message, ctx) {
    if (!ctx) {
      console.warn(`[${isoNow()}] [WARN] ${message}`);
      return;
    }
    const parts = [];
    for (const [k, v] of Object.entries(ctx)) {
      if (v === undefined) continue;
      parts.push(`${k}=${q(v, verbose)}`);
    }
    console.warn(`[${isoNow()}] [WARN] ${message}${parts.length ? ` ${parts.join(' ')}` : ''}`);
  }

  /**
   * @param {Record<string, unknown>} ctx
   * @param {{ code?: string, message?: string, cause?: unknown }|unknown} err
   */
  function logSkip(ctx, err) {
    const e = /** @type {any} */ (err);
    const cause = e?.cause;
    const causeObj = cause && typeof cause === 'object' ? cause : null;
    const details = {
      ...ctx,
      errCode: e?.code,
      errMessage: e?.message,
      ...(causeObj && !verbose
        ? {
            causeUrl: causeObj?.url,
            causeStatus: causeObj?.status,
            causeRetryAfter: causeObj?.retryAfter,
            causeWaitMs: causeObj?.waitMs,
            causeContentLength: causeObj?.contentLength,
            causeMaxBytes: causeObj?.maxBytes,
          }
        : {}),
      errCause: verbose ? cause : undefined,
    };
    const parts = [];
    for (const [k, v] of Object.entries(details)) {
      if (v === undefined) continue;
      parts.push(`${k}=${q(v, verbose)}`);
    }
    console.log(`\n[${isoNow()}] [SKIP] ${parts.join(' ')}`);
  }

  return { logWarn, logSkip, q: (v) => q(v, verbose) };
}
