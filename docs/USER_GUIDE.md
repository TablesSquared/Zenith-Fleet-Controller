# User guide

1. [Install and try the demo](#install-and-try-the-demo)
2. [The screen](#the-screen)
3. [Pick a robot and choose what to do](#pick-a-robot-and-choose-what-to-do)
4. [Drive](#drive)
5. [Send robots to a place](#send-robots-to-a-place)
6. [Stop](#stop)
7. [Change the controls](#change-the-controls)
8. [Globe and World layers](#globe-and-world-layers)
9. [Before you drive a real robot](#before-you-drive-a-real-robot)
10. [Connect a real robot](#connect-a-real-robot)
11. [Password mode](#password-mode)
12. [Troubleshooting](#troubleshooting)

## Install and try the demo

Follow the quick start in the [README](../README.md), then run `zfleet demo` from the repository folder. It
starts the station and three simulated robots, and opens `http://127.0.0.1:8080` in the browser. Nothing in the
demo is reachable from the network. Press Ctrl+C in the terminal to end it.

Use a current version of Chrome or Edge. Demo 3 has no map position on purpose, so you can see how a robot
without SLAM looks. The moving colour bars are the demo's test camera.

## The screen

![The map at rest](images/map.png)

| Where | What |
|---|---|
| Whole window | The live map. Light lines are walls, grey is explored floor, dark is unknown |
| Top left dots | One per robot. Hollow: idle. Teal: driving or under your control. Red: e-stopped |
| Left button | Robot list (`L`) |
| Top right | Events, controls settings, and **STOP ALL**, which is always visible |
| Below that | `Follow`, `Fit` and `Layers` for the map |

Move the pointer to the dots, or press `T`, and the tabs slide out. They hide again by themselves; **Keep open**
pins them.

![Robot tabs](images/tabs.png)

### Moving around the map

| Do this | To |
|---|---|
| Drag, or arrow keys | Pan |
| Mouse wheel, pinch, double-click | Zoom towards the pointer |
| `0` | Fit all robots |
| `F` | Follow the selected robot |
| `Ctrl+K` | Find any command by name |

## Pick a robot and choose what to do

Open the robot list with `L`. It shows each robot's state and battery.

![Robot list](images/robot-list.png)

Click a robot in the list, or its tab. The map flies to it, dims everything else, and a ring of choices opens
around it. Check that it is the robot you mean, then choose.

![Command wheel](images/command-wheel.png)

| Choice | Key | Does |
|---|---|---|
| Control | `Enter` | Take control and drive |
| Go to | `G` | Click a place on the map to send it there |
| Camera | `C` | Show its video |
| Stop / Reset | `X` | E-stop this robot, or reset its e-stop |
| Follow | `F` | Keep the map centred on it |
| Details | `I` | Open its details card |

Choices a robot does not support are not shown. `Esc` closes the wheel. Plugins can add choices.

The details card shows position, speed, limits, link delay, who is driving, and why the robot last stopped.

![Details card of an e-stopped robot](images/details.png)

## Drive

Choose **Control**. The drive bar appears at the bottom, and a robot with a camera shows map and video side by
side. `Map`, `Video` and `Split` change that.

![Driving with map and video](images/driving.png)

| Key | Gamepad | Does |
|---|---|---|
| `W` `S` | Left stick up, down | Forward, backward |
| `A` `D` | Right stick left, right | Turn |
| `Q` `E` | Left stick left, right | Strafe, if the robot can |
| `=` `-` | RB, LB | Faster, slower |
| `]` `[` | D-pad right, left | Next, previous robot |
| `Space` | B / Circle | **STOP ALL** |

Press `?` for this list on screen at any time. It shows your own key settings.

![Controls guide](images/controls-guide.png)

- The robot moves only while you hold a key or stick. Let go and it stops.
- Only one person can drive a robot at a time. **Release** gives control back.
- **Group drive** appears when you control several robots. Turn it on to send the same movement to all of them.
  It starts off.

## Send robots to a place

This needs a robot with navigation, for example Nav2.

1. Choose **Go to** on the wheel, then click the map. A ring shows the goal.
2. Press **Send**, press `Enter`, or click the ring again. `Esc` cancels.

![Placing a goal](images/goal.png)

| Do this | To |
|---|---|
| Drag from the goal ring | Set the direction the robot should face |
| Shift-click robots | Select several; they get spread-out goals so they do not share one spot |
| Shift-click places | Make a route with several stops |
| Ctrl-click and drag | Place a goal and its direction in one move |

Nothing is sent until you confirm.

## Stop

| Action | Result |
|---|---|
| Let go of the controls | The robot stops |
| `Space` or **STOP ALL** | Every robot is e-stopped |
| **Stop** on the wheel | That robot is e-stopped |

An e-stopped robot ignores driving and goals until someone presses **Reset e-stop**. It does not continue its old
goal after a reset. If the browser closes or the network drops, the agent on the robot stops it.

**This is a software stop.** It cannot help if the robot's own computer or motor controller hangs. Keep a physical
stop within reach.

## Change the controls

Open the settings button at the top right, or press `Ctrl+K` and type "controls".

![Controls settings](images/controls-settings.png)

- **Change** adds a key, gamepad button or stick to an action. The cross removes one.
- **On-screen stick**, **Keyboard driving** and **Gamepad** can each be switched off.
- Profiles keep different layouts. **Export** and **Import** move them to another PC.

Your name here is what other operators see while you drive.

## Globe and World layers

Keep zooming out: the map becomes streets, then a globe with a pin for each site. Click a pin, or zoom in on it, to
return to its robots. A site appears here only if the robot's config has `robot.geo` (latitude, longitude and
heading of the map origin).

**Streets** (the folded map button) is off by default. When on, the tile server OpenFreeMap can see which area
you look at.

![Streets around a site](images/streets.png)

### World layers (optional)

The globe button opens the World layers: aircraft, satellites, traffic cameras, mapped plate-reader locations,
earthquakes, rain radar, fires, launches and ships. Switch on the ones you want, and click an item for details.

![World layers](images/world.png)

- They are for looking only. They never reach a robot, and they pause while you drive.
- **Turn World off** stops the service completely. `zfleet station --no-world` also hides the button. Or use the
  `zenith-core` download, which does not contain it.
- From source, build it once with [Rust](https://rustup.rs): `cd world && cargo build --release`.
- Coverage depends on public sources. Ships cover the Baltic only. Singapore's feed listed 8 cameras when last
  checked (2026-12-24). The plate-reader source is often busy and may fail to load.
- Fires need a free NASA key: set `FIRMS_MAP_KEY` before you start the station.

## Before you drive a real robot

None of the robot configs has been run on its robot yet. Values marked `UNVERIFIED` in a config are taken from
documentation or are guesses.

1. Lift the wheels or legs off the ground.
2. Keep `limits` low.
3. Check forward, turn and strafe directions.
4. Press STOP ALL while moving. It must stop at once.
5. Disconnect the network while moving. It must stop.
6. Only then put it on the floor, with a physical stop in reach.

## Connect a real robot

**On the control PC**, run `zfleet station`. Robots connect to TCP port 7447, so allow that in the firewall when
asked. Find the PC's address with `ipconfig` (Windows) or `ip addr` (Linux).

**On the robot**, install Python 3.9 or newer and this repository, then `pip install -e ".[video]"`. The robot
needs neither `zfleet setup` nor the interface. Put the control PC's address in the config:

```yaml
connect: ["tcp/192.168.1.10:7447"]
```

Then check and start it from the repository folder:

```
zfleet check configs/tita.yaml
zfleet agent configs/tita.yaml
```

The robot appears in the station by itself.

| Robot | Config | Notes |
|---|---|---|
| TITA | `tita.yaml` | Driving and video, no SLAM. Build and source `tita_locomotion_interfaces`, set `TITA_NS`, pick USE-SDK on the remote. Do not run the vendor `sdk_launch.py` at the same time |
| SLAM biped | `slam-biped.yaml` | Driving, map and goals. Start its base driver, slam_toolbox and Nav2 first |
| Microduck | `microduck.yaml` | Everything. Start the duck's ROS nodes in its own namespace, `/duck1`. For the next: `--set robot.id=duck2` |
| RoboMaster EP | `robomaster-ep.yaml` | Driving and video, runs on a PC. **It may keep rolling if the link drops.** See [Adding a robot](ADDING_A_ROBOT.md#dji-robomaster-ep) |
| Raspberry Pi | `raspberry-pi.yaml` | Two motors and a camera, no ROS. See [the Pi guide](RASPBERRY_PI.md) |

### Make your own config

`zfleet new` asks a few questions and writes the file. On a ROS 2 robot, `zfleet new --discover` also proposes
topics from what is running. For a robot with only SLAM, only a webcam, or both:

```
zfleet new --id bot1 --mode slam   --router 192.168.1.10
zfleet new --id cam1 --mode webcam --router 192.168.1.10
zfleet new --id bot2 --mode both   --router 192.168.1.10 --camera webcam:0
```

The driver is ROS 2 unless you add `--driver basic` (motors on a Raspberry Pi or Arduino) or `--driver sim`.

[`configs/template.yaml`](../configs/template.yaml) explains every setting. `robot.image` sets the picture: a
built-in name, or your own PNG, WebP, JPEG or SVG file up to 512 KB. `robot.image_top` is the view from above on
the map.

## Password mode

Without a password, anyone on the same network can drive your robots. On a shared network use:

```
zfleet station --secure
```

The station creates a password in `.zfleet/credentials` in your user folder, in the form `zfleet:password`. On
each robot, set the environment variable `ZFLEET_PASSWORD` to the part after the colon and add this to its config:

```yaml
zenoh:
  transport/auth/usrpwd: {user: zfleet, password: "${ZFLEET_PASSWORD}"}
```

The choice is remembered; `--no-secure` turns it off. The password decides who may connect, but the traffic is not
encrypted. Do not commit the password.

## Troubleshooting

| Problem | Try |
|---|---|
| Windows asks to let `zenohd` use the network | Expected the first time you run `zfleet station`, because robots connect to it. Allow it for the network type you use. Windows remembers it per program file, so it asks again only if `zenohd.exe` moves or your network type is not allowed yet. `zfleet demo` stays on this PC and should not ask |
| Page is empty, no robots | Is the agent running? Is `connect` the control PC's address? Is port 7447 allowed in its firewall? |
| `the router at ... refuses this robot` | Wrong or missing `ZFLEET_PASSWORD` |
| Robot listed but not on the map | It sends no position. Check SLAM is running and `driver.pose` in its config |
| Map or video missing | Run `zfleet check <config>` on the robot; it tests topics and cameras |
| `OpenCV missing: demo runs without video` | `pip install -e ".[video]"` |
| Robot will not move | Is it e-stopped? Is somebody else driving it? Is that axis limit 0? |
| Port already in use | Another station is running, or choose others with `--tcp-port`, `--ws-port` and `--http-port` |
| No World button | Build `world/`, or use `zenith-full`. If you used `--no-world` before, start once with `--world` |

The router's log is `.zfleet/router.log` in your user folder.
