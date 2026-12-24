"""Command arbitration state machine. Every method is atomic under `lock`."""
import math
import threading
import time

ZERO = (0.0, 0.0, 0.0)


class Safety:
    def __init__(self, limits=None, deadman_s=0.3, lease_s=3.0, on_operator_lost="cancel", clock=None):
        self.limits = dict(limits or {"vx": 0.5, "vy": 0.5, "wz": 1.0})
        self.deadman_s, self.lease_s = float(deadman_s), float(lease_s)
        self.on_operator_lost = on_operator_lost
        self.clock = clock or time.perf_counter  # [cheesecake] monotonic is 15 ms coarse on Windows
        self.lock = threading.RLock()
        self.operator = self.operator_name = None
        self.lease_until = 0.0
        self.last_seq = -1
        self.last_cmd = 0.0
        self.target = ZERO
        self.nav = "idle"
        self.cancels = 0  # [cheesecake] bumps whenever a goal is stopped
        self.estop_latched = False
        self.reset_needs_zero = False
        self.closed = False
        self.stop_reason = None
        # [cheesecake] pending until tick() takes them, so no path can lose a stop
        self._halt = self._cancel = False

    def _stop(self, reason, cancel=False, halt=True):
        if halt or self.target != ZERO:
            self._halt = True
        self.target = ZERO
        self.stop_reason = reason
        if cancel:
            self._cancel_goal()

    def _cancel_goal(self):
        if self.nav == "active":
            self.nav, self._cancel = "canceled", True
            self.cancels += 1

    def _expire(self):
        now = self.clock()
        if self.operator and now >= self.lease_until:
            self._stop("lease", self.on_operator_lost == "cancel")
            self.operator = self.operator_name = None
            self.lease_until = 0.0
        if self.target != ZERO and now - self.last_cmd >= self.deadman_s:
            self._stop("deadman")

    def holds(self, op):
        with self.lock:
            self._expire()
            return op is not None and op == self.operator

    def drive_target(self):
        """The velocity that may be sent right now, or None."""
        with self.lock:
            self._expire()
            return None if self.closed or self.estop_latched or self.target == ZERO else self.target

    def acquire(self, op, name=None, force=False):
        with self.lock:
            self._expire()
            if not isinstance(op, str) or not op:
                return False, "invalid operator"
            if self.operator and self.operator != op and not force:
                return False, "lease held by another operator"
            if self.operator != op:
                self._stop("lease", halt=False)
                self.last_seq = -1
                self.operator = op
            self.operator_name = None if name is None else str(name)[:64]
            self.lease_until = self.clock() + self.lease_s
            return True, None

    def release(self, op):
        with self.lock:
            self._expire()
            if not op or self.operator != op:
                return False, "lease not held by operator"
            self._stop("lease", self.on_operator_lost == "cancel")
            self.operator = self.operator_name = None
            self.lease_until = 0.0
            return True, None

    def velocity(self, op, seq, vx, vy, wz):
        with self.lock:
            self._expire()
            if self.closed:
                return False, "shutting down"
            if self.estop_latched:
                return False, "estop"
            if not op or self.operator != op:
                return False, "lease required"
            if not isinstance(seq, int) or isinstance(seq, bool) or seq <= self.last_seq:
                return False, "stale sequence"
            vals = (vx, vy, wz)
            if any(not isinstance(v, (int, float)) or isinstance(v, bool) or not math.isfinite(float(v)) for v in vals):
                return False, "velocity must be finite"
            if self.reset_needs_zero and any(float(v) != 0.0 for v in vals):
                return False, "estop reset requires zero velocity"
            self.last_seq = seq
            self.last_cmd = now = self.clock()
            self.lease_until = now + self.lease_s
            self.reset_needs_zero = False
            lims = (self.limits["vx"], self.limits["vy"], self.limits["wz"])
            clipped = tuple(max(-lim, min(lim, float(v))) for v, lim in zip(vals, lims))
            if clipped != ZERO:
                self._cancel_goal()
                self.target, self.stop_reason = clipped, None
            else:
                # [cheesecake] releasing the stick halts; a zero while idle leaves navigation alone
                self._stop("deadman", halt=False)
            return True, None

    def goal(self, op):
        with self.lock:
            self._expire()
            if self.closed:
                return False, "shutting down"
            if self.estop_latched or self.reset_needs_zero:
                return False, "estop"
            if not op or self.operator != op:
                return False, "lease required"
            if self.target != ZERO:
                return False, "teleop active"
            self.nav, self.stop_reason = "active", None
            return True, None

    def cancel(self, op):
        with self.lock:
            self._expire()
            if not op or self.operator != op:
                return False, "lease required"
            self._stop(None, True)
            self._cancel = True  # [cheesecake] even if we think nothing is active
            return True, None

    def estop(self):
        with self.lock:
            self.estop_latched = True
            self.reset_needs_zero = False
            self._stop("estop", True)
            self._cancel = True
            return True, None

    def estop_reset(self, op):
        with self.lock:
            self._expire()
            if not op or self.operator != op:
                return False, "lease required"
            self.estop_latched = False
            self.reset_needs_zero = True
            self.target = ZERO
            self._halt = True
            return True, None

    def link_lost(self):
        with self.lock:
            self._stop("link", self.on_operator_lost == "cancel")
            self.operator = self.operator_name = None
            self.lease_until = 0.0

    def close(self):
        with self.lock:
            self.closed = True
            self._stop("link", True)
            self._cancel = True

    def tick(self):
        with self.lock:
            self._expire()
            edge, cancel = self._halt, self._cancel
            self._halt = self._cancel = False
            halt = edge or self.estop_latched
            drive = None if halt or self.closed or self.target == ZERO else self.target
            return {"halt": halt, "edge": edge, "cancel": cancel, "drive": drive}

    def state(self):
        with self.lock:
            return {"operator": self.operator, "operator_name": self.operator_name,
                    "nav": self.nav, "estop": self.estop_latched, "stop_reason": self.stop_reason,
                    "cmd_age": max(0.0, self.clock() - self.last_cmd) if self.last_cmd else None}


SafetyMachine = Safety
