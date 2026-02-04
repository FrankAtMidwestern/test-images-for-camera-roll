/**
 * Script logging helpers for captainsLog-ready error output.
 *
 * Goals:
 * - Keep script stdout clean (especially for --json commands).
 * - Emit a single structured JSON object to stderr on failure.
 * - Capture coarse breadcrumbs and bounded cause details.
 */

import crypto from 'node:crypto';

import { normalizeError } from './normalize-error.mjs';

/**
 * @param {string} s
 * @param {number} maxLen
 * @returns {string}
 */
function truncate(s, maxLen) {
  const str = String(s ?? '');
  if (!maxLen || maxLen <= 0) return '';
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen) + '...';
}

/**
 * @param {unknown} v
 * @param {number} maxLen
 * @returns {string}
 */
function safeJsonStringify(v, maxLen) {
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
 * @param {unknown} cause
 * @returns {{ type: string, name?: string, message?: string, stack?: string, code?: string|number }|string|null}
 */
function serializeCause(cause) {
  if (cause === null || cause === undefined) return null;

  if (typeof cause === 'string') return truncate(cause, 8000);
  if (typeof cause === 'number' || typeof cause === 'boolean') return String(cause);

  if (typeof cause === 'object') {
    const e = /** @type {any} */ (cause);
    const isErrorLike =
      e instanceof Error ||
      typeof e?.message === 'string' ||
      typeof e?.stack === 'string' ||
      typeof e?.name === 'string';

    if (isErrorLike) {
      const stack = typeof e?.stack === 'string' ? truncate(e.stack, 12_000) : undefined;
      const out = {
        type: e instanceof Error ? 'Error' : 'ErrorLike',
        ...(typeof e?.name === 'string' ? { name: e.name } : {}),
        ...(typeof e?.message === 'string' ? { message: e.message } : {}),
        ...(stack ? { stack } : {}),
        ...(typeof e?.code === 'string' || typeof e?.code === 'number' ? { code: e.code } : {}),
      };
      return out;
    }

    // Unknown object: stringify it in a bounded way.
    return safeJsonStringify(cause, 8000);
  }

  return truncate(String(cause), 8000);
}

/**
 * @param {{ script: string, argv: string[] }} opts
 * @returns {{
 *   runId: string,
 *   script: string,
 *   argv: string[],
 *   breadcrumbs: Array<{ ts: string, action: string, data: any }>,
 *   addBreadcrumb: (action: string, data?: object) => void,
 * }}
 */
export function createScriptRunContext(opts) {
  const script = String(opts?.script ?? 'unknown-script');
  const argv = Array.isArray(opts?.argv) ? opts.argv : [];
  const runId = crypto.randomBytes(6).toString('hex');
  const breadcrumbs = [];

  function addBreadcrumb(action, data) {
    breadcrumbs.push({
      ts: new Date().toISOString(),
      action: String(action ?? ''),
      data: data ?? null,
    });
  }

  return { runId, script, argv, breadcrumbs, addBreadcrumb };
}

/**
 * Print a captainsLog-ready error event to stderr.
 *
 * @param {unknown} err
 * @param {{
 *   runId: string,
 *   script: string,
 *   argv: string[],
 *   breadcrumbs: Array<{ ts: string, action: string, data: any }>,
 * }} runCtx
 * @param {{ command?: string|null, jsonOnly?: boolean, meta?: object|null }} opts
 */
export function printScriptError(err, runCtx, opts) {
  const normalized = normalizeError(err, 'UNEXPECTED');

  const metaBase = opts?.meta && typeof opts.meta === 'object' ? opts.meta : {};
  const meta =
    normalized.meta !== null && normalized.meta !== undefined
      ? { ...metaBase, errorMeta: normalized.meta, breadcrumbs: runCtx?.breadcrumbs || [] }
      : { ...metaBase, breadcrumbs: runCtx?.breadcrumbs || [] };

  const event = {
    ts: new Date().toISOString(),
    level: 'ERROR',
    event: 'script_error',
    runId: runCtx?.runId ?? null,
    script: runCtx?.script ?? null,
    command: opts?.command ?? null,
    cwd: process.cwd(),
    pid: process.pid,
    node: process.version,
    argv: runCtx?.argv ?? process.argv,
    error: {
      code: normalized.code,
      message: normalized.message,
      meta,
      cause: serializeCause(normalized.cause),
    },
  };

  const jsonOnly = Boolean(opts?.jsonOnly);
  if (!jsonOnly) {
    console.error(`[${event.script}] ${event.error.code}: ${event.error.message}`);
  }
  console.error(JSON.stringify(event));
}

