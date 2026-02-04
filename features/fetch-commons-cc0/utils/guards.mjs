/**
 * Fast, domain-focused guards + small helpers.
 * Prefer early returns on falsy inputs to keep error handling shallow.
 */

import { parseImgIndexFast } from '../../../lib/manifest/parse-img-index.mjs';

/** @param {unknown} v @returns {v is string} */
export function isNonEmptyString(v) {
  return typeof v === 'string' && v.length > 0;
}

/** @template T @param {T[]|null|undefined} v @returns {v is T[]} */
export function isNonEmptyArray(v) {
  return Array.isArray(v) && v.length > 0;
}

/** @param {unknown} v @returns {v is number} */
export function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/** @param {unknown} v @returns {v is number} */
export function isPositiveInteger(v) {
  return isFiniteNumber(v) && v > 0 && Number.isInteger(v);
}

/** @param {unknown} s @returns {string} */
export function stripHtml(s) {
  if (!s) return '';
  return String(s).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

// Wikimedia thumbnail cache steps. Requesting other widths can trigger thumbnail-on-demand
// generation and result in HTTP 429.
export const WIKIMEDIA_THUMBNAIL_STEPS = Object.freeze([
  20, 40, 60, 120, 250, 330, 500, 960, 1280, 1920, 3840,
]);

/** @param {unknown} width @returns {number} */
export function snapToThumbnailStep(width) {
  const w = Number(width);
  if (!Number.isFinite(w) || w <= 0) return 1920;

  // Snap DOWN so we don't exceed the user's requested max width.
  for (let i = WIKIMEDIA_THUMBNAIL_STEPS.length - 1; i >= 0; i--) {
    const step = WIKIMEDIA_THUMBNAIL_STEPS[i];
    if (step <= w) return step;
  }
  return WIKIMEDIA_THUMBNAIL_STEPS[0];
}

/** @param {string|undefined|null} licenseShortName @returns {boolean} */
export function licenseLooksOK(licenseShortName) {
  if (!licenseShortName) return false;
  const s = String(licenseShortName).toLowerCase();
  return (
    s.includes('cc0') ||
    s.includes('public domain') ||
    s.includes('public-domain') ||
    s.includes('pdm')
  );
}

/**
 * @param {string} filename
 * @returns {number|null}
 */
export function parseImgIndexFromFilename(filename) {
  // Delegates to shared, regex-free parser.
  return parseImgIndexFast(filename);
}
