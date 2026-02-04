/**
 * Normalize unknown thrown values into a stable ErrorDescriptor.
 */

import { isErrorDescriptor, makeError } from './error.mjs';

/**
 * @param {unknown} err
 * @param {string} [fallbackCode='UNEXPECTED']
 * @returns {import('./error.mjs').ErrorDescriptor}
 */
export function normalizeError(err, fallbackCode = 'UNEXPECTED') {
  if (err instanceof Error) {
    // Prefer Node/system error codes when present (e.g. ENOENT), but preserve the original Error as `cause`
    // so callers can surface stack/name details when helpful (scripts, observability, etc.).
    // @ts-ignore - Node/system errors often carry `.code`
    const code = typeof err?.code === 'string' || typeof err?.code === 'number' ? String(err.code) : fallbackCode;
    return makeError(code, err?.message ?? String(err), err, null);
  }

  if (isErrorDescriptor(err)) {
    return {
      code: err.code,
      message: err.message,
      // @ts-ignore - legacy callers may omit these fields
      cause: 'cause' in err ? (err.cause ?? null) : null,
      // @ts-ignore - legacy callers may omit these fields
      meta: 'meta' in err ? (err.meta ?? null) : null,
    };
  }

  return makeError(fallbackCode, err?.message ?? String(err), err ?? null, null);
}
