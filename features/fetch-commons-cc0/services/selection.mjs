/**
 * Candidate selection (pure, data-driven).
 */

import { licenseLooksOK } from '../utils/guards.mjs';

/**
 * @typedef {Object} ImageInfo
 * @property {string} fileTitle
 * @property {string} downloadUrl
 * @property {boolean} isThumb
 * @property {string} mime
 * @property {number|null} width
 * @property {number|null} height
 * @property {number} originalSizeBytes
 * @property {string} licenseShortName
 * @property {string} licenseUrl
 * @property {string} artist
 * @property {string} credit
 * @property {string} imageDescription
 * @property {string} dateTimeOriginal
 */

/**
 * Single-pass filter into candidates.
 * @param {ImageInfo[]} infos
 * @param {{
 *   resume: boolean,
 *   allowedMime: Set<string>,
 *   maxBytes: number,
 * }} config
 * @param {{ seenSourceFiles: Set<string> }} state
 * @returns {ImageInfo[]}
 */
export function selectCandidates(infos, config, state) {
  if (!infos || infos.length === 0) return [];
  if (!config || !state) return [];

  const out = [];
  const allowed = config.allowedMime;
  const seen = state.seenSourceFiles;
  const maxBytes = config.maxBytes;
  const resume = Boolean(config.resume);

  for (let i = 0; i < infos.length; i++) {
    const info = infos[i];
    if (!info) continue;

    const fileTitle = info.fileTitle;
    const downloadUrl = info.downloadUrl;
    const mime = info.mime;

    if (!fileTitle || !downloadUrl || !mime) continue;
    if (resume && seen.has(fileTitle)) continue;
    if (allowed && !allowed.has(mime)) continue;
    if (!licenseLooksOK(info.licenseShortName)) continue;

    // If we're downloading the original (not a thumb), enforce MAX_BYTES.
    const size = info.originalSizeBytes;
    if (!info.isThumb && size && size > maxBytes) continue;

    out.push(info);
  }

  return out;
}

