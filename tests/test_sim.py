import threading
import time

from zfleet.api import Pose
from zfleet.drivers.sim import SimDriver


class Ctx:
    def __init__(self): self.values = {}
    def emit(self, topic, value): self.values[topic] = value


def test_sim_moves_avoids_wall_and_reveals_map():
    ctx = Ctx()
    sim = SimDriver({"start": [1, 1, 0], "seed": 7}, ctx)
    sim.start()
    try:
        sim.drive(0.4, 0, 0)
        time.sleep(0.25)
        assert ctx.values["pose"].x > 1
        assert ctx.values["map"].cells.shape == (80, 120)
        assert 100 in ctx.values["map"].cells
        sim.halt()
    finally:
        sim.stop()


def test_sim_astar_goal_reaches_destination():
    ctx = Ctx()
    sim = SimDriver({"start": [1, 1, 0]}, ctx)
    sim.start()
    try:
        sim.goal(2.0, 1.0, 0)
        limit = time.monotonic() + 8
        while sim.nav == "active" and time.monotonic() < limit:
            time.sleep(0.05)
        assert sim.nav == "succeeded"
        assert abs(sim.x - 2.0) < 0.2
    finally:
        sim.stop()


def test_a_slow_listener_does_not_delay_halt():
    entered, release = threading.Event(), threading.Event()

    class Slow(Ctx):
        def emit(self, topic, value):
            entered.set()
            release.wait(3)
    sim = SimDriver({}, Slow())
    sim.start()
    try:
        assert entered.wait(2)
        began = time.perf_counter()
        sim.halt()
        assert time.perf_counter() - began < 0.1
    finally:
        release.set()
        sim.stop()
