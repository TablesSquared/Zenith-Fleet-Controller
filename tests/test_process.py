"""Real processes: signals while driving, and `zfleet demo` leaving nothing behind."""
import json
import os
import shutil
import signal
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import pytest

from conftest import BIN, free_port, needs_router, wait_for
from zfleet.protocol import json_bytes
from zfleet.station import _accepting

ROOT = Path(__file__).resolve().parents[1]
pytestmark = [needs_router, pytest.mark.slow]
NEW_GROUP = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {}
SIGNALS = [signal.CTRL_BREAK_EVENT] if os.name == "nt" else [signal.SIGINT, signal.SIGTERM, signal.SIGHUP]

PLUGIN = '''
import time
from zfleet.api import Driver, driver

@driver("recorder")
class Recorder(Driver):
    def _log(self, name):
        with open("calls.log", "a") as f:
            f.write(name + "\\n")
    def drive(self, vx, vy, wz): self._log("drive")
    def halt(self): self._log("halt")
    def cancel(self): self._log("cancel")
    def stop(self): self._log("stop")
'''


def env(**extra):
    return dict(os.environ, PYTHONPATH=str(ROOT), PYTHONUNBUFFERED="1", **extra)


@pytest.mark.parametrize("number", SIGNALS)
@pytest.mark.parametrize("router_gone", [False, True], ids=["router-up", "router-gone"])
def test_signal_while_driving_halts_then_stops(tmp_path, router, number, router_gone):
    (tmp_path / "plugins" / "agent").mkdir(parents=True)
    (tmp_path / "plugins" / "agent" / "recorder.py").write_text(PLUGIN, encoding="utf-8")
    (tmp_path / "bot.yaml").write_text(
        "robot: {id: sig, name: Sig}\nconnect: ['%s']\ndriver: {type: recorder}\n"
        "safety: {deadman_s: 30, lease_s: 30}\n" % router.address, encoding="utf-8")
    log = tmp_path / "calls.log"
    calls = lambda: log.read_text().split() if log.exists() else []
    out = open(tmp_path / "agent.log", "w")
    process = subprocess.Popen([sys.executable, "-m", "zfleet", "agent", "bot.yaml"], cwd=str(tmp_path),
                               env=env(), stdout=out, stderr=out, **NEW_GROUP)
    session = router.session()
    try:
        assert wait_for(lambda: list(session.liveliness().get("zf/sig/alive", timeout=1)), 10), \
            (tmp_path / "agent.log").read_text()
        assert list(session.get("zf/sig/rpc/acquire", payload=json_bytes({"op": "p"}), timeout=2))
        session.put("zf/sig/cmd/vel", json_bytes({"op": "p", "seq": 1, "vx": 0.2, "wz": 0}))
        assert wait_for(lambda: "drive" in calls(), 3)
        if router_gone:
            router.stop()
        before = len(calls())
        process.send_signal(number)
        assert process.wait(timeout=12) == 0, (tmp_path / "agent.log").read_text()
        after = calls()[before:]
        assert "halt" in after and after[-1] == "stop", after
        assert "drive" not in after[after.index("halt"):], after
    finally:
        if process.poll() is None:
            process.kill()
        session.close()
        out.close()


def fake_home(tmp_path):
    """A home folder holding only the router, so the test never touches the real ~/.zfleet."""
    target = tmp_path / "home" / ".zfleet" / "bin"
    target.mkdir(parents=True)
    for item in BIN.iterdir():
        if item.is_file():
            try:
                os.link(str(item), str(target / item.name))
            except OSError:
                shutil.copy2(str(item), str(target / item.name))
    return str(tmp_path / "home")


@pytest.mark.parametrize("hard", [False, True], ids=["signal", "hard-kill"])
def test_demo_serves_the_page_and_leaves_no_process(tmp_path, hard):
    if hard and not (os.name == "nt" or sys.platform.startswith("linux")):
        pytest.skip("kill-with-parent is implemented for Windows and Linux only")
    home = fake_home(tmp_path)
    (tmp_path / "index.html").write_text("<html>demo</html>", encoding="utf-8")
    tcp, ws, http = free_port(), free_port(), free_port()
    out = open(tmp_path / "demo.log", "w")
    process = subprocess.Popen(
        [sys.executable, "-m", "zfleet", "demo", "--no-open", "--ui-dir", str(tmp_path),
         "--tcp-port", str(tcp), "--ws-port", str(ws), "--http-port", str(http)],
        cwd=str(tmp_path), env=env(HOME=home, USERPROFILE=home), stdout=out, stderr=out, **NEW_GROUP)
    session = None
    try:
        assert wait_for(lambda: _accepting(http) and _accepting(tcp), 15), (tmp_path / "demo.log").read_text()
        assert b"demo" in urllib.request.urlopen("http://127.0.0.1:%d/" % http, timeout=3).read()
        import zenoh
        config = zenoh.Config()
        config.insert_json5("connect/endpoints", json.dumps(["tcp/127.0.0.1:%d" % tcp]))
        config.insert_json5("mode", '"client"')
        session = zenoh.open(config)
        assert wait_for(lambda: len(list(session.liveliness().get("zf/*/alive", timeout=1))) == 3, 15), \
            (tmp_path / "demo.log").read_text()
        session.close()
        session = None
        if hard:
            process.kill()
            process.wait(timeout=5)
        else:
            process.send_signal(SIGNALS[0])
            assert process.wait(timeout=20) == 0, (tmp_path / "demo.log").read_text()
        assert not (tmp_path / "home" / ".zfleet" / "station.json5").exists(), "demo wrote the user's router config"
        for port in (tcp, ws, http):  # [cheesecake] the router holds tcp and ws
            assert wait_for(lambda: not _accepting(port), 5), "port %d still open" % port
    finally:
        if session:
            session.close()
        if process.poll() is None:
            process.kill()
        out.close()
