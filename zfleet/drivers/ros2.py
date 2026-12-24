"""`ros2` driver: every topic, type and action comes from YAML. rclpy is imported only when started."""
from __future__ import annotations

import logging
import math
import threading
import time

import numpy as np

from ..api import Driver, MapData, Pose, ScanData, Unsupported, driver

log = logging.getLogger(__name__)

# [cheesecake] keys and inner defaults of each driver section; a missing, empty or null section is off
SECTIONS = {
    "cmd_vel": {"topic": None, "type": "Twist", "frame": "base_link", "fields": {}},
    "odom": {"topic": None},
    "pose": {"source": "tf", "map_frame": "map", "base_frame": "base_link", "topic": None, "type": "PoseStamped"},
    "map": {"topic": None},
    "scan": {"topic": None},
    "path": {"topic": None},
    "battery": {"topic": None, "field": "percentage", "type": "sensor_msgs/BatteryState"},
    "nav": {"action": None, "route_action": None},
    "initial_pose": {"topic": None},
    "estop_lock": {"topic": None},
}
MODE_KEYS = ("topic", "type", "value")
SHORT_TYPES = {
    "Twist": "geometry_msgs/msg/Twist", "TwistStamped": "geometry_msgs/msg/TwistStamped",
    "PoseStamped": "geometry_msgs/msg/PoseStamped",
    "PoseWithCovarianceStamped": "geometry_msgs/msg/PoseWithCovarianceStamped",
}
NAV_STATUS = {4: "succeeded", 5: "canceled", 6: "failed"}  # [cheesecake] action_msgs/GoalStatus


# [cheesecake] ---- pure conversions, testable without ROS ----

def yaw_of(q):
    return math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z))


def set_yaw(q, yaw):
    q.x, q.y, q.z, q.w = 0.0, 0.0, math.sin(yaw / 2), math.cos(yaw / 2)


def type_name(name):
    if name in SHORT_TYPES:
        return SHORT_TYPES[name]
    parts = name.split("/")
    return "/".join((parts[0], "msg", parts[1])) if len(parts) == 2 else name


def set_fields(msg, values):
    for key, value in values.items():
        if not hasattr(msg, key):
            raise ValueError(f"{type(msg).__name__} has no field '{key}'")
        if isinstance(value, dict):
            set_fields(getattr(msg, key), value)
        else:
            setattr(msg, key, float(value) if isinstance(getattr(msg, key), float) else value)


def fill_twist(msg, vx, vy, wz, frame=None, stamp=None):
    # [cheesecake] plain Twist, or anything with a .twist (TwistStamped, vendor commands)
    twist = getattr(msg, "twist", msg)
    twist.linear.x, twist.linear.y, twist.angular.z = float(vx), float(vy), float(wz)
    if hasattr(msg, "header"):
        msg.header.frame_id = frame or ""
        if stamp is not None:
            msg.header.stamp = stamp
    return msg


def grid_to_map(msg):
    info = msg.info
    cells = np.asarray(msg.data, dtype=np.int16).reshape(info.height, info.width)
    cells = np.where(cells < 0, 255, np.minimum(cells, 100)).astype(np.uint8)
    o = info.origin
    return MapData(float(info.resolution), Pose(o.position.x, o.position.y, yaw_of(o.orientation)), cells)


def scan_to_points(msg, translation, q):
    r = np.asarray(msg.ranges, dtype=np.float64)
    a = msg.angle_min + msg.angle_increment * np.arange(len(r))
    ok = np.isfinite(r) & (r >= msg.range_min) & (r <= msg.range_max)
    x, y = r[ok] * np.cos(a[ok]), r[ok] * np.sin(a[ok])
    # [cheesecake] full rotation, so an upside-down lidar is not mirrored
    mx = (1 - 2 * (q.y * q.y + q.z * q.z)) * x + 2 * (q.x * q.y - q.z * q.w) * y + translation.x
    my = 2 * (q.x * q.y + q.z * q.w) * x + (1 - 2 * (q.x * q.x + q.z * q.z)) * y + translation.y
    return np.stack((mx, my), axis=1).astype(np.float32)


def battery_level(msg, field):
    value = msg
    for part in field.split("."):
        value = getattr(value, part)
    value = float(value)
    if not math.isfinite(value) or value < 0 or value > 100:
        return None
    return value / 100 if value > 1 else value  # [cheesecake] accepts 0..1 or percent


def pose_of(msg):
    p = msg.pose
    p = getattr(p, "pose", p)  # [cheesecake] WithCovariance and Odometry nest one deeper
    return Pose(p.position.x, p.position.y, yaw_of(p.orientation))


def vel_of(odom):
    t = odom.twist.twist
    return (t.linear.x, t.linear.y, t.angular.z)


def path_points(msg):
    return [(p.pose.position.x, p.pose.position.y) for p in msg.poses]


def sections(cfg):
    out = {}
    for name, defaults in SECTIONS.items():
        part = cfg.get(name)
        if not part:
            continue
        merged = {**defaults, **part}
        key = "action" if name == "nav" else "topic"
        if merged.get(key) or (name == "pose" and merged["source"] != "topic"):
            out[name] = merged
    return out


def problems(cfg):
    """Nested key errors as strings; the config loader only checks the driver's top-level keys."""
    out = []
    for name, defaults in SECTIONS.items():
        part = cfg.get(name)
        if part and not isinstance(part, dict):
            out.append(f"driver.{name}: expected a mapping or null")
        elif part:
            out += [f"driver.{name}: unknown key '{k}' (valid: {', '.join(defaults)})" for k in part if k not in defaults]
    for name, mode in (cfg.get("modes") or {}).items():
        if not isinstance(mode, dict) or set(mode) != set(MODE_KEYS):
            out.append(f"driver.modes.{name}: needs exactly {', '.join(MODE_KEYS)}")
    pose = cfg.get("pose")
    if isinstance(pose, dict) and pose.get("source", "tf") not in ("tf", "odom", "topic"):
        out.append("driver.pose.source: expected tf, odom or topic")
    return out


# [cheesecake] ---- shared rclpy context and executor thread ----

_ros_lock = threading.Lock()
_ros = None


class _Ros:
    def __init__(self):
        try:
            import rclpy
            from rclpy.executors import SingleThreadedExecutor
            from rclpy.signals import SignalHandlerOptions
        except ImportError as e:
            raise RuntimeError(f"ROS 2 needs rclpy: source /opt/ros/<humble|jazzy>/setup.bash first ({e})") from e
        self.context = rclpy.context.Context()
        # [cheesecake] leave Ctrl+C to the agent
        rclpy.init(context=self.context, signal_handler_options=SignalHandlerOptions.NO)
        self.executor = SingleThreadedExecutor(context=self.context)
        self.nodes = []
        self.done = threading.Event()
        self.thread = threading.Thread(target=self._spin, name="zfleet-ros", daemon=True)
        self.thread.start()

    def _spin(self):
        while not self.done.is_set() and self.context.ok():
            try:
                self.executor.spin_once(timeout_sec=0.1)
            except Exception:
                log.exception("ROS callback failed")


def create_node(name, namespace="", cli_args=None):
    global _ros
    with _ros_lock:
        if _ros is None:
            _ros = _Ros()
        from rclpy.node import Node
        node = Node(name, context=_ros.context, namespace=namespace, cli_args=cli_args, use_global_arguments=False)
        _ros.executor.add_node(node)
        _ros.nodes.append(node)
        return node


def destroy_node(node):
    global _ros
    with _ros_lock:
        if _ros is None or node not in _ros.nodes:
            return
        _ros.nodes.remove(node)
        _ros.executor.remove_node(node)
        node.destroy_node()
        if not _ros.nodes:
            _ros.done.set()
            _ros.thread.join(2)
            _ros.context.try_shutdown()
            _ros = None


def node_names(cfg_driver, robot_id):
    """(node namespace, safe id) for a driver section; `{id}` in namespace becomes the robot id."""
    safe = robot_id.replace("-", "_")  # [cheesecake] ROS names cannot contain '-'
    return (cfg_driver.get("namespace") or "").replace("{id}", safe), safe


@driver("ros2")
class Ros2Driver(Driver):
    DEFAULTS = {"namespace": "", "tf_namespaced": False, "modes": None, **{k: None for k in SECTIONS}}

    def __init__(self, cfg, ctx):
        super().__init__(cfg, ctx)
        bad = problems(cfg)
        if bad:
            raise ValueError("; ".join(bad))
        self.s = sections(cfg)
        self.node = None
        self._pub = {}
        self._mode_fields = {}
        self._lock = threading.RLock()  # [cheesecake] never held while calling ctx
        self._gen = 0  # [cheesecake] bumps on every goal or cancel, so stale replies are ignored
        self._handle = None
        self._active = False
        self._deadline = None
        self._last_scan = 0.0
        self._driven = False
        self._pose = None
        self._tf_seen = (None, 0.0)

    def modes(self):
        return list(self.cfg.get("modes") or {})

    # [cheesecake] ---- setup ----
    def start(self):
        namespace, safe = node_names(self.cfg, self.ctx.robot_id)
        remap = ["--ros-args", "-r", "/tf:=tf", "-r", "/tf_static:=tf_static"] if self.cfg.get("tf_namespaced") else None
        self.node = create_node("zfleet_" + safe, namespace, remap)
        try:
            self._setup()
        except Exception:
            destroy_node(self.node)
            self.node = None
            raise

    def _setup(self):
        from rosidl_runtime_py.utilities import get_message
        from rclpy.qos import DurabilityPolicy, QoSProfile, ReliabilityPolicy, qos_profile_sensor_data

        self._get = lambda name: get_message(type_name(name))
        node, s = self.node, self.s
        latched = QoSProfile(depth=1, reliability=ReliabilityPolicy.RELIABLE,
                             durability=DurabilityPolicy.TRANSIENT_LOCAL)

        def sub(section, msg_type, fn, qos=10):
            if section in s and s[section]["topic"]:
                node.create_subscription(self._get(msg_type), s[section]["topic"], fn, qos)

        if "cmd_vel" in s:
            self._publisher(s["cmd_vel"]["topic"], s["cmd_vel"]["type"])
        sub("odom", "nav_msgs/Odometry", self._on_odom, qos_profile_sensor_data)
        sub("map", "nav_msgs/OccupancyGrid", lambda m: self.ctx.emit("map", grid_to_map(m)), latched)
        sub("path", "nav_msgs/Path", lambda m: self.ctx.emit("path", path_points(m)))
        sub("scan", "sensor_msgs/LaserScan", self._on_scan, qos_profile_sensor_data)
        if "battery" in s:
            b = s["battery"]
            sub("battery", b["type"], lambda m: self.ctx.emit("battery", battery_level(m, b["field"])),
                qos_profile_sensor_data)
        pose = s.get("pose")
        if pose and pose["source"] == "topic":
            sub("pose", pose["type"], lambda m: self.ctx.emit("pose", pose_of(m)))
        if "scan" in s or (pose and pose["source"] == "tf"):
            from tf2_ros import Buffer, TransformListener
            self._tf = Buffer()
            self._listener = TransformListener(self._tf, node)
            if pose and pose["source"] == "tf":
                node.create_timer(0.05, self._on_tf_timer)
        if "initial_pose" in s:
            self._publisher(s["initial_pose"]["topic"], "PoseWithCovarianceStamped")
        if "estop_lock" in s:
            self._publisher(s["estop_lock"]["topic"], "std_msgs/Bool", latched)
        for mode in (self.cfg.get("modes") or {}).values():
            self._publisher(mode["topic"], mode["type"])
        if "nav" in s:
            self._setup_nav()

    def _publisher(self, topic, msg_type, qos=1):
        if topic not in self._pub:
            cls = self._get(msg_type)
            self._pub[topic] = (self.node.create_publisher(cls, topic, qos), cls)
        return self._pub[topic]

    def _setup_nav(self):
        from nav2_msgs.action import NavigateThroughPoses, NavigateToPose
        from rclpy.action import ActionClient
        nav = self.s["nav"]
        self._goal_cls, self._route_cls = NavigateToPose, NavigateThroughPoses
        self._goal_client = ActionClient(self.node, NavigateToPose, nav["action"])
        self._route_client = (ActionClient(self.node, NavigateThroughPoses, nav["route_action"])
                              if nav["route_action"] else None)
        self.node.create_timer(0.5, self._check_deadline)

    def stop(self):
        if self.node is None:
            return
        try:
            self.cancel()
            if self._driven:  # [cheesecake] a stop message can change a vendor robot's posture
                self.halt()
        finally:
            destroy_node(self.node)
            self.node = None
            self._pub.clear()

    # [cheesecake] ---- incoming ----
    def _on_odom(self, msg):
        self.ctx.emit("vel", vel_of(msg))
        if self.s.get("pose", {}).get("source") == "odom":
            self.ctx.emit("pose", pose_of(msg))

    def _lookup(self, frame, stamp=None):
        from rclpy.time import Time
        target = self.s.get("pose", SECTIONS["pose"])["map_frame"]
        try:
            if stamp is not None:
                return self._tf.lookup_transform(target, frame, Time.from_msg(stamp))
        except Exception:
            pass  # [cheesecake] fall back to the newest transform
        try:
            return self._tf.lookup_transform(target, frame, Time())
        except Exception:
            return None

    def _on_tf_timer(self):
        tf = self._lookup(self.s["pose"]["base_frame"])
        pose = None
        if tf is not None:
            stamp = (tf.header.stamp.sec, tf.header.stamp.nanosec)
            now = time.monotonic()
            if stamp != self._tf_seen[0]:
                self._tf_seen = (stamp, now)
            # [cheesecake] a transform that stopped updating is unknown, not current
            if stamp == (0, 0) or now - self._tf_seen[1] < 2.0:
                t = tf.transform
                pose = Pose(t.translation.x, t.translation.y, yaw_of(t.rotation))
        if pose is not None or self._pose is not None:
            self.ctx.emit("pose", pose)
        self._pose = pose

    def _on_scan(self, msg):
        now = time.monotonic()
        if now - self._last_scan < 0.095:  # [cheesecake] 10 Hz cap
            return
        tf = self._lookup(msg.header.frame_id, msg.header.stamp)
        if tf is None:
            return
        self._last_scan = now
        t = tf.transform
        self.ctx.emit("scan", ScanData(time.time(), scan_to_points(msg, t.translation, t.rotation)))

    # [cheesecake] ---- commands ----
    def _twist(self, vx, vy, wz):
        cmd = self.s["cmd_vel"]
        pub, cls = self._pub[cmd["topic"]]
        msg = cls()
        set_fields(msg, cmd["fields"] or {})
        set_fields(msg, self._mode_fields)
        stamp = self.node.get_clock().now().to_msg() if hasattr(msg, "header") else None
        pub.publish(fill_twist(msg, vx, vy, wz, cmd["frame"], stamp))

    def drive(self, vx, vy, wz):
        if "cmd_vel" not in self.s:
            raise Unsupported("this robot cannot be driven")
        if self.node is not None:
            self._driven = True
            self._twist(vx, vy, wz)

    def halt(self):
        if "cmd_vel" in self.s and self.node is not None:
            self._twist(0, 0, 0)

    def estop(self, active):
        if "estop_lock" in self.s and self.node is not None:
            pub, cls = self._pub[self.s["estop_lock"]["topic"]]
            pub.publish(cls(data=bool(active)))

    def set_mode(self, mode):
        spec = (self.cfg.get("modes") or {}).get(mode)
        if spec is None:
            raise Unsupported(f"unknown mode '{mode}'")
        value = spec["value"]
        cmd = self.s.get("cmd_vel")
        if cmd and spec["topic"] == cmd["topic"] and isinstance(value, dict):
            # [cheesecake] mode lives inside the drive message, so later commands must keep it
            self._mode_fields = value
            self._twist(0, 0, 0)
        else:
            pub, cls = self._pub[spec["topic"]]
            msg = cls()
            set_fields(msg, value if isinstance(value, dict) else {"data": value})
            pub.publish(msg)
        self.ctx.emit("mode", mode)

    def _stamped(self, msg, x, y, yaw):
        msg.header.frame_id = self.s.get("pose", SECTIONS["pose"])["map_frame"]
        msg.header.stamp = self.node.get_clock().now().to_msg()
        pose = getattr(msg.pose, "pose", msg.pose)
        pose.position.x, pose.position.y = float(x), float(y)
        set_yaw(pose.orientation, float(yaw))
        return msg

    def set_pose(self, x, y, yaw):
        if "initial_pose" not in self.s or self.node is None:
            raise Unsupported("this robot cannot be relocalised")
        pub, cls = self._pub[self.s["initial_pose"]["topic"]]
        msg = self._stamped(cls(), x, y, yaw)
        cov = [0.0] * 36
        cov[0] = cov[7] = 0.25
        cov[35] = 0.068  # [cheesecake] RViz "2D Pose Estimate" values
        msg.pose.covariance = cov
        pub.publish(msg)

    # [cheesecake] ---- navigation ----
    def _pose_msg(self, x, y, yaw):
        from geometry_msgs.msg import PoseStamped
        if yaw is None:  # [cheesecake] face the direction of travel
            yaw = math.atan2(y - self._pose.y, x - self._pose.x) if self._pose else 0.0
        return self._stamped(PoseStamped(), x, y, yaw)

    def goal(self, x, y, yaw):
        if "nav" not in self.s or self.node is None:
            raise Unsupported("this robot has no navigation")
        msg = self._goal_cls.Goal()
        msg.pose = self._pose_msg(x, y, yaw)
        self._send(self._goal_client, msg)

    def route(self, points):
        if "nav" not in self.s or self.node is None or self._route_client is None:
            raise Unsupported("this robot has no route navigation")
        msg = self._route_cls.Goal()
        msg.poses = [self._pose_msg(p["x"], p["y"], p.get("yaw")) for p in points]
        self._send(self._route_client, msg)

    def _send(self, client, msg):
        if not client.server_is_ready():
            raise Unsupported("Nav2 is not running (action server not found)")
        with self._lock:
            old, self._handle = self._handle, None
            self._gen += 1
            gen = self._gen
            self._active = True
            self._deadline = time.monotonic() + 5.0
        if old is not None:
            old.cancel_goal_async()
        self.ctx.emit("nav", "active")
        client.send_goal_async(msg).add_done_callback(lambda f: self._on_response(f, gen))

    def _finish(self, gen, state, note=None):
        with self._lock:
            if gen != self._gen:
                return
            self._active, self._handle, self._deadline = False, None, None
        if note:
            self.ctx.event("error", note)
        self.ctx.emit("nav", state)

    def _on_response(self, future, gen):
        try:
            handle = future.result()
        except Exception as e:
            self._finish(gen, "failed", f"navigation request failed: {e}")
            return
        with self._lock:
            stale = gen != self._gen
            if not stale and handle.accepted:
                self._handle, self._deadline = handle, None
        if stale:  # [cheesecake] cancelled or replaced while waiting: must not come back
            if handle.accepted:
                handle.cancel_goal_async()
        elif not handle.accepted:
            self._finish(gen, "failed", "navigation goal rejected by Nav2")
        else:
            handle.get_result_async().add_done_callback(lambda f: self._on_result(f, gen))

    def _on_result(self, future, gen):
        try:
            state = NAV_STATUS.get(future.result().status, "failed")
        except Exception:
            state = "failed"
        self._finish(gen, state)

    def _check_deadline(self):
        with self._lock:
            if self._deadline is None or time.monotonic() < self._deadline:
                return
            gen = self._gen
        self._finish(gen, "failed", "Nav2 did not answer the goal request within 5 s")
        with self._lock:
            if gen == self._gen:
                self._gen += 1  # [cheesecake] a late acceptance now gets cancelled

    def cancel(self):
        with self._lock:
            self._gen += 1
            handle, self._handle = self._handle, None
            active, self._active, self._deadline = self._active, False, None
        if handle is not None:
            handle.cancel_goal_async()
        if active:
            self.ctx.emit("nav", "canceled")
