# Architecture

## Build-time flow

1. `dependencies.json` pins one FFmpeg WASM Builder version.
2. `build-standalone.ps1` derives tag/asset names from that version.
3. It obtains the release's `SHA256SUMS.txt` and the separate ST and MT binary ZIPs, using the local cache when available.
4. The build verifies each ZIP's SHA-256 against the release checksum list.
5. `ffmpeg.js` and `ffmpeg.wasm` are hashed and embedded as Base64 in the application bundle.
6. Both dependency manifests record every embedded archive and the corresponding source. The MT manifest records the same verified ST assets as `ffmpeg-wasm-inspector` and the threaded encoder as `ffmpeg-wasm-builder`. The ST page only includes the ST archive.
7. The build verifies `dist/index.html` and `dist/index.mt.html` and optionally produces a self-extracting HTML for each.
8. A normal build copies those readable files to `video-compressor.html` and `video-compressor.mt.html` at the repository root.

## Runtime flow

1. The inline loader decodes the embedded core JavaScript and compressed WASM bytes.
2. The main thread caches decompressed WASM separately for each core on first use. An MT page inflates the encoder only when the user starts compression. The ST page reuses one core for both operations.
3. An engine-based inspection or compression uses a classic Worker with a transferable copy of the cached WASM bytes.
4. The generated Emscripten `ffmpeg.js` and the app Worker body are placed in the same Blob.
5. For source videos up to 32 MiB, the main thread immediately reads an ArrayBuffer when the file is selected, then transfers a fresh copy to each Worker and writes it to MEMFS. This avoids later permission-sensitive `FileReaderSync` reads against an external file handle. Larger files and snapshot failures use the Emscripten WORKERFS mount under `/workerfs` by default.

   In some WebKit builds a `file:` page can read a user-selected file while its Blob worker receives a `NotReadableError`. The local Worker checks the first byte with `FileReaderSync` before initializing the core for a WORKERFS job. This keeps a file access error out of the running decoder. Only a typed read failure during the probe or input processing enables a local retry. A weak set tracks the affected File object. The page reads at most 128 MiB for a job, checks the byte count, and transfers its ArrayBuffer to the Worker. MEMFS takes ownership of this buffer (`canOwn`). No large input buffer is cached. Replacing, clearing or cancelling the operation aborts an active FileReader. Affected larger inputs receive specific guidance without allocating a full buffer. Hosted pages and normal WORKERFS jobs retain the existing file size limit.
6. Repeated short-lived shared WASM heaps could crash Windows WebKit while reading MP4 metadata. Both editions inspect packets with a fresh ST core and filesystem for every request. Only MT encoding starts a pthread pool. Both Workers await `WebAssembly.compile` before starting FFmpeg. Both cores use embedded `wasmBinary`, a direct `instantiateWasm` callback and no runtime fetch.
7. Full inspection runs the compact public-libav runner with `--inspect-output /inspect.json`. The runner reads container/stream packets and reports actual video packet bytes, duration, average video bitrate, fps, coded/display dimensions, and display-matrix rotation.
8. Once source metadata and any small-video snapshot have settled, both Compress actions are enabled independently of ongoing packet inspection. The codec/dimension-aware recommendation initializes the editable output bitrate; a completed inspection can refine it. Starting compression while inspection is pending retires the inspection operation and its Worker and uses the currently visible settings without letting stale callbacks overwrite them. A user override remains preserved when inspection or fallback completes.
9. Compression runs the encoder from the selected edition with `--codec h264` to `/output.mp4` or `--codec vp9` to `/output.webm`, plus resize/fps/bitrate/speed/audio arguments.
10. If the source contains a display matrix, autorotation is applied in the video filter graph before resize. The output therefore contains correctly oriented pixels rather than relying on copied rotation metadata.
11. Progress lines beginning with `__FFMPEG_WASM_PROGRESS__` update the UI.
12. The output file is read from MEMFS, returned as a transferable buffer, and converted to a Blob/File for preview/save/share.
    Linux WebKit can fail to play a Blob URL for an MP4 after source inspection, even when the downloaded bytes play correctly. For MP4 results from 2 through 16 MiB on this port, read a data URL for the player alone. Bound this additional copy, fall back to the original Blob URL on error, and abort pending reads on reset. Downloads and sharing always use the original bytes. A native playback error must never be reported as a compression failure.
13. The Worker is terminated after completion or cancellation.
14. Save and the download fallback for Share create a separate Blob URL for the current output File. Remove the hidden link on the next task. Keep the latest URL until another download is requested successfully or the result is replaced or cleared. If fewer than 30 seconds have passed since the click, defer revocation for the remaining time so the browser can take the request. Renaming the result or switching previews preserves the URL. A synchronous failure releases only the failed request's link and URL. An anchor download provides no completion or cancellation event to the page. The notice confirms only that a request was made, and the user can use Save again while the output is available.

## Why no `importScripts()`

A standalone page opened with `file://` can create opaque `blob:null/...` worker URLs. Nested Blob loading is not portable there. Keeping generated core JavaScript and the Worker body in one Blob removes that dependency.

## Codec choices

H.264 / AAC in MP4 remains the default because encoding is generally faster and playback compatibility is broad. VP9 / Opus in WebM is an optional higher-compression path. The compact Builder profile links libvpx and Opus only for `video-compressor`; it does not replace the app with the much broader standard ffmpeg.wasm core.

H.265/x265 is not included in this profile. The project avoids adding it as the higher-compression option because its patent/licensing distribution considerations are less suitable for this public, redistributable Browser Kitty tool. AV1 can be evaluated separately if the added WASM size and browser-side encoding cost are justified.

## Network boundary

The standalone HTML uses `connect-src 'none'`. The engine and media processing run locally. Help links to the embedded dependency's corresponding source when the user chooses to open it. The GitHub Pages `/mt/` entry can load a same-origin Service Worker during startup to establish cross-origin isolation. Its scope and CSP are described in [ST / MT distribution](MULTITHREAD.md).

## Source and worker ownership

On Windows WebKit, repeatedly starting new Workers while switching small videos could interrupt two successive inspections, even after asynchronous compilation. After a successful inspection of a memory-backed input, keep at most one idle Worker for one second. A new inspection in that interval sends new bytes and starts a new FFmpeg instance inside that Worker. The temporary filesystem, file contents, settings and pending callbacks are never reused. Messages carry the request ID so an older response or log cannot reach the new job.

Expiry, an idle error, page hide, clearing the file, starting an encode or switching to WORKERFS releases the idle Worker. A replacement during active work terminates the active Worker. Failed attempts are never parked, so the single retry always starts in a new Worker.

Each selection or compression owns an operation with the source file, source generation, and cancellable cleanup callbacks. Replacement, removal, cancellation and unload retire that operation before releasing its resources. Metadata and frame-rate fallback callbacks check ownership before publishing or touching the shared preview. Metadata listeners, timeout and frame requests are removed on retirement.

Core WASM bytes remain shared and cached. The selected small video's temporary input bytes are scoped to the current selection and discarded on replacement or clear. Each invocation checks ownership again after asynchronous preparation. Its cleanup releases its request and any Blob URL it created. Early compression preempts inspection without running two FFmpeg engines concurrently, and preserves the source for Cancel/retry. Retired workers cannot publish logs, progress, errors or output. Compression cleanup also checks ownership so an immediate retry is not reset by the cancelled invocation. While compression is active, new selection is ignored until cancellation or completion.

## Completed output naming

The result's Rename dialog captures the current output File identity and edits only its basename. It derives the read-only extension from that completed file, never from the codec selected for the next run. Applying a changed, normalized name creates a new File wrapper over the same encoded bytes, preserving MIME type and lastModified; the output Blob, preview URL and result statistics remain unchanged. Save and Share both read this current output File.

Empty or unchanged names leave the original File in place. Cancel, Close, Escape and backdrop dismissal discard the draft. Clearing or replacing the source, or starting another compression, closes the dialog; submission also checks File identity so an obsolete dialog cannot rename a newer result. This path never starts a Worker and does not alter next-run settings. Both naming controls use the same pure basename normalizer.

The Save click handler explicitly requests normal download feedback. Share's unsupported-browser fallback requests a silent download and displays its own single explanatory message.

## Recovering from inspection and encoder errors

During rapid replacements with valid inputs, Windows WebKit reported traps during initialization and occasionally during packet inspection. Linux WebKit also reported traps during compression. Recovery requires a typed `WebAssembly.RuntimeError` in the relevant phase.

- Initialization before mounting the input can retry in either edition.
- The packet reader can retry an out-of-bounds memory access. On Windows and Linux WebKit, it can also retry an `Aborted()` trap or a null reference.
- The MT encoder can retry an unreachable instruction or null reference. On Windows and Linux WebKit, the standard encoder can retry either of those or an out-of-bounds memory access.

Only the affected operation restarts. A decoder error or a message alone cannot trigger this retry. The page disposes the Worker before retrying once in a fresh Worker with the same core. It reuses the same file and arguments and retains the first diagnostic. The ten-second window limits automatic retries. It includes startup and begins when the app launches each scan or compression job. Cancelling retires the operation, including any replacement Worker.

A recoverable encoder interruption after the ten-second window or on the second attempt stops the job and offers **Retry compression**. Move focus to the error card's button only when focus was on the compression actions or returned to the document body. The mobile bar offers the same retry alongside **Save previous** when a completed result exists. Selecting Retry compression starts a new operation with the current settings. It has the same cancellation and automatic retry limits. Input, CSP and other decoder or encoder errors follow the normal failure path.

### WebM selection on Linux WebKit

A rapid switch from MP4 to WebM can close the page inside the inspection Worker on Linux WebKit. The page cannot retry a closed process. Before starting that Worker, try the bounded WebM reader described below on the existing snapshot (up to 32 MiB). This path requires native metadata, matching dimensions and a duration difference of at most one frame, capped at 50 ms to allow for audio padding. Other containers, missing metadata and mismatches use the normal packet inspector.

Check track numbers and timing before counting frames. A [block header](https://www.matroska.org/technical/notes.html#block-structure) must describe one visible frame. Reject duplicate track numbers, time offsets and track-specific clock scales. Only video block bytes contribute to the measured bitrate. The encoder still receives a fresh copy of the original bytes. MT isolation, the UI and file handling are unchanged.

### Packet tables after two interrupted reads

A valid MP4 selected during rapid changes on Windows WebKit encountered two different traps in succession. If both inspection attempts trap within the original ten seconds, the page checks the current operation and its existing snapshot (up to 32 MiB). It records both diagnostics. No state, media bytes or code from the failed Workers are used for the fallback.

- For an unfragmented MP4, use the video track's [sample sizes](https://developer.apple.com/documentation/quicktime-file-format/sample_size_atom) and [timing entries](https://developer.apple.com/documentation/quicktime-file-format/time-to-sample_atom). Check the counts, timescale, duration, payload size and display rotation. The frame rate is the average when frame intervals vary.
- For WebM, follow the [Matroska element definitions](https://www.matroska.org/technical/elements.html) and [EBML variable-length integers](https://www.rfc-editor.org/rfc/rfc8794.html#section-4). Count only unlaced video block payloads. Require monotonic timestamps consistent with a common interval to within one clock tick. When DefaultDuration is absent, measure the interval over at least twelve frames.
- The scan limits the number of elements and table entries, uses fixed nesting levels and checks every range before use. Unsupported tables or timing leave the existing browser metadata and unavailable-rate behavior intact. The recovery does not change manual output settings or the encoder input.

## Threading variants

`build-standalone.ps1` verifies the archive checksum, profile, version, WORKERFS and threading mode for each package. It resolves both archives for an MT build even when invoked with `-Threading multi-thread`. The inspector and encoder share a single version pin and corresponding source. Both the page and Worker check isolation for every MT operation. The encoder is selected before the user chooses a video and remains fixed for the page.

In the self-extracting portable edition on Windows WebKit, two consecutive Worker starts reported the same memory access trap in `initRuntime` before reading the WebM. Those Workers used synchronous ST module creation. The ST path now awaits compilation just as the MT encoder does. Each attempt retains its own Worker and instance. The retry limit is unchanged.

Windows WebKit also closed the page just after releasing a threaded Worker with valid output. Delaying the start or holding onto the compiled module did not reliably prevent it. In Linux WebKit the browser process for the page exited during threaded encoding of a one-minute MP4 just after cancellation and immediate restart. The same file completed in standard mode. The precise engine fault is unknown.

The isolated page announces standard mode and uses the embedded ST core for both operations when `WebKitPoint` exists and `navigator.platform` is `Win32` or starts with the word `Linux`. Neither marker alone changes the encoder. The user agent by itself is unsuitable because these ports can report an iPhone or a Mac. Test both ports on the isolated MT page and check threaded compression on Chromium and Firefox. Revisit each exception when its port can consistently complete encoding, cancellation, restart and saving.

MT also passes the embedded generated core as `mainScriptUrlOrBlob` for Emscripten nested pthread workers. It never requests a separate worker asset. Both the page and worker reject a non-isolated MT environment. Terminating the owning worker on completion, replacement or cancellation also terminates its nested workers. ST retains the original one-Blob/direct-instantiation path.

See [distribution and hosting](MULTITHREAD.md) for the exact artifact/header contracts.
