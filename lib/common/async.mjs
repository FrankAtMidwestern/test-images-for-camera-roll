/**
 * Shared async primitives tuned for Node scripts:
 * - no sync I/O
 * - bounded concurrency
 * - minimal allocations in hot paths
 */

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function sleep(ms) {
  if (!ms) return Promise.resolve();
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * FIFO mutex implemented as a promise tail.
 * @returns {(fn: () => Promise<any>) => Promise<any>}
 */
export function createMutex() {
  let tail = Promise.resolve();
  return async (fn) => {
    const prev = tail;
    let release;
    tail = new Promise((r) => (release = r));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

/**
 * Global interval limiter with jitter.
 * Ensures that starts are spaced out even with concurrency > 1.
 *
 * @param {number} minMs
 * @param {number} maxMs
 * @returns {() => Promise<void>}
 */
export function createIntervalLimiter(minMs, maxMs) {
  if (!minMs && !maxMs) return async () => {};
  const gate = createMutex();
  let nextAtMs = 0;

  return async () =>
    gate(async () => {
      const now = Date.now();
      if (nextAtMs > now) await sleep(nextAtMs - now);

      const lo = Math.max(0, Number(minMs) || 0);
      const hi = Math.max(lo, Number(maxMs) || lo);
      const delayMs = lo + Math.random() * Math.max(0, hi - lo);
      nextAtMs = Date.now() + delayMs;
    });
}

/**
 * Simple atomic-index worker pool.
 *
 * @template T
 * @param {T[]} items
 * @param {(item: T, index: number) => Promise<void>} worker
 * @param {number} concurrency
 * @param {() => boolean} [shouldStop]
 * @returns {Promise<void>}
 */
export async function runPool(items, worker, concurrency, shouldStop) {
  if (!items || items.length === 0) return;
  if (!concurrency || concurrency <= 0) return;

  let idx = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (true) {
      if (shouldStop?.()) return;
      const i = idx++;
      if (i >= items.length) return;
      await worker(items[i], i);
    }
  });
  await Promise.all(workers);
}

