/**
 * Shared Result<Ok, ErrorDescriptor> utilities.
 *
 * Result has a monomorphic V8-friendly shape:
 *   Ok(value)  -> { ok: value, error: null }
 *   Err(error) -> { ok: null, error: ErrorDescriptor }
 */

import { isErrorDescriptor, makeError } from './error.mjs';

/** @template T @param {T} value @returns {{ ok: T, error: null }} */
export const Ok = (value) => ({ ok: value, error: null });

/**
 * @param {unknown} error
 * @returns {{ ok: null, error: import('./error.mjs').ErrorDescriptor }}
 */
export const Err = (error) => {
  if (isErrorDescriptor(error)) {
    // Ensure stable keys even if the caller passed a legacy shape missing cause/meta.
    return {
      ok: null,
      error: {
        code: error.code,
        message: error.message,
        // @ts-ignore - may be absent
        cause: 'cause' in error ? (error.cause ?? null) : null,
        // @ts-ignore - may be absent
        meta: 'meta' in error ? (error.meta ?? null) : null,
      },
    };
  }

  return {
    ok: null,
    error: makeError('UNEXPECTED', error?.message ?? String(error), error ?? null, null),
  };
};

/** @param {{ ok: unknown, error: unknown }} result @returns {boolean} */
export const isErr = (result) => result.error !== null;

/**
 * Wrap an async function that may throw into a Result.
 * Use at boundaries with third-party code (sharp, spawn, fs, JSON parsing).
 *
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<{ ok: T, error: null } | { ok: null, error: import('./error.mjs').ErrorDescriptor }>}
 */
export async function tryAsync(fn) {
  try {
    return Ok(await fn());
  } catch (e) {
    return Err(makeError('UNEXPECTED', e?.message ?? String(e), e ?? null, null));
  }
}

