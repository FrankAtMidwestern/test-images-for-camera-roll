/**
 * Main unit of work: produce candidates in batches and download concurrently.
 * All side effects are delegated to services/adapters.
 */

import path from 'node:path';

import { Ok, Err } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { ErrorCode } from '../errors/codes.mjs';
import { createMutex, createIntervalLimiter, runPool } from '../../../lib/common/async.mjs';
import { shuffleInPlace, chunked } from '../../../lib/common/random.mjs';
import { scanOutDir, loadResumeManifest, initializeNextIndex } from '../services/manifest.mjs';
import { fetchUniqueTitles } from '../services/titles.mjs';
import { selectCandidates } from '../services/selection.mjs';
import { downloadToTempFile, safeExtFromUrl } from '../services/download.mjs';
import { commitTempToDataset } from '../services/finalize.mjs';

/**
 * @param {{
 *   config: any,
 *   state: any,
 *   commonsApi: any,
 *   cooldownStore: any,
 *   logWarn: (m: string, c?: any) => void,
 *   logSkip: (c: any, e: any) => void,
 *   q: (v: any) => string,
 * }} deps
 * @returns {Promise<Result<any>>}
 */
export async function runFetchCommonsCc0(deps) {
  const config = deps?.config;
  const state = deps?.state;
  const commonsApi = deps?.commonsApi;
  const cooldownStore = deps?.cooldownStore;

  if (!config || !state || !commonsApi || !cooldownStore) {
    return Err(makeError(ErrorCode.UNEXPECTED, 'runFetchCommonsCc0: missing required deps'));
  }

  const manifestPath = path.join(process.cwd(), 'manifest.json');

  // 1) Scan output dir to avoid collisions.
  const scanR = await scanOutDir(config.outDir, state);
  if (scanR.error) return scanR;
  const diskFileSet = scanR.ok.diskFileSet;

  // 2) Resume (optional).
  if (config.resume) {
    const resumeR = await loadResumeManifest(manifestPath, config.outDir, state, {
      concurrency: config.concurrency,
      diskFileSet,
      strictSizeCheck: config.verbose,
    });
    if (resumeR.error) return resumeR;
    if (resumeR.ok.missingIgnored) {
      deps.logWarn('Resume: missing/empty files ignored', { missingIgnored: resumeR.ok.missingIgnored });
    }
    state.manifestRootMeta = resumeR.ok.rootMeta;
    console.log(`Resume: loaded ${resumeR.ok.loaded} item(s) from manifest.json.`);
  }

  // 3) Determine early stop.
  state.stop = state.manifest.length >= state.countTarget;
  initializeNextIndex(state);
  if (state.stop) return Ok(state);

  // 4) Fetch titles (overfetch so we can skip).
  const remaining = state.countTarget - state.manifest.length;
  const overFetchPerCategory = Math.ceil(Math.max(remaining * 2.2, 200));

  const titlesR = await fetchUniqueTitles(config.categories, overFetchPerCategory, commonsApi);
  if (titlesR.error) return titlesR;

  const allTitles = titlesR.ok;
  console.log(`Fetched ${allTitles.length} unique title(s) from categories.`);
  shuffleInPlace(allTitles);

  const finalize = createMutex();
  const downloadLimiter = createIntervalLimiter(config.throttleMinMs, config.throttleMaxMs);

  for (const titleChunk of chunked(allTitles, config.imageInfoBatchSize)) {
    if (state.stop) break;
    if (state.manifest.length >= state.countTarget) break;

    const infosR = await commonsApi.getImageInfos(titleChunk);
    if (infosR.error) {
      deps.logWarn('Failed to fetch imageinfo batch', {
        chunkSize: titleChunk.length,
        firstTitle: titleChunk[0],
        lastTitle: titleChunk[titleChunk.length - 1],
        errCode: infosR.error.code,
        errMessage: infosR.error.message,
      });
      continue;
    }

    state.checkedTitles += titleChunk.length;

    const candidates = selectCandidates(infosR.ok, config, state);
    if (candidates.length === 0) continue;
    shuffleInPlace(candidates);

    await runPool(
      candidates,
      async (info) => {
        if (state.stop) return;

        let tmpPath = '';
        let ext = '';
        try {
          await downloadLimiter();
          if (state.stop) return;

          ext = safeExtFromUrl(info.downloadUrl) || (info.mime === 'image/png' ? '.png' : '.jpg');
          const tmpName = `.tmp_${process.pid}_${Date.now()}_${Math.random().toString(16).slice(2)}${ext}`;

          const dlR = await downloadToTempFile({
            url: info.downloadUrl,
            outDir: config.outDir,
            tmpName,
            maxBytes: config.maxBytes,
            userAgent: config.userAgent,
            cooldownStore,
            min429WaitMs: config.min429WaitMs,
            verbose: config.verbose,
            logWarn: deps.logWarn,
          });
          if (dlR.error) {
            deps.logSkip({
              phase: 'download',
              fileTitle: info.fileTitle,
              downloadUrl: info.downloadUrl,
              mime: info.mime,
              isThumb: info.isThumb,
              width: info.width,
              height: info.height,
              licenseShortName: info.licenseShortName,
              outDir: config.outDir,
              saved: state.manifest.length,
              target: state.countTarget,
              checkedTitles: state.checkedTitles,
              cooldownRemainingMs: cooldownStore.getRemainingMs?.(),
              ext,
            }, dlR.error);
            return;
          }

          tmpPath = dlR.ok.tmpPath;

          const commitR = await finalize(() => commitTempToDataset({
            state,
            outDir: config.outDir,
            tmpPath,
            ext,
            info,
          }));
          if (commitR.error) {
            deps.logSkip({ phase: 'finalize', tmpPath, ext, outDir: config.outDir, cooldownRemainingMs: cooldownStore.getRemainingMs?.() }, commitR.error);
            return;
          }

          if (commitR.ok.committed) {
            process.stdout.write(`\rSaved ${state.manifest.length}/${state.countTarget} (Checked ${state.checkedTitles})`);
          }
        } catch (e) {
          const err = e?.code && e?.message ? e : makeError(ErrorCode.UNEXPECTED, e?.message ?? String(e), e);
          deps.logSkip(
            {
              phase: 'worker',
              fileTitle: info?.fileTitle,
              downloadUrl: info?.downloadUrl,
              outDir: config.outDir,
              tmpPath,
              ext,
              cooldownRemainingMs: cooldownStore.getRemainingMs?.(),
            },
            err,
          );
        }
      },
      config.concurrency,
      () => state.stop,
    );
  }

  return Ok(state);
}
