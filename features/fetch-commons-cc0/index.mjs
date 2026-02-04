#!/usr/bin/env node
/**
 * Orchestrator — thin entry point that parses config, calls units/services,
 * and handles errors at the process boundary. No business logic lives here.
 */

import path from 'node:path';

import { isErr } from '../../lib/errors/result.mjs';
import { parseCliConfig } from './utils/config.mjs';
import { createLoggers, isoNow } from './utils/logging.mjs';
import { createCooldownStore } from './store/cooldown-store.mjs';
import { createDatasetState } from './store/dataset-state.mjs';
import { createCommonsApiClient } from './adapters/commons-api.mjs';
import { runFetchCommonsCc0 } from './units-of-work/run-fetch-commons-cc0.uow.mjs';
import { writeManifest } from './services/manifest.mjs';

function fatal(msg) {
  console.error(msg);
  process.exit(1);
}

async function main() {
  // 1) Parse CLI config
  const configR = parseCliConfig(process.argv);
  if (isErr(configR)) fatal(configR.error.message);
  const config = configR.ok;

  const { logWarn, logSkip, q } = createLoggers({ verbose: config.verbose });

  process.on('unhandledRejection', (err) => {
    logWarn('Unhandled rejection', { errName: err?.name, errMessage: err?.message });
    if (config.verbose && err?.stack) console.error(err.stack);
    process.exit(1);
  });

  process.on('uncaughtException', (err) => {
    logWarn('Uncaught exception', { errName: err?.name, errMessage: err?.message });
    if (config.verbose && err?.stack) console.error(err.stack);
    process.exit(1);
  });

  // 2) Log config
  console.log(
    `[${isoNow()}] Config count=${config.count} out=${q(config.outDir)} concurrency=${config.concurrency} resume=${config.resume} ` +
      `maxWidth=${config.maxWidth} requestedMaxWidth=${config.requestedMaxWidth} maxBytes=${config.maxBytes} infoBatchSize=${config.imageInfoBatchSize} ` +
      `minDelayMs=${config.throttleMinMs} maxDelayMs=${config.throttleMaxMs} min429WaitMs=${config.min429WaitMs} categories=${q(config.categories.join(','))}`,
  );

  if (config.requestedMaxWidth !== config.maxWidth) {
    logWarn('Adjusted --maxWidth to a Wikimedia thumbnail step', {
      requestedMaxWidth: config.requestedMaxWidth,
      effectiveMaxWidth: config.maxWidth,
      steps: config.verbose ? config._wikiThumbnailSteps : undefined,
    });
  }

  const cooldownStore = createCooldownStore();
  const commonsApiR = createCommonsApiClient({
    commonsApiUrl: config.commonsApiUrl,
    userAgent: config.userAgent,
    cooldownStore,
    min429WaitMs: config.min429WaitMs,
    verbose: config.verbose,
    logWarn,
    maxWidth: config.maxWidth,
  });
  if (isErr(commonsApiR)) fatal(commonsApiR.error.message);
  const commonsApi = commonsApiR.ok;

  const state = createDatasetState({ countTarget: config.count });

  const runR = await runFetchCommonsCc0({
    config,
    state,
    commonsApi,
    cooldownStore,
    logWarn,
    logSkip,
    q,
  });
  if (isErr(runR)) fatal(runR.error.message);

  // 3) Write manifest.json
  console.log('\nWriting manifest.json...');
  const manifestPath = path.join(process.cwd(), 'manifest.json');
  const writeR = await writeManifest(manifestPath, state.manifestRootMeta, state.manifest, config.categories);
  if (isErr(writeR)) fatal(`Failed to write manifest.json: ${writeR.error.message}`);

  console.log(`Done. Downloaded ${state.manifest.length} image(s).`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
