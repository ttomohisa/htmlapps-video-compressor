# Application specification

## v1.3.3 media timing requirements

- MP4 preserves a positive final-frame duration and a complete video edit interval, with or without audio.
- Original FPS preserves variable presentation timestamps; selected FPS retains a constant presentation cadence.
- Actual embedded-core timing tests cover both generated variants through exact payload parity.

## v1.3.2 UX requirements

- The header language action shows `EN` in Japanese and `JA` in English. Its accessible name and tooltip describe the target language in the current UI language. Preserve localized Help labels and privacy copy.

- The Help icon must render its question-mark dot reliably at all supported sizes.
- Help content must remain fully scrollable without clipping on desktop or mobile.
- Users can edit the output base file name; `.mp4` / `.webm` is appended from the selected codec.
- Mobile uses a fixed bottom action bar for Video / Settings / Estimate / Compress, while estimate details remain normal scroll content.

## Product goal
Provide a simple, fully self-contained browser video compressor. A non-expert should be able to choose a local video, accept sensible initial settings, choose a compatible or higher-compression output, compress it, preview the result, and save/share it without uploading the video.

## Engine
- Engine source: `ttomohisa/htmlapps-ffmpeg-wasm-builder` GitHub Release.
- Version is pinned once in `dependencies.json`.
- Builder `1.10.3` / FFmpeg `n9.0.1` is pinned in `dependencies.json`.
- Output A: H.264 (`libx264`) video + optional AAC audio in MP4.
- Output B: VP9 (`libvpx-vp9`) video + optional Opus audio in WebM.
- Separate ST/MT compact public-libav runners. ST has no SharedArrayBuffer/COOP/COEP requirement; MT requires cross-origin isolation and preserves MP4/WebM output.
- Builder inspection mode measures the selected video stream from packet bytes and stream duration without decoding the full video.
- Builder autorotation reads `AV_PKT_DATA_DISPLAYMATRIX` and applies the same 90/180/270-degree transpose/flip logic used by FFmpeg autorotate before resizing/encoding.
- Build verifies Release SHA-256 before embedding `ffmpeg.js` and `ffmpeg.wasm`.

## Release artifacts
- `dist/index.html`: readable standalone build and GitHub Pages entry point.
- `dist/index.self-extract.html`: gzip/Base64 self-extracting one-file build.
- `video-compressor.html`: root copy of `dist/index.html` for direct consumers such as Browser Kitty.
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
- Cache decompressed WASM bytes on the main thread; transfer a fresh byte copy to each Worker invocation.
- Concatenate generated Emscripten JavaScript and the app Worker body into one Blob Worker.
- Snapshot selected inputs up to 32 MiB immediately after selection and supply a fresh transferable byte copy to MEMFS for inspection/compression. This avoids later permission-sensitive Worker FileReaderSync reads.
- Keep larger inputs and small inputs that cannot be snapshotted on Emscripten WORKERFS under `/workerfs`, without a full input ArrayBuffer/MEMFS copy.
- Retire cached input bytes on source replacement/reset; never persist source bytes.
- Inspection invokes the compact runner with `--inspect-output /inspect.json`; parse measured bitrate, fps, display dimensions, and rotation.
- Compression invokes the same runner with `--codec h264|vp9`, output settings, and `/output.mp4` or `/output.webm`.
- Both Compress actions become available when initial source metadata and the small-video snapshot (if needed) are ready. A video-bitrate inspection in progress must not block them. Starting compression retires inspection, uses the currently displayed settings, and ignores late results. Cancellation restores both actions.
- Output remains in MEMFS and is transferred back to the main thread as an ArrayBuffer.
- Parse `__FFMPEG_WASM_PROGRESS__` messages for progress.
- Cancellation terminates the Worker. A previous successful encode remains available to preview and save through a failed or cancelled retry. Replace it only after the new output is ready, and compare actual bytes to the target captured for that encode.
- Reject empty files before changing the selection. A failed encode shows a terminal error, a file chooser and its diagnostic log.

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
- No unresolved placeholders or external runtime asset references remain.
- CSP includes `connect-src 'none'` and `'wasm-unsafe-eval'`, but not broad `'unsafe-eval'`.
- Root `video-compressor.html` matches `dist/index.html` after a normal build.
- Source bitrate shown after inspection is measured from the video stream and is kept as source information. The editable output bitrate starts from the recommended value; no file-size/duration fallback is labeled as source video bitrate.
- H.264/AAC MP4 and VP9/Opus WebM compression are manually checked with short test videos.
- A display-matrix rotated MP4/MOV is checked and the encoded output has the correct visual orientation and display dimensions.
- Audio removal, cancellation, preview, save, share, Japanese/English, and mobile layout are manually checked.

## Smartphone navigation

- The fixed bottom bar is visible from the initial empty state and provides Video, Settings, Estimate, and Compress actions.
- Compress remains disabled until initial source information/input preparation is ready, but must not wait for video-bitrate inspection to complete. The other actions may navigate to their sections at any time.
- Mobile navigation must stop with the target card border visible below the sticky header.
- The estimate card keeps its own compression action. Once an output exists, the fixed primary action saves it. The result card links back to settings for a new encode.

## Modal accessibility and responsive audit

Lock document/body scrolling only while a native modal is open. Preserve the existing flex shell, scroll body, native keyboard focus, and close handlers. The local-processing badge uses a decorative shield without changing the privacy claim. See `docs/LAYOUT_AUDIT.md` for coverage and environment limits.

## Approved MT extension

See [ST / MT distribution](docs/MULTITHREAD.md). Maintain separate artifacts, explicit capability gating, no runtime network dependencies, and the existing ST portable/offline contract. Both drop area and output estimate use solid backgrounds.

## Smartphone footer and build information

Hide only the informational main footer at the existing 640 px bottom-action-bar breakpoint. Preserve the fixed Video / Settings / Estimate / Compress bar and its bottom clearance. Keep the populated app version span at the end of Help after the existing licensing and corresponding-source notes, in quiet text; the header version, local-processing badge, dependency pins, ST/MT behavior and processing controls stay unchanged.
