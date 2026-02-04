/**
 * Structured error codes for the convert-jpeg-to-heic feature.
 * Each code maps to a distinct, actionable error scenario.
 */

export const ErrorCode = Object.freeze({
  INVALID_FORMAT:     'INVALID_FORMAT',
  INVALID_COUNT:      'INVALID_COUNT',
  MANIFEST_NOT_FOUND: 'MANIFEST_NOT_FOUND',
  OUTDIR_NOT_FOUND:   'OUTDIR_NOT_FOUND',
  MANIFEST_MALFORMED: 'MANIFEST_MALFORMED',
  BACKEND_NOT_FOUND:  'BACKEND_NOT_FOUND',
  CONVERSION_FAILED:  'CONVERSION_FAILED',
  CMD_FAILED:         'CMD_FAILED',
});
