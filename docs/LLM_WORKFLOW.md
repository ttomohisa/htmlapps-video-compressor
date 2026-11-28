# LLM maintenance workflow

1. Read `AGENTS.md`, `APP_SPEC.md`, and this file before editing.
2. Make UI and logic changes only in `src/index.template.html`.
3. Pin the FFmpeg WASM Builder in `dependencies.json` and the Pages MT isolation helper in `coi-serviceworker.lock.json`.
4. Do not paste dependency binaries into source; let the build script embed them.
5. Run `scripts/check-source.ps1` before building.
6. Build with `build-standalone.bat` on Windows.
7. Open both ST HTML files directly from disk. Test both MT files on an isolated HTTPS or localhost host with COOP/COEP, then check the scoped worker in the staged Pages `/mt/` entry.
8. At 360–430 px widths, verify the mobile bottom action bar and bottom-sheet dialogs.
9. Test one short video with every codec, audio kept and removed, and at least two resolutions.
10. Verify preview, download, share fallback, cancellation, Japanese/English, and mobile layout.
11. Clear the DevTools Network log after startup and confirm compression makes no HTTP(S) requests. Run the remaining distribution checks in [Offline verification](../VERIFY_OFFLINE.md).

When updating ffmpeg.wasm, change the version only after checking the package license, available encoders, artifact paths, and browser compatibility. Update `THIRD_PARTY_NOTICES.md` and `CHANGELOG.md` in the same change.
