/**
 * Finalization service: allocate a stable filename, move file into place,
 * and update manifest + indexes. Must be called under a mutex.
 */

import path from 'node:path';
import fs from 'node:fs/promises';

import { Ok, Err } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { ErrorCode } from '../errors/codes.mjs';
import { pathExists, rmForce } from '../utils/fs.mjs';
import { makeManifestItem } from '../store/dataset-state.mjs';

/**
 * @param {{
 *   state: any,
 *   outDir: string,
 *   tmpPath: string,
 *   ext: string,
 *   info: any,
 * }} opts
 * @returns {Promise<Result<{ committed: boolean, filename?: string }>>}
 */
export async function commitTempToDataset(opts) {
  const state = opts?.state;
  const outDir = opts?.outDir;
  const tmpPath = opts?.tmpPath;
  const ext = opts?.ext;
  const info = opts?.info;

  if (!state) return Err(makeError(ErrorCode.UNEXPECTED, 'commitTempToDataset: state is falsy'));
  if (!outDir) return Err(makeError(ErrorCode.FILE_IO, 'commitTempToDataset: outDir is falsy'));
  if (!tmpPath) return Err(makeError(ErrorCode.FILE_IO, 'commitTempToDataset: tmpPath is falsy'));
  if (!ext) return Err(makeError(ErrorCode.FILE_IO, 'commitTempToDataset: ext is falsy'));

  if (state.manifest.length >= state.countTarget) {
    state.stop = true;
    await rmForce(tmpPath);
    return Ok({ committed: false });
  }

  let idx = 0;
  let filename = '';
  let dest = '';

  while (true) {
    while (state.usedImgIndices.has(state.nextImgIndex)) state.nextImgIndex += 1;
    idx = state.nextImgIndex;
    filename = `IMG_${String(idx).padStart(4, '0')}${ext}`;
    dest = path.join(outDir, filename);

    // Extremely defensive: don't overwrite any pre-existing file.
    // This also protects against non-IMG files that collide on name.
    const exists = await pathExists(dest);
    if (!exists) break;

    state.usedImgIndices.add(idx);
    state.nextImgIndex += 1;
  }

  state.usedImgIndices.add(idx);
  state.nextImgIndex += 1;

  try {
    await fs.rename(tmpPath, dest);
  } catch (e) {
    await rmForce(tmpPath);
    // Keep the index reserved to avoid accidentally overwriting something.
    return Err(makeError(ErrorCode.FILE_IO, `Failed to move temp file into place: ${filename}`, e));
  }

  const sourceFile = info?.fileTitle || '';
  const sourcePageUrl = sourceFile
    ? `https://commons.wikimedia.org/wiki/${encodeURIComponent(sourceFile)}`
    : '';

  state.manifest.push(makeManifestItem({
    filename,
    sourceFile,
    sourcePageUrl,
    downloadUrl: info?.downloadUrl || '',
    mime: info?.mime || '',
    width: info?.width ?? null,
    height: info?.height ?? null,
    licenseShortName: info?.licenseShortName || '',
    licenseUrl: info?.licenseUrl || '',
    artist: info?.artist || '',
    credit: info?.credit || '',
    description: info?.imageDescription || '',
    dateTimeOriginal: info?.dateTimeOriginal || '',
  }));

  if (sourceFile) state.seenSourceFiles.add(sourceFile);
  if (state.manifest.length >= state.countTarget) state.stop = true;

  return Ok({ committed: true, filename });
}
