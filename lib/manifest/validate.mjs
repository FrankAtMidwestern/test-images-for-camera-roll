/**
 * Manifest validators. Keep minimal and fast.
 */

import { Ok, Err } from '../errors/result.mjs';
import { makeError } from '../errors/error.mjs';

export const ManifestErrorCode = Object.freeze({
  INVALID_ROOT: 'MANIFEST_INVALID_ROOT',
  INVALID_ITEMS: 'MANIFEST_INVALID_ITEMS',
});

/**
 * Validate manifest root object and items array.
 * Returns the original root object so callers can preserve unknown keys.
 *
 * @param {unknown} data
 * @returns {Result<{ root: any, items: any[] }>}
 */
export function validateManifestRoot(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return Err(makeError(ManifestErrorCode.INVALID_ROOT, 'manifest root must be an object'));
  }

  // @ts-ignore - JS runtime object
  const items = data.items;
  if (!Array.isArray(items)) {
    return Err(makeError(ManifestErrorCode.INVALID_ITEMS, 'manifest.items must be an array'));
  }

  // @ts-ignore - preserve original root reference
  return Ok({ root: data, items });
}
