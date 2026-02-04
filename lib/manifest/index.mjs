/**
 * Build lookup indexes for manifest operations.
 * Default: O(n) single pass, Map/Set based.
 */

import { parseImgIndexFast } from './parse-img-index.mjs';

/**
 * @param {any[]} items
 * @param {{ bySourceFile?: boolean, jpegPositions?: boolean }} [opts]
 * @returns {{
 *   byFilename: Map<string, number>,
 *   byOriginalFilename: Map<string, number>,
 *   bySourceFile?: Map<string, number>,
 *   jpegPositions?: number[],
 *   maxImgIndex: number,
 * }}
 */
export function buildIndex(items, opts = {}) {
  const byFilename = new Map();
  const byOriginalFilename = new Map();
  const bySourceFile = opts.bySourceFile ? new Map() : undefined;
  const jpegPositions = opts.jpegPositions ? [] : undefined;

  const result = { byFilename, byOriginalFilename, bySourceFile, jpegPositions, maxImgIndex: -1 };

  if (!items || !Array.isArray(items) || items.length === 0) {
    return result;
  }

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const filename = it?.filename;
    if (typeof filename !== 'string' || filename.length === 0) continue;

    if (!byFilename.has(filename)) byFilename.set(filename, i);

    const originalFilename = it?.originalFilename;
    if (typeof originalFilename === 'string' && originalFilename.length > 0) {
      if (!byOriginalFilename.has(originalFilename)) byOriginalFilename.set(originalFilename, i);
    }

    if (bySourceFile) {
      const sourceFile = it?.sourceFile;
      if (typeof sourceFile === 'string' && sourceFile.length > 0) {
        if (!bySourceFile.has(sourceFile)) bySourceFile.set(sourceFile, i);
      }
    }

    if (jpegPositions) {
      // Cheap extension check without lowercasing the full string.
      const len = filename.length;
      if (len >= 4) {
        const a = filename.charCodeAt(len - 4) | 32;
        const b = filename.charCodeAt(len - 3) | 32;
        const c = filename.charCodeAt(len - 2) | 32;
        const d = filename.charCodeAt(len - 1) | 32;
        // ".jpg"
        if (a === 46 && b === 106 && c === 112 && d === 103) {
          jpegPositions.push(i);
        } else if (len >= 5) {
          const e = filename.charCodeAt(len - 5) | 32;
          // ".jpeg"
          if (e === 46 && a === 106 && b === 112 && c === 101 && d === 103) {
            jpegPositions.push(i);
          }
        }
      }
    }

    const idx = parseImgIndexFast(filename);
    if (idx !== null && idx > result.maxImgIndex) result.maxImgIndex = idx;
  }

  return result;
}
