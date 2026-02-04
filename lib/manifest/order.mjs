/**
 * Deterministic ordering by IMG_#### index with a bucket fast path.
 */

import { parseImgIndexFast } from './parse-img-index.mjs';

/**
 * @param {any[]} items
 * @param {{ maxBucketSize?: number, maxBucketRatio?: number }} [opts]
 * @returns {any[]}
 */
export function orderByImgIndex(items, opts = {}) {
  if (!items || items.length <= 1) return items || [];

  const maxBucketSize = Number.isFinite(opts.maxBucketSize) ? opts.maxBucketSize : 200_000;
  const maxBucketRatio = Number.isFinite(opts.maxBucketRatio) ? opts.maxBucketRatio : 8; // maxIndex <= n*ratio

  let max = -1;
  const idxs = [];
  const indexedItems = [];
  const extras = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const idx = parseImgIndexFast(item?.filename);
    if (idx === null) {
      extras.push(item);
      continue;
    }
    if (idx > max) max = idx;
    idxs.push(idx);
    indexedItems.push(item);
  }

  if (indexedItems.length === 0) return extras;

  const n = indexedItems.length;
  const bucketOk = max >= 0 && max <= maxBucketSize && max <= n * maxBucketRatio;

  if (!bucketOk) {
    const order = new Array(indexedItems.length);
    for (let i = 0; i < order.length; i++) order[i] = i;
    order.sort((a, b) => idxs[a] - idxs[b]);

    const out = new Array(indexedItems.length + extras.length);
    let p = 0;
    for (let i = 0; i < order.length; i++) out[p++] = indexedItems[order[i]];
    for (let i = 0; i < extras.length; i++) out[p++] = extras[i];
    return out;
  }

  const buckets = new Array(max + 1);
  let unique = 0;
  for (let i = 0; i < indexedItems.length; i++) {
    const idx = idxs[i];
    const item = indexedItems[i];
    if (buckets[idx] === undefined) {
      buckets[idx] = item;
      unique += 1;
    } else {
      extras.push(item); // collision safety; preserve data without complexity
    }
  }

  const out = new Array(unique + extras.length);
  let p = 0;
  for (let i = 0; i < buckets.length; i++) {
    const v = buckets[i];
    if (v !== undefined) out[p++] = v;
  }
  for (let i = 0; i < extras.length; i++) out[p++] = extras[i];
  return out;
}
