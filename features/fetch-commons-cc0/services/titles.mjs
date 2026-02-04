/**
 * Title harvesting from categories (network-bound).
 */

import { Ok, Err } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { ErrorCode } from '../errors/codes.mjs';

/**
 * @param {string[]} categories
 * @param {number} neededPerCategory
 * @param {{ listCategoryFiles: (category: string, needed: number) => Promise<Result<string[]>> }} commonsApi
 * @returns {Promise<Result<string[]>>}
 */
export async function fetchUniqueTitles(categories, neededPerCategory, commonsApi) {
  if (!categories || categories.length === 0) {
    return Err(makeError(ErrorCode.INVALID_CONFIG, 'fetchUniqueTitles: categories is empty'));
  }
  if (!neededPerCategory || neededPerCategory <= 0) return Ok([]);
  if (!commonsApi) return Err(makeError(ErrorCode.UNEXPECTED, 'fetchUniqueTitles: commonsApi is falsy'));

  const set = new Set();
  for (const category of categories) {
    const r = await commonsApi.listCategoryFiles(category, neededPerCategory);
    if (r.error) {
      return Err(makeError(
        r.error.code || ErrorCode.API_ERROR,
        `Failed to list category ${category}: ${r.error.message}`,
        r.error,
      ));
    }
    for (const t of r.ok) set.add(t);
  }

  return Ok(Array.from(set));
}
