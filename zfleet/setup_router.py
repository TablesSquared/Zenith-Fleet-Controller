"""Fetch verified standalone Zenoh 1.10.2 release assets."""
import hashlib
import json
import os
import platform
import shutil
import tempfile
import urllib.request
import zipfile
from pathlib import Path

VERSION = "1.10.2"


def target():
    machine = platform.machine().lower()
    arch = "aarch64" if machine in ("arm64", "aarch64") else "x86_64"
    if os.name == "nt":
        return arch + "-pc-windows-msvc", "windows"
    if platform.system() == "Darwin":
        return arch + "-apple-darwin", "darwin"
    return arch + "-unknown-linux-gnu", "linux"


def _json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "zfleet-setup"})
    with urllib.request.urlopen(req, timeout=30) as response:
        return json.loads(response.read().decode("utf-8"))


def _asset(repo, target_triplet, platform_name):
    release = _json("https://api.github.com/repos/eclipse-zenoh/%s/releases/tags/%s" % (repo, VERSION))
    assets = release.get("assets", [])
    matches = []
    for item in assets:
        name = item["name"].lower()
        if not name.endswith(".zip") or target_triplet not in name:
            continue
        if repo == "zenoh" and "standalone" not in name:
            continue
        if repo == "zenoh-ts" and "standalone" not in name and "node" not in name:
            continue
        matches.append(item)
    if not matches:
        raise RuntimeError("no %s %s release zip for %s" % (repo, VERSION, target_triplet))
    matches.sort(key=lambda x: ("standalone" not in x["name"].lower(), x["name"]))
    item = matches[0]
    digest = item.get("digest")
    if not digest or not digest.startswith("sha256:"):
        raise RuntimeError("GitHub release API has no SHA-256 digest for " + item["name"])
    return item, digest.split(":", 1)[1]


def _download(item, expected, folder):
    path = Path(folder) / Path(item["name"]).name  # [cheesecake] the name comes from the network
    req = urllib.request.Request(item["browser_download_url"], headers={"User-Agent": "zfleet-setup"})
    digest = hashlib.sha256()
    with urllib.request.urlopen(req, timeout=120) as response, path.open("wb") as out:
        while True:
            chunk = response.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
            out.write(chunk)
    if digest.hexdigest().lower() != expected.lower():
        path.unlink()
        raise RuntimeError("SHA-256 mismatch for " + item["name"])
    return path


def _safe_extract(archive, destination):
    root = Path(destination).resolve()
    with zipfile.ZipFile(archive) as zf:
        for member in zf.infolist():
            target_path = (root / member.filename).resolve()
            try:
                target_path.relative_to(root)
            except ValueError:
                raise RuntimeError("unsafe zip member " + member.filename)
            if member.is_dir():
                target_path.mkdir(parents=True, exist_ok=True)
                continue
            target_path.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(member) as src, target_path.open("wb") as dst:
                shutil.copyfileobj(src, dst)


def install(destination=None):
    triplet, platform_name = target()
    root = Path(destination or Path.home() / ".zfleet" / "bin").expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True)
    items = [_asset(repo, triplet, platform_name) for repo in ("zenoh", "zenoh-ts")]
    with tempfile.TemporaryDirectory(prefix="zfleet-setup-", dir=str(root)) as temp:
        paths = [_download(item, digest, temp) for item, digest in items]
        for i, archive in enumerate(paths):
            out = Path(temp) / ("extract%d" % i)
            out.mkdir()
            _safe_extract(archive, out)
            for file in out.rglob("*"):
                if file.is_file():
                    dest = root / file.relative_to(out)
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    if file.name.startswith("zenohd"):
                        file.chmod(0o755)  # [cheesecake] zipfile drops the executable bit
                    try:
                        os.replace(str(file), str(dest))  # [cheesecake] never leaves half a binary
                    except OSError as exc:
                        raise RuntimeError("cannot replace %s; stop the station first (%s)" % (dest, exc))
    return 0
