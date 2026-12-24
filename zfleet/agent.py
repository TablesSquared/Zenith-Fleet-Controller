"""Robot agent runtime and plugin context.

Threads: control (clamp, deadman, lease; never touches Zenoh or the driver), driver (every driver
call, one at a time, halt first), publisher (events), telemetry (state and info). If a driver call
hangs, a side thread still calls halt.
"""
import json
import logging
import math
import signal
import socket
import threading
import time
from collections import deque

from .api import REGISTRY
from .config import image_data, load, validate
from .plugins import load_plugins
from .protocol import check_robot_id, json_bytes, json_loads
from .safety import Safety

BUILTIN_RPCS = ("ping", "acquire", "release", "estop", "estop_reset", "goal", "route", "cancel", "mode", "set_pose")
TICK_S = 0.02
REPEAT_S = 0.05      # [cheesecake] drive and e-stop halt repeat, 20 Hz
BUSY_S = 0.05        # [cheesecake] a pending halt stops waiting for the driver thread after this
STUCK_S = 0.25
RPC_WAIT_S = 3.0


def _finite(value):
    try:
        value = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return value if math.isfinite(value) else None


def _number(req, key):
    value = req.get(key)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or _finite(value) is None:
        raise ValueError(key + ": expected a finite number")
    return float(value)


def _after(previous, now):
    """Next slot of a REPEAT_S schedule, without drift."""
    due = previous + REPEAT_S
    return due if due > now else now + REPEAT_S


class Context:
    def __init__(self, robot_id, config, driver_obj, logger=None):
        self.robot_id, self.config, self.driver = robot_id, config, driver_obj
        self.log = logger or logging.getLogger("zfleet." + robot_id)
        self.session = None
        self.owner = None
        self.links = 0  # [cheesecake] bumps on every (re)connect
        self._publishers, self._query_fns, self._rpc_fns, self._topics = {}, {}, {}, set()
        self._declared = []
        self._handlers, self._values = {}, {}
        self._lock = threading.Lock()  # [cheesecake] values only
        self._pub_lock = threading.Lock()  # [cheesecake] publisher table, never held during put
        self._events = deque(maxlen=200)
        self._last_event = (None, 0.0)
        self._wake, self._closed = threading.Event(), threading.Event()
        threading.Thread(target=self._event_loop, name="zfleet-events", daemon=True).start()

    def bind(self, session):
        """Declare everything once; zenoh itself restores it after a router restart."""
        self.session = session
        self.links += 1
        for name in list(self._query_fns):
            self._declare_query(name)
        for name in list(self._rpc_fns):
            self._declare_rpc(name)
        for topic in list(self._topics):
            self._declare_topic(topic)

    def _publisher(self, suffix, qos=None):
        with self._pub_lock:
            entry = self._publishers.get(suffix)
            if entry is None or (qos is not None and entry[0] != qos):
                import zenoh
                priority, drop, express = qos or ("data", True, False)
                pub = self.session.declare_publisher(
                    "zf/%s/%s" % (self.robot_id, suffix), express=express,
                    priority=getattr(zenoh.Priority, priority.upper(), zenoh.Priority.DATA),
                    congestion_control=zenoh.CongestionControl.DROP if drop else zenoh.CongestionControl.BLOCK)
                if entry is not None:
                    entry[1].undeclare()
                entry = self._publishers[suffix] = ((priority, drop, express), pub)
            return entry[1]

    def publish(self, suffix, data, *, priority="data", drop=True, express=False):
        if self.session is None:
            return
        payload = data if isinstance(data, bytes) else json_bytes(data)
        try:
            self._publisher(suffix, (priority, bool(drop), bool(express))).put(payload)
        except Exception as exc:
            self.log.debug("publish %s failed: %s", suffix, exc)

    def watched(self, suffix):
        if self.session is None:
            return False
        try:
            return bool(self._publisher(suffix).matching_status.matching)
        except Exception:
            return False

    def query(self, suffix, fn):
        new = suffix not in self._query_fns
        self._query_fns[suffix] = fn
        if new and self.session is not None:
            self._declare_query(suffix)

    def _declare(self, key, callback):
        try:
            self._declared.append(self.session.declare_queryable(key, callback))
        except Exception:
            self.log.exception("could not declare %s", key)

    def _declare_query(self, suffix):
        def callback(query):
            try:
                key = str(query.key_expr)
                value = self._query_fns[suffix](key)
                if isinstance(value, list):
                    for item_key, item_value in value:
                        query.reply(item_key, item_value if isinstance(item_value, bytes) else json_bytes(item_value))
                elif isinstance(value, tuple) and len(value) == 2 and isinstance(value[0], bytes):
                    query.reply(key, value[0], encoding=value[1])
                elif value is not None:
                    query.reply(key, value if isinstance(value, bytes) else json_bytes(value))
            except Exception:
                self.log.exception("query handler failed: %s", suffix)
        self._declare("zf/%s/%s" % (self.robot_id, suffix), callback)

    def rpc(self, name, fn, *, lease=True):
        if name in BUILTIN_RPCS and name in self._rpc_fns:
            raise ValueError("rpc '%s' is built in" % name)
        new = name not in self._rpc_fns
        self._rpc_fns[name] = (fn, lease)
        if new and self.session is not None:
            self._declare_rpc(name)

    def rpc_names(self):
        return list(self._rpc_fns)

    def call_rpc(self, name, payload):
        """Run one RPC and return the reply dict."""
        fn, lease = self._rpc_fns[name]
        try:
            # [cheesecake] e-stop is accepted whatever the request looks like
            req = {} if name == "estop" else json_loads(payload)
            if not isinstance(req, dict):
                raise ValueError("request must be an object")
            if lease and self.owner and not self.owner.safety.holds(req.get("op")):
                raise ValueError("lease required")
            result = fn(req)
            if isinstance(result, dict) and "ok" in result:
                return result
            return {"ok": True, "error": None, "data": result}
        except Exception as exc:
            return {"ok": False, "error": str(exc), "data": None}

    def _declare_rpc(self, name):
        def callback(query):
            try:
                payload = query.payload.to_bytes() if query.payload is not None else b""
                query.reply(query.key_expr, json_bytes(self.call_rpc(name, payload)))
            except Exception:
                self.log.exception("RPC reply failed: %s", name)
        self._declare("zf/%s/rpc/%s" % (self.robot_id, name), callback)

    def on(self, topic, fn):
        self._handlers.setdefault(topic, []).append(fn)
        if topic.startswith("cmd/") and topic not in self._topics:
            self._topics.add(topic)
            if self.session is not None:
                self._declare_topic(topic)

    def _declare_topic(self, topic):
        def callback(sample):
            try:
                self.emit(topic, json_loads(sample.payload.to_bytes()))
            except Exception:
                self.log.exception("topic handler failed: %s", topic)
        try:
            self._declared.append(self.session.declare_subscriber("zf/%s/%s" % (self.robot_id, topic), callback))
        except Exception:
            self.log.exception("could not subscribe %s", topic)

    def emit(self, topic, value):
        with self._lock:
            self._values[topic] = value
            handlers = list(self._handlers.get(topic, ()))
        for fn in handlers:
            try:
                fn(value)
            except Exception:
                self.log.exception("topic listener failed: %s", topic)

    def latest(self, topic):
        with self._lock:
            return self._values.get(topic)

    def event(self, level, text):
        """Never blocks: the oldest event is dropped when the queue is full."""
        key, now = (level, str(text)), time.monotonic()
        if key == self._last_event[0] and now - self._last_event[1] < 1.0:
            return
        self._last_event = (key, now)
        getattr(self.log, "warning" if level == "warn" else level, self.log.info)("%s", text)
        self._events.append({"t": time.time(), "level": level, "text": str(text)})
        self._wake.set()

    def _event_loop(self):
        while not self._closed.is_set():
            self._wake.wait(0.2)
            self._wake.clear()
            while self._events and self.session is not None and not self._closed.is_set():
                try:
                    self.publish("event", self._events.popleft(), drop=False)
                except Exception:
                    self.log.exception("event publish failed")

    def close(self):
        self._closed.set()
        self._wake.set()

    def info(self):
        return self.owner.info()

    def state(self):
        s = self.owner.safety.state() if self.owner else {}
        pose = self.latest("pose")
        if pose is not None:
            values = [_finite(v) for v in (pose.x, pose.y, pose.yaw)]
            pose = None if None in values else dict(zip(("x", "y", "yaw"), values))
        vel = self.latest("vel") or (0, 0, 0)
        extra = dict(self.latest("extra") or {})
        try:
            json_bytes(extra)
        except (TypeError, ValueError):
            extra = {}
        if self.owner:
            extra["driver_stuck"] = self.owner.driver_stuck()
        return {"t": time.time(), "pose": pose,
                "vel": {k: _finite(v) for k, v in zip(("vx", "vy", "wz"), vel)},
                "battery": _finite(self.latest("battery")), "mode": self.latest("mode"),
                "estop": s.get("estop", False), "nav": self.latest("nav") or s.get("nav", "idle"),
                "operator": s.get("operator"), "operator_name": s.get("operator_name"),
                "stop_reason": s.get("stop_reason"), "cmd_age": s.get("cmd_age"), "extra": extra}


class Agent:
    def __init__(self, cfg, logger=None):
        self.cfg = validate(cfg)
        self.log = logger or logging.getLogger("zfleet.agent")
        self.robot_id = check_robot_id(self.cfg["robot"]["id"])
        self.safety = Safety(self.cfg["limits"], self.cfg["safety"]["deadman_s"], self.cfg["safety"]["lease_s"],
                             self.cfg["safety"]["on_operator_lost"])
        self.ctx = Context(self.robot_id, self.cfg, None, self.log)
        self.ctx.owner = self
        self.driver = None
        self.parts = []
        self.stop_event = threading.Event()
        self._session = self._token = None
        self._control = self._driver_thread = self._side = None
        self._stop_lock = threading.RLock()
        self._stopped = False
        # [cheesecake] work for the driver thread, guarded by _cond
        self._cond = threading.Condition()
        self._halt = self._cancel = self._drive = False
        self._estop_value = None
        self._calls = deque()
        self._quit = threading.Event()
        self._calling = {}  # [cheesecake] thread id -> start of the driver call it is inside
        self._retry = {}
        self._estop_sent = False
        self._next_drive = self._next_estop = self._side_at = 0.0
        self._stuck_reported = False
        self._image_data, self._image_mime, self._image_hash = {}, {}, {}
        self._image_warnings = []
        side = self.cfg["robot"].get("image")
        top = self.cfg["robot"].get("image_top")
        if top is None and side and "." not in side:
            top = side
        for value, slot, is_top in ((side, "side", False), (top, "top", True)):
            data, mime, digest, error = image_data(value, is_top)
            self._image_data[slot], self._image_mime[slot], self._image_hash[slot] = data, mime, digest
            if error:
                self._image_warnings.append(error)

    @classmethod
    def from_file(cls, path, overrides=()):
        load_plugins()
        return cls(load(path, overrides))

    def _make_parts(self):
        load_plugins()
        dtype = self.cfg["driver"]["type"]
        cls = REGISTRY["driver"].get(dtype)
        if cls is None:
            raise ValueError("driver.type: unavailable plugin " + dtype)
        self.driver = cls(self.cfg["driver"], self.ctx)
        self.ctx.driver = self.driver
        modules = self.cfg.get("modules", {})
        wanted = [("telemetry", modules.get("telemetry") or {})]
        wanted += [(name, self.cfg[name]) for name in ("slam", "video") if self.cfg.get(name, {}).get("enabled")]
        wanted += [(name, cfg) for name, cfg in modules.items() if name != "telemetry"]
        self.parts = [REGISTRY["module"][name](cfg or {}, self.ctx) for name, cfg in wanted]

    def _register(self):
        self.ctx.on("cmd/vel", self._vel)
        self.ctx.rpc("ping", lambda req: {"t": time.time()}, lease=False)
        self.ctx.rpc("acquire", self._acquire, lease=False)
        self.ctx.rpc("release", lambda req: self._apply(self.safety.release(req.get("op"))), lease=False)
        self.ctx.rpc("estop", self._estop, lease=False)
        self.ctx.rpc("estop_reset", lambda req: self._apply(self.safety.estop_reset(req.get("op"))), lease=False)
        self.ctx.rpc("goal", self._goal)
        self.ctx.rpc("route", self._route)
        self.ctx.rpc("cancel", lambda req: self._apply(self.safety.cancel(req.get("op"))))
        self.ctx.rpc("mode", self._mode)
        self.ctx.rpc("set_pose", self._set_pose)
        if not self.cfg.get("video", {}).get("enabled"):
            self.ctx.rpc("video_codec", lambda req: self._reply("video unavailable"), lease=False)
        self.ctx.query("info", lambda key: self.info())
        for slot in ("side", "top"):
            self.ctx.query("image/" + slot, lambda key, slot=slot: (self._image_data[slot], self._image_mime[slot])
                           if self._image_data[slot] is not None else None)

    # [cheesecake] ---- commands ----
    @staticmethod
    def _reply(error=None):
        return {"ok": error is None, "error": error, "data": None}

    def _apply(self, result):
        self._step()  # [cheesecake] act now, not at the next tick
        return self._reply(result[1])

    def _acquire(self, req):
        return self._apply(self.safety.acquire(req.get("op"), req.get("name"), req.get("force") is True))

    def _estop(self, req):
        return self._apply(self.safety.estop())

    def _vel(self, req):
        try:
            before = self.safety.cancels
            self.safety.velocity(req["op"], req["seq"], req["vx"], req.get("vy", 0), req["wz"])
            self._step()
            if self.safety.cancels != before:
                self.ctx.emit("nav", "canceled")
        except Exception as exc:
            self.ctx.event("error", "velocity command failed: " + str(exc))

    def _navigate(self, req, call):
        safety = self.safety
        if not self.cfg.get("nav", {}).get("enabled"):
            return self._reply("navigation is disabled")
        with safety.lock:
            before = safety.nav
            ok, error = safety.goal(req.get("op"))
            if not ok:
                return self._reply(error)
            mark = safety.cancels
        self._step()
        try:
            self._driver_rpc(call, lambda: safety.cancels == mark and not safety.closed)
        except TimeoutError as exc:
            return self._reply(str(exc))  # [cheesecake] may still run, so keep treating it as active
        except Exception as exc:
            with safety.lock:
                if safety.cancels == mark:
                    safety.nav = before  # [cheesecake] an older goal may still be running
            return self._reply(str(exc))
        return self._reply(None if safety.cancels == mark else "cancelled")

    def _goal(self, req):
        x, y = _number(req, "x"), _number(req, "y")
        yaw = None if req.get("yaw") is None else _number(req, "yaw")
        return self._navigate(req, lambda: self.driver.goal(x, y, yaw))

    def _route(self, req):
        points = req.get("points")
        if not isinstance(points, list) or not 1 <= len(points) <= 100 or not all(isinstance(p, dict) for p in points):
            return self._reply("route requires 1 to 100 points")
        clean = [{"x": _number(p, "x"), "y": _number(p, "y"),
                  "yaw": None if p.get("yaw") is None else _number(p, "yaw")} for p in points]
        return self._navigate(req, lambda: self.driver.route(clean))

    def _mode(self, req):
        op, mode, safety = req.get("op"), req.get("mode"), self.safety

        def allowed():  # [cheesecake] a mode change can move a robot
            return safety.holds(op) and not (safety.estop_latched or safety.reset_needs_zero or safety.closed)

        if not safety.holds(op):
            return self._reply("lease required")
        if not allowed():
            return self._reply("estop")
        if mode not in self.driver.modes():
            return self._reply("unknown mode")
        self._driver_rpc(lambda: self.driver.set_mode(mode), allowed)
        return self._reply()

    def _set_pose(self, req):
        op = req.get("op")
        if not self.safety.holds(op):
            return self._reply("lease required")
        if not self.cfg.get("slam", {}).get("enabled"):
            return self._reply("slam is disabled")
        x, y, yaw = _number(req, "x"), _number(req, "y"), _number(req, "yaw")
        self._driver_rpc(lambda: self.driver.set_pose(x, y, yaw), lambda: self.safety.holds(op))
        return self._reply()

    def info(self):
        video = self.cfg.get("video", {})
        video_module = REGISTRY["module"].get("video")
        streams = next((p.streams for p in self.parts if type(p) is video_module), {})
        cameras = []
        for camera in (video.get("cameras", []) if video.get("enabled") else []):
            stream = streams.get(str(camera.get("id") or "camera"))
            cameras.append({"id": camera.get("id"), "name": camera.get("name") or camera.get("id") or "Camera",
                            "codec": stream.codec if stream else camera.get("codec", "jpeg"),
                            "width": camera.get("width", 0), "height": camera.get("height", 0),
                            "fps": camera.get("fps", 15)})
        rpcs = self.ctx.rpc_names() or list(BUILTIN_RPCS)
        if not video.get("enabled"):
            rpcs = [n for n in rpcs if n != "video_codec"]
        features = ["drive"] + [n for n in ("nav", "slam", "video") if self.cfg.get(n, {}).get("enabled")]
        robot = self.cfg["robot"]
        return {"v": 1, "id": self.robot_id, "name": robot["name"], "kind": robot["kind"], "features": features,
                "limits": self.cfg["limits"], "modes": self.driver.modes() if self.driver else [],
                "map_frame": self.cfg["slam"].get("map_frame") if self.cfg.get("slam", {}).get("enabled") else None,
                "footprint_radius": robot["footprint_radius"], "cameras": cameras, "rpcs": rpcs,
                "color": robot.get("color"), "geo": robot.get("geo"), "images": dict(self._image_hash)}

    # [cheesecake] ---- scheduling ----
    def driver_stuck(self):
        now = self.safety.clock()
        return any(now - started > STUCK_S for started in list(self._calling.values()))

    def _due(self, name, now):
        if name in self._retry and now >= self._retry[name]:
            del self._retry[name]
            return True
        return False

    def _step(self):
        """Turn safety state into driver work. Returns how long the control thread may sleep."""
        safety = self.safety
        with safety.lock:  # [cheesecake] state and queued work change together
            actions = safety.tick()
            now = safety.clock()
            with self._cond:
                if actions["edge"] or self._due("halt", now):
                    self._halt = True
                if not safety.estop_latched:
                    self._next_estop = 0.0
                elif now >= self._next_estop:
                    self._halt = True
                    self._next_estop = _after(self._next_estop, now)
                if actions["cancel"] or self._due("cancel", now):
                    self._cancel = True
                if safety.estop_latched != self._estop_sent or self._due("estop", now):
                    self._estop_value = self._estop_sent = safety.estop_latched
                if actions["drive"] is None:
                    self._drive, self._next_drive = False, 0.0
                elif now >= self._next_drive:
                    self._drive = True
                    self._next_drive = _after(self._next_drive, now)
                self._cond.notify_all()
                started = self._calling.get(self._driver_thread.ident) if self._driver_thread else None
                if (self._halt and started and now - started >= BUSY_S and now - self._side_at >= REPEAT_S
                        and not (self._side and self._side.is_alive())):
                    self._side_at = now
                    self._side = threading.Thread(target=self._do, args=("halt",), name="zfleet-side-halt", daemon=True)
                    self._side.start()
            waits = [TICK_S] + [due - now for due in (self._next_drive, self._next_estop) if due]
        if self.driver_stuck():
            if not self._stuck_reported:
                self.ctx.event("error", "driver call is stuck; halt may be delayed or ignored")
            self._stuck_reported = True
        else:
            self._stuck_reported = False
        return max(0.001, min(waits))

    def _control_loop(self):
        while not self.stop_event.is_set():
            try:
                wait = self._step()
            except Exception as exc:
                self.log.exception("control iteration failed")
                self.ctx.event("error", "control iteration failed: " + str(exc))
                wait = TICK_S
            time.sleep(wait)

    # [cheesecake] ---- driver calls ----
    def _invoke(self, fn, *args):
        """Run one driver call; returns the exception instead of raising."""
        me = threading.get_ident()
        self._calling[me] = self.safety.clock()
        try:
            fn(*args)
        except BaseException as exc:  # [cheesecake] the driver thread must survive anything
            return exc
        finally:
            self._calling.pop(me, None)

    def _do(self, name, *args):
        """halt, cancel or estop; a failure is reported and retried."""
        fn = getattr(self.driver, name, None)
        if fn is None:
            return
        error = self._invoke(fn, *args)
        if error is not None:
            self.ctx.event("error", "driver.%s failed: %s" % (name, error))
            self._retry[name] = self.safety.clock() + (REPEAT_S if name == "halt" else 0.5)

    def _driver_loop(self):
        while True:
            with self._cond:
                while not (self._halt or self._cancel or self._drive or self._calls or self._estop_value is not None):
                    if self._quit.is_set():
                        return
                    self._cond.wait(0.1)
                # [cheesecake] one round takes everything pending, so a repeating halt cannot starve the rest
                halt, estop, cancel, drive = self._halt, self._estop_value, self._cancel, self._drive
                call = self._calls.popleft() if self._calls else None
                self._halt = self._cancel = self._drive = False
                self._estop_value = None
            if halt:
                self._do("halt")
            if estop is not None:
                self._do("estop", estop)
            if cancel:
                self._do("cancel")
            if call:
                call()
            if drive:
                target = self.safety.drive_target()  # [cheesecake] decided now, never from the queue
                if target:
                    error = self._invoke(self.driver.drive, *target)
                    if error is not None:
                        self._do("halt")
                        self.ctx.event("error", "driver.drive failed: %s" % error)

    def _driver_rpc(self, fn, valid):
        """Run fn on the driver thread, in order with halt and cancel."""
        done, box, abandoned = threading.Event(), [], threading.Event()

        def call():
            if abandoned.is_set() or not valid():
                box.append(RuntimeError("cancelled before the driver started it"))
            else:
                box.append(self._invoke(fn))
            done.set()

        with self._cond:
            self._calls.append(call)
            self._cond.notify_all()
        if not done.wait(RPC_WAIT_S):
            abandoned.set()
            raise TimeoutError("driver did not answer within %g s" % RPC_WAIT_S)
        if box[0] is not None:
            raise box[0]

    def _start_threads(self):
        self._driver_thread = threading.Thread(target=self._driver_loop, name="zfleet-driver", daemon=True)
        self._driver_thread.start()
        self._control = threading.Thread(target=self._control_loop, name="zfleet-control", daemon=True)
        self._control.start()

    # [cheesecake] ---- lifecycle ----
    def _zenoh_config(self):
        import zenoh
        config = zenoh.Config()
        config.insert_json5("connect/endpoints", json.dumps(self.cfg["connect"]))
        config.insert_json5("mode", '"client"')
        # [cheesecake] the router address is given, so no network-wide discovery (it triggers firewall prompts)
        config.insert_json5("scouting/multicast/enabled", "false")
        raw = self.cfg.get("zenoh", {})
        auth = raw.get("transport/auth/usrpwd")
        if "" in (raw.get("transport/auth/usrpwd/password"), auth.get("password") if isinstance(auth, dict) else None):
            raise RuntimeError("the router password is empty: set ZFLEET_PASSWORD")
        for key, value in raw.items():
            try:
                config.insert_json5(key, json.dumps(value))
            except Exception:  # [cheesecake] from None: the underlying error may quote a password
                raise RuntimeError("zenoh.%s: not a valid Zenoh setting" % key) from None
        return config

    def _router_answers(self):
        for endpoint in self.cfg["connect"]:
            protocol, _, address = endpoint.partition("/")
            host, _, port = address.split("?")[0].split("#")[0].rpartition(":")
            if protocol in ("tcp", "tls", "ws") and port.isdigit():
                try:
                    socket.create_connection((host.strip("[]"), int(port)), 1).close()
                    return True
                except OSError:
                    pass
        return False

    def start(self):
        try:
            self._make_parts()
            self._register()
            self.driver.start()
            for part in self.parts:
                try:
                    part.start()
                except Exception as exc:
                    self.log.exception("module start failed")
                    self.ctx.event("error", "module start failed: " + str(exc))
            self._start_threads()
            return self.run()
        except BaseException:
            self.stop()
            raise

    def run(self):
        import zenoh
        session, warned, refused = None, False, 0
        while session is None:
            if self.stop_event.is_set():
                return 0
            config = self._zenoh_config()  # [cheesecake] a bad zenoh: key fails here, not as "no router"
            try:
                session = zenoh.open(config)
            except Exception as exc:
                if not warned:
                    self.log.warning("waiting for the router: %s", exc)
                warned = True
                # [cheesecake] up but saying no, three times running: retrying will not fix a password
                refused = refused + 1 if self._router_answers() else 0
                if refused >= 3:
                    raise RuntimeError("the router at %s answers but refuses this robot: wrong or missing password "
                                       "(zenoh transport/auth/usrpwd, ZFLEET_PASSWORD), or a TLS/version mismatch"
                                       % ", ".join(self.cfg["connect"]))
                self.stop_event.wait(1)
        key = "zf/%s/alive" % self.robot_id
        if list(session.liveliness().get(key, timeout=1)):
            session.close()
            raise RuntimeError("robot id already alive: " + self.robot_id)
        with self._stop_lock:
            if self._stopped:
                session.close()
                return 0
            self._session = session
            self.ctx.bind(session)
            self._token = session.liveliness().declare_token(key)
        for warning in self._image_warnings:
            self.ctx.event("warn", warning)
        up = True
        while not self.stop_event.wait(0.1):
            now_up = bool(session.info.routers_zid())
            if up and not now_up:
                self.log.warning("router lost")
                self.safety.link_lost()
                self._step()
            elif now_up and not up:
                self.log.info("router back")
                self.ctx.links += 1
            up = now_up
        return 0

    @staticmethod
    def _bounded(fn, timeout, log):
        def run():
            try:
                fn()
            except Exception:
                log.exception("%s failed during stop", getattr(fn, "__name__", fn))
        thread = threading.Thread(target=run, daemon=True)
        thread.start()
        thread.join(timeout)
        if thread.is_alive():
            log.error("%s did not return within %g s", getattr(fn, "__name__", fn), timeout)

    def stop(self):
        """Halt, cancel, then release everything. Safe to call twice; the second caller waits."""
        self.stop_event.set()
        with self._stop_lock:
            if self._stopped:
                return
            self._stopped = True
            self.safety.close()
            if self.driver:
                thread = self._driver_thread
                if thread and thread.is_alive():
                    self._step()
                    self._quit.set()
                    thread.join(1.0)
                # [cheesecake] never started, stuck, or failed with nobody left to retry
                if not thread or thread.is_alive() or "halt" in self._retry or "cancel" in self._retry:
                    self._bounded(self.driver.halt, 1.0, self.log)
                    self._bounded(self.driver.cancel, 1.0, self.log)
            if self._control and self._control is not threading.current_thread():
                self._control.join(timeout=1)
            for part in reversed(self.parts):
                self._bounded(part.stop, 4.0, self.log)
            if self.driver:
                self._bounded(self.driver.stop, 4.0, self.log)
            self.ctx.close()
            if self._session:
                try:
                    self._session.close()
                except Exception:
                    pass


def run(path, overrides=()):
    agent = Agent.from_file(path, overrides)
    old = {}

    def stop_signal(signum, frame):
        agent.stop_event.set()

    # [cheesecake] SIGHUP = closed SSH window, SIGBREAK = Windows Ctrl+Break
    for name in ("SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"):
        if hasattr(signal, name):
            try:
                old[getattr(signal, name)] = signal.signal(getattr(signal, name), stop_signal)
            except (ValueError, OSError):
                pass
    try:
        return agent.start()
    finally:
        agent.stop()
        for sig, handler in old.items():
            signal.signal(sig, handler)
