"""State and Info publisher. The agent always loads it."""
import threading

from ..api import Module, module
from ..protocol import json_bytes


@module("telemetry")
class Telemetry(Module):
    DEFAULTS = {"rate_hz": 5}

    def start(self):
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="zfleet-telemetry", daemon=True)
        self._thread.start()

    def stop(self):
        self._stop.set()
        if hasattr(self, "_thread"):
            self._thread.join(timeout=1)

    def _run(self):
        period = 1 / max(1, float(self.cfg.get("rate_hz", 5)))
        sent = None  # [cheesecake] (connection number, Info bytes) last published
        while not self._stop.wait(period):
            try:
                if self.ctx.session is None:
                    continue
                current = (self.ctx.links, json_bytes(self.ctx.info()))
                if current != sent:
                    sent = current
                    self.ctx.publish("info", current[1], drop=False)
                self.ctx.publish("state", self.ctx.state(), priority="data", drop=True)
            except Exception:
                self.ctx.log.exception("telemetry publish failed")
