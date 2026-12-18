"""Stage the FFmpeg source for the pinned Windows Electron runtime."""

import hashlib
import io
import json
import tarfile
import urllib.request
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
ELECTRON = "45.7.0"
CHROMIUM = "156.0.8078.129"
FFMPEG = "9db86ce5b5b454dfc96c435f9f0723012980c37f"
SOURCE = f"https://chromium.googlesource.com/chromium/third_party/ffmpeg/+archive/{FFMPEG}.tar.gz"
UPSTREAM = f"https://raw.githubusercontent.com/electron/electron/v{ELECTRON}/"

# Gitiles regenerates tar headers on each request. Pin the sorted file names,
# modes and SHA-256 digests of the source tree instead of those headers.
TREE_DIGEST = "10ca801c97ef636107ccdfaa4218d4f059fab4308034efc53098a2295c4e1ee9"
ELECTRON_FILES = {
    "LICENSE": "5154e165bd6c2cc0cfbcd8916498c7abab0497923bafcd5cb07673fe8480087d",
    "DEPS": "8bafc14427a06d31e63967d9b0e8939f56be404a2749fe94017042c7af151abb",
    "build/args/all.gn": "5e7964749402b2654e06d378afc011a95beddd800dc9ca4a93e5bd652a57eb48",
    "build/args/release.gn": "b4490cee911e0ed136a6d095c69a7914cb3f4aa2d5517e3f987a2b5f45d3cd56",
    "patches/ffmpeg/.patches": "ce83f6f81be482f90bf5b9a4d82ccffa8ed55744707169c4ab4265d782b8ec4c",
    "patches/ffmpeg/link_with_loader_path.patch": "e2f63a2036ffa803db9a50dfec74c4f5628abc476cb44a5ede9d7e775bc7b238",
    "patches/ffmpeg/cherry-pick-f4bee18dadeb.patch": "058d8da4c2c7ca0ca6a78a6b70b8f9d7f599f2b8244aadd8a14283e0988c36e6",
    "patches/ffmpeg/cherry-pick-5eed87f44b0a.patch": "f036e4f0c6d131ec832c3727bb0dc5da51810cedcc146c0c8128c3a89e2e4ade",
    "patches/ffmpeg/cherry-pick-fb424c4f78d1.patch": "37bf2d50981a61f42cb3907aa9e3e612eecb5322c6a0ca53a6c68b3415df868f",
    "patches/ffmpeg/cherry-pick-42a2a7a2b2ce.patch": "bfb1114ccb772126576e172c03abbc883fde5aa1d49b878a06e61101f56c06bd",
}

README = f"""# FFmpeg source for Electron {ELECTRON} on Windows x64

This archive accompanies the dynamically linked ffmpeg.dll in 23-PDF.
See ffmpeg/LICENSE.md, ffmpeg/COPYING.LGPLv2.1 and electron/LICENSE.

The electron/DEPS file specifies Chromium {CHROMIUM}. Its dependency
manifest selects the following FFmpeg revision.

* https://chromium.googlesource.com/chromium/src/+/{CHROMIUM}/DEPS
* https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/{FFMPEG}/
* https://github.com/electron/electron/tree/v{ELECTRON}/patches/ffmpeg

The ffmpeg directory contains the unpatched Chromium FFmpeg sources,
including BUILD.gn and chromium/config/Chrome/win/x64. In an unpatched
source tree, apply the files in electron/patches/ffmpeg in the order
specified by .patches, with ffmpeg as the working directory and the
standard git apply path prefix handling. Electron's normal checkout
applies these patches automatically to src/third_party/ffmpeg.

The release GN arguments in electron/build/args select Chrome branding
and a shared FFmpeg library. Building requires a matching Chromium
checkout and the Electron toolchain. See the upstream build instructions
at https://github.com/electron/electron/blob/v{ELECTRON}/docs/development/build-instructions-gn.md
"""


def add_file(archive, name, data, mode=0o100644):
    # Keep the archive portable and independent of the local clock.
    info = zipfile.ZipInfo(name)
    info.create_system = 3
    info.external_attr = mode << 16
    archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED)


def stage_sources(archive):
    manifest = []
    with urllib.request.urlopen(SOURCE, timeout=120) as response, tarfile.open(
        fileobj=response, mode="r|gz"
    ) as source:
        for member in source:
            if member.isdir():
                continue
            if not member.isfile() or Path(member.name).anchor or ".." in Path(member.name).parts:
                raise ValueError(f"Unexpected source entry {member.name}")
            data = source.extractfile(member).read()
            mode = 0o100000 | (member.mode & 0o777)
            manifest.append(f"{mode:o} {hashlib.sha256(data).hexdigest()} {member.name}\n")
            add_file(archive, "ffmpeg/" + member.name, data, mode)
    if hashlib.sha256("".join(sorted(manifest)).encode()).hexdigest() != TREE_DIGEST:
        raise ValueError("Unexpected FFmpeg source tree")
    for name, expected in ELECTRON_FILES.items():
        with urllib.request.urlopen(UPSTREAM + name, timeout=60) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != expected:
            raise ValueError(f"Unexpected SHA-256 for {name}")
        add_file(archive, "electron/" + name, data)
    add_file(archive, "README.md", README.encode())


def main():
    package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    if package["devDependencies"]["electron"] != ELECTRON:
        raise ValueError("Review FFmpeg sources and patches for the new Electron release")
    output = ROOT / "artifacts" / package["version"] / f"ffmpeg-source-electron-{ELECTRON}.zip"
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        stage_sources(archive)
    with zipfile.ZipFile(buffer) as archive:
        if archive.testzip() is not None:
            raise ValueError("Corrupted FFmpeg source archive")
    output.parent.mkdir(parents=True, exist_ok=True)
    data = buffer.getvalue()
    if output.exists():
        if output.read_bytes() != data:
            raise FileExistsError(f"A different source archive already exists at {output}")
    else:
        with output.open("xb") as file:
            file.write(data)
    print(f"{hashlib.sha256(data).hexdigest()}  {output}")


if __name__ == "__main__":
    main()
