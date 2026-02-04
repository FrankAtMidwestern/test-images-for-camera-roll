/**
 * Selection service — target count resolution, seeded PRNG, and candidate selection.
 * Pure logic, no I/O.
 */

import { Ok, Err } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { seededShuffleInPlace } from '../../../lib/common/random.mjs';
import { ErrorCode } from '../errors/codes.mjs';

// ---- Target Count ----

/**
 * Resolve the target conversion count from CLI args.
 * @param {{ countArg: string|undefined, countProvided: boolean, candidatesCount: number }} opts
 * @returns {Result<{ count: number, mode: string }>}
 */
export function resolveTargetCount({ countArg, countProvided, candidatesCount }) {
  const autoHalf = () => {
    if (candidatesCount <= 0) return Ok({ count: 0, mode: 'half' });
    const half = Math.floor(candidatesCount / 2);
    return Ok({ count: Math.max(1, half), mode: 'half' });
  };

  if (!countProvided || countArg === undefined || countArg === '') return autoHalf();

  const s = String(countArg).trim().toLowerCase();
  if (s === 'auto' || s === 'half' || s === '50%') return autoHalf();

  const n = Number(s);
  if (!Number.isFinite(n)) {
    return Err(makeError(ErrorCode.INVALID_COUNT, `Invalid --count value: ${countArg}`));
  }
  if (n < 0) {
    return Err(makeError(ErrorCode.INVALID_COUNT, `--count must be >= 0 (got ${countArg})`));
  }

  return Ok({ count: Math.floor(n), mode: 'fixed' });
}

/**
 * Select candidates from eligible JPEGs using seeded shuffle.
 * @param {{ eligible: string[], targetCount: number, seed: string }} opts
 * @returns {{ selectedFilenames: Set<string>, candidates: Array<{ filename: string }> }}
 */
export function selectCandidates({ eligible, targetCount, seed }) {
  const count = Math.min(targetCount, eligible.length);
  if (count <= 0) return { selectedFilenames: new Set(), candidates: [] };

  const candidates = eligible.map((fn) => ({ filename: fn }));
  seededShuffleInPlace(candidates, seed);
  const selected = candidates.slice(0, count);
  const selectedFilenames = new Set(selected.map((c) => c.filename));

  return { selectedFilenames, candidates: selected };
}
