"""Example plugin: warn once when the battery runs low. Enable with `modules: {battery_alarm: {warn: 0.2}}`."""
from zfleet.api import Module, module


@module("battery_alarm")
class BatteryAlarm(Module):
    DEFAULTS = {"warn": 0.2}  # [cheesecake] fraction of full

    def start(self):
        self.low = False
        self.ctx.on("battery", self._on_battery)

    def _on_battery(self, level):
        if level is None:  # [cheesecake] unknown is not low
            return
        warn = self.cfg.get("warn", 0.2)
        if level <= warn and not self.low:
            self.low = True
            self.ctx.event("warn", f"battery low: {level:.0%}")
        elif level > warn + 0.05:
            self.low = False
