"""Small deterministic multi-room simulator."""
import heapq
import math
import threading
import time

import numpy as np

from ..api import Driver, MapData, Pose, ScanData, Unsupported, driver


@driver("sim")
class SimDriver(Driver):
    DEFAULTS = {"start": [1.0, 1.0, 0.0], "seed": 1, "resolution": 0.1, "scan_rays": 120}
    MODES = ("idle", "auto", "slow")

    def __init__(self, cfg, ctx):
        super().__init__(cfg, ctx)
        self.x, self.y, self.yaw = [float(x) for x in cfg.get("start", [1, 1, 0])]
        self.v = (0.0, 0.0, 0.0)
        self.battery = 1.0
        self.mode = "idle"
        self.nav = "idle"
        self.route_points = []
        self._goal = None
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self.res = float(cfg.get("resolution", 0.1))
        self.w, self.h = 120, 80
        self.walls = self._world()
        self.seen = np.full((self.h, self.w), 255, dtype=np.uint8)

    def _world(self):
        cells = np.zeros((self.h, self.w), dtype=bool)
        cells[0, :] = cells[-1, :] = True
        cells[:, 0] = cells[:, -1] = True
        # [cheesecake] partition walls leave door-sized openings between rooms.
        for x, gap in ((40, (34, 47)), (80, (20, 33))):
            cells[:, x] = True
            cells[gap[0]:gap[1], x] = False
        cells[40, :] = True
        cells[40, 52:67] = False
        return cells

    def start(self):
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, name="zfleet-sim", daemon=True)
        self._thread.start()

    def stop(self):
        self._stop.set()
        if hasattr(self, "_thread"):
            self._thread.join(timeout=2)
        self.halt()

    def drive(self, vx, vy, wz):
        with self._lock:
            self.v = (float(vx), float(vy), float(wz))

    def halt(self):
        with self._lock:
            self.v = (0.0, 0.0, 0.0)

    def goal(self, x, y, yaw=None):
        path = self._astar((self.x, self.y), (float(x), float(y)))
        if not path:
            raise Unsupported("goal is blocked or unreachable")
        with self._lock:
            self.route_points = path
            self._goal = (float(x), float(y), yaw)
            self.nav = "active"
        self.ctx.emit("nav", "active")
        self.ctx.emit("path", path)

    def route(self, points):
        if len(points) > 100:
            raise ValueError("route supports at most 100 points")
        path = []
        current = (self.x, self.y)
        for point in points:
            part = self._astar(current, (float(point["x"]), float(point["y"])))
            if not part:
                raise Unsupported("route point is blocked or unreachable")
            path.extend(part[1:] if path else part)
            current = (float(point["x"]), float(point["y"]))
        with self._lock:
            self.route_points = path
            self._goal = (current[0], current[1], points[-1].get("yaw") if points else None)
            self.nav = "active" if points else "idle"
        self.ctx.emit("nav", self.nav)
        self.ctx.emit("path", path)

    def cancel(self):
        with self._lock:
            self.nav, self._goal, self.route_points = "canceled", None, []
        self.ctx.emit("nav", "canceled")
        self.ctx.emit("path", [])

    def set_mode(self, mode):
        if mode not in self.MODES:
            raise ValueError("unsupported mode")
        self.mode = mode
        self.ctx.emit("mode", mode)

    def set_pose(self, x, y, yaw):
        with self._lock:
            self.x, self.y, self.yaw = float(x), float(y), float(yaw)
        self.ctx.emit("pose", Pose(self.x, self.y, self.yaw))

    def _astar(self, start, goal):
        def cell(p):
            return (min(self.w - 1, max(0, int(p[0] / self.res))), min(self.h - 1, max(0, int(p[1] / self.res))))
        s, g = cell(start), cell(goal)
        if self.walls[s[1], s[0]] or self.walls[g[1], g[0]]:
            return []
        todo = [(0.0, s)]
        cost, prev = {s: 0.0}, {}
        while todo:
            _, at = heapq.heappop(todo)
            if at == g:
                break
            for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)):
                n = (at[0] + dx, at[1] + dy)
                if not (0 < n[0] < self.w - 1 and 0 < n[1] < self.h - 1) or self.walls[n[1], n[0]]:
                    continue
                c = cost[at] + (1.414 if dx and dy else 1)
                if c < cost.get(n, 1e99):
                    cost[n], prev[n] = c, at
                    heapq.heappush(todo, (c + math.hypot(g[0] - n[0], g[1] - n[1]), n))
        if g not in cost:
            return []
        out = [g]
        while out[-1] != s:
            out.append(prev[out[-1]])
        out.reverse()
        return [((x + 0.5) * self.res, (y + 0.5) * self.res) for x, y in out[::max(1, len(out) // 120)]]

    def _raycast(self):
        angles = self.yaw + np.linspace(-math.pi, math.pi, int(self.cfg.get("scan_rays", 120)), endpoint=False)
        ranges = np.full(len(angles), 8.0)
        for d in np.arange(0.1, 8.01, self.res / 2):
            xs = self.x + np.cos(angles) * d
            ys = self.y + np.sin(angles) * d
            ix, iy = (xs / self.res).astype(int), (ys / self.res).astype(int)
            inside = (ix >= 0) & (iy >= 0) & (ix < self.w) & (iy < self.h)
            hit = np.zeros(len(angles), dtype=bool)
            hit[inside] = self.walls[iy[inside], ix[inside]]
            fresh = hit & (ranges == 8.0)
            ranges[fresh] = d
            self.seen[iy[inside], ix[inside]] = np.where(hit[inside], 100, 0)
            if np.all(ranges < 8):
                break
        pts = np.column_stack((self.x + np.cos(angles) * ranges, self.y + np.sin(angles) * ranges)).astype(np.float32)
        return pts

    def _run(self):
        last = time.monotonic()
        while not self._stop.wait(0.05):
            now = time.monotonic()
            dt, last = min(0.1, now - last), now
            arrived = False
            with self._lock:
                vx, vy, wz = self.v
                if self.nav == "active" and self.route_points:
                    tx, ty = self.route_points[0]
                    dx, dy = tx - self.x, ty - self.y
                    if math.hypot(dx, dy) < 0.12:
                        self.route_points.pop(0)
                        if not self.route_points:
                            self.nav, self._goal = "succeeded", None
                            arrived = True
                    else:
                        desired = math.atan2(dy, dx)
                        err = math.atan2(math.sin(desired - self.yaw), math.cos(desired - self.yaw))
                        vx, vy, wz = min(0.45, math.hypot(dx, dy)), 0.0, max(-1.0, min(1.0, err * 2.5))
                yaw = self.yaw + wz * dt
                dx = (vx * math.cos(yaw) - vy * math.sin(yaw)) * dt
                dy = (vx * math.sin(yaw) + vy * math.cos(yaw)) * dt
                nx, ny = self.x + dx, self.y + dy
                ix, iy = int(nx / self.res), int(ny / self.res)
                if 0 <= ix < self.w and 0 <= iy < self.h and not self.walls[iy, ix]:
                    self.x, self.y = nx, ny
                self.yaw = yaw
                self.battery = max(0.0, self.battery - (abs(vx) + abs(vy) + abs(wz) * 0.1) * dt * 0.0002)
                pose, vel, scan = Pose(self.x, self.y, self.yaw), (vx, vy, wz), self._raycast()
                map_data = MapData(self.res, Pose(0, 0, 0), self.seen.copy())
            # [cheesecake] emit outside the lock: a slow listener must not delay halt()
            if arrived:
                self.ctx.emit("nav", "succeeded")
                self.ctx.emit("path", [])
            self.ctx.emit("pose", pose)
            self.ctx.emit("vel", vel)
            self.ctx.emit("battery", self.battery)
            self.ctx.emit("mode", self.mode)
            self.ctx.emit("scan", ScanData(time.time(), scan))
            self.ctx.emit("map", map_data)

