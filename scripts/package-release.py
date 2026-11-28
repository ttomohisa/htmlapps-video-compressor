"""Package the verified ST/MT distributions and their corresponding-source notices."""

import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


def digest(data):
    return hashlib.sha256(data).hexdigest()


def json_file(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def package(root, output):
    config = json_file(root / "app.config.json")
    version = config["version"]
    tag = f"v{version}"
    name = config["repository"]["name"]
    prefix = f"{name}-{tag}"
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
    if commit != os.environ.get("GITHUB_SHA", commit):
        raise ValueError("Checked-out commit differs from workflow SHA")
    output.mkdir(parents=True, exist_ok=True)
    if any(output.iterdir()):
        raise ValueError("Release output directory must be empty")

    dist = root / "dist"
    public_files = []
    with ZipFile(output / f"{prefix}.zip", "w", compression=ZIP_DEFLATED) as bundle:
        for suffix, threading in [("", "single-thread"), (".mt", "multi-thread")]:
            manifest_name = f"dependency-manifest{suffix}.json"
            manifest = json_file(dist / manifest_name)
            if manifest["app"]["version"] != version or manifest["threading"] != threading:
                raise ValueError(f"{manifest_name} does not match {tag} and {threading}")
            bundle.write(dist / manifest_name, manifest_name)
            wrapper_name = f"self-extract-manifest{suffix}.json"
            wrapper = json_file(dist / wrapper_name)
            bundle.write(dist / wrapper_name, wrapper_name)
            for form, descriptor in [("", "source"), (".self-extract", "output")]:
                ext = f"{suffix}{form}.html"
                src = dist / f"index{ext}"
                if digest(src.read_bytes()) != wrapper[descriptor]["sha256"]:
                    raise ValueError(f"{src.name} differs from {wrapper_name}")
                bundle.write(src, src.name)
                target = output / f"{prefix}{ext}"
                shutil.copyfile(src, target)
                public_files.append(target)

            # Copy notices from the original verified archive for each binary.
            dep, = (item for item in manifest["dependencies"] if item["id"] == "ffmpeg-wasm-builder")
            cache = root / ".cache" / f"{dep['id']}-{dep['tag']}-{threading}"
            archive_path = cache / dep["releaseAsset"]
            if digest(archive_path.read_bytes()) != dep["archiveSha256"]:
                raise ValueError(f"Builder archive checksum mismatch for {threading}")
            with ZipFile(archive_path) as upstream:
                licenses = [entry for entry in upstream.namelist() if entry.startswith("LICENSES/") and not entry.endswith("/")]
                if not licenses:
                    raise ValueError(f"Builder licenses missing for {threading}")
                for entry in ["manifest.json", "THIRD_PARTY_NOTICES.md", "BUILDINFO.txt", *licenses]:
                    bundle.writestr(f"ffmpeg/{threading}/{entry}", upstream.read(entry))

        for doc in ["README.md", "README.ja.md", "CHANGELOG.md", "LICENSE", "THIRD_PARTY_NOTICES.md",
                    "dependencies.json", "licenses/coi-serviceworker-MIT.txt", "docs/MULTITHREAD.md",
                    "VERIFY_OFFLINE.md", "docs/ARCHITECTURE.md", "assets/screenshot-en.png", "docs/preview.png"]:
            bundle.write(root / doc, doc)
        repo = f"{config['repository']['owner']}/{name}"
        release = {
            "repository": repo, "version": version, "tag": tag, "commit": commit,
            "htmlSha256": digest((dist / "index.html").read_bytes()),
        }
        if os.environ.get("GITHUB_RUN_ID"):
            release["ci"] = f"https://github.com/{repo}/actions/runs/{os.environ['GITHUB_RUN_ID']}"
        bundle.writestr("RELEASE.json", json.dumps(release, indent=2) + "\n")
    public_files.append(output / f"{prefix}.zip")
    checksums = "".join(f"{digest(path.read_bytes())}  {path.name}\n" for path in sorted(public_files))
    (output / "SHA256SUMS.txt").write_text(checksums, encoding="ascii", newline="\n")


if __name__ == "__main__":
    package(Path(__file__).resolve().parents[1], Path(sys.argv[1]))
