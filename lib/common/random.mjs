/**
 * Shared random helpers.
 */

import crypto from 'node:crypto';

/**
 * Fisher–Yates shuffle (in place).
 *
 * @template T
 * @param {T[]} arr
 * @param {() => number} [rnd=Math.random] - Returns values in [0, 1)
 * @returns {T[]}
 */
export function shuffleInPlace(arr, rnd = Math.random) {
  if (!arr || arr.length <= 1) return arr || [];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = (rnd() * (i + 1)) | 0;
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * Mulberry32 — fast 32-bit seeded PRNG.
 * @param {number} seedInt
 * @returns {() => number} Returns values in [0, 1)
 */
function mulberry32(seedInt) {
  return function () {
    let t = (seedInt += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic PRNG seeded by SHA-256 of the seed string.
 * Hashing is only performed when seedStr is non-empty.
 *
 * @param {string} seedStr
 * @returns {() => number}
 */
export function createSeededRng(seedStr) {
  if (!seedStr) return Math.random;
  const seedInt = crypto.createHash('sha256').update(seedStr).digest().readUInt32LE(0);
  return mulberry32(seedInt);
}

/**
 * Seeded Fisher–Yates shuffle (in place).
 * Empty seed -> non-deterministic shuffle (Math.random).
 *
 * @template T
 * @param {T[]} arr
 * @param {string} seedStr
 * @returns {T[]}
 */
export function seededShuffleInPlace(arr, seedStr) {
  if (!seedStr) return shuffleInPlace(arr, Math.random);
  const rnd = createSeededRng(seedStr);
  return shuffleInPlace(arr, rnd);
}

/**
 * Chunk an array into fixed-size slices.
 * @template T
 * @param {T[]} arr
 * @param {number} size
 */
export function* chunked(arr, size) {
  if (!arr || arr.length === 0) return;
  if (!size || size <= 0) return;
  for (let i = 0; i < arr.length; i += size) {
    yield arr.slice(i, i + size);
  }
}

/**
 * Reservoir sample k items from arr in O(n) time and O(k) memory.
 * @template T
 * @param {T[]} arr
 * @param {number} k
 * @param {() => number} rnd
 * @returns {T[]}
 */
export function reservoirSample(arr, k, rnd) {
  if (!arr || k <= 0) return [];
  if (k >= arr.length) return arr.slice();

  const out = arr.slice(0, k);
  for (let i = k; i < arr.length; i++) {
    const j = Math.floor(rnd() * (i + 1));
    if (j < k) out[j] = arr[i];
  }
  return out;
}

/**
 * Select k items by partial Fisher–Yates on an index array.
 * @template T
 * @param {T[]} arr
 * @param {number} k
 * @param {() => number} rnd
 * @returns {T[]}
 */
export function selectByPartialShuffle(arr, k, rnd) {
  if (!arr || k <= 0) return [];
  if (k >= arr.length) return arr.slice();

  const idx = new Array(arr.length);
  for (let i = 0; i < idx.length; i++) idx[i] = i;

  // Partial Fisher–Yates: only the first k positions.
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(rnd() * (idx.length - i));
    const tmp = idx[i];
    idx[i] = idx[j];
    idx[j] = tmp;
  }

  const out = new Array(k);
  for (let i = 0; i < k; i++) out[i] = arr[idx[i]];
  return out;
}
