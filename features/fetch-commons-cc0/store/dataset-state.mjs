/**
 * In-memory dataset state (the "store").
 * Data structures are chosen for O(1) membership checks (Sets) and fast appends (Arrays).
 */

/**
 * @typedef {Object} DatasetState
 * @property {number} countTarget
 * @property {Array<any>} manifest
 * @property {Set<string>} seenSourceFiles
 * @property {Set<number>} usedImgIndices
 * @property {number} nextImgIndex
 * @property {number} checkedTitles
 * @property {boolean} stop
 * @property {any|null} manifestRootMeta
 */

/**
 * @param {{ countTarget: number }} opts
 * @returns {DatasetState}
 */
export function createDatasetState(opts) {
  return {
    countTarget: Number(opts?.countTarget) || 0,
    manifest: [],
    seenSourceFiles: new Set(),
    usedImgIndices: new Set(),
    nextImgIndex: 0,
    checkedTitles: 0,
    stop: false,
    manifestRootMeta: null,
  };
}

/**
 * Stable-shape manifest item factory.
 * @param {Partial<{
 *   filename: string,
 *   sourceFile: string,
 *   sourcePageUrl: string,
 *   downloadUrl: string,
 *   mime: string,
 *   width: number|null,
 *   height: number|null,
 *   licenseShortName: string,
 *   licenseUrl: string,
 *   artist: string,
 *   credit: string,
 *   description: string,
 *   dateTimeOriginal: string,
 * }>} fields
 */
export function makeManifestItem(fields) {
  return {
    filename: fields?.filename || '',
    sourceFile: fields?.sourceFile || '',
    sourcePageUrl: fields?.sourcePageUrl || '',
    downloadUrl: fields?.downloadUrl || '',
    mime: fields?.mime || '',
    width: fields?.width ?? null,
    height: fields?.height ?? null,
    licenseShortName: fields?.licenseShortName || '',
    licenseUrl: fields?.licenseUrl || '',
    artist: fields?.artist || '',
    credit: fields?.credit || '',
    description: fields?.description || '',
    dateTimeOriginal: fields?.dateTimeOriginal || '',
  };
}
