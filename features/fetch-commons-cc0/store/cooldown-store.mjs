/**
 * Cross-request cooldown store for rate limiting.
 * Used by fetch retries so a single 429 backs off the whole process.
 */

import { sleep } from '../../../lib/common/async.mjs';

export function createCooldownStore() {
  let cooldownUntilMs = 0;

  /**
   * @param {number} waitMs
   */
  function setCooldown(waitMs) {
    if (!waitMs || waitMs <= 0) return;
    const until = Date.now() + waitMs;
    if (until > cooldownUntilMs) cooldownUntilMs = until;
  }

  /**
   * @returns {number}
   */
  function getRemainingMs() {
    return Math.max(0, cooldownUntilMs - Date.now());
  }

  /**
   * @returns {Promise<void>}
   */
  async function waitForCooldown() {
    const remaining = getRemainingMs();
    if (!remaining) return;
    await sleep(remaining);
  }

  return Object.freeze({ setCooldown, getRemainingMs, waitForCooldown });
}
