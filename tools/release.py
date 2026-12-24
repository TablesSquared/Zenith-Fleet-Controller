"""Build zenith-core and zenith-full zips from the committed files: python tools/release.py [out folder]"""
import io
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / "dist").resolve()
NPM = shutil.which("npm") or sys.exit("npm not found")
BINARY = ROOT / "world/target/release" / ("zfleet-world" + (".exe" if os.name == "nt" else ""))


def build(name, world):
    archive = subprocess.run(["git", "archive", "--format=zip", "HEAD"], cwd=str(ROOT), check=True, stdout=subprocess.PIPE)
    with tempfile.TemporaryDirectory() as temp:
        with zipfile.ZipFile(io.BytesIO(archive.stdout)) as zf:
            zf.extractall(temp, [n for n in zf.namelist() if world or not n.startswith(("world/", "ui/src/world/"))])
        ui = Path(temp) / "ui"
        subprocess.run([NPM, "ci", "--no-audit", "--no-fund", "--silent"], cwd=str(ui), check=True)
        subprocess.run([NPM, "run", "build", "--silent"], cwd=str(ui), check=True)
        OUT.mkdir(parents=True, exist_ok=True)
        path = OUT / (name + ".zip")
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
            for file in sorted(Path(temp).rglob("*")):
                inside = file.relative_to(temp)
                if file.is_file() and "node_modules" not in inside.parts:
                    zf.write(file, Path(name) / inside)
            if world:  # [cheesecake] prebuilt service, for this platform only
                zf.write(BINARY, Path(name) / BINARY.relative_to(ROOT))
        print(path)


if not BINARY.exists():
    sys.exit("build the World service first: cd world && cargo build --release")
build("zenith-core", False)
build("zenith-full", True)
