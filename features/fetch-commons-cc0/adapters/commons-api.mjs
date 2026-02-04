/**
 * Wikimedia Commons (MediaWiki) API adapter.
 * Encapsulates request/response handling and MediaWiki-specific backoff behavior.
 */

import { Ok, Err } from '../../../lib/errors/result.mjs';
import { makeError } from '../../../lib/errors/error.mjs';
import { ErrorCode } from '../errors/codes.mjs';
import { createMutex, sleep } from '../../../lib/common/async.mjs';
import { stripHtml } from '../utils/guards.mjs';
import { truncate } from '../utils/logging.mjs';
import { fetchWithRetry, headersToObject, parseRetryAfterMs } from './http.mjs';

/**
 * @param {any} opts
 * @returns {Result<{ apiGet: Function, listCategoryFiles: Function, getImageInfos: Function }>}
 */
export function createCommonsApiClient(opts) {
  const commonsApiUrl = opts?.commonsApiUrl;
  const userAgent = opts?.userAgent;
  const cooldownStore = opts?.cooldownStore;
  const min429WaitMs = Number(opts?.min429WaitMs) || 0;
  const verbose = Boolean(opts?.verbose);
  const logWarn = opts?.logWarn || (() => {});
  const maxWidth = Number(opts?.maxWidth) || 1920;

  if (!commonsApiUrl || !userAgent || !cooldownStore) {
    return Err(makeError(
      ErrorCode.INVALID_CONFIG,
      'createCommonsApiClient: missing required opts (commonsApiUrl/userAgent/cooldownStore)',
      { commonsApiUrl, userAgent, hasCooldownStore: Boolean(cooldownStore) },
    ));
  }

  // API calls are intentionally serialized to reduce rate limiting / maxlag pressure.
  const apiGate = createMutex();

  /**
   * @param {Record<string, string>} params
   * @returns {Promise<Result<any>>}
   */
  async function apiGet(params) {
    if (!params || typeof params !== 'object') {
      return Err(makeError(ErrorCode.API_ERROR, 'apiGet: params must be an object'));
    }

    return apiGate(async () => {
      const url = new URL(commonsApiUrl);
      for (const [k, v] of Object.entries({ ...params, maxlag: '5' })) {
        url.searchParams.set(k, v);
      }

      for (let attempt = 1; attempt <= 5; attempt++) {
        const resR = await fetchWithRetry(url, {
          headers: { 'User-Agent': userAgent },
          maxRetries: 5,
          cooldownStore,
          min429WaitMs,
          verbose,
          logWarn,
        });
        if (resR.error) return resR;
        const res = resR.ok;

        const bodyText = await res.text();
        let data = null;
        try {
          data = JSON.parse(bodyText);
        } catch {}

        const contentType = res.headers.get('content-type') ?? undefined;
        const responseHeaders = verbose ? headersToObject(res.headers) : undefined;

        if (!data) {
          return Err(makeError(
            ErrorCode.API_NON_JSON,
            'API returned non-JSON response',
            { url: url.toString(), status: res.status, contentType, bodySnippet: truncate(bodyText, verbose ? 2000 : 600), responseHeaders },
          ));
        }

        if (data?.warnings && verbose) {
          logWarn('API warnings', { url: url.toString(), warnings: data.warnings });
        }

        if (data?.error?.code === 'maxlag') {
          const retryAfter = res.headers.get('Retry-After');
          let waitMs = parseRetryAfterMs(retryAfter);
          if (!waitMs || waitMs <= 0) waitMs = 5000;
          waitMs += Math.floor(Math.random() * 1000);

          logWarn('API maxlag. Retrying...', {
            url: url.toString(),
            attempt,
            maxRetries: 5,
            retryAfter: retryAfter ?? 'n/a',
            waitMs,
            waitS: Math.ceil(waitMs / 1000),
            apiError: data?.error,
            headers: responseHeaders,
          });

          cooldownStore.setCooldown(waitMs);
          if (attempt === 5) {
            return Err(makeError(
              ErrorCode.API_MAXLAG,
              'API maxlag after 5 attempts',
              { url: url.toString(), retryAfter, waitMs, apiError: data?.error, apiWarnings: data?.warnings, contentType, bodySnippet: truncate(bodyText, verbose ? 2000 : 600), responseHeaders },
            ));
          }

          await sleep(waitMs);
          continue;
        }

        if (data?.error) {
          return Err(makeError(
            ErrorCode.API_ERROR,
            `API error ${data.error.code}: ${data.error.info ?? 'n/a'}`,
            { url: url.toString(), status: res.status, apiError: data.error, apiWarnings: data.warnings, contentType, bodySnippet: truncate(bodyText, verbose ? 2000 : 600), responseHeaders },
          ));
        }

        if (!res.ok) {
          return Err(makeError(
            ErrorCode.HTTP_ERROR,
            `API HTTP ${res.status}: ${truncate(bodyText, verbose ? 2000 : 600)}`,
            { url: url.toString(), status: res.status, contentType, bodySnippet: truncate(bodyText, verbose ? 2000 : 600), responseHeaders },
          ));
        }

        return Ok(data);
      }

      return Err(makeError(ErrorCode.UNEXPECTED, 'apiGet: unexpected fallthrough'));
    });
  }

  /**
   * List file titles from a Commons category.
   * @param {string} category
   * @param {number} needed
   * @returns {Promise<Result<string[]>>}
   */
  async function listCategoryFiles(category, needed) {
    if (!category) return Err(makeError(ErrorCode.INVALID_CONFIG, 'listCategoryFiles: category is falsy'));
    if (!needed || needed <= 0) return Ok([]);

    const titles = [];
    let cmcontinue = undefined;

    while (titles.length < needed) {
      const limit = Math.min(500, needed - titles.length);
      const dataR = await apiGet({
        action: 'query',
        format: 'json',
        list: 'categorymembers',
        cmtitle: `Category:${category}`,
        cmtype: 'file',
        cmlimit: String(limit),
        ...(cmcontinue ? { cmcontinue } : {}),
        origin: '*',
      });
      if (dataR.error) return dataR;

      const members = dataR.ok?.query?.categorymembers ?? [];
      for (const m of members) {
        if (m?.title?.startsWith('File:')) titles.push(m.title);
        if (titles.length >= needed) break;
      }

      cmcontinue = dataR.ok?.continue?.cmcontinue;
      if (!cmcontinue) break;
    }

    return Ok(titles);
  }

  /**
   * Fetch imageinfo metadata for file titles.
   * @param {string[]} fileTitles
   * @returns {Promise<Result<Array<any>>>}
   */
  async function getImageInfos(fileTitles) {
    if (!fileTitles || fileTitles.length === 0) return Ok([]);

    const dataR = await apiGet({
      action: 'query',
      format: 'json',
      prop: 'imageinfo',
      titles: fileTitles.join('|'),
      iiprop: 'url|size|mime|extmetadata',
      iilimit: '1',
      iiurlwidth: String(maxWidth),
      origin: '*',
    });
    if (dataR.error) return dataR;

    const pages = dataR.ok?.query?.pages ?? {};
    const out = [];
    for (const page of Object.values(pages)) {
      const fileTitle = page?.title ?? null;
      const ii = page?.imageinfo?.[0];
      if (!fileTitle || !ii) continue;

      const isThumb = Boolean(ii.thumburl);
      const downloadUrl = ii.thumburl ?? ii.url;
      if (!downloadUrl) continue;

      const mime = ii.mime ?? '';
      const originalSizeBytes = Number(ii.size ?? 0);

      const width = isThumb ? (ii.thumbwidth ?? ii.width ?? null) : (ii.width ?? null);
      const height = isThumb ? (ii.thumbheight ?? ii.height ?? null) : (ii.height ?? null);

      const extmetadata = ii.extmetadata ?? {};

      out.push({
        fileTitle,
        pageId: page?.pageid ?? null,
        downloadUrl,
        isThumb,
        mime,
        width,
        height,
        originalSizeBytes,
        licenseShortName: stripHtml(extmetadata?.LicenseShortName?.value),
        licenseUrl: stripHtml(extmetadata?.LicenseUrl?.value),
        artist: stripHtml(extmetadata?.Artist?.value),
        credit: stripHtml(extmetadata?.Credit?.value),
        imageDescription: stripHtml(extmetadata?.ImageDescription?.value),
        dateTimeOriginal: stripHtml(extmetadata?.DateTimeOriginal?.value),
      });
    }

    return Ok(out);
  }

  return Ok(Object.freeze({ apiGet, listCategoryFiles, getImageInfos }));
}
