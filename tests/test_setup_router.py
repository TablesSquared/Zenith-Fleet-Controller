import hashlib
import io
import os
import zipfile

import pytest

from zfleet import setup_router


def archive(members):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as zf:
        for name, data in members.items():
            zf.writestr(name, data)
    return buffer.getvalue()


def release(monkeypatch, files, digest=None):
    triplet, _ = setup_router.target()

    def releases(url):
        repo = url.split("/releases")[0].rsplit("/", 1)[1]
        name = "%s-%s-%s-standalone.zip" % (repo, setup_router.VERSION, triplet)
        sha = digest or "sha256:" + hashlib.sha256(files[repo]).hexdigest()
        return {"assets": [{"name": name, "digest": sha, "browser_download_url": "https://x/" + repo}]}
    monkeypatch.setattr(setup_router, "_json", releases)
    monkeypatch.setattr(setup_router.urllib.request, "urlopen",
                        lambda req, timeout=0: io.BytesIO(files[req.full_url.rsplit("/", 1)[1]]))


def test_install_copies_verified_files_and_makes_the_router_executable(tmp_path, monkeypatch):
    release(monkeypatch, {"zenoh": archive({"zenohd": b"router"}), "zenoh-ts": archive({"plugin.so": b"p"})})
    assert setup_router.install(tmp_path) == 0
    assert sorted(p.name for p in tmp_path.iterdir()) == ["plugin.so", "zenohd"]
    if os.name != "nt":
        assert os.access(str(tmp_path / "zenohd"), os.X_OK)


@pytest.mark.parametrize("digest", ["sha256:" + "0" * 64, "md5:abc", ""])
def test_wrong_or_missing_digest_installs_nothing(tmp_path, monkeypatch, digest):
    release(monkeypatch, {"zenoh": archive({"zenohd": b"x"}), "zenoh-ts": archive({"p": b"p"})}, digest or None)
    if not digest:
        monkeypatch.setattr(setup_router, "_json", lambda url: {"assets": [
            {"name": "%s-standalone.zip" % setup_router.target()[0], "browser_download_url": "https://x/zenoh"}]})
    with pytest.raises(RuntimeError, match="SHA-256"):
        setup_router.install(tmp_path)
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("member", ["../escape", "a/../../escape", "/abs/escape"])
def test_zip_members_cannot_leave_the_folder(tmp_path, monkeypatch, member):
    release(monkeypatch, {"zenoh": archive({member: b"x"}), "zenoh-ts": archive({"p": b"p"})})
    with pytest.raises(RuntimeError, match="unsafe"):
        setup_router.install(tmp_path / "bin")
    assert list((tmp_path / "bin").iterdir()) == []
    assert not (tmp_path / "escape").exists()
