"""Check the same downloadable files a release user receives."""

import base64
import gzip
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path
from zipfile import ZipFile


def verify(directory):
    root = Path(__file__).resolve().parents[1]
    app = json.loads((root / "app.config.json").read_bytes())
    tag = "v" + app["version"]
    prefix = app["repository"]["name"] + "-" + tag
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
    suffixes = [".html", ".self-extract.html", ".mt.html", ".mt.self-extract.html", ".zip"]
    names = {prefix + ext for ext in suffixes}
    assert {path.name for path in directory.iterdir()} == names | {"SHA256SUMS.txt"}
    lines = (directory / "SHA256SUMS.txt").read_text(encoding="ascii").splitlines()
    assert sorted(lines) == sorted(hashlib.sha256((directory / name).read_bytes()).hexdigest() + "  " + name for name in names)
    with ZipFile(directory / (prefix + ".zip")) as bundle:
        assert bundle.testzip() is None
        release = json.loads(bundle.read("RELEASE.json"))
        assert release["commit"] == commit and release["tag"] == tag and release["version"] == app["version"]
        assert release["htmlSha256"] == hashlib.sha256(bundle.read("index.html")).hexdigest()
        for doc in ["README.md", "README.ja.md", "LICENSE", "licenses/coi-serviceworker-MIT.txt",
                    "CHANGELOG.md", "THIRD_PARTY_NOTICES.md", "dependencies.json", "docs/MULTITHREAD.md",
                    "VERIFY_OFFLINE.md", "docs/ARCHITECTURE.md", "assets/screenshot-en.png", "docs/preview.png"]:
            assert bundle.read(doc) == (root / doc).read_bytes(), doc
        for suffix, threading in [("", "single-thread"), (".mt", "multi-thread")]:
            html = bundle.read(f"index{suffix}.html")
            wrapper = bundle.read(f"index{suffix}.self-extract.html")
            assert html == (directory / f"{prefix}{suffix}.html").read_bytes()
            assert wrapper == (directory / f"{prefix}{suffix}.self-extract.html").read_bytes()
            payload = re.search(rb'<script id="self-extract-payload"[^>]*>([^<]+)</script>', wrapper)
            assert payload and gzip.decompress(base64.b64decode(payload[1], validate=True)) == html
            embedded = re.search(rb"const APP_CONFIG\s*=\s*([^\r\n]+?);\s*[\r\n]", html)
            assert embedded and json.loads(embedded[1])["version"] == app["version"]
            manifest = json.loads(bundle.read(f"dependency-manifest{suffix}.json"))
            dep, = (d for d in manifest["dependencies"] if d["id"] == "ffmpeg-wasm-builder")
            assert manifest["threading"] == threading and manifest["app"]["version"] == app["version"]
            assert dep["correspondingSourceUrl"].endswith("/" + dep["sourceAsset"])
            assert re.fullmatch("[a-f0-9]{64}", dep["sourceSha256"])
            wrapper_manifest = json.loads(bundle.read(f"self-extract-manifest{suffix}.json"))
            assert wrapper_manifest["source"]["sha256"] == hashlib.sha256(html).hexdigest()
            assert wrapper_manifest["output"]["sha256"] == hashlib.sha256(wrapper).hexdigest()
            for entry in ["manifest.json", "THIRD_PARTY_NOTICES.md", "BUILDINFO.txt", "LICENSES/FFmpeg-COPYING.GPLv2",
                          "LICENSES/x264-COPYING", "LICENSES/Opus-COPYING", "LICENSES/libvpx-LICENSE", "LICENSES/libvpx-PATENTS"]:
                assert bundle.read(f"ffmpeg/{threading}/{entry}"), entry
    print(f"Verified {tag} at {commit}: four standalone downloads, ZIP distribution and SHA256SUMS.txt")


if __name__ == "__main__":
    verify(Path(sys.argv[1]))
