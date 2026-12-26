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
3. Each inspection/compression operation creates a dedicated classic Worker and receives a transferable copy of the cached WASM bytes.
4. The generated Emscripten `ffmpeg.js` and the app Worker body are placed in the same Blob.
5. For source videos up to 32 MiB, the main thread immediately reads an ArrayBuffer when the file is selected, then transfers a fresh copy to each Worker and writes it to MEMFS. This avoids later permission-sensitive `FileReaderSync` reads against an external file handle. Larger files and snapshot failures use the Emscripten WORKERFS mount under `/workerfs` by default.

   In some WebKit builds a `file:` page can read a user-selected file while its Blob worker receives a `NotReadableError`. The local Worker checks the first byte with `FileReaderSync` before initializing the core for a WORKERFS job. This keeps a file access error out of the running decoder. Only a typed read failure during the probe or input processing enables a local retry. A weak set tracks the affected File object. The page reads at most 128 MiB for a job, checks the byte count, and transfers its ArrayBuffer to the Worker. MEMFS takes ownership of this buffer (`canOwn`). No large input buffer is cached. Replacing, clearing or cancelling the operation aborts an active FileReader. Affected larger inputs receive specific guidance without allocating a full buffer. Hosted pages and normal WORKERFS jobs retain the existing file size limit.
6. Repeated short-lived shared WASM heaps could crash Windows WebKit while reading MP4 metadata. Both editions run packet inspection in a fresh Worker with the ST core. Only MT encoding starts a pthread pool. Its Worker awaits `WebAssembly.compile` before starting FFmpeg. Both cores use embedded `wasmBinary`, a direct `instantiateWasm` callback and no runtime fetch.
7. Inspection runs the compact public-libav runner with `--inspect-output /inspect.json`. The runner reads container/stream packets and reports actual video packet bytes, duration, average video bitrate, fps, coded/display dimensions, and display-matrix rotation.
8. Once source metadata and any small-video snapshot have settled, both Compress actions are enabled independently of ongoing packet inspection. The codec/dimension-aware recommendation initializes the editable output bitrate; a completed inspection can refine it. Starting compression while inspection is pending retires the inspection operation and its Worker and uses the currently visible settings without letting stale callbacks overwrite them. A user override remains preserved when inspection or fallback completes.
9. Compression runs the encoder from the selected edition with `--codec h264` to `/output.mp4` or `--codec vp9` to `/output.webm`, plus resize/fps/bitrate/speed/audio arguments.
10. If the source contains a display matrix, autorotation is applied in the video filter graph before resize. The output therefore contains correctly oriented pixels rather than relying on copied rotation metadata.
11. Progress lines beginning with `__FFMPEG_WASM_PROGRESS__` update the UI.
12. The output file is read from MEMFS, returned as a transferable buffer, and converted to a Blob/File for preview/save/share.
    Linux WebKit can fail to play a Blob URL for an MP4 after source inspection, even when the downloaded bytes play correctly. For MP4 results from 2 through 16 MiB on this port, read a data URL for the player alone. Bound this additional copy, fall back to the original Blob URL on error, and abort pending reads on reset. Downloads and sharing always use the original bytes. A native playback error must never be reported as a compression failure.
13. The Worker is terminated after completion or cancellation.

## Why no `importScripts()`

A standalone page opened with `file://` can create opaque `blob:null/...` worker URLs. Nested Blob loading is not portable there. Keeping generated core JavaScript and the Worker body in one Blob removes that dependency.

## Codec choices

H.264 / AAC in MP4 remains the default because encoding is generally faster and playback compatibility is broad. VP9 / Opus in WebM is an optional higher-compression path. The compact Builder profile links libvpx and Opus only for `video-compressor`; it does not replace the app with the much broader standard ffmpeg.wasm core.

H.265/x265 is not included in this profile. The project avoids adding it as the higher-compression option because its patent/licensing distribution considerations are less suitable for this public, redistributable Browser Kitty tool. AV1 can be evaluated separately if the added WASM size and browser-side encoding cost are justified.

## Network boundary

The standalone HTML uses `connect-src 'none'`. The engine and media processing run locally. Help links to the embedded dependency's corresponding source when the user chooses to open it. The GitHub Pages `/mt/` entry can load a same-origin Service Worker during startup to establish cross-origin isolation. Its scope and CSP are described in [ST / MT distribution](MULTITHREAD.md).

## Source and worker ownership

Each selection or compression owns an operation with the source file, source generation, and cancellable cleanup callbacks. Replacement, removal, cancellation and unload retire that operation before releasing its resources. Metadata and frame-rate fallback callbacks check ownership before publishing or touching the shared preview. Metadata listeners, timeout and frame requests are removed on retirement.

Core WASM bytes remain shared and cached. The selected small video's temporary input bytes are scoped to the current selection and discarded on replacement or clear. Each worker invocation checks ownership again after asynchronous core preparation, owns its Worker and Blob URL locally, and disposes only its own request. Early compression preempts inspection without running two FFmpeg engines concurrently, and preserves the source for Cancel/retry. Retired workers cannot publish logs, progress, errors or output. Compression cleanup also checks ownership so an immediate retry is not reset by the cancelled invocation. While compression is active, new selection is ignored until cancellation or completion.

## Completed output naming

The result's Rename dialog captures the current output File identity and edits only its basename. It derives the read-only extension from that completed file, never from the codec selected for the next run. Applying a changed, normalized name creates a new File wrapper over the same encoded bytes, preserving MIME type and lastModified; the output Blob, preview URL and result statistics remain unchanged. Save and Share both read this current output File.

Empty or unchanged names leave the original File in place. Cancel, Close, Escape and backdrop dismissal discard the draft. Clearing or replacing the source, or starting another compression, closes the dialog; submission also checks File identity so an obsolete dialog cannot rename a newer result. This path never starts a Worker and does not alter next-run settings. Both naming controls use the same pure basename normalizer.

The Save click handler explicitly requests normal download feedback. Share's unsupported-browser fallback requests a silent download and displays its own single explanatory message.

## Recovering an early encoder error

During fast replacements, Windows WebKit occasionally trapped while initializing the core, before mounting input. Linux WebKit also reported `unreachable` and `access to a null reference` traps during threaded transcodes of valid media. The operation Worker marks only a typed WebAssembly runtime error in the initialization phase or one of these two typed WebAssembly traps in the MT encoder's `callMain`. The page disposes the Worker before retrying once in a fresh Worker with the same core. It reuses the same file and arguments and retains the first diagnostic. The ten-second window limits repeated work. It includes startup and begins when the app launches each scan or compression job. Cancelling retires the operation, including any replacement Worker. A second failure uses the existing error UI. Input, CSP and other decoder or encoder errors follow the normal failure path.

## Threading variants

`build-standalone.ps1` verifies the archive checksum, profile, version, WORKERFS and threading mode for each package. It resolves both archives for an MT build even when invoked with `-Threading multi-thread`. The inspector and encoder share a single version pin and corresponding source. Both the page and Worker check isolation for every MT operation. The encoder is selected before the user chooses a video and remains fixed for the page.

Windows WebKit also closed the page just after releasing a threaded Worker with valid output. Delaying the start or holding onto the compiled module did not reliably prevent it. Only on this port (`navigator.platform` equals `Win32` and the WebKit-specific `WebKitPoint` constructor exists), the MT page displays a compatibility notice and uses the complete embedded ST core for both operations. The user agent is unsuitable for this distinction because the Windows port can report an iPhone or a Mac. Neither marker alone changes the encoder. Test Windows WebKit and Chromium against the isolated MT page, and keep the threaded execution test on Linux WebKit. Revisit the exception when Windows WebKit can consistently release shared heaps.

MT also passes the embedded generated core as `mainScriptUrlOrBlob` for Emscripten nested pthread workers. It never requests a separate worker asset. Both the page and worker reject a non-isolated MT environment. Terminating the owning worker on completion, replacement or cancellation also terminates its nested workers. ST retains the original one-Blob/direct-instantiation path.

See [distribution and hosting](MULTITHREAD.md) for the exact artifact/header contracts.
