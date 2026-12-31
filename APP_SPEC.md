# Application specification

## v1.3.3 media timing requirements

- MP4 preserves a positive final-frame duration and a complete video edit interval, with or without audio.
- Original FPS preserves variable presentation timestamps; selected FPS retains a constant presentation cadence.
- The Node timing harness exercises the embedded single-thread core and checks parity with its root and self-extracting HTML. Verify multi-thread timing with a transcode in an isolated browser.

## v1.3.2 UX requirements

- The header language action shows `EN` in Japanese and `JA` in English. Its accessible name and tooltip describe the target language in the current UI language. Preserve localized Help labels and privacy copy.

- The Help icon must render its question-mark dot reliably at all supported sizes.
- Help content must remain fully scrollable without clipping on desktop or mobile.
- Users can edit the output base file name; `.mp4` / `.webm` is appended from the selected codec.
- The fixed mobile bar offers Video, Settings, Estimate, and a primary action that changes from Compress to Save when a result is available.

## Product goal
Provide a simple, fully self-contained browser video compressor. A non-expert should be able to choose a local video, accept sensible initial settings, choose a compatible or higher-compression output, compress it, preview the result, and save/share it without uploading the video.

## Engine
- Engine source: `ttomohisa/htmlapps-ffmpeg-wasm-builder` GitHub Release.
- `dependencies.json` pins Builder `1.10.3`. Its video-compressor core uses FFmpeg `n9.0.1`.
- Output A: H.264 (`libx264`) video + optional AAC audio in MP4.
- Output B: VP9 (`libvpx-vp9`) video + optional Opus audio in WebM.
- Separate ST/MT compact public-libav runners. ST has no SharedArrayBuffer/COOP/COEP requirement; MT requires cross-origin isolation and preserves MP4/WebM output.
- Builder inspection mode measures the selected video stream from packet bytes and stream duration without decoding the full video.
- Builder autorotation reads `AV_PKT_DATA_DISPLAYMATRIX` and applies the same 90/180/270-degree transpose/flip logic used by FFmpeg autorotate before resizing/encoding.
- Build verifies Release SHA-256 before embedding `ffmpeg.js` and `ffmpeg.wasm`.

## Release artifacts
- ST produces `dist/index.html`, `dist/index.self-extract.html`, and the readable root copy `video-compressor.html`.
- MT produces `dist/index.mt.html`, `dist/index.mt.self-extract.html`, and the readable root copy `video-compressor.mt.html` for hosts such as Browser Kitty.
- Each variant has its own dependency and self-extract manifests. The Pages root uses the readable ST build.
- The ST standalone must work from `file://`; MT requires an isolated HTTP(S) context. Both original standalone artifacts embed the complete runtime and need no runtime asset fetch. The GitHub Pages-only MT staging copy is allowed a same-origin COI helper.

## GitHub Pages delivery
- Publish the original ST `dist/index.html` at the Pages root while keeping other existing `dist/` URLs available.
- Publish a separate `/mt/` entry generated from the raw `dist/index.mt.html` with a pinned same-origin COI Service Worker fallback, never adding it to the raw standalone artifacts.
- The `/mt/` worker is scoped to that directory only. The Pages-specific MT CSP may add `'self'` to script/worker directives while preserving `connect-src 'none'`.
- The Pages staging step must verify the vendor's SHA-256 and preserve the original ST and MT files byte-for-byte.
- Browser Kitty continues to serve raw MT with server-side COOP/COEP; it must not receive the Pages-only bootstrap.
- When browser Service Workers are unavailable, MT retains its explicit unsupported-host behavior without silent ST fallback.

## Compression workspace

The original and encoded videos use the same preview area. Switch between them without discarding the last output. After encoding, show the actual size, target comparison, and Save together. Desktop places export controls beside the video. Mobile stacks them and keeps the main action in reach.

If native playback fails, replace the unusable player with an inline, localized explanation. The compressed file must remain available for saving and sharing. Discard stale preview events and reads after replacing or clearing a result.

Keep the three file details on one row at 320 px with the default text size. With larger text, reduce the column count so labels and values stay inside their cells. After a recoverable interruption, keep the explanation and retry action together where space permits. Clear old success notices when starting a new job.
The target field accepts a custom decimal MB value or a 10, 25 or 50 MB shortcut. Choosing a shortcut and typing its value have the same effect. Keep the output format visible and the bitrate, resolution, audio, and naming controls accessible under Advanced settings.

## Settings
- Codec/container: H.264 / MP4 (default) or VP9 / WebM.
- Resolution: original, 4K, 1440p, 1080p, 720p, 480p, 360p.
- Preserve display-oriented aspect ratio, never upscale, and produce even dimensions.
- Video bitrate: the app measures the source-video bitrate for reference, then initializes the setting to the codec/dimension-aware recommended bitrate. The user may override it, and the recommendation action restores the same recommended value.
- The optional target size uses decimal MB (1,000,000 bytes). Divide the available bytes by duration and the same container overhead used by the estimate, then subtract the output audio bitrate. Cap the recommended video bitrate at this budget. Show an actionable message when even 50 kbps cannot fit or duration is unavailable. Clearing the target enables manual bitrate control.
- An inspected source without an audio stream contributes zero audio bytes to the estimate. Audio controls reflect the track status. Until inspection reports it, include the selected audio bitrate.
- Apply automatic resolution and frame rate only to fields the user has not changed for this source.
- Remove-audio checkbox.
- Advanced: output fps (original/60/30/24), encoding speed, audio bitrate (64/96/128/192 kbps).
- H.264 uses x264 speed presets; VP9 maps the same user-facing speed choices to libvpx `cpu-used` values.
- Metadata-retention control is intentionally not exposed. Rotation is normalized into output pixels instead of relying on copied rotation metadata.

## Runtime
- Decode embedded `ffmpeg.js`/`ffmpeg.wasm` from the build bundle.
- Cache decompressed WASM bytes on the main thread and transfer a fresh byte copy to each Worker invocation.
- Windows WebKit can reuse one idle Worker for up to one second after a successful memory-backed inspection. Every file gets its own FFmpeg instance, filesystem, input and request ID. Discard the idle Worker on removal, page hide, error, compression or a WORKERFS job. Never reuse a failed, cancelled or busy Worker.
- Concatenate generated Emscripten JavaScript and the app Worker body into one Blob Worker.
- Snapshot selected inputs up to 32 MiB immediately after selection and supply a fresh transferable byte copy to MEMFS for inspection/compression. This avoids later permission-sensitive Worker FileReaderSync reads.
- Use Emscripten WORKERFS at `/workerfs` for larger inputs or if the initial snapshot failed. This path normally reads only the needed bytes.
- Before entering the engine, probe a one-byte slice of a local WORKERFS input. If a saved HTML (`file:`) worker reports `NotReadableError` during the probe or while reading the mounted input, allow one page-side read of the selected file up to 128 MiB. Transfer ownership to MEMFS, abort any pending read when the operation retires, and do not retain large buffers between jobs. If the affected file exceeds that safety bound, show the web-version or alternate-browser guidance. Browsers that can use WORKERFS keep the existing size limit.
- Retire cached input bytes on source replacement/reset; never persist source bytes.
- Full inspection invokes the compact runner with `--inspect-output /inspect.json` and reads the measured bitrate, frame rate, display dimensions, and rotation.
- Compression invokes the same runner with `--codec h264|vp9`, output settings, and `/output.mp4` or `/output.webm`.
- With a valid or empty target, compression becomes available when initial source metadata and the small-video snapshot (if needed) are ready. Starting compression retires pending bitrate inspection, uses the currently displayed settings, and ignores late results. After a cancelled retry the export panel allows another encode and the mobile primary action still saves the previous result.
- Output remains in MEMFS and is transferred back to the main thread as an ArrayBuffer.
- Parse `__FFMPEG_WASM_PROGRESS__` messages for progress.
- Cancellation terminates the Worker. A previous successful encode remains available to preview and save through a failed or cancelled retry. Replace it only after the new output is ready, and compare actual bytes to the target captured for that encode.
- Reject empty files before changing the selection. A failed encode shows an error, a file chooser and its diagnostic log. Offer **Retry compression** if a recoverable interruption occurs after the ten-second window or on the automatic retry. Start a fresh job only on request, with the selected video and current settings. Identify the previous result when it is still available to save.
- Give each save request its own URL for the original output File. Retain the latest URL until another save request starts or the result is replaced or cleared. Allow at least 30 seconds from each request for the browser to take the URL, even after immediate replacement. Announce the request or a failure to start it. Keep Save available for an explicit second request. Never infer completion or automatically start a second download.

## Privacy
- `connect-src 'none'` is mandatory.
- No analytics, ads, remote fonts, runtime CDN, XHR/fetch, WebSocket, EventSource, dynamic import, or `importScripts()`.
- Video content is never stored in localStorage/IndexedDB; only UI language preference may persist.

## Mobile UX
Place the preview above the size and export controls on narrow screens. Keep advanced options in a disclosure. Keep the safe-area-aware bottom action bar with Video / Settings / Estimate / Compress actions, compact file/result cards, large touch targets, and bottom-sheet dialogs. Estimate details remain in normal document flow so the fixed bar never covers them.

## Acceptance criteria
- `scripts/check-source.ps1` passes.
- `scripts/check-repository.ps1` builds and verifies both standalone variants using the checksum-verified Builder release, and validates staged GitHub Pages ST / MT outputs.
- Release archive checksum is verified before embedding.
- Both editions use the pinned single-threaded core for full inspection. The MT edition embeds it separately, enforces isolation even for inspection, and uses the threaded core for encoding except on the Windows and Linux ports of WebKit. On those ports, display a localized notice before selection, identify the standard mode in Help and use the embedded ST core for encoding. Never switch engines after starting a job. In every Worker, complete asynchronous WebAssembly compilation before initializing FFmpeg. Only the MT encoder starts a thread pool.
- In Windows WebKit, test both mobile file pickers, replacing the source during analysis and saving a rotated MP4 with audio. Verify packet metadata and inspect the downloaded MP4 even when native playback is unavailable. On Linux WebKit, also cancel compression of a one-minute MP4, restart immediately, save and seek in the result. Verify that Chromium and Firefox still use the threaded encoder when isolated.
- Allow one fresh Worker within ten seconds of starting each job for a typed WebAssembly runtime trap during initialization, an out-of-bounds memory trap during packet inspection, or an unreachable instruction or null reference in the MT encoder. On Windows and Linux WebKit, also handle a Wasm abort or null reference during inspection, and an unreachable instruction, null reference or out-of-bounds memory trap during standard compression. Inspection and compression each have their own retry limit. Reuse the original core, file and settings. For compression, show a localized retry status and keep cancellation available. Keep any previous successful output. Other failures do not trigger a restart.
- On Linux WebKit, skip Worker startup for a WebM snapshot up to 32 MiB only when a single video track has unambiguous, regularly timed, unlaced visible blocks and native preview dimensions agree. The packet duration must match the preview within one frame and 50 ms. Use full inspection on any mismatch. Never infer video bitrate from file size.
- On Windows WebKit only, two consecutive early inspection traps can fall back to a bounded read of packet tables in the current small-file snapshot. Use one video track with complete sample sizes and timings in MP4, or unlaced WebM blocks with a consistent cadence. Never start a third Worker, read the file again, send the video to a server or use whole-file bitrate as video bitrate.
- Both standalone builds resolve all placeholders and embed all runtime assets. The staged Pages MT entry may reference its same-origin isolation helper.
- CSP includes `connect-src 'none'` and `'wasm-unsafe-eval'`, but not broad `'unsafe-eval'`.
- Both root HTML files match their respective readable ST and MT files in `dist/` after a normal build.
- Source bitrate shown after inspection is measured from the video stream and is kept as source information. The editable output bitrate starts from the recommended value; no file-size/duration fallback is labeled as source video bitrate.
- H.264/AAC MP4 and VP9/Opus WebM compression are manually checked with short test videos.
- A display-matrix rotated MP4/MOV is checked and the encoded output has the correct visual orientation and display dimensions.
- Audio removal, cancellation, preview, save, share, Japanese/English, and mobile layout are manually checked.

## Smartphone navigation

- The fixed bottom bar is visible from the initial empty state and provides Video, Settings, Estimate, and Compress actions.
- Compress remains disabled until initial source information/input preparation is ready, but must not wait for video-bitrate inspection to complete. The other actions may navigate to their sections at any time.
- Mobile navigation must stop with the target card border visible below the sticky header.
- The estimate card keeps its own compression action. Once an output exists, the fixed primary action saves it. The result card links back to settings for a new encode.
- After a recoverable interruption, show **Retry compression** in the fixed bar. If a result exists, keep **Save previous** as the rightmost action. An invalid target disables retry while keeping the earlier result available to save.

## Modal accessibility and responsive audit

Lock document/body scrolling only while a native modal is open. Preserve the existing flex shell, scroll body, native keyboard focus, and close handlers. The local-processing badge uses a decorative shield without changing the privacy claim. See `docs/LAYOUT_AUDIT.md` for coverage and environment limits.

## Approved MT extension

See [ST / MT distribution](docs/MULTITHREAD.md). Maintain separate artifacts, explicit capability gating, no runtime network dependencies, and the existing ST portable/offline contract. Both drop area and output estimate use solid backgrounds.

## Smartphone footer and build information

Preserve navigation and bottom clearance for the fixed actions. Hide only the informational footer at 820px and below. Keep the license and corresponding source information in Help.

## Offline application information

- Keep the app title, language switch and Help in the header. Use the desktop footer for the version, the app license and the configured GitHub link. At 820 CSS pixels or less hide the informational footer, preserving controls and operational notices.
- Finish Help with a collapsed **アプリ情報 / About this app** section. Show the same release version, a UTC build timestamp and the original license. Keep the source address readable offline. A repository link opens only at the user's request.
- Copy only the public app name, version, build time, variant and source revision when available. If clipboard access fails, offer the same text for manual copying. Never read the clipboard or include file paths or user input in this operation.
- Test both languages with a keyboard, a narrow viewport and a clean offline browser. Verify the last line of the license is reachable, Escape closes Help and keyboard focus returns to the trigger.
- Keep `src/app-info.json` aligned with `LICENSE`, the repository configuration and the actual distributed components. The builder reads these files locally through `scripts/expand-app-info.ps1`. Review the original attribution, license, notice, applicable source and distribution terms before changing a component or its recorded digest. Bundled text hashes use UTF-8 without BOM, trimmed and with LF line endings.
