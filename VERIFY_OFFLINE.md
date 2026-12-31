# Offline verification

## Automated checks

```powershell
powershell -ExecutionPolicy Bypass -File scripts/check-source.ps1
powershell -ExecutionPolicy Bypass -File scripts/check-repository.ps1
```

`check-repository.ps1` requires PowerShell and Node.js 22 or newer. It validates the source, verifies the pinned Builder ZIPs, builds both threading modes, and checks their readable and self-extracting HTML. It also runs the single-thread core timing tests and validates the Pages staging directory.

Individual generated-file checks:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/verify-standalone.ps1 -Path dist\index.html
powershell -ExecutionPolicy Bypass -File scripts/verify-self-extract.ps1 -Path dist\index.self-extract.html -ExpectedSourcePath dist\index.html
```

## Manual desktop check

1. Run `build-standalone.bat` while online once so the pinned Builder Release is cached.
2. Disconnect the computer from the network.
3. Open `dist/index.html` directly from Explorer (`file://`).
4. Select a video with audio, such as [the rotated MP4 fixture](scripts/timing-fixtures/timing-audio-rotated.mp4). Let inspection finish. Open the source details to check its measured video bitrate, then check the recommended output bitrate under **Advanced settings**.
5. To check early compression, select a longer video. With the target field empty, press **Compress video** once file preparation finishes while inspection is still running. Confirm encoding starts with the displayed settings.
6. Select the short sample again. Set a target under **Export**, compress to H.264 / MP4, and save the result. Check H.264 video, AAC audio, playback, and the reported difference between the target and the actual size.
7. Switch between **Original** and **Compressed**. Select **Edit settings**, change to VP9 / WebM, then use **Compress again**. Check VP9 video and Opus audio in the saved file.
8. Use a portrait/rotated MP4/MOV whose orientation is carried by Display Matrix metadata. Confirm the result is visually upright and its output pixel dimensions follow the displayed orientation.
9. Repeat with audio removed and with a different resolution and frame rate. Cancel a retry on an input long enough to interrupt. Confirm the previous result for that same input can still be previewed and saved, then retry successfully.
10. Open `dist/index.self-extract.html` directly and repeat the core flow.
11. Confirm the Help dialog shows the embedded Builder version. The corresponding-source link is allowed as explicit user navigation; compression itself must not request it.
12. Reconnect, clear DevTools Network, and compress again. Confirm there are no HTTP(S) requests for the engine, input, or output.

For save recovery, keep a completed MP4 open for more than 30 seconds after requesting a download. Save again and check that the files have identical contents. Repeat once with a new selection immediately after requesting the download. Confirm that the first video is the one saved. If a download is interrupted, request it again from the original result before closing the tab.

The source lifecycle tests simulate consecutive encoder interruptions and a first interruption after ten seconds. Check that no extra encode or download starts on its own. When **Retry compression** appears, verify keyboard focus and the next **Choose another** action. Change the bitrate and retry with the same video. On mobile, check that **Save previous** downloads the earlier result even when an invalid target disables retry. Verify that a permanent failure hides both retry actions.

A selected local video can appear as a `blob:` resource. That is an in-memory object URL, not an upload.

## Mobile check

At 360, 390, and 430 px widths, check the safe-area bottom action bar, dialogs, codec selection, inspection, progress and cancellation in Japanese and English. Check long file names and the introduction with its local-processing badge for horizontal overflow. After encoding, use the bottom **Save** action, return to **Settings** and retry from **Export**. Check file sharing on a device that supports it and the download fallback when sharing is unavailable.

## CSP / WebAssembly check

Both generated variants must keep `connect-src 'none'`. They require `'wasm-unsafe-eval'` for WebAssembly compilation and must not contain the broader standalone token `'unsafe-eval'`.

## Multi-thread verification

Serve `dist/index.mt.html` and `dist/index.mt.self-extract.html` over HTTPS or localhost HTTP with the headers in [ST / MT distribution](docs/MULTITHREAD.md). Check `crossOriginIsolated === true` and `typeof SharedArrayBuffer === 'function'`. Compress to H.264/AAC and VP9/Opus, confirm pthread workers start, decode the saved results and compare timing, dimensions and audio. Cancel mid-encode, retry, and check for stale progress or worker activity. Repeat with audio removed.

On an ordinary host or `file://`, MT must display the isolation explanation and refuse engine startup. ST must still select, inspect and compress without SharedArrayBuffer. Check Japanese/English, mobile/short viewport layout, all dialog close routes, and uniform drop/estimate backgrounds.

## GitHub Pages verification

1. Open the [ST demo](https://ttomohisa.github.io/htmlapps-video-compressor/) and compress a sample. In DevTools, confirm the page is outside the MT Service Worker's scope.
2. Open the [MT demo](https://ttomohisa.github.io/htmlapps-video-compressor/mt/) and allow the first-load reload. Verify that the same-origin `coi-serviceworker.js` is scoped to this app's `mt/` directory. Check cross-origin isolation and SharedArrayBuffer, then repeat both codec checks.
3. Clear the network log after startup. During compression, confirm that no HTTP(S) request carries the video or downloads an encoder. The Pages MT entry can request its same-origin isolation helper during startup.
4. Open the [raw MT HTML on Pages](https://ttomohisa.github.io/htmlapps-video-compressor/index.mt.html), outside the helper's scope. Confirm that it explains the isolation requirement on this host. It is the standalone file for download or import.
