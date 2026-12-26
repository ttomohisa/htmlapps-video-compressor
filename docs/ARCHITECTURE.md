# Architecture

## Build-time flow

1. `dependencies.json` pins one FFmpeg WASM Builder version.
2. `build-standalone.ps1` derives tag/asset names from that version.
3. It obtains the release's `SHA256SUMS.txt` and the separate ST and MT binary ZIPs, using the local cache when available.
4. The build verifies each ZIP's SHA-256 against the release checksum list.
5. `ffmpeg.js` and `ffmpeg.wasm` are hashed and embedded as Base64 in the application bundle.
6. `dist/dependency-manifest.json` and `dist/dependency-manifest.mt.json` record each edition's archive checksum and the common corresponding-source URL and checksum.
7. The build verifies `dist/index.html` and `dist/index.mt.html` and optionally produces a self-extracting HTML for each.
8. A normal build copies those readable files to `video-compressor.html` and `video-compressor.mt.html` at the repository root.

## Runtime flow

1. The inline loader decodes the embedded core JavaScript and compressed WASM bytes.
2. The main thread caches the decompressed WASM bytes so source inspection followed by compression does not repeat decompression.
3. Each inspection/compression operation creates a dedicated classic Worker and receives a transferable copy of the cached WASM bytes.
4. The generated Emscripten `ffmpeg.js` and the app Worker body are placed in the same Blob.
5. For source videos up to 32 MiB, the main thread immediately reads an ArrayBuffer when the file is selected, then transfers a fresh copy to each Worker and writes it to MEMFS. This avoids later permission-sensitive `FileReaderSync` reads against an external file handle. Larger files and snapshot failures retain the original Emscripten WORKERFS mount under `/workerfs`, so large videos are not copied wholesale into memory.
6. For MT, the operation Worker awaits `WebAssembly.compile` on the embedded bytes before calling `createFFmpegCore`. This separates compilation from thread pool startup. Compiling synchronously inside the factory during a short MP4 inspection could trigger a page crash in Windows WebKit. ST compiles synchronously inside its Worker. Both variants pass `wasmBinary` and use the direct `instantiateWasm` callback to create the instance and return the same module. No WASM URL is fetched.
7. Inspection runs the compact public-libav runner with `--inspect-output /inspect.json`. The runner reads container/stream packets and reports actual video packet bytes, duration, average video bitrate, fps, coded/display dimensions, and display-matrix rotation.
8. Once source metadata and any small-video snapshot have settled, both Compress actions are enabled independently of ongoing packet inspection. The codec/dimension-aware recommendation initializes the editable output bitrate; a completed inspection can refine it. Starting compression while inspection is pending retires the inspection operation and its Worker and uses the currently visible settings without letting stale callbacks overwrite them. A user override remains preserved when inspection or fallback completes.
9. Compression runs the same runner with `--codec h264` to `/output.mp4` or `--codec vp9` to `/output.webm`, plus resize/fps/bitrate/speed/audio arguments.
10. If the source contains a display matrix, autorotation is applied in the video filter graph before resize. The output therefore contains correctly oriented pixels rather than relying on copied rotation metadata.
11. Progress lines beginning with `__FFMPEG_WASM_PROGRESS__` update the UI.
12. The output file is read from MEMFS, returned as a transferable buffer, and converted to a Blob/File for preview/save/share.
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

## Threading variants

`build-standalone.ps1` builds each mode independently with one pinned Builder version. Download caches include the mode; release checksum, profile, Builder version, WORKERFS and runtime threading are checked before embedding. The manifest records the selected mode. ST and MT have separate readable, root, self-extract and metadata outputs.

MT also passes the embedded generated core as `mainScriptUrlOrBlob` for Emscripten nested pthread workers. It never requests a separate worker asset. Both the page and worker reject a non-isolated MT environment. Terminating the owning worker on completion, replacement or cancellation also terminates its nested workers. ST retains the original one-Blob/direct-instantiation path.

See [distribution and hosting](MULTITHREAD.md) for the exact artifact/header contracts.
