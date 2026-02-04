/**
 * Shared CLI helpers for Node scripts/features.
 * Keep small and predictable: no dependency on external parsers.
 */

/**
 * Parse argv into a key→value Map for `--flag` / `--key=value` style args.
 *
 * Rules:
 * - Only args starting with `--` are parsed.
 * - `--k=v` sets k→v.
 * - `--k v` sets k→v when the next token is not another `--...`.
 * - `--k` with no value sets k→'' (empty string).
 *
 * @param {string[]} argv - Typically process.argv
 * @param {{ startIndex?: number }} [opts]
 * @returns {Map<string, string>}
 */
export function parseArgv(argv, opts = {}) {
  const startIndex = Number.isFinite(opts.startIndex) ? opts.startIndex : 2;
  const args = new Map();
  if (!argv || !Array.isArray(argv)) return args;

  for (let i = startIndex; i < argv.length; i++) {
    const a = argv[i];
    if (typeof a !== 'string') continue;
    if (!a.startsWith('--')) continue;

    const [k, vRaw] = a.split('=', 2);
    let v;
    if (vRaw !== undefined) v = vRaw;
    else if (argv[i + 1] && typeof argv[i + 1] === 'string' && !argv[i + 1].startsWith('--')) v = argv[++i];
    else v = '';

    args.set(k, v);
  }
  return args;
}

/**
 * Parse a CLI value as a boolean with explicit unknown-value behavior.
 *
 * - undefined -> defaultValue
 * - ''        -> true  (flag present with no value)
 * - known     -> true/false
 * - unknown   -> depends on opts.unknown:
 *     - 'default' -> defaultValue
 *     - 'true'    -> true
 *     - 'false'   -> false
 *
 * @param {unknown} v
 * @param {boolean} defaultValue
 * @param {{ unknown?: 'default'|'true'|'false' }} [opts]
 * @returns {boolean}
 */
export function parseBool(v, defaultValue = false, opts = {}) {
  if (v === undefined) return defaultValue;
  if (v === null) return defaultValue;
  if (v === '') return true;

  const s = String(v).trim().toLowerCase();
  if (['1', 'true', 'yes', 'y', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'n', 'off'].includes(s)) return false;

  const unknown = opts.unknown || 'default';
  if (unknown === 'true') return true;
  if (unknown === 'false') return false;
  return defaultValue;
}

/**
 * Get a string arg from a parsed argv Map.
 * Missing/empty values return defaultValue.
 *
 * @param {Map<string,string>} args
 * @param {string} key
 * @param {string} defaultValue
 * @returns {string}
 */
export function getStrArg(args, key, defaultValue) {
  if (!args || typeof args.has !== 'function') return defaultValue;
  if (!args.has(key)) return defaultValue;
  const v = args.get(key);
  return v === undefined || v === null || v === '' ? defaultValue : String(v);
}

/**
 * Get an integer arg from a parsed argv Map.
 * Missing/empty/NaN values return defaultValue.
 *
 * @param {Map<string,string>} args
 * @param {string} key
 * @param {number} defaultValue
 * @returns {number}
 */
export function getIntArg(args, key, defaultValue) {
  if (!args || typeof args.has !== 'function') return defaultValue;
  if (!args.has(key)) return defaultValue;
  const raw = args.get(key);
  if (raw === undefined || raw === null || raw === '') return defaultValue;
  const n = Number(raw);
  if (!Number.isFinite(n)) return defaultValue;
  return Math.trunc(n);
}
