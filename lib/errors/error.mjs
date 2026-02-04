/**
 * Shared error utilities.
 *
 * ErrorDescriptor has a stable, instrumentation-friendly shape:
 *   { code: string, message: string, cause: unknown|null, meta: unknown|null }
 *
 * `cause` is the original thrown value or lower-level error (if any).
 * `meta` is optional structured context for future observability work.
 */

/**
 * @typedef {Object} ErrorDescriptor
 * @property {string} code
 * @property {string} message
 * @property {unknown|null} cause
 * @property {unknown|null} meta
 */

/**
 * @param {unknown} v
 * @returns {v is ErrorDescriptor}
 */
export function isErrorDescriptor(v) {
  if (!v || typeof v !== 'object') return false;
  // @ts-ignore - runtime shape check
  return typeof v.code === 'string' && typeof v.message === 'string';
}

/**
 * Create a stable-shape error descriptor.
 *
 * @param {string} code
 * @param {string} message
 * @param {unknown|null} [cause=null]
 * @param {unknown|null} [meta=null]
 * @returns {ErrorDescriptor}
 */
export function makeError(code, message, cause = null, meta = null) {
  return {
    code: String(code),
    message: String(message),
    cause: cause ?? null,
    meta: meta ?? null,
  };
}

