"""Starter robot: two drive motors, no ROS. Copy this file and edit `set_motors` for your own hardware."""
import atexit
import signal
import sys
import threading

from zfleet.api import Camera, Driver, camera, driver
from zfleet.cameras import COMMON

MOTOR_TYPES = ("print", "gpio", "serial")
PERIOD = 0.1  # [cheesecake] s between serial repeats and heartbeat toggles


def mix(vx, wz, separation, max_speed):
    """(vx m/s, wz rad/s) -> (left, right) in -1..1, keeping the turn shape when a wheel saturates."""
    left = vx - wz * separation / 2
    right = vx + wz * separation / 2
    scale = max(max_speed, abs(left), abs(right))
    return left / scale, right / scale


@driver("basic")
class BasicRobot(Driver):
    DEFAULTS = {"motors": None, "wheel_separation": 0.15, "max_wheel_speed": 0.5}

    def __init__(self, cfg, ctx):
        super().__init__({**self.DEFAULTS, **cfg}, ctx)
        self.motors = {"type": "print", **(self.cfg["motors"] or {})}
        if self.motors["type"] not in MOTOR_TYPES:
            raise ValueError("driver.motors.type: expected print, gpio or serial")
        if self.cfg["wheel_separation"] <= 0 or self.cfg["max_wheel_speed"] <= 0:
            raise ValueError("driver.wheel_separation and max_wheel_speed must be above 0")
        self._lock = threading.RLock()
        self._last = (0.0, 0.0)
        self._open = False
        self._gpio, self._serial, self._beat = {}, None, None
        self._done = threading.Event()
        self._thread = None

    # [cheesecake] ======== EDIT HERE FOR YOUR HARDWARE ========
    def set_motors(self, left, right):
        """left and right are -1..1, positive = forward. (0, 0) must stop the robot."""
        kind = self.motors["type"]
        if kind == "gpio":
            self._gpio["left"].value = left
            self._gpio["right"].value = right
        elif kind == "serial":
            self._serial.write(f"M {round(left * 255)} {round(right * 255)}\n".encode("ascii"))
        elif (left, right) != self._last:
            print(f"motors left={left:+.2f} right={right:+.2f}", flush=True)
    # [cheesecake] =============================================

    def _setup(self):
        kind = self.motors["type"]
        if kind == "gpio":
            try:
                from gpiozero import DigitalOutputDevice, Motor
            except ImportError as e:
                raise RuntimeError("motors.type gpio needs gpiozero: sudo apt install python3-gpiozero, "
                                   "and create the venv with --system-site-packages") from e
            for side in ("left", "right"):
                pins = self.motors.get(side) or {}  # [cheesecake] BCM numbers
                self._gpio[side] = Motor(forward=pins["forward"], backward=pins["backward"],
                                         enable=pins.get("enable"))
            if self.motors.get("heartbeat") is not None:
                self._beat = DigitalOutputDevice(self.motors["heartbeat"])
        elif kind == "serial":
            self._open_serial()

    def _open_serial(self):
        try:
            import serial
        except ImportError as e:
            raise RuntimeError("motors.type serial needs pyserial: sudo apt install python3-serial "
                               "(or pip install pyserial)") from e
        self._serial = serial.Serial(self.motors.get("port", "/dev/ttyUSB0"),
                                     self.motors.get("baud", 115200), timeout=0, write_timeout=0.2)

    def start(self):
        try:
            self._setup()
        except Exception:
            self._close()
            raise
        self._open = True
        atexit.register(self.stop)  # [cheesecake] motors stop when Python exits for any normal reason
        # [cheesecake] closing an SSH window sends SIGHUP, which would skip atexit
        if hasattr(signal, "SIGHUP") and threading.current_thread() is threading.main_thread() \
                and signal.getsignal(signal.SIGHUP) == signal.SIG_DFL:
            signal.signal(signal.SIGHUP, lambda *_: sys.exit(0))
        self._apply(0.0, 0.0)
        if self.motors["type"] == "serial" or self._beat is not None:
            self._thread = threading.Thread(target=self._repeat, name="zfleet-motors", daemon=True)
            self._thread.start()

    def _apply(self, left, right):
        sides = [-v if (self.motors.get(s) or {}).get("invert") else v
                 for s, v in (("left", left), ("right", right))]
        left, right = (v + 0.0 for v in sides)  # [cheesecake] no -0.0
        with self._lock:
            if not self._open:
                return
            try:
                self.set_motors(left, right)
                self._last = (left, right)
            except Exception:
                self._last = (0.0, 0.0)
                try:
                    self.set_motors(0.0, 0.0)
                except Exception:
                    pass  # [cheesecake] the original error matters more
                raise

    def drive(self, vx, vy, wz):  # [cheesecake] two wheels cannot strafe, so vy is ignored
        self._apply(*mix(vx, wz, self.cfg["wheel_separation"], self.cfg["max_wheel_speed"]))

    def halt(self):
        self._apply(0.0, 0.0)

    def _repeat(self):
        # [cheesecake] the Arduino stops after 0.5 s of silence, so a held speed has to be repeated
        lost = False
        while not self._done.wait(PERIOD):
            try:
                with self._lock:
                    if self._beat is not None:
                        self._beat.toggle()
                    if self.motors["type"] == "serial":
                        if self._serial is None:
                            self._open_serial()
                            lost = False
                        self.set_motors(*self._last)
            except Exception as e:
                with self._lock:
                    self._last = (0.0, 0.0)  # [cheesecake] never resume moving by itself
                    if self._serial is not None:
                        self._serial.close()
                        self._serial = None
                if not lost:
                    lost = True
                    self.ctx.event("error", f"motor link lost: {e}")
                self._done.wait(1.0)

    def stop(self):
        atexit.unregister(self.stop)
        self._done.set()
        if self._thread is not None:
            self._thread.join(2)
            self._thread = None
        with self._lock:
            try:
                self.halt()
            finally:
                self._open = False
                self._close()

    def _close(self):
        for device in [*self._gpio.values(), self._beat, self._serial]:
            if device is not None:
                device.close()
        self._gpio, self._beat, self._serial = {}, None, None

    # [cheesecake] ---- sensors: nothing is reported until you have real readings ----
    # [cheesecake] Call these from your own thread, started in start():
    #
    #   battery, 0..1:
    #       self.ctx.emit("battery", (volts - 6.4) / (8.4 - 6.4))   # 2S Li-ion, measure your own
    #
    #   wheel-encoder odometry (metres each wheel moved since the last reading):
    #       from zfleet.api import Pose
    #       d, turn = (dl + dr) / 2, (dr - dl) / self.cfg["wheel_separation"]
    #       self.x += d * math.cos(self.yaw + turn / 2)
    #       self.y += d * math.sin(self.yaw + turn / 2)
    #       self.yaw += turn
    #       self.ctx.emit("pose", Pose(self.x, self.y, self.yaw))   # drifts
    #       self.ctx.emit("vel", (d / dt, 0.0, turn / dt))


@camera("picamera2")
class PiCamera(Camera):
    """Raspberry Pi camera module (CSI ribbon). USB webcams use the built-in `webcam` source."""
    DEFAULTS = {**COMMON, "device": 0}

    def start(self):
        try:
            from picamera2 import Picamera2
        except ImportError as e:
            raise RuntimeError("source picamera2 needs: sudo apt install python3-picamera2, "
                               "and a venv with --system-site-packages") from e
        self.cam = Picamera2(self.cfg.get("device") or 0)
        try:
            size = (self.cfg.get("width") or 640, self.cfg.get("height") or 480)
            # [cheesecake] "RGB888" gives B, G, R order, which is what OpenCV wants
            self.cam.configure(self.cam.create_video_configuration(main={"format": "RGB888", "size": size}))
            self.cam.start()
        except Exception:
            self.cam.close()
            raise

    def read(self, timeout=1.0):
        # [cheesecake] blocks until the next frame
        return self.cam.capture_array("main")

    def stop(self):
        self.cam.stop()
        self.cam.close()
