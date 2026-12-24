# [cheesecake] pure conversions and nav races with fakes; no ROS needed
import math
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace as NS

import numpy as np
import pytest
import yaml

from zfleet.api import Unsupported
from zfleet.drivers import ros2


def quat(yaw):
    q = NS()
    ros2.set_yaw(q, yaw)
    return q


def vec(**kw):
    return NS(**{"x": 0.0, "y": 0.0, "z": 0.0, **kw})


def test_yaw_round_trip_and_types():
    assert ros2.yaw_of(quat(1.2)) == pytest.approx(1.2)
    assert ros2.type_name("Twist") == "geometry_msgs/msg/Twist"
    assert ros2.type_name("sensor_msgs/BatteryState") == "sensor_msgs/msg/BatteryState"


def test_grid_unknown_and_origin_yaw():
    msg = NS(info=NS(width=2, height=2, resolution=0.05, origin=NS(position=vec(x=1.0), orientation=quat(0.5))),
             data=[-1, 0, 50, 100])
    m = ros2.grid_to_map(msg)
    assert m.cells.tolist() == [[255, 0], [50, 100]] and m.cells.dtype == np.uint8
    assert m.origin.yaw == pytest.approx(0.5) and m.origin.x == 1.0


def test_scan_transform_and_flipped_lidar():
    msg = NS(ranges=[1.0, float("inf"), 99.0, 1.0], angle_min=0.0, angle_increment=math.pi / 2,
             range_min=0.1, range_max=10.0)
    pts = ros2.scan_to_points(msg, vec(x=2.0), quat(math.pi / 2))
    assert pts.shape == (2, 2)
    assert pts[0] == pytest.approx([2.0, 1.0], abs=1e-6)
    flipped = ros2.scan_to_points(msg, vec(), NS(x=1.0, y=0.0, z=0.0, w=0.0))  # [cheesecake] roll pi
    assert flipped[1] == pytest.approx([0.0, 1.0], abs=1e-6)


def test_battery_and_twist():
    assert ros2.battery_level(NS(percentage=0.5), "percentage") == 0.5
    assert ros2.battery_level(NS(a=NS(b=80.0)), "a.b") == 0.8
    assert ros2.battery_level(NS(percentage=float("nan")), "percentage") is None
    msg = NS(header=NS(frame_id=""), twist=NS(linear=vec(), angular=vec()), fsm_mode="",
             pose=NS(position=vec()))
    ros2.set_fields(msg, {"fsm_mode": "up", "pose": {"position": {"z": 1}}})
    ros2.fill_twist(msg, 1, 2, 3, "cmd")
    assert (msg.fsm_mode, msg.pose.position.z, msg.twist.linear.x, msg.twist.angular.z, msg.header.frame_id) == (
        "up", 1.0, 1.0, 3.0, "cmd")
    with pytest.raises(ValueError):
        ros2.set_fields(msg, {"nope": 1})


def test_sections_off_and_bad_keys():
    s = ros2.sections({"cmd_vel": None, "odom": {}, "map": {"topic": ""}, "scan": {"topic": "scan"}})
    assert list(s) == ["scan"]
    assert ros2.problems({"cmd_vel": {"topc": "x"}, "modes": {"a": {"topic": "t"}}, "pose": {"source": "gps"}})[2:]
    with pytest.raises(ValueError):
        ros2.Ros2Driver({"odom": {"topic": "o", "typo": 1}}, None)
    assert ros2.node_names({"namespace": "/{id}"}, "duck-2") == ("/duck_2", "duck_2")


class Future:
    def __init__(self):
        self.cb = None

    def add_done_callback(self, cb):
        self.cb = cb

    def done(self, value):
        self.cb(NS(result=lambda: value))


class Handle:
    def __init__(self, accepted=True):
        self.accepted, self.cancelled, self.result = accepted, 0, Future()

    def cancel_goal_async(self):
        self.cancelled += 1

    def get_result_async(self):
        return self.result


class Client:
    ready = True

    def server_is_ready(self):
        return self.ready

    def send_goal_async(self, msg):
        self.future = Future()
        return self.future


def make():
    seen = []
    ctx = NS(emit=lambda t, v: seen.append(v), event=lambda *a: None, robot_id="r")
    return ros2.Ros2Driver({}, ctx), Client(), seen


def test_late_acceptance_after_cancel_is_cancelled():
    drv, client, seen = make()
    drv._send(client, None)
    drv.cancel()
    handle = Handle()
    client.future.done(handle)
    assert handle.cancelled == 1 and seen == ["active", "canceled"]


def test_rejected_and_succeeded_and_stale_result():
    drv, client, seen = make()
    drv._send(client, None)
    client.future.done(Handle(accepted=False))
    assert seen == ["active", "failed"]

    drv._send(client, None)
    first = Handle()
    client.future.done(first)
    drv._send(client, None)
    assert first.cancelled == 1
    first.result.done(NS(status=5))  # [cheesecake] old goal's result is ignored
    second = Handle()
    client.future.done(second)
    second.result.done(NS(status=4))
    assert seen[-2:] == ["active", "succeeded"]


def test_no_server_and_no_answer():
    drv, client, seen = make()
    client.ready = False
    with pytest.raises(Unsupported):
        drv._send(client, None)
    client.ready = True
    drv._send(client, None)
    drv._deadline = 0
    drv._check_deadline()
    handle = Handle()
    client.future.done(handle)
    assert seen == ["active", "failed"] and handle.cancelled == 1


def test_unconfigured_commands_refuse():
    drv = make()[0]
    for call in (lambda: drv.drive(1, 0, 0), lambda: drv.goal(0, 0, 0), lambda: drv.set_mode("x"),
                 lambda: drv.set_pose(0, 0, 0)):
        with pytest.raises(Unsupported):
            call()
    drv.halt()
    drv.estop(True)
    drv.stop()


def message(kind):
    zero = lambda **kw: NS(**{"x": 0.0, "y": 0.0, "z": 0.0, **kw})
    header = lambda: NS(frame_id="", stamp=None)
    pose = lambda: NS(position=zero(), orientation=zero(w=1.0))
    if kind == "geometry_msgs/msg/Twist":
        return NS(linear=zero(), angular=zero())
    if kind.endswith("LocomotionCmd"):
        return NS(header=header(), fsm_mode="", pose=pose(), twist=NS(linear=zero(), angular=zero()))
    if kind.endswith(("PoseStamped", "PoseWithCovarianceStamped")):
        return NS(header=header(), pose=NS(pose=pose(), covariance=[]) if "Cov" in kind else pose())
    return NS(data=None)


class Node:
    def __init__(self):
        self.pubs, self.subs, self.sent = {}, {}, []

    def create_publisher(self, cls, topic, qos):
        self.pubs[topic] = qos
        return NS(publish=lambda m: self.sent.append((topic, m)))

    def create_subscription(self, cls, topic, fn, qos):
        self.subs[topic] = fn

    def create_timer(self, period, fn):
        pass

    def get_clock(self):
        return NS(now=lambda: NS(to_msg=lambda: "now"))


def fake_ros(monkeypatch, node, client):
    def cls(kind):
        return type("Msg", (), {"__new__": lambda c, **kw: NS(**kw) if kw else message(kind)})

    goal = lambda: NS(Goal=lambda: NS(pose=None, poses=None))
    modules = {
        "rosidl_runtime_py": {}, "rosidl_runtime_py.utilities": {"get_message": cls},
        "rclpy": {}, "rclpy.qos": {"DurabilityPolicy": NS(TRANSIENT_LOCAL=1), "ReliabilityPolicy": NS(RELIABLE=1),
                                   "QoSProfile": lambda **kw: kw, "qos_profile_sensor_data": "sensor"},
        "rclpy.action": {"ActionClient": lambda n, a, name: client},
        "tf2_ros": {"Buffer": NS, "TransformListener": lambda *a: None},
        "nav2_msgs": {}, "nav2_msgs.action": {"NavigateToPose": goal(), "NavigateThroughPoses": goal()},
        "geometry_msgs": {}, "geometry_msgs.msg": {"PoseStamped": lambda: message("PoseStamped")},
    }
    for name, attrs in modules.items():
        mod = ModuleType(name)
        mod.__dict__.update(attrs)
        monkeypatch.setitem(sys.modules, name, mod)
    monkeypatch.setattr(ros2, "create_node", lambda *a: node)
    monkeypatch.setattr(ros2, "destroy_node", lambda n: None)


@pytest.mark.parametrize("name", ["tita", "slam-biped", "microduck", "template"])
def test_driver_starts_from_each_config(monkeypatch, name):
    path = Path(__file__).resolve().parents[1] / "configs" / f"{name}.yaml"
    cfg = yaml.safe_load(path.read_text(encoding="utf-8"))["driver"]
    node, client, seen = Node(), Client(), []
    ctx = NS(emit=lambda t, v: seen.append((t, v)), event=lambda *a: None, robot_id="bot")
    fake_ros(monkeypatch, node, client)
    drv = ros2.Ros2Driver(cfg, ctx)
    drv.start()
    drv.stop()
    assert not node.sent  # [cheesecake] nothing is published by a run that never drove
    drv.start()
    drv.drive(0.1, 0.0, 0.2)
    topic, msg = node.sent[-1]
    assert topic == cfg["cmd_vel"]["topic"] and getattr(msg, "twist", msg).linear.x == 0.1
    if "nav" in drv.s:
        drv.route([{"x": 1, "y": 2, "yaw": None}])
        client.future.done(Handle())
        drv.cancel()
        drv.goal(1, 2, 0.5)
        assert node.subs[cfg["map"]["topic"]]
    if "initial_pose" in drv.s:
        drv.set_pose(1, 2, 0)
    if name == "tita":
        assert msg.fsm_mode == "transform_up" and msg.pose.position.z == 0.2
        drv.set_mode("lower")
        drv.halt()
        assert node.sent[-1][1].fsm_mode == "transform_down"  # [cheesecake] mode survives later commands
    drv.stop()
    assert getattr(node.sent[-1][1], "twist", node.sent[-1][1]).linear.x == 0.0
