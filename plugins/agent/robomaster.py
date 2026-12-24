"""DJI RoboMaster EP over the plaintext SDK (driver and camera `robomaster`), standard library only.

Protocol: https://robomaster-dev.readthedocs.io/en/latest/text_sdk/protocol_api.html
DJI axes are x forward, y right, z clockwise in degrees/s, so y and yaw are negated here.
"""
import collections
import logging
import math
import select
import socket
import threading
import time

from zfleet.api import Camera, Driver, Unsupported, camera, driver
from zfleet.cameras import COMMON, Slot

log = logging.getLogger(__name__)

# [cheesecake] documented robot addresses; router mode gets one by DHCP
ADDRESSES = {"direct": "192.168.2.1", "usb": "192.168.42.2", "router": None}
ROBOT_MODES = ("chassis_lead", "gimbal_lead", "free")
ZERO = "chassis speed x 0.00 y 0.00 z 0.0"


# [cheesecake] ---- pure conversions ----

def speed_command(vx, vy, wz):
    def clip(v, limit):
        return max(-limit, min(limit, v)) + 0.0  # [cheesecake] + 0.0 removes -0.0

    return f"chassis speed x {clip(vx, 3.5):.2f} y {clip(-vy, 3.5):.2f} z {clip(-math.degrees(wz), 600):.1f}"


def numbers(text, count):
    values = [float(v) for v in text.split()]
    if len(values) < count or not all(map(math.isfinite, values)):
        raise ValueError(f"expected {count} numbers, got {text!r}")
    return values


def parse_push(data):
    """`chassis push position x y ;` or several attributes; returns {attr: [floats]}."""
    out = {}
    for message in data.decode("ascii", "replace").split(";"):
        tokens = message.split()
        if tokens[:2] != ["chassis", "push"]:
            continue
        name = None
        for token in tokens[2:]:
            if token in ("position", "attitude", "status"):
                name = token
                out[name] = []
            elif name:
                try:
                    value = float(token)
                except ValueError:
                    name = None
                    continue
                if math.isfinite(value):
                    out[name].append(value)
    return out


def discover(port=40926, wait=3.0):
    """Router mode: unconnected robots broadcast `robot ip <addr>`."""
    found = set()
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind(("0.0.0.0", port))
        end = time.monotonic() + wait
        while time.monotonic() < end:
            sock.settimeout(max(0.01, end - time.monotonic()))
            try:
                words = sock.recv(256).decode("ascii", "replace").replace(";", " ").split()
            except socket.timeout:
                break
            if words[:2] == ["robot", "ip"] and len(words) > 2:
                found.add(words[2])
    if len(found) != 1:  # [cheesecake] never guess which robot to drive
        raise OSError(f"found {sorted(found) or 'no robot'}; set driver.ip")
    return found.pop()


class _Command:
    def __init__(self, text, handler=None):
        self.text, self.handler = text, handler
        self.done, self.reply, self.deadline = threading.Event(), None, 0.0


@driver("robomaster")
class RoboMaster(Driver):
    MODES = ROBOT_MODES
    DEFAULTS = {"connection": "direct", "ip": None, "mode": None, "push_hz": 10, "reply_timeout": 1.0,
                "cmd_port": 40923, "push_port": 40924, "video_port": 40921}

    def __init__(self, cfg, ctx):
        super().__init__({**self.DEFAULTS, **cfg}, ctx)
        if self.cfg["connection"] not in ADDRESSES:
            raise ValueError("driver.connection: expected direct, router or usb")
        if self.cfg["mode"] not in (None, *ROBOT_MODES):
            raise ValueError("driver.mode: expected " + ", ".join(ROBOT_MODES))
        if self.cfg["push_hz"] not in (1, 5, 10, 20, 30, 50):
            raise ValueError("driver.push_hz: expected 1, 5, 10, 20, 30 or 50")
        self.ip = None
        self.connected = threading.Event()
        self._halt_now = threading.Event()
        self._done = threading.Event()
        self._lock = threading.Lock()
        self._queue = collections.deque()
        self._drive = None  # [cheesecake] newest velocity only
        self._stream = False
        self._thread = None
        self._complained = set()

    # [cheesecake] ---- public, any thread ----
    def start(self):
        self._wake_in, self._wake_out = socket.socketpair()
        self._wake_out.setblocking(False)
        self._thread = threading.Thread(target=self._run, name="zfleet-robomaster", daemon=True)
        self._thread.start()

    def stop(self):
        if self._thread is None:
            return
        if self.connected.is_set():
            self.halt()
            try:
                self.request("quit")  # [cheesecake] leaves SDK mode and resets robot settings
            except Unsupported as e:
                log.warning("quit: %s", e)
        self._done.set()
        self._wake()
        self._thread.join(5)
        self._thread = None
        self._wake_in.close()
        self._wake_out.close()

    def _wake(self):
        try:
            self._wake_in.send(b"x")
        except (OSError, AttributeError):
            pass

    def drive(self, vx, vy, wz):
        if self.connected.is_set():  # [cheesecake] nothing is stored to replay after a reconnect
            with self._lock:
                self._drive = speed_command(vx, vy, wz)
            self._wake()

    def halt(self):
        with self._lock:
            self._drive = None
        self._halt_now.set()
        self._wake()

    def request(self, text):
        if not self.connected.is_set():
            raise Unsupported("robot is not connected")
        command = _Command(text)
        with self._lock:
            self._queue.append(command)
        self._wake()
        if not command.done.wait(self.cfg["reply_timeout"] * 2 + 0.5) or command.reply is None:
            with self._lock:
                if command in self._queue:  # [cheesecake] must not run later, after a reconnect
                    self._queue.remove(command)
            raise Unsupported(f"no reply to '{text}'")
        if command.reply != "ok":
            raise Unsupported(f"robot refused '{text}': {command.reply}")

    def set_mode(self, mode):
        if mode not in ROBOT_MODES:
            raise Unsupported(f"unknown mode '{mode}'")
        self.request(f"robot mode {mode}")
        self.ctx.emit("mode", mode)

    def video(self, on):
        self._stream = on
        if on or self.connected.is_set():
            self.request("stream on" if on else "stream off")

    # [cheesecake] ---- socket owner thread ----
    def _run(self):
        backoff, reported = 0.5, False
        while not self._done.is_set():
            sock = udp = None
            try:
                self.ip = self.cfg["ip"] or ADDRESSES[self.cfg["connection"]] or discover()
                sock = socket.create_connection((self.ip, self.cfg["cmd_port"]), timeout=3)
                sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                sock.settimeout(self.cfg["reply_timeout"])
                udp = self._bind_push()
                self._enter(sock)
                self.connected.set()
                self.ctx.event("info", f"RoboMaster connected at {self.ip}")
                backoff, reported = 0.5, False
                self._session(sock, udp)
            except Exception as e:
                if not self._done.is_set() and not reported:
                    reported = True
                    self.ctx.event("error", f"RoboMaster link lost: {e}")
                    log.warning("robomaster: %s", e)
            finally:
                self._drop()
                for s in (sock, udp):
                    if s is not None:
                        s.close()
            self._done.wait(backoff)
            backoff = min(backoff * 2, 8.0)

    def _drop(self):
        was = self.connected.is_set()
        self.connected.clear()
        with self._lock:
            waiting, self._drive = list(self._queue), None
            self._queue.clear()
        for command in waiting + list(getattr(self, "_pending", ())):
            command.done.set()
        self._pending = collections.deque()
        if was and not self._done.is_set():
            self.ctx.emit("battery", None)
            self.ctx.emit("extra", {})

    def _bind_push(self):
        udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            udp.bind(("0.0.0.0", self.cfg["push_port"]))
            return udp
        except OSError as e:  # [cheesecake] a second agent on this computer: poll over TCP instead
            log.warning("push port busy (%s), polling position instead", e)
            udp.close()
            return None

    def _enter(self, sock):
        sock.sendall(b"command;")
        reply = b""
        while b";" not in reply:
            chunk = sock.recv(256)
            if not chunk or len(reply) > 256:
                raise OSError("no reply to 'command'")
            reply += chunk
        text = reply.split(b";")[0].decode("ascii", "replace").strip().lower()
        if text != "ok" and "already" not in text:
            raise OSError(f"SDK mode refused: {text}")

    def _session(self, sock, udp):
        self._pending = pending = collections.deque()
        self._buffer, self._bad, self._odom = b"", 0, {}
        self._last_speed, self._zero_at = None, 0.0
        hz = self.cfg["push_hz"]
        first = [ZERO]  # [cheesecake] stop whatever a previous link left running
        if udp is not None:
            first.append(f"chassis push position on pfreq {hz} attitude on afreq {hz}")
        if self.cfg["mode"]:
            first.append(f"robot mode {self.cfg['mode']}")
        if self._stream:
            first.append("stream on")
        with self._lock:
            self._queue.extendleft(_Command(t) for t in reversed(first))
        # [cheesecake] [period_s, next_due, query, handler]
        polls = [[0.2, 0.0, "chassis speed ?", self._on_speed], [10.0, 0.0, "robot battery ?", self._on_battery],
                 [2.0, 0.0, "robot mode ?", self._on_mode]]
        if udp is None:
            polls += [[0.2, 0.0, "chassis position ?", self._on_position],
                      [0.2, 0.0, "chassis attitude ?", self._on_attitude]]
        watch = [s for s in (sock, udp, self._wake_out) if s is not None]
        while not self._done.is_set():
            now = time.monotonic()
            if self._halt_now.is_set():  # [cheesecake] jumps the queue and any reply in flight
                self._halt_now.clear()
                # [cheesecake] the agent repeats halt at 50 Hz; a zero just sent is enough
                if self._last_speed != ZERO or now - self._zero_at >= 0.05:
                    self._send(sock, _Command(ZERO))
            if all(p.text == ZERO for p in pending):  # [cheesecake] zeros never block other commands
                command = None
                with self._lock:
                    if self._queue:
                        command = self._queue.popleft()
                if command is None:
                    due = next((p for p in polls if now >= p[1]), None)
                    if due:
                        due[1] = now + due[0]
                        command = _Command(due[2], due[3])
                if command is None:
                    with self._lock:
                        text, self._drive = self._drive, None
                    if text:
                        command = _Command(text)
                if command:
                    self._send(sock, command)
            if pending and time.monotonic() > pending[0].deadline:
                raise OSError(f"no reply to '{pending[0].text}'")
            ready = select.select(watch, [], [], 0.02)[0]
            if self._wake_out in ready:
                self._wake_out.recv(4096)
            if udp is not None and udp in ready:
                data, address = udp.recvfrom(1024)
                if address[0] == self.ip:  # [cheesecake] ignore other robots and strangers
                    self._on_push(data)
            if sock in ready:
                self._on_replies(sock.recv(1024))

    def _send(self, sock, command):
        command.deadline = time.monotonic() + self.cfg["reply_timeout"]
        self._pending.append(command)
        if command.text.startswith("chassis speed x"):
            self._last_speed, self._zero_at = command.text, time.monotonic()
        sock.sendall((command.text + ";").encode("ascii"))

    # [cheesecake] replies carry no id: they are matched in the order sent
    def _on_replies(self, data):
        if not data:
            raise OSError("robot closed the connection")
        *replies, self._buffer = (self._buffer + data).split(b";")
        if len(self._buffer) > 1024:
            raise OSError("reply without terminator")
        for raw in replies:
            if not self._pending:
                continue
            command = self._pending.popleft()
            command.reply = raw.decode("ascii", "replace").strip()
            try:
                if command.handler:
                    command.handler(command.reply)
                elif command.reply != "ok":
                    raise ValueError(command.reply)
                self._bad = 0
            except ValueError as e:
                key = command.text.split()[:2]
                if str(key) not in self._complained:
                    self._complained.add(str(key))
                    self.ctx.event("warn", f"RoboMaster bad reply to '{command.text}': {e}")
                self._bad += 1
                if self._bad >= 5:
                    command.done.set()
                    raise OSError("too many bad replies")
            command.done.set()

    def _on_speed(self, text):
        x, y, z = numbers(text, 3)[:3]
        self.ctx.emit("vel", (x, -y + 0.0, -math.radians(z) + 0.0))

    def _on_battery(self, text):
        percent = numbers(text, 1)[0]
        if not 0 <= percent <= 100:
            raise ValueError(f"battery {text!r}")
        self.ctx.emit("battery", percent / 100)

    def _on_mode(self, text):
        if text not in ROBOT_MODES:
            raise ValueError(f"mode {text!r}")
        self.ctx.emit("mode", text)

    def _on_position(self, text):
        self._odometry(position=numbers(text, 2))

    def _on_attitude(self, text):
        self._odometry(attitude=numbers(text, 3))

    def _on_push(self, data):
        values = parse_push(data)
        self._odometry(values.get("position"), values.get("attitude"))

    def _odometry(self, position=None, attitude=None):
        # [cheesecake] drifting odometry since power-on: shown in the inspector, never as a map pose
        if position and len(position) >= 2:
            self._odom.update(odom_x=round(position[0], 3), odom_y=round(-position[1], 3) + 0.0)
        if attitude and len(attitude) >= 3:
            self._odom.update(pitch_deg=round(attitude[0], 1), roll_deg=round(attitude[1], 1),
                              odom_yaw=round(math.remainder(-math.radians(attitude[2]), math.tau), 3) + 0.0)
        now = time.monotonic()
        if self._odom and now - getattr(self, "_told", 0.0) >= 0.2:
            self._told = now
            self.ctx.emit("extra", dict(self._odom))


@camera("robomaster")
class RoboMasterCamera(Camera):
    """H.264, 1280x720 at 30 fps on TCP 40921; only the newest decoded frame is kept."""
    DEFAULTS = dict(COMMON)

    def start(self):
        import av
        robot = self.ctx.driver
        if not hasattr(robot, "video"):
            raise ValueError("camera 'robomaster' needs driver type robomaster")
        robot.video(True)
        try:
            self._sock = socket.create_connection((robot.ip, robot.cfg["video_port"]), timeout=3)
        except OSError:
            robot.video(False)
            raise
        self._slot, self._stop, self._error = Slot(), threading.Event(), None
        self._thread = threading.Thread(target=self._decode, args=(av,), daemon=True)
        self._thread.start()

    def _decode(self, av):
        codec = av.CodecContext.create("h264", "r")
        try:
            while not self._stop.is_set():
                chunk = self._sock.recv(65536)
                if not chunk:
                    raise OSError("video stream closed")
                for packet in codec.parse(chunk):
                    try:
                        for frame in codec.decode(packet):
                            self._slot.put(frame)
                    except Exception as e:  # [cheesecake] joining mid-GOP gives a few bad packets
                        log.debug("video decode: %s", e)
        except Exception as e:
            self._error = e

    def read(self, timeout=1.0):
        frame = self._slot.take(timeout)
        if frame is None:
            if self._error:
                raise OSError(f"video: {self._error}")
            return None
        return frame.to_ndarray(format="bgr24")

    def stop(self):
        if getattr(self, "_thread", None) is None:
            return
        self._stop.set()
        try:
            self._sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self._sock.close()
        self._thread.join(2)
        self._thread = None
        try:
            self.ctx.driver.video(False)
        except Unsupported as e:
            log.warning("stream off: %s", e)
