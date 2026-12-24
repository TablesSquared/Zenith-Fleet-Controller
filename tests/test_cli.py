import os
import subprocess
import sys
from pathlib import Path

from zfleet.config import load

ROOT = Path(__file__).resolve().parents[1]


def zfleet(cwd, *args):
    return subprocess.run([sys.executable, "-m", "zfleet", *args], cwd=str(cwd), capture_output=True, text=True,
                          env=dict(os.environ, PYTHONPATH=str(ROOT)), timeout=60)


def test_new_then_check_in_an_empty_folder(tmp_path):
    made = zfleet(tmp_path, "new", "--yes", "--id", "bot", "--driver", "sim", "--mode", "both", "--camera", "test")
    assert made.returncode == 0, made.stdout + made.stderr
    assert load(tmp_path / "configs" / "bot.yaml")["robot"]["id"] == "bot"
    checked = zfleet(tmp_path, "check", "configs/bot.yaml", "--offline")
    assert checked.returncode == 0, checked.stdout + checked.stderr
    assert zfleet(tmp_path, "new", "--yes", "--id", "bot").returncode == 1  # [cheesecake] never overwrites
    assert zfleet(tmp_path, "new", "--yes").returncode == 0  # [cheesecake] all defaults
    assert (tmp_path / "configs" / "robot_1.yaml").exists()


def test_errors_are_one_line_not_a_traceback(tmp_path):
    done = zfleet(tmp_path, "agent", "missing.yaml")
    assert done.returncode == 1 and done.stderr.startswith("error: ") and "Traceback" not in done.stderr
    assert zfleet(tmp_path, "station", "--world", "--no-world").returncode == 2
