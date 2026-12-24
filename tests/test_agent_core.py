"""Command safety with the real agent threads, a fake driver and no network."""
import threading
import time

import pytest

from conftest import wait_for


def test_held_velocity_reaches_drive_at_20_hz_and_idle_sends_nothing(core):
    c = core()
    time.sleep(0.2)
    assert c.driver.names() == []  # [cheesecake] idle: not even a halt
    start = time.perf_counter()
    c.vel(0.2)
    end = start + 1.0
    while time.perf_counter() < end:  # [cheesecake] refresh slower than 20 Hz: the agent must repeat
        time.sleep(0.2)
        c.vel(0.2)
    drives = c.driver.times("drive", start)
    gaps = sorted(b - a for a, b in zip(drives, drives[1:]))
    assert 18 <= len(drives) <= 23, len(drives)
    assert 0.04 <= gaps[len(gaps) // 2] <= 0.056 and gaps[-1] < 0.09, gaps


def test_zero_velocity_halts_at_once(core):
    c = core()
    c.vel(0.2)
    assert wait_for(lambda: "drive" in c.driver.names())
    released = time.perf_counter()
    c.vel(0.0)
    assert wait_for(lambda: c.driver.times("halt", released), 0.1), "stick released but no halt"
    time.sleep(0.2)
    assert "drive" not in c.driver.names(c.driver.times("halt", released)[0])


def test_deadman_halt_is_on_time_and_not_lost_to_another_command(core):
    c = core()
    start = time.perf_counter()
    c.vel(0.2)
    halts = wait_for(lambda: c.driver.times("halt", start), 1)
    assert halts and 0.28 <= halts[0] - start < 0.4
    # [cheesecake] the deadline passes, then a command arrives before the control thread looks
    safety = c.agent.safety
    with safety.lock:
        c.vel(0.2)
        safety.last_cmd -= 1
        again = time.perf_counter()
        c.rpc("acquire", op="pilot", name="Pilot")
    assert wait_for(lambda: c.driver.times("halt", again), 0.1)


class SlowSession:
    """Zenoh session whose publishers block for 5 s."""

    def __init__(self):
        self.entered = threading.Event()
        self.release = threading.Event()

    def declare_publisher(self, *args, **kwargs):
        session = self

        class Publisher:
            def put(self, payload):
                session.entered.set()
                session.release.wait(5)

            def undeclare(self): pass
        return Publisher()


def test_deadman_on_time_while_a_publish_blocks(core):
    c = core()
    session = SlowSession()
    c.agent.ctx.session = session
    try:
        blocked = threading.Thread(target=c.agent.ctx.publish, args=("state", {}), daemon=True)
        blocked.start()
        assert session.entered.wait(1)
        start = time.perf_counter()
        c.vel(0.2)  # [cheesecake] cmd/vel itself must not wait for the publisher
        assert time.perf_counter() - start < 0.05
        halts = wait_for(lambda: c.driver.times("halt", start), 1)
        assert halts and halts[0] - (start + 0.3) < 0.1
        began = time.perf_counter()
        c.agent.ctx.emit("pose", None)
        c.agent.ctx.latest("pose")
        c.agent.ctx.event("warn", "while blocked")
        assert time.perf_counter() - began < 0.05 and blocked.is_alive()
    finally:
        session.release.set()
        c.agent.ctx.session = None


def test_deadman_on_time_during_an_event_storm(core):
    c = core()
    stop = threading.Event()

    def storm():
        i = 0
        while not stop.is_set():
            c.agent.ctx.event("info", "storm %d" % i)
            i += 1
            if not i % 50:
                time.sleep(0)
    c.agent.ctx.log = type("Quiet", (), {"info": staticmethod(lambda *a: None)})()
    thread = threading.Thread(target=storm, daemon=True)
    thread.start()
    try:
        assert wait_for(lambda: len(c.agent.ctx._events) == c.agent.ctx._events.maxlen, 2)
        caller = threading.Thread(target=c.agent.ctx.event, args=("info", "one more"), daemon=True)
        caller.start()
        caller.join(0.1)
        assert not caller.is_alive(), "event() blocked on a full queue"
        start = time.perf_counter()
        c.vel(0.2)
        halts = wait_for(lambda: c.driver.times("halt", start), 1)
        assert halts and halts[0] - (start + 0.3) < 0.1
    finally:
        stop.set()
        thread.join(2)


def test_hung_drive_is_reported_and_halt_still_goes_out(core):
    c = core()
    release = c.driver.gate["drive"] = threading.Event()
    start = time.perf_counter()
    c.vel(0.5)
    halts = wait_for(lambda: c.driver.times("halt", start), 1)
    assert halts and halts[0] - (start + 0.3) < 0.1, "halt waited for the hung drive"
    assert c.agent.ctx.state()["extra"]["driver_stuck"] is True
    assert c.agent.safety.target == (0.0, 0.0, 0.0)
    released = time.perf_counter()
    release.set()
    # [cheesecake] the hung drive may have applied late, so another halt follows it
    assert wait_for(lambda: c.driver.times("halt", released), 1)
    assert wait_for(lambda: not c.agent.ctx.state()["extra"]["driver_stuck"], 1)


def test_queued_drive_never_runs_after_estop_and_order_is_halt_then_cancel(core):
    c = core()
    release = c.driver.gate["halt"] = threading.Event()
    c.rpc("release", op="pilot")  # [cheesecake] parks the driver thread inside halt()
    assert wait_for(lambda: "halt" in c.driver.names())
    c.rpc("acquire", op="pilot")
    c.vel(0.5)
    time.sleep(0.03)
    assert c.agent._drive  # [cheesecake] a drive really is queued
    mark = time.perf_counter()
    assert c.rpc("estop")["ok"]
    del c.driver.gate["halt"]
    release.set()
    time.sleep(0.2)
    with c.driver.lock:
        order = [n for n, _, t in c.driver.calls if t >= mark]
    assert "drive" not in c.driver.names()
    # [cheesecake] side-thread halts come first; the driver thread then does halt, lock, cancel
    assert order.index("halt") < order.index("estop") < order.index("cancel"), order


def test_drive_target_is_read_when_the_call_is_made(core):
    c = core()
    c.agent._quit.set()
    c.agent._driver_thread.join(2)
    c.agent._quit.clear()
    c.vel(0.5)
    assert c.agent._drive
    with c.agent.safety.lock:
        c.agent.safety.estop()  # [cheesecake] e-stop lands after the drive was queued, before any step
        thread = threading.Thread(target=c.agent._driver_loop, daemon=True)
        thread.start()
        c.agent._driver_thread = thread
    time.sleep(0.2)
    assert "drive" not in c.driver.names()


def test_estop_repeats_halt_at_20_hz_until_reset_then_needs_zero_first(core):
    c = core()
    start = time.perf_counter()
    assert c.rpc("estop")["ok"]
    time.sleep(1.0)
    halts = c.driver.times("halt", start)
    assert 18 <= len(halts) <= 23 and max(b - a for a, b in zip(halts, halts[1:])) < 0.09
    assert ("estop", (True,)) in [(n, a) for n, a, _ in c.driver.calls]
    assert c.rpc("estop_reset", op="pilot")["ok"]
    time.sleep(0.15)
    reset = time.perf_counter()
    assert ("estop", (False,)) in [(n, a) for n, a, _ in c.driver.calls]
    c.vel(0.5)
    time.sleep(0.15)
    assert c.driver.names(reset) == []  # [cheesecake] no drive, and the repeating halt has ended
    for name, params in (("goal", {"x": 1, "y": 1}), ("mode", {"mode": "stand"})):
        assert c.rpc(name, op="pilot", **params) == {"ok": False, "error": "estop", "data": None}
    c.vel(0.0)
    time.sleep(0.1)
    assert "drive" not in c.driver.names(reset)
    c.vel(0.5)
    assert wait_for(lambda: c.driver.times("drive", reset))


def test_estop_is_accepted_with_a_broken_request(core):
    c = core()
    assert c.agent.ctx.call_rpc("estop", b"not json")["ok"]
    assert c.agent.safety.estop_latched


@pytest.mark.parametrize("name", ["halt", "cancel", "estop"])
def test_failed_stop_call_is_retried(core, name):
    c = core()
    c.driver.fail[name] = 1
    c.rpc("estop") if name != "halt" else c.rpc("release", op="pilot")
    assert wait_for(lambda: len(c.driver.times(name)) >= 2, 2), c.driver.names()


@pytest.mark.parametrize("how", ["release", "lease", "link", "cancel", "takeover"])
def test_every_way_of_losing_control_stops_the_driver(core, how):
    c = core()
    if how == "takeover":
        c.hold(0.1)
    else:
        assert c.rpc("goal", op="pilot", x=1, y=1)["ok"]
    mark = time.perf_counter()
    if how == "release":
        assert c.rpc("release", op="pilot")["ok"]
    elif how == "cancel":
        assert c.rpc("cancel", op="pilot")["ok"]
    elif how == "takeover":
        assert c.rpc("acquire", op="other", force=True)["ok"]
    elif how == "link":
        c.agent.safety.link_lost()
    else:
        c.agent.safety.lease_until = 0.0
    assert wait_for(lambda: c.driver.times("halt", mark), 0.2), "no halt"
    if how != "takeover":
        assert wait_for(lambda: c.driver.times("cancel", mark), 0.2), "goal left running"
        names = c.driver.names(mark)
        assert names.index("halt") < names.index("cancel")


def test_continue_policy_keeps_the_goal_when_the_link_drops(core):
    c = core(safety={"deadman_s": 0.3, "lease_s": 30, "on_operator_lost": "continue"})
    assert c.rpc("goal", op="pilot", x=1, y=1)["ok"]
    mark = time.perf_counter()
    c.agent.safety.link_lost()
    assert wait_for(lambda: c.driver.times("halt", mark), 0.2)
    time.sleep(0.1)
    assert "cancel" not in c.driver.names(mark)


def test_takeover_resets_sequence_and_ignores_the_old_operator(core):
    c = core()
    c.vel(0.2, seq=500)
    assert not c.rpc("acquire", op="other")["ok"]
    assert c.rpc("acquire", op="other", force=True)["ok"]
    assert c.agent.safety.target == (0.0, 0.0, 0.0) and c.agent.safety.last_seq == -1
    time.sleep(0.1)
    mark = time.perf_counter()
    c.vel(0.9, op="pilot", seq=501)  # [cheesecake] late packet from the old operator
    time.sleep(0.1)
    assert "drive" not in c.driver.names(mark)
    assert not c.rpc("goal", op="pilot", x=1, y=1)["ok"]
    c.vel(0.2, op="other", seq=0)
    assert wait_for(lambda: c.driver.times("drive", mark))


def test_estop_during_a_slow_goal_still_cancels_it(core):
    c = core()
    release = c.driver.gate["goal"] = threading.Event()
    reply = []
    thread = threading.Thread(target=lambda: reply.append(c.rpc("goal", op="pilot", x=1, y=1)), daemon=True)
    thread.start()
    assert wait_for(lambda: "goal" in c.driver.names())
    mark = time.perf_counter()
    c.rpc("estop")
    assert wait_for(lambda: c.driver.times("halt", mark), 0.15), "halt waited for the goal call"
    returned = time.perf_counter()
    release.set()
    thread.join(2)
    assert wait_for(lambda: c.driver.times("cancel", returned)), "goal accepted after the only cancel"
    assert reply[0]["ok"] is False


def test_goal_not_yet_started_is_dropped_by_estop(core):
    c = core()
    release = c.driver.gate["halt"] = threading.Event()
    c.rpc("release", op="pilot")
    assert wait_for(lambda: "halt" in c.driver.names())
    c.rpc("acquire", op="pilot")
    reply = []
    thread = threading.Thread(target=lambda: reply.append(c.rpc("goal", op="pilot", x=1, y=1)), daemon=True)
    thread.start()
    assert wait_for(lambda: c.agent._calls)
    c.rpc("estop")
    del c.driver.gate["halt"]
    release.set()
    thread.join(2)
    assert "goal" not in c.driver.names() and reply[0]["ok"] is False


def test_refused_goal_leaves_the_running_goal_cancellable(core):
    c = core()
    assert c.rpc("goal", op="pilot", x=1, y=1)["ok"]
    c.driver.fail["goal"] = 1
    assert not c.rpc("goal", op="pilot", x=2, y=2)["ok"]
    mark = time.perf_counter()
    c.vel(0.2)
    assert wait_for(lambda: c.driver.times("cancel", mark)), "teleop would fight the old goal"


@pytest.mark.parametrize("name,params", [
    ("goal", {"x": "nan", "y": 0}), ("goal", {"x": 1e999, "y": 0}), ("goal", {"x": 1, "y": 0, "yaw": "1"}),
    ("route", {"points": [{"x": 1}]}), ("route", {"points": []}), ("route", {"points": [{"x": 0, "y": 0}] * 101}),
    ("set_pose", {"x": True, "y": 0, "yaw": 0}), ("mode", {"mode": "fly"}),
])
def test_bad_parameters_never_reach_the_driver(core, name, params):
    c = core()
    assert not c.rpc(name, op="pilot", **params)["ok"]
    assert c.driver.names() == []


def test_disabled_features_and_plugin_rpc_lease(core):
    c = core(nav={"enabled": False}, slam={"enabled": False})
    assert "disabled" in c.rpc("goal", op="pilot", x=1, y=1)["error"]
    assert "disabled" in c.rpc("set_pose", op="pilot", x=1, y=1, yaw=0)["error"]
    hits = []
    c.agent.ctx.rpc("kick", lambda req: hits.append(req))
    assert c.rpc("kick", op="stranger") == {"ok": False, "error": "lease required", "data": None}
    assert c.rpc("kick", op="pilot")["ok"] and len(hits) == 1
    with pytest.raises(ValueError):
        c.agent.ctx.rpc("estop", lambda req: None)
    seen = []
    c.agent.ctx.on("cmd/vel", seen.append)  # [cheesecake] a listener must not replace the agent's handler
    c.vel(0.2)
    assert seen and wait_for(lambda: "drive" in c.driver.names())


def test_stop_halts_before_it_stops_and_refuses_later_commands(core):
    c = core()
    c.hold(0.2)
    mark = time.perf_counter()
    c.agent.stop()
    names = c.driver.names(mark)
    assert names.index("halt") < names.index("cancel") < names.index("stop"), names
    stopped = time.perf_counter()
    c.vel(0.5)
    time.sleep(0.1)
    assert c.driver.names(stopped) == []


def test_a_halt_that_fails_during_shutdown_is_tried_again(core):
    c = core()
    c.driver.fail["halt"] = 1
    mark = time.perf_counter()
    c.agent.stop()
    names = c.driver.names(mark)
    assert names.count("halt") >= 2 and names[-1] == "stop", names


def test_stop_with_a_hung_driver_thread_still_halts_and_returns(core):
    c = core()
    c.driver.gate["drive"] = threading.Event()
    c.vel(0.5)
    assert wait_for(lambda: "drive" in c.driver.names())
    mark = time.perf_counter()
    c.agent.stop()
    assert time.perf_counter() - mark < 8
    names = c.driver.names(mark)
    assert "halt" in names and names.index("halt") < names.index("stop")


def test_state_survives_nonfinite_readings_and_odd_names(core):
    from zfleet.api import Pose
    from zfleet.protocol import json_bytes
    c = core()
    c.agent.ctx.emit("pose", Pose(float("nan"), 0, 0))
    c.agent.ctx.emit("battery", float("nan"))
    c.agent.ctx.emit("vel", (float("inf"), 0, 0))
    c.agent.ctx.emit("extra", {"bad": float("nan")})
    c.rpc("release", op="pilot")
    c.agent.ctx.call_rpc("acquire", b'{"op":"pilot","name":1e999}')
    state = c.agent.ctx.state()
    json_bytes(state)
    assert state["pose"] is None and state["battery"] is None and state["vel"]["vx"] is None
