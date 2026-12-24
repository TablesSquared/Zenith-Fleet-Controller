# Design

Control many robots from one PC, over Zenoh only. Independent implementation, written from this
document. It contains no code, schemas, names or data from any employer system, and no weapon or
targeting features.

## Shape

```
central PC (station)                                  robot (agent)
browser UI --ws 127.0.0.1:10000--> gate --> zenohd <--tcp 7447--> zfleet agent --> driver (ros2 | sim | plugin)
            zenoh-ts                 router               eclipse-zenoh
```

| Part | Folder | Stack |
|---|---|---|
| Agent + CLI | `zfleet/` | Python >=3.9, eclipse-zenoh 1.10.x, PyYAML, numpy. Optional: opencv, PyAV, rclpy |
| UI | `ui/` | TypeScript, React, Vite, @eclipse-zenoh/zenoh-ts 1.10.x, canvas 2D |
| Robot configs | `configs/*.yaml` | template, tita, slam-biped, microduck |
| Drop-in mods | `plugins/agent/*.py`, `plugins/ui/*.js` | loaded at start, no rebuild |

The Python package is `zfleet`, never `zenoh`: that import name belongs to eclipse-zenoh.
HTTP on 127.0.0.1 delivers the static UI files and the World switch ([Security](#security)). No robot data crosses HTTP.

## Rules

1. The robot is the safety authority. Speed clamp, deadman, lease and e-stop run in the agent. The UI is untrusted.
2. No robot-specific code in core. A new ROS 2 robot is a YAML file. A new non-ROS robot is one driver file.
3. Built-in panels and modules use the same public API as plugins.
4. Newest data wins. Video, scan, state and velocity drop when congested; they never queue.
5. No subscriber, no work. Encoding and map tiling stop when nobody is watching.
6. Every command that can be refused returns the reason to the operator.
7. Unknown values are `null` and shown as "unknown", never faked.

## Wire protocol, version 1

Root `zf/<robot_id>/`. `robot_id` matches `[a-z0-9_-]{1,32}`. JSON is UTF-8. Binary is little-endian.
Units: m, rad, m/s, rad/s, s. Poses are in the robot's `map.frame`, x forward, y left, yaw counter-clockwise.

| Key suffix | Kind | Payload | Priority / congestion |
|---|---|---|---|
| `alive` | liveliness token | none | |
| `info` | queryable + put at start | Info JSON | data / block |
| `state` | put, 5 Hz | State JSON | data / drop |
| `scan` | put, <=10 Hz | Scan binary | data_low / drop |
| `path` | put on change | `{"points":[[x,y],...]}` | data / drop |
| `map/meta` | put on change + queryable | MapMeta JSON | data / block |
| `map/tile/<tx>/<ty>` | put on change + queryable | Tile binary | data_low / block |
| `video/<camera>` | put | Frame binary | background / drop |
| `image/side`, `image/top` | queryable | image bytes, encoding = MIME type | data / block |
| `event` | put | `{"t","level":"info\|warn\|error","text"}` | data / block |
| `cmd/vel` | subscribed by agent | Vel JSON | real_time / drop, express |
| `rpc/<name>` | queryable | JSON in, `{"ok":bool,"error":str\|null,"data":any}` out | interactive_high |

**Info** `{"v":1,"id","name","kind","features":["drive","nav","slam","video"],"limits":{"vx","vy","wz"},"modes":[str],"map_frame":str|null,"footprint_radius":m,"cameras":[{"id","name","codec","width","height","fps"}],"rpcs":[str],"color":str|null,"geo":{"lat","lng","heading"}|null,"images":{"side":hash|null,"top":hash|null}}`

**State** `{"t":unix_s,"pose":{"x","y","yaw"}|null,"vel":{"vx","vy","wz"},"battery":0..1|null,"mode":str|null,"estop":bool,"nav":"idle"|"active"|"succeeded"|"failed"|"canceled","operator":str|null,"operator_name":str|null,"stop_reason":"estop"|"deadman"|"lease"|"link"|null,"cmd_age":s|null,"extra":{}}`

**Vel** `{"op":operator_id,"seq":int,"vx","vy","wz"}` at 20 Hz while driving, then one zero on release.

**RPC**

| Name | Params | Rule |
|---|---|---|
| `ping` | `{}` | returns `{"t":unix_s}` |
| `acquire` | `{"op","name","force":bool}` | takes the control lease. Without `force`, refused when another operator holds it |
| `release` | `{"op"}` | also stops motion |
| `estop` | `{}` | always accepted, no lease needed. Latches |
| `estop_reset` | `{"op"}` | lease needed. Motion stays inhibited until a zero `cmd/vel` arrives after the reset |
| `goal` | `{"op","x","y","yaw":rad\|null}` | lease + `nav` |
| `route` | `{"op","points":[{"x","y","yaw"}]}` | lease + `nav`, at most 100 points |
| `cancel` | `{"op"}` | lease |
| `mode` | `{"op","mode"}` | lease, mode must be listed in Info |
| `set_pose` | `{"op","x","y","yaw"}` | lease + `slam`. Relocalise on the map |
| `video_codec` | `{"camera","codec":"jpeg"\|"h264"}` | no lease. The UI asks for `jpeg` when WebCodecs cannot decode |

**Command safety.** One lock-guarded state machine in the agent orders every command. All timers use the agent's monotonic clock.
- Deadman: no accepted `cmd/vel` for `safety.deadman_s` (default 0.3) halts teleop. It does not depend on the lease.
- `cmd/vel` is accepted only from the lease holder, with finite numbers and `seq` above the last accepted. Each `acquire` that changes holder resets `seq` and zeroes the target.
- Teleop and navigation exclude each other: a non-zero `cmd/vel` cancels an active goal. While idle the agent sends no velocity, so it does not fight Nav2.
- While teleop is active and fresh, `driver.drive` is called at 20 Hz even when the target has not changed, so robots with their own command timeout keep moving.
- The control thread does no Zenoh I/O that can block. Halt always runs before cancel.
- E-stop latches: `driver.halt()` runs first and repeats at 20 Hz until reset, navigation is cancelled, and every goal and velocity is refused. The `ros2` driver can also hold a lock topic (`std_msgs/Bool`) for a `twist_mux`. It cannot stop a program that bypasses that mux; a physical stop is still needed.
- Lost router link counts as operator lost.
- An agent refuses to start when its `robot_id` is already alive.

A lease lasts 3 s and is renewed by `cmd/vel` or by calling `acquire` again; the UI renews every 1 s.
**When a lease expires** the agent stops teleop; if `safety.on_operator_lost` is `cancel` (default) it also cancels navigation, if `continue` the goal carries on.

**MapMeta** `{"frame","resolution":m,"width","height","origin":{"x","y","yaw"},"tile":64,"epoch":int}`. `epoch` changes when geometry changes, and then every tile is resent.
**Tile** 12-byte header `u32 epoch, u32 rev, u16 w, u16 h`, then zlib-compressed `w*h` bytes, row 0 = lowest y. Cell: 0..100 occupancy, 255 unknown. Edge tiles are smaller. `rev` rises on each change of that tile.
**Map snapshot.** Subscribe first, then query `map/meta` and `map/tile/**`; the queryable answers from memory with the full current set. The UI drops tiles whose epoch is not the current one or whose `rev` is not newer. On a new epoch it keeps the old map until every tile has arrived or 1.5 s passes, then swaps whole. It shows `n/total` tiles while incomplete.
**Scan** 16-byte header `f64 t, u32 n, u32 reserved`, then `n` pairs of `i16` x, y in centimetres, already in the map frame.
**Frame** 24-byte header `u8 version=1, u8 codec (0 jpeg, 1 h264 annex-b), u8 flags (bit0 keyframe), u8 reserved, u32 seq, f64 capture_t, u16 w, u16 h, u32 reserved`, then the data. H.264: baseline, no B-frames, SPS/PPS before every keyframe, keyframe at least every 1 s. After a gap in `seq` the UI waits for a keyframe. Frames are capped at 1 MB; larger ones are dropped with an event.
**Clocks.** Robot and PC clocks are never compared directly. Age and interpolation use local receive time. Video latency uses the offset estimated from `ping` and is labelled an estimate.

## Agent

```python
class Driver:                         # zfleet/api.py
    def __init__(self, cfg: dict, ctx: "Context"): ...
    def start(self): ...
    def stop(self): ...
    def drive(self, vx, vy, wz): ...  # already clamped
    def halt(self): ...               # immediate zero
    def goal(self, x, y, yaw): ...
    def route(self, points): ...
    def cancel(self): ...
    def set_mode(self, mode): ...
    def set_pose(self, x, y, yaw): ...

class Module:                         # a feature: slam, video, telemetry, yours
    def __init__(self, cfg: dict, ctx: "Context"): ...
    def start(self): ...
    def stop(self): ...
```

`Context`: `robot_id`, `config`, `driver`, `log`, `publish(suffix, bytes|dict, **qos)`, `rpc(name, fn, lease=True)`,
`on(topic, fn)` / `emit(topic, value)`. The driver emits `pose`, `vel`, `battery`, `mode`, `nav`, `path`, `scan`, `map`, `extra`; modules consume them. `zfleet/api.py` is the exact contract.
A method a driver does not support raises `Unsupported("reason")`, which becomes the RPC error text.

Registration: decorators `@driver("name")`, `@module("name")`, `@camera("name")`. Found from built-ins, then
`plugins/agent/*.py`, then the entry-point group `zfleet.plugins`. A plugin that fails to load is reported and skipped; the agent refuses to start only when the config names it.

Built-in drivers: `ros2` (topics, types and Nav2 action all from YAML), `sim` (small world with walls, lidar, map and simple go-to).
Built-in camera sources: `webcam` (OpenCV index, path or URL), `ros_image` (Image or CompressedImage), `test`.

Threading: Zenoh callbacks only store the newest value. One 50 Hz control thread owns clamp, deadman, lease and `driver.drive`. Each camera has its own thread and a one-frame slot.

## Config

One YAML per robot, unknown keys rejected with the nearest valid name. Each driver, module and camera class declares its own keys in `DEFAULTS`, so plugins are validated too.

```yaml
robot: {id: duck1, name: Duck 1, kind: microduck, color: null, footprint_radius: 0.10, geo: null,   # geo: {lat, lng, heading}
        image: microduck, image_top: null}               # built-in name, or a path next to this file
connect: ["tcp/192.168.1.10:7447"]
limits: {vx: 0.15, vy: 0.10, wz: 0.8}
safety: {deadman_s: 0.3, lease_s: 3.0, on_operator_lost: cancel}
driver: {type: ros2, ...}
nav: {enabled: true}
slam: {enabled: true, map_frame: lab, ...}
video: {enabled: true, cameras: [{id: front, source: webcam, codec: h264, width: 640, height: 480, fps: 30, ...}]}
modules: {my_plugin: {...}}
zenoh: {}        # raw Zenoh config, e.g. TLS and user/password
```
 `slam.enabled` and `video.enabled` are independent: SLAM only, webcam only, or both.
`extends: other.yaml` deep-merges. `${VAR:-default}` reads the environment. `--set a.b=c` overrides, so one microduck file serves a fleet (`--set robot.id=duck2`).

## UI

**Look.** Neutral graphite greys, nearly monochrome. Teal is a hint, used only for: the robot you pilot, the active tab, the one main action on screen, and live movement. If more than about 5 % of a resting screen is teal, it is too much. Amber = warning, red = stop. Hierarchy comes from spacing and text weight, not boxes and borders.
**Buttons.** A control is on screen only if it is needed now. Always visible: tabs, STOP ALL, and Pilot or Release for the current robot. Everything else appears on hover, focus or selection, sits in one "more" menu, or is in the Ctrl+K palette. Touch devices get the menu, since they have no hover. No empty panels: unknown rows, empty logs and unavailable features are not drawn.
**Robot images.** Each config can set `robot.image` (side view: tabs, table, inspector) and `robot.image_top` (seen from above, nose up: drawn on the map to scale and turned with the heading). A value is a built-in name or a PNG, WebP, JPEG or SVG file, at most 512 KB. The agent serves the bytes over Zenoh, so the station needs no copy; the UI caches them by hash and shows them only through `<img>` or canvas, never as inline markup. Without `image_top` the map draws a plain disc with a heading mark. Images are grey with a teal hint; offline robots lose the teal.

**Full-screen map.** The map fills the window edge to edge; everything else floats over it as soft graphite cards (radius 12, slight translucency, no outline) and leaves when it is not needed. Map detail is thin light lines on near-black: streets and building outlines at globe and street level, walls at robot range. Markers are the brightest thing on screen. Thin leader lines join a label or card to its robot.
**Tabs hide themselves.** At rest the tab strip is a slim line at the top edge with one small status mark per robot, so the fleet's state is still visible. It opens when the pointer reaches the top edge, on keyboard focus, on Ctrl+1..9, or on a tap, and closes 600 ms after the pointer leaves. A robot that raises a warning, e-stops or drops offline opens its own tab for 4 s. A setting keeps the strip open. STOP ALL never hides.
**Command wheel.** Clicking a robot (map, tab strip or fleet list) glides it to the centre, enlarges and lights it, dims everything else, and opens a ring of choices around it, in the manner of a game's battle menu. Default choices:

| Choice | Key | Effect |
|---|---|---|
| Control | Enter | the pilot confirmation. Takes the lease and starts driving; names the other pilot and asks again when it is held |
| Stop | X | e-stop for this robot, at once, no confirmation. Shown as Reset while stopped |
| Go to | G | then click the map; needs `nav`, takes the lease after confirmation |
| Camera | C | video; needs `video` |
| Follow | F | the map follows this robot |
| Details | I | inspector card |

Opening the wheel never takes control or moves a robot. Choices can be reached by pointer, by their letter, by arrow keys, by gamepad stick or d-pad, and by touch; Esc or a click outside closes it and returns the view to where it was. It opens in at most 180 ms and accepts input from its first frame. Under reduced motion it appears at once. A robot without a position gets the same wheel at the centre of the screen. While you are driving one robot, opening another robot's wheel sends zero to the first.
Plugins add choices with `defineAction`; more than 8 go under "More".

Layout, a VS Code-like shell (shown with the tab strip open):

```
[ Overview | * duck1 | * duck2 | ! tita | + ]            4 robots, 2 moving     [STOP ALL]
+---------------------------------------------------------+-------------------------------+
| centre: map (Overview), or this robot's map / video     | Overview: robot table         |
|                                                         | Robot tab: inspector          |
+---------------------------------------------------------+-------------------------------+
  drive strip: pilot name, stick, speed scale, RTT
```

**Tabs.** `Overview` is pinned first. Every live robot gets a tab, and the strip scrolls when full; tabs can be reordered, closed and reopened. Ctrl+1..9 switches.
Each tab has an indicator with shape and text as well as colour: online idle, moving, navigating, piloted by you, piloted by someone else, warning, e-stop, offline. Offline tabs stay, greyed, with "last seen".
A robot tab shows map, video or both split, decided by its Info `features` and remembered per robot.
Changing tab never moves control silently: switching away from a robot being driven sends zero first.

**Overview table.** Columns: status, name, activity, battery, link RTT, pilot. Sortable, keyboard usable.
Clicking a name: the map glides to that robot (<=350 ms, instant under reduced motion), selects it with a ring and heading, dims the others, and opens its command wheel.
**Selecting never takes control.** Only choosing Control in the wheel (or Enter) calls `acquire` and opens the robot's tab. A robot with no pose shows "no position" and the map does not move.

**Map.** One canvas. Tiles cached as bitmaps at whole-cell alignment, never smoothed when zoomed in, so walls stay where the data puts them. Redraw only on change.
Zoom goes to the cursor with inertia; pan by drag; F follows; 0 fits all. Scale bar, grid and cursor coordinates in metres.
Free space, wall and unknown are three clear tones, walls crisp teal-white. Robots drawn at true footprint with heading, name, trail and planned path; a minimum on-screen size keeps them visible, with the true footprint outlined.
Pose is interpolated between updates by at most one update period and never extrapolated. Data older than 1 s is drawn faded with its age.
Click = goal preview with confirm, drag = goal with heading, Shift+click = add waypoint. With several robots selected, goals are spread so they do not share one point.
Robots with the same `map_frame` share a map; other frames are listed in a map switcher.

**Globe zoom.** One continuous zoom: globe, country, simplified streets, then the live SLAM map at robot range.
`robot.geo` anchors the map frame: latitude and longitude of its origin and the compass bearing of its +x axis. Robots without `geo` stay in the metric map and are listed as "not placed"; no location is ever guessed.
- MapLibre GL draws the globe and streets, loaded only on first zoom-out, so normal use pays nothing.
- Below about 2 px/m the geographic view takes over with a cross-fade; above it the metric canvas is in charge. Scale, centre and rotation match at the hand-over, so nothing jumps. The metric map always stays x-right; the geographic view turns by `heading` during the fade.
- Robots become pins, clustered per site with counts and the worst status. Clicking a site flies down to its map.
- Default basemap is a bundled coastline (Natural Earth), fully offline. Streets are opt-in with one button, because tile requests tell the tile server which area is on screen. The choice is remembered and the source URL is a setting. Offline or failed tiles fall back to the coastline.
- Goals can only be placed on the metric map. Streets are context, not something to navigate by.

**Panel API**, the same for built-in and drop-in:

```ts
definePanel({ id, title, slot: 'center'|'right'|'bottom'|'overlay', scope: 'overview'|'robot'|'both', order?, requires?: Feature[],
              mount(el: HTMLElement, api: Api): () => void })
```

`Api`: `robots` (store with subscribe), `selection`, `tabs`, `call(robot, rpc, params)`, `subscribe(keySuffix, robot, fn)`, `map` (add layers, world/screen transforms, `flyTo`), `keys`, `settings`, `toast`.
Also `defineMapLayer`, `defineCommand`, `defineAction` (command wheel), `defineColumn` (overview table) and `defineStatus` (tab indicator rule). Drop-ins are ES modules in `plugins/ui/`, listed by the station in `/plugins.json`.

**Drive.** WASD + QE, gamepad, on-screen stick. Sends to the piloted robot, or to every piloted robot when "group drive" is on. Each robot keeps its own lease, deadman and limits; there is no fleet-wide atomic motion. If any member loses its lease, link or e-stops, group drive sends zero to all and turns off. Blur, hidden tab, or disconnect sends zero.
**Controls.** Every action (drive axes, stop, e-stop, speed up/down, next/previous robot, fit, follow, your plugin commands) can be bound to a key, gamepad button or axis in Controls settings: press "Change", then press the new input. Conflicts are shown before saving. Profiles can be named, exported and imported as JSON, and reset.
STOP ALL can be rebound but never left without a key, and its on-screen button cannot be hidden.
A small controls guide shows a keyboard and gamepad picture with what each input does now, lights up live as inputs are pressed, and can be pinned, collapsed or hidden. It is drawn from the active bindings, so it is never out of date.
On-screen stick, keyboard driving and gamepad each have their own switch. Turning one off while it is driving sends zero first.
**Video.** H.264 through WebCodecs, JPEG through createImageBitmap. Decode only what is visible, draw only the newest frame.

## CLI

`zfleet station [--secure|--no-secure] [--world|--no-world] [--dev-origin URL]` (starts router and UI) · `zfleet agent <config>` · `zfleet demo` (station and sim fleet) · `zfleet new` (config wizard) · `zfleet check <config>` · `zfleet setup` (fetch the matching router and plugin) · `zfleet plugin new driver|module|panel <name>`

## Security

**Gate.** The router's remote-api websocket checks neither Origin nor password (plugin 1.10.2 has only TLS settings), so the station never exposes it. The plugin binds a random `127.a.b.c` address and port (macOS has only 127.0.0.1: random port), which the static server never returns. The gate listens on `127.0.0.1:<ws-port>`, reads the upgrade request (8 KB, 3 s), requires `Host` 127.0.0.1 or localhost with its port and `Origin` equal to the station's UI (or a `--dev-origin`, e.g. `http://localhost:5173` for Vite), then copies bytes both ways without parsing frames.

**HTTP.** `GET /station.json` returns `{"world": "disabled"|"missing"|"off"|"on"}`. `POST /world` with `{"on": bool}` starts or stops `zfleet-world`, remembers the choice and returns the same object. The POST needs our `Host`, an `Origin` equal to it and `Content-Type: application/json`; when disabled it answers 403.

**Secure mode.** Port 7447 listens on the network. `zfleet station --secure` requires Zenoh user/password (remembered; `--no-secure` turns it off). The password is created once in `~/.zfleet/credentials`, readable by that user only. Each robot sets `ZFLEET_PASSWORD` and adds:

```yaml
zenoh:
  transport/auth/usrpwd: {user: zfleet, password: "${ZFLEET_PASSWORD}"}
```

An agent with a missing or wrong password exits with an error. The station passes `ZFLEET_USER` and `ZFLEET_PASSWORD` to `zfleet-world` in its environment. `zfleet demo` listens on loopback only and uses no password.

**Still open.** Anyone with local access to the PC can read the router's files and reach its loopback ports. Traffic is unencrypted unless TLS is configured. The UI cannot tell operators apart: the lease prevents accidents, not intruders.

## Later, not in v1

Recorded telemetry with replay, map alignment between frames, bandwidth profiles, remote config deployment, GPS navigation, downloaded offline street regions, multi-PC operator accounts.
