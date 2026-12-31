# Local Video Compressor

[![GitHub Pages](https://github.com/ttomohisa/htmlapps-video-compressor/actions/workflows/deploy-pages.yml/badge.svg)](https://github.com/ttomohisa/htmlapps-video-compressor/actions/workflows/deploy-pages.yml)
[![License: GPL-3.0-or-later](https://img.shields.io/badge/License-GPL--3.0--or--later-blue.svg)](LICENSE)
[![Single HTML](https://img.shields.io/badge/distribution-single%20HTML-0ea5e9)](https://ttomohisa.github.io/htmlapps-video-compressor/)

[日本語版 README](README.ja.md)

A single-HTML video compressor that keeps processing inside the browser. It can output **H.264 / AAC MP4** for broad compatibility or **VP9 / Opus WebM** when smaller files are preferred. The engine is the compact FFmpeg 9 WebAssembly build produced by [`htmlapps-ffmpeg-wasm-builder`](https://github.com/ttomohisa/htmlapps-ffmpeg-wasm-builder), with a portable single-thread variant and an explicitly isolated multi-thread variant.

![Application preview](assets/screenshot-en.png)

## 🚀 Live demo

- [Single-thread / portable demo (GitHub Pages)](https://ttomohisa.github.io/htmlapps-video-compressor/)
- [Multi-thread / isolated demo (GitHub Pages)](https://ttomohisa.github.io/htmlapps-video-compressor/mt/)

Both editions normally read file information with the single-threaded core. The isolated edition includes this core alongside the multi-threaded encoder, adding about 2.8 MB to the HTML. This avoids starting a thread pool or allocating shared memory each time you choose a video. Compression normally uses the multi-threaded encoder. On Windows and Linux WebKit, the app announces standard mode before file selection and uses its single-threaded encoder for stable compression and restarts. Compression can take longer. Windows WebKit can briefly reuse an idle Worker when switching between small videos. Each video gets its own processing environment. The isolated edition still requires COOP, COEP and SharedArrayBuffer. If certain WebAssembly errors interrupt startup, video inspection or compression in the first ten seconds, the app can retry the affected step once with the same settings. Choosing another video cancels the previous attempt. The app displays a message when compression restarts. You can cancel it at any time. If the second inspection also stops early on Windows WebKit, the app can read video details directly from supported MP4 and WebM files up to 32 MiB. It uses the local copy already in memory.

When you switch videos in Linux WebKit, the app can read details for a WebM file up to 32 MiB directly from memory. It checks the frame timing, dimensions and length against the preview first. Other files use the usual inspection process. Compression and saving work the same way.

The Multi-thread demo may reload once on first use to enable cross-origin isolation. Only the GitHub Pages `/mt/` entry loads a same-origin Service Worker helper.

> The app uses `'wasm-unsafe-eval'` to compile its embedded WebAssembly and `connect-src 'none'` to block outgoing connections such as fetch or WebSocket. The Pages MT helper loads under a separate, same-origin script permission.

## Features

- H.264 / AAC / MP4 output for compatibility and faster browser-side encoding
- VP9 / Opus / WebM output for higher compression when encoding time is acceptable
- Source video bitrate measured from actual video-stream packets, with a codec/dimension-aware recommended output bitrate selected by default
- Display-matrix rotation applied to output pixels so portrait/rotated MP4/MOV stays correctly oriented
- Resolution changes with aspect-ratio preservation and no upscaling
- Output frame rate, encoding speed, and audio bitrate controls
- Optional audio removal
- Estimated output size based on the selected output bitrate and duration
- The app tries to read videos up to 32 MiB into memory at selection time for use with MEMFS. For larger videos or if that read fails, it uses WORKERFS to read the local file as needed.
- Some browsers let the saved HTML open a file but prevent its worker from reading it. In that case, videos up to 128 MiB can be read by the page and transferred to the worker. For a larger video on an affected browser, use the web version or open the HTML in another browser. Processing stays on your device.
- Compression can start before the video-bitrate inspection completes; the current settings are used and inspection is stopped safely
- Choose 10, 25 or 50 MB in the export panel, or enter a custom target size in MB, to set the video bitrate from duration and audio allocation. The result shows how far the actual file is above or below the limit.
- Preview and save the last successful result even after a failed or cancelled retry. The mobile primary action switches to Save once a result is ready.
- Progress, processing log, and cancellation
- Preview, save, and share output
- Editable next-run output file name with automatic `.mp4` / `.webm` extension handling
- Rename the completed result before saving or sharing, without recompressing or changing its actual format
- Japanese and English UI
- No media upload or runtime media-data network access (GitHub Pages /mt/ loads a same-origin isolation helper during startup)
- Responsive desktop/mobile UI
- Mobile bottom action bar for Video, Settings, Estimate, and Compress

## FFmpeg WASM dependency

The two standalone HTML files in the repository already contain their engines. For a rebuild, `dependencies.json` pins one FFmpeg WASM Builder version. The build downloads the single-thread and multi-thread ZIPs from that release, verifies each against `SHA256SUMS.txt`, and embeds its `ffmpeg.js` and `ffmpeg.wasm` in the matching HTML.

Current pin:

```json
"version": "1.10.3"
```

Builder v1.10.3 fixes final-frame MP4 duration and preserves Original-FPS timestamps. Builder v1.6.0 originally added libvpx VP9, Opus, source-stream inspection, autorotation, and WORKERFS input to the `video-compressor` profile. The runtime never downloads FFmpeg from GitHub.

## Build on Windows

Run:

```text
build-standalone.bat
```

The build creates:

```text
dist/
├─ index.html
├─ index.self-extract.html
├─ index.mt.html
├─ index.mt.self-extract.html
├─ dependency-manifest.json
├─ dependency-manifest.mt.json
├─ self-extract-manifest.json
├─ self-extract-manifest.mt.json
└─ .nojekyll

video-compressor.html      # copy of dist/index.html
video-compressor.mt.html   # copy of dist/index.mt.html
```

Generate only the readable build with:

```powershell
.\build-standalone.ps1 -SkipSelfExtract
```

Force a fresh verified Release download with:

```powershell
.\build-standalone.ps1 -ForceDownload
```

To test a local Builder change, build its `video-compressor` profile for both threading modes and point the app at the parent directory containing `single-thread` and `multi-thread`:

```text
build-with-local-ffmpeg.bat ..\htmlapps-ffmpeg-wasm-builder\dist\video-compressor
```

This local integration path is for development verification only. Release builds still download the pinned GitHub Release assets and verify them against `SHA256SUMS.txt`.

## Update FFmpeg

When a new Builder release is ready, update one version number and rebuild with:

```text
update-ffmpeg.bat 1.10.3
```

The script updates `dependencies.json`, downloads the matching Release, verifies its SHA-256, and rebuilds the standalone files.

## Usage

1. Choose or drop a video.
2. Once basic file information is ready, you can compress immediately. Source bitrate inspection continues separately, and the recommended output bitrate may update when it finishes.
3. Choose **H.264 / MP4** or **VP9 / WebM**.
4. For an attachment limit, select 10, 25 or 50 MB under **Target file size**, or enter a custom limit. The app budgets the video bitrate for that size. Clear the target to set the bitrate yourself. **Advanced settings** also lets you change resolution, frame rate, speed, audio, and the output name.
5. Select **Compress video**, or **Compress** in the mobile bar. If inspection is still running, compression uses the currently displayed settings.
6. Switch between **Original** and **Compressed** to compare the previews. The result shows its actual size and the difference from any target. Select **Save** or **Share**. To try other settings on the same video, select **Edit settings** and **Compress again**.

If compression is interrupted, **Retry compression** can appear even after the first ten seconds. You can change the settings before trying again with the same video. On mobile, the bottom bar also offers **Save previous** if an earlier result is available.

Keep the result open until your browser finishes downloading it. If the download stops, select **Save** again without recompressing.

H.264 remains the default because it is generally faster to encode and broadly compatible. VP9 is intended for cases where a smaller file is worth longer browser-side encoding time.

## Privacy and offline architecture

- `connect-src 'none'` blocks runtime connections.
- No external CDN, analytics, ads, or remote fonts.
- Input and output video data are not persisted.
- `ffmpeg.js` and `ffmpeg.wasm` are embedded into one HTML file.
- FFmpeg runs in a dedicated Worker.
- Input bytes read at selection time stay in temporary memory. The app releases them when the source is removed or replaced.
- WASM bytes are instantiated directly through `instantiateWasm`, avoiding runtime URL resolution under `file://`.
- Generated core JavaScript and the app Worker code share one Blob; no nested `importScripts()` is used.
- ST requires neither SharedArrayBuffer nor COOP/COEP. MT requires all three and reports a clear error on unsupported hosts.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [VERIFY_OFFLINE.md](VERIFY_OFFLINE.md).

## Development

Key files:

- `dependencies.json`: pinned Builder version and Release assets
- `src/index.template.html`: UI and application logic
- `build-standalone.ps1`: Release download, checksum verification, and embedding
- `build-with-local-ffmpeg.bat`: development build using a local Builder `dist/video-compressor` output
- `update-ffmpeg.bat`: Builder version update helper
- `scripts/check-repository.ps1`: source, standalone, and Pages distribution verification
- `scripts/prepare-pages.ps1`: builds the GitHub Pages ST/MT staging directory
- `coi-serviceworker.lock.json`: SHA-256 pin for the Pages-only MT isolation helper
- `THIRD_PARTY_NOTICES.md`: third-party licensing and corresponding-source details

```powershell
powershell -ExecutionPolicy Bypass -File scripts/check-repository.ps1
```

## App releases

Download a standalone HTML from [GitHub Releases](https://github.com/ttomohisa/htmlapps-video-compressor/releases). For example, open `htmlapps-video-compressor-v1.4.6.html` directly from disk, or serve `htmlapps-video-compressor-v1.4.6.mt.html` on an isolated host. Each edition also has a `.self-extract.html` download. The ZIP includes the builds, manifests and license notices. Use `SHA256SUMS.txt` to verify a download.

To release, bump `version` in `app.config.json` (for this release, `1.4.5` to `1.4.6`) and merge the change to `main`. A push to `main` that changes the version runs validation, tags that push's commit (for example, `v1.4.6`), and publishes the release assets. If publication fails, re-run the same workflow run in GitHub Actions.

## License

This application repository is **GPL-3.0-or-later**. The generated FFmpeg/x264/libvpx/Opus WebAssembly core from `htmlapps-ffmpeg-wasm-builder` is distributed under **GPL-2.0-or-later** because the profile links GPL x264. libvpx and Opus retain their own upstream notices and patent grants inside the Builder release bundle.

The generated app also exposes the Builder version and corresponding-source link in its Help dialog. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Source lifecycle regression checks

Install Node.js 22 or newer in addition to PowerShell. Run `node scripts/test-source-lifecycle.cjs` for the source checks, or pass an HTML path to check a readable standalone build. `scripts/check-repository.ps1` tests the template, builds both editions, tests the generated HTML, and compares each readable build with its root copy. Rebuild with `build-standalone.ps1` after changing the template.

The pull request checks also run `node --test tests/webkit-compression.cjs` on Windows with Playwright 1.58.2 and its WebKit browser. After building, install those test tools separately to run the same check locally. It opens the isolated MT build on loopback, selects a rotated MP4 from each mobile picker and checks the saved file. This tests a simulated mobile viewport. It does not test an iPhone or the native share sheet.

The tests execute the actual inline app with controlled DOM/media events, Worker messages, timers and embedded-core preparation. Tiny fictional file metadata and output bytes cover selection replacement/removal, stale callbacks, cancel/retry, resource disposal, H.264/VP9 arguments and output naming. They do not decode video, instantiate WASM, or replace the manual browser, real-video, offline, save/share and mobile checks in `VERIFY_OFFLINE.md`.

## Single-thread and multi-thread builds

The default build produces both ST (`index.html` / `video-compressor.html`) and MT (`index.mt.html` / `video-compressor.mt.html`), plus matching self-extracting files and separate manifests. Both retain MP4 and WebM. ST supports direct disk use; MT requires an isolated HTTP(S) host and SharedArrayBuffer.

GitHub Pages now publishes [Single-thread at `/`](https://ttomohisa.github.io/htmlapps-video-compressor/) and [Multi-thread at `/mt/`](https://ttomohisa.github.io/htmlapps-video-compressor/mt/). Pages cannot set custom COOP/COEP headers, so only the dedicated `/mt/` entry uses a pinned, same-origin `coi-serviceworker` to supply isolation after one reload. The Pages-specific CSP allows same-origin scripts/workers without broadening `connect-src 'none'`; it does not change the raw standalone distribution.

Browser Kitty imports the raw MT HTML and supplies route-specific COOP/COEP headers without installing a Service Worker. Unsupported MT environments show an explanation rather than silently switching to ST. See [ST / MT distribution](docs/MULTITHREAD.md).

## Version and licensing

In Help, open **About this app** for the version, UTC build time, full app license and source address. This works even in a saved HTML file with no connection. **Copy version info** copies only public build details. Input and filenames stay out of the clipboard. Review the separate credits and licenses for bundled software or assets.
