---

# test-images-for-camera-roll

This repository contains utilities to generate datasets of images for testing camera roll, gallery, or media picker features in mobile applications.

The primary script fetches high-quality **Public Domain (CC0)** images from Wikimedia Commons and generates a JSON manifest with attribution details.

## Features

- **CC0 / Public Domain Only:** Automatically filters images to ensure they are free to use without strict attribution requirements.
- **Metadata Manifest:** Generates a `manifest.json` containing license info, artist, and original source URLs.
- **Resizing & Filtering:** Downloads scaled-down versions (thumbnails) to keep repository size manageable and skips files that are too large.
- **Rate Limit Handling:** Includes built-in throttling and retry logic to comply with Wikimedia API policies.

## Prerequisites

- **Node.js v18+** (Recommended: `nvm use` to match `.nvmrc`).
- **Install Node dependencies** (required for the conversion script and recommended in general):
  
  ```bash
  npm ci
  ```
- **Xcode / Command Line Tools** (For iOS Simulator loading).
- **Android SDK Platform Tools** (For ADB).

### HEIC Conversion Prerequisites (Recommended)

To convert JPEGs to **HEIC (HEVC)** reliably across machines, this repo prefers using the **libheif CLI** encoder (`heif-enc`) instead of relying on `sharp`’s optional HEVC support.

On macOS (Homebrew):

```bash
brew install libheif x265
```

Verify:

```bash
heif-enc --help
heif-enc --list-encoders
```

If you cannot install `heif-enc`, you can still run the conversion script with `--format=avif`, but if your requirement is HEIC you’ll need an HEVC-capable encoder installed.

## Script Usage

You can run scripts directly (e.g. `node scripts/fetch-commons-cc0.mjs ...`) or use the repo entrypoint:

```bash
node . fetch   ...args
node . convert ...args
```

For a terminal-style manual:

```bash
node . help
```

### 1. Basic Download

To download 50 images into the `images/` folder:

```bash
node . fetch --count=50 --out=images
```

### 2. Recommended Usage (Avoid Errors)

Wikimedia Commons has strict rate limits (HTTP 429). To avoid getting blocked, keep the `count` reasonable and the `concurrency` low.

```bash
node . fetch --count=100 --concurrency=1 --minDelayMs=4000 --maxDelayMs=8000 --out=images
```

### 3. Convert JPEGs to HEIC

After downloading images, you can convert a subset of JPEGs in `images/` to HEIC and update `manifest.json`.

**Convert half the eligible JPEGs (default behavior):**

```bash
node . convert --backend=heifenc
```

**Convert just one file (smoke test, keep originals):**

```bash
node . convert --count=1 --backend=heifenc --removeOriginal=false --verbose
```

Notes:

- The conversion script defaults to `--format=heic`. If HEIC isn’t available on your machine, it will fail fast with instructions.
- If you want a fallback instead of failing, use `--format=auto` (HEIC if possible, otherwise AVIF).

### 4. Manifest Tools (Local)

For fast inspection and subset generation (no network):

```bash
node scripts/manifest-tools.mjs stats  --manifest=manifest.json
node scripts/manifest-tools.mjs query  --manifest=manifest.json --filename=IMG_0001.jpg
node scripts/manifest-tools.mjs subset --manifest=manifest.json --count=50 --out=tmp/manifest.subset.json
node scripts/manifest-tools.mjs remove --manifest=manifest.json --filenames=IMG_0001.jpg,IMG_0002.jpg
node scripts/manifest-tools.mjs report --manifest=manifest.json --out=tmp/manifest.report.json
```

For synthetic performance benchmarks:

```bash
node scripts/bench-manifest.mjs --sizes=10000,100000 --outDir=tmp/manifest-bench
```

### Configuration Flags

| Flag            | Default    | Description                                                                                      |
| :-------------- | :--------- | :----------------------------------------------------------------------------------------------- |
| `--count`       | `500`      | The number of images to download.                                                                |
| `--out`         | `images`   | The output directory for downloaded images.                                                      |
| `--concurrency` | `2`        | **Important:** How many parallel downloads to run. Keep this low (1-2) to avoid HTTP 429 errors. |
| `--categories`  | *(see below)* | Comma-separated Wikimedia Commons categories (without `Category:`).                           |
| `--infoBatchSize` | `10`     | How many file titles to request per Wikimedia API `imageinfo` call (max 50).                    |
| `--maxWidth`    | `1920`     | Downloads a thumbnail at (or below) this width, snapped to a Wikimedia cached thumbnail step.    |
| `--maxBytes`    | `12000000` | Skips images larger than this size (bytes) to save bandwidth.                                    |
| `--minDelayMs`  | `2000`     | Minimum delay (ms) between starting downloads (global, so concurrency won’t burst).             |
| `--maxDelayMs`  | `6000`     | Maximum delay (ms) between starting downloads (global, so concurrency won’t burst).             |
| `--min429WaitMs` | `0`       | Optional floor for any 429 backoff (ms). Example: `30000` to always wait at least 30s on 429.    |
| `--resume`      | *(off)*    | Resume from an existing `manifest.json` (in cwd) and keep existing `IMG_####.*` files in `--out`. |
| `--verbose`     | *(off)*    | Print stack traces and extra context for retries/skips (useful for debugging).                   |
| `--debug`       | *(off)*    | Alias for `--verbose`.                                                                            |

---

### Default Categories

By default, the script pulls from:

- `Images_from_Pxhere`
- `Images_from_Pixnio`
- `Images_from_Pixabay` (Pixabay images uploaded before 2019 are CC0)

You can override this list with `--categories`. If you include sources like `Files_from_Pexels` or `Images_from_Unsplash`, note that those sites changed licensing in mid-2017/2018 and later uploads may not be acceptable on Commons, so expect more skips.

### Wikimedia Thumbnail Steps

Wikimedia Commons caches thumbnails at specific widths. Requesting other widths can trigger thumbnail-on-demand generation and lead to HTTP 429 responses.

The script will automatically snap `--maxWidth` down to a valid step (so it never exceeds your requested max):

- 20, 40, 60, 120, 250, 330, 500, 960, 1280, 1920, 3840

### Resume Mode

If you get rate-limited or interrupted mid-run, you can resume without re-downloading what you already have:

```bash
node scripts/fetch-commons-cc0.mjs --count=500 --out=images --resume
```

`--resume` reads `manifest.json` from the current working directory, keeps any entries whose `IMG_####.*` file exists in `--out`, and continues downloading until it reaches `--count`.

By default, resume uses existence-only checks (fast, no per-item `stat` syscalls). If you want strictness (require non-empty files), run with `--verbose`/`--debug` as well.

## Loading into Simulators & Devices

Once you have downloaded images, you can inject them directly into your running emulators.

### iOS Simulator

Ensure your simulator is running (`booted`).

**For a small number of images:**

```bash
xcrun simctl addmedia booted ./images/*.{jpg,jpeg,heic,png}
```

**For large datasets (e.g., 500+ images):**
If your shell fails with an "Argument list too long" error, use `find` and `xargs` to pipe the files in batches:

```bash
find ./images -maxdepth 1 -type f \( -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.heic' -o -iname '*.png' \) -print0 | xargs -0 xcrun simctl addmedia booted
```

> **Note:** The explicit extension filters exclude `.DS_Store` and other non-image files that would cause import errors.

### Android Emulator / Device

Ensure your device is connected or the emulator is running (`adb devices` should show it).

**1. Push images to the device storage:**

```bash
adb push ./images /sdcard/Pictures/TestRoll
```

**2. Force the Media Scanner to index files:**
Android does not always immediately see files pushed via ADB. Use the broadcast intent to trigger a scan:

```bash
adb shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Pictures/TestRoll/
```

> **Note:** The broadcast intent above is deprecated in newer Android APIs, meaning behavior varies by OS version.
>
> **If images do not appear:**
>
> 1. Open the "Photos" or "Gallery" app on the device (this often triggers a background index).
> 2. Reboot the emulator (`adb reboot`).

---

## Output Structure

The script will generate downloaded images in your output folder, and `manifest.json` in the current working directory:

```text
images/
├── IMG_0000.jpg
├── IMG_0001.jpg
├── IMG_0002.heic
├── IMG_0003.png
├── ...

manifest.json
```

### Manifest Format

The `manifest.json` is useful if you need to display "fake" metadata in your UI tests:

```json
{
  "generatedAt": "2026-02-03T16:30:00.000Z",
  "categories": [
    "Images_from_Pxhere",
    "Images_from_Pixnio",
    "Images_from_Pixabay"
  ],
  "conversion": {
    "outputFormat": "heic",
    "backend": "heif-enc",
    "countConverted": 237
  },
  "updatedAt": "2026-02-03T16:30:00.000Z",
  "count": 510,
  "items": [
    {
      "filename": "IMG_0000.jpg",
      "sourcePageUrl": "https://commons.wikimedia.org/wiki/File:Example.jpg",
      "licenseShortName": "CC0",
      "artist": "Jane Doe",
      "description": "A beautiful sunset...",
      "width": 1920,
      "height": 1080
    }
  ]
}
```

## Troubleshooting

### "HTTP 429 Too Many Requests"

If you see this error, you are making requests too fast for the Wikimedia servers.

1. **Reduce Concurrency:** Set `--concurrency=1` or `--concurrency=2`.
2. **Wait:** The script respects `Retry-After` and applies exponential backoff when it hits a rate limit. Let it run; it will resume automatically.
3. **Slow Down More:** Try larger delays (e.g. `--minDelayMs=15000 --maxDelayMs=30000`) or enforce a 429 floor (e.g. `--min429WaitMs=30000`).

### Script hangs or runs slowly

This is intentional. To be a "polite" API citizen, the script adds a random delay (2s - 6s by default) between starting downloads. Downloading 500 images may take longer depending on throttling and rate limits.

### "heifsave: Unsupported compression" (HEIC conversion)

This usually means your local `sharp` build can’t encode HEIC/HEVC. The most reliable fix is to install `heif-enc` and use it as the backend:

```bash
brew install libheif x265
node scripts/convert-jpeg-to-heic.mjs --backend=heifenc
```
