/**
 * Fast IMG_#### filename index parser (avoids regex).
 * Expected format: "IMG_<digits>.<ext>"
 *
 * @param {unknown} filename
 * @returns {number|null}
 */
export function parseImgIndexFast(filename) {
  if (typeof filename !== 'string') return null;
  // Minimum: "IMG_0.x" => 7 chars; realistic datasets use 4 digits.
  if (filename.length < 7) return null;

  // "IMG_"
  if (
    filename.charCodeAt(0) !== 73 || // I
    filename.charCodeAt(1) !== 77 || // M
    filename.charCodeAt(2) !== 71 || // G
    filename.charCodeAt(3) !== 95 // _
  ) {
    return null;
  }

  let i = 4;
  let num = 0;
  let digits = 0;
  for (; i < filename.length; i++) {
    const c = filename.charCodeAt(i);
    if (c >= 48 && c <= 57) {
      num = num * 10 + (c - 48);
      digits++;
      continue;
    }
    break;
  }

  if (digits === 0) return null;
  if (i >= filename.length) return null;
  if (filename.charCodeAt(i) !== 46) return null; // '.'

  return num;
}

