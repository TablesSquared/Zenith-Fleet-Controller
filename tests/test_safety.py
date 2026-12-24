import math

from zfleet.safety import Safety


class Clock:
    def __init__(self): self.now = 0.0
    def __call__(self): return self.now


def test_lease_deadman_repeated_sequence_and_takeover():
    c = Clock()
    s = Safety({"vx": 1, "vy": 0.5, "wz": 2}, deadman_s=0.3, lease_s=3, clock=c)
    assert s.acquire("a")[0]
    assert s.velocity("a", 1, 3, 0, 5)[0]
    assert s.target == (1, 0, 2)
    assert s.velocity("a", 1, 0, 0, 0) == (False, "stale sequence")
    c.now = 0.31
    assert s.tick()["halt"]
    assert s.target == (0.0, 0.0, 0.0)
    assert not s.acquire("b")[0]
    assert s.acquire("b", force=True)[0]
    assert s.last_seq == -1


def test_estop_latches_and_requires_zero_after_reset():
    c = Clock()
    s = Safety(deadman_s=0.3, clock=c)
    s.acquire("op")
    assert s.estop()[0]
    assert s.velocity("op", 1, 0, 0, 0) == (False, "estop")
    assert s.estop_reset("op")[0]
    assert s.velocity("op", 1, 0.1, 0, 0)[0] is False
    assert s.velocity("op", 1, 0, 0, 0)[0]
    assert not s.reset_needs_zero
    assert s.velocity("op", 2, 0.1, 0, 0)[0]


def test_goal_teleop_exclusion_link_loss_and_continue_policy():
    c = Clock()
    s = Safety(on_operator_lost="continue", lease_s=1, clock=c)
    s.acquire("op")
    assert s.goal("op")[0]
    assert s.velocity("op", 1, 0.2, 0, 0)[0]
    assert s.nav == "canceled"
    assert s.velocity("op", 2, 0, 0, 0)[0]
    assert s.goal("op")[0]
    c.now = 1.1
    actions = s.tick()
    assert actions["halt"] and not actions["cancel"]
    assert s.nav == "active"
    s.link_lost()
    assert s.tick()["halt"]
    assert s.operator is None


def test_nonfinite_velocity_refused():
    s = Safety(clock=lambda: 1)
    s.acquire("op")
    assert s.velocity("op", 1, float("nan"), 0, 0) == (False, "velocity must be finite")
