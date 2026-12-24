# Installation

You install the same package in two places:

| Where | Runs | Needs |
|---|---|---|
| **Control PC** | `zfleet station`: router and interface | Windows, Linux or macOS, Python 3.9+, Chrome or Edge |
| **Each robot** | `zfleet agent <config>`: receives commands, sends map and video | Linux, Python 3.9+, and ROS 2 if the robot uses it |

Do the control PC first and try the demo. Then add one robot at a time.

1. [Get the files](#1-get-the-files)
2. [Control PC](#2-control-pc)
3. [Robot](#3-robot)
4. [Notes for each robot](#4-notes-for-each-robot)
5. [First test on a real robot](#5-first-test-on-a-real-robot)
6. [Start at boot](#6-start-at-boot)
7. [Password mode](#7-password-mode)
8. [Update and remove](#8-update-and-remove)
9. [Problems](#9-problems)

> **Tested:** the control PC on Windows 11, and the robot install on Ubuntu 26.04 with a simulated robot connected
> to it. **Not tested:** real robots, ROS 2, a Raspberry Pi, macOS.

## 1. Get the files

**Release download (easiest).** Open the repository's
[Releases page](https://github.com/TablesSquared/zenith/releases) and take one:

- `zenith-core.zip`: robot control only. Use this on robots.
- `zenith-full.zip`: adds the optional World layers.

Both include the built interface. Unzip to a folder you will keep.

**Source.** The repository is private, so sign in first with the [GitHub CLI](https://cli.github.com):

```
gh auth login
gh repo clone TablesSquared/zenith
```

## 2. Control PC

Run these inside the unzipped or cloned folder.

**Windows**

```
py -m venv .venv
.venv\Scripts\activate
pip install -e ".[video]"
zfleet setup
```

If PowerShell refuses to run `activate`, skip that line and write `.venv\Scripts\` in front of `pip` and `zfleet`.

**Linux and macOS**

```
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[video]"
zfleet setup
```

`zfleet setup` downloads the Zenoh router once, into `.zfleet/bin` in your user folder, and checks it against the
checksum GitHub publishes.

**Source checkout only:** build the interface with [Node.js](https://nodejs.org), and again after each update.

```
cd ui
npm ci
npm run build
cd ..
```

**Check it:** `zfleet demo` starts three simulated robots and opens the browser. Stop it with Ctrl+C.

**For real robots:** `zfleet station`. Windows asks once whether `zenohd` may use the network. Allow it for the
type of network you use, Private or Public, or robots cannot connect. Then find this PC's address, because each
robot needs it: `ipconfig` on Windows, `ip addr` on Linux. Reserve that address in your Wi-Fi router so it does not
change.

## 3. Robot

The robot and the control PC must be on the same network. In these examples the robot is `pi@192.168.1.50`, and
the control PC is `192.168.1.10`.

**1. Check Python.** On the robot, `python3 --version` must show 3.9 or newer.

**2. Copy the files.** From the control PC:

```
scp zenith-core.zip pi@192.168.1.50:
```

**3. Install.** On the robot:

```
sudo apt install -y python3-venv
python3 -m zipfile -e zenith-core.zip .
mv zenith-core zenith
cd zenith
python3 -m venv --system-site-packages .venv
.venv/bin/pip install -e ".[video]"
```

- `--system-site-packages` is required: it lets Zenith see ROS 2 and other packages installed with `apt`.
- On a robot without a camera, `pip install -e .` is enough.
- The robot does not need `zfleet setup`, Node.js or the interface.

**4. Make its config.** Use a ready one from the [table below](#4-notes-for-each-robot) and set `connect` to the
control PC:

```yaml
connect: ["tcp/192.168.1.10:7447"]
```

Or let the [wizard](WIZARD.md) write one.

**5. Check it.** On a ROS 2 robot, load ROS and your workspace first, and start the robot's own software.

```
source /opt/ros/humble/setup.bash       # your distribution
source ~/your_ws/install/setup.bash     # your workspace, if it has one
.venv/bin/zfleet check configs/scout.yaml
```

It tests topics and cameras, and prints a fix for each problem.

**6. Start it**, from the `zenith` folder:

```
.venv/bin/zfleet agent configs/scout.yaml
```

The robot appears in the station by itself. The order does not matter: an agent without a station waits, and
reconnects after a lost link. Ctrl+C stops the robot and the agent.

## 4. Notes for each robot

Values marked `UNVERIFIED` in a config come from documentation or are guesses.

| Robot | Config | What it can do | Do this first |
|---|---|---|---|
| TITA | `tita.yaml` | Drive, video | Build and source `tita_locomotion_interfaces`. Set `TITA_NS` to the robot's namespace. Pick USE-SDK on the remote. Do not run the vendor `sdk_launch.py` at the same time |
| SLAM biped | `slam-biped.yaml` | Drive, map, goals | Start its base driver, slam_toolbox and Nav2 |
| Microduck | `microduck.yaml` | Drive, map, goals, video | Start the duck's ROS nodes in namespace `/duck1`, with `/tf` and `/tf_static` inside it. Next duck: add `--set robot.id=duck2` |
| RoboMaster EP | `robomaster-ep.yaml` | Drive, video | Nothing is installed on the EP. The agent runs on a computer that can reach both the EP and the control PC. **The EP may keep rolling if the link drops.** See [Adding a robot](ADDING_A_ROBOT.md#dji-robomaster-ep) |
| Raspberry Pi | `raspberry-pi.yaml` | Drive, video | Wire it and install as in the [Pi guide](RASPBERRY_PI.md) |
| Another robot | from the [wizard](WIZARD.md) | Your choice | [Adding a robot](ADDING_A_ROBOT.md) |

## 5. First test on a real robot

1. Lift the wheels or legs off the ground.
2. Set low `limits` in the config.
3. Check forward, turn and strafe directions.
4. Press STOP ALL while it moves. It must stop at once.
5. Disconnect the network while it moves. It must stop.
6. Only then put it on the floor, with a physical stop in reach.

## 6. Start at boot

Do this only after the first test passes. On the robot, create `/etc/systemd/system/zenith.service`. Change the
user, paths, ROS distribution and config:

```ini
[Unit]
Description=Zenith robot agent
Wants=network-online.target
After=network-online.target

[Service]
User=pi
WorkingDirectory=/home/pi/zenith
EnvironmentFile=-/etc/zenith.env
ExecStart=/bin/bash -c 'source /opt/ros/humble/setup.bash && exec .venv/bin/zfleet agent configs/scout.yaml'
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

- Has the robot its own workspace? Add `&& source /home/pi/your_ws/install/setup.bash` before `&& exec`.
- No ROS? Use `ExecStart=/home/pi/zenith/.venv/bin/zfleet agent configs/scout.yaml`.
- `/etc/zenith.env` is optional. It holds lines such as `TITA_NS=tita123`, `ROS_DOMAIN_ID=5` or `ZFLEET_PASSWORD=...`.

```
sudo systemctl daemon-reload
sudo systemctl enable --now zenith
journalctl -u zenith -f
```

## 7. Password mode

Without a password, anyone on the same network can drive your robots. On a shared network, start the station with:

```
zfleet station --secure
```

It creates `.zfleet/credentials` in your user folder, containing `zfleet:password`. On each robot:

1. Add this to its config:

   ```yaml
   zenoh:
     transport/auth/usrpwd: {user: zfleet, password: "${ZFLEET_PASSWORD}"}
   ```

2. Set `ZFLEET_PASSWORD` to the part after the colon, with `export ZFLEET_PASSWORD=...` or in `/etc/zenith.env`.
   Protect that file with `sudo chmod 600 /etc/zenith.env`.

The station remembers the choice; `--no-secure` turns it off. The password controls who may connect, but traffic is
not encrypted. Never commit the password.

## 8. Update and remove

**Update:** stop the station or agent. Unzip the new version into a new folder, copy your own files from `configs/`
and `plugins/`, and install again as above. In a source checkout: `git pull`, `pip install -e ".[video]"`, then
build the interface. Keep the station and all robots on the same version.

**Remove:** delete the folder. On the control PC, also delete `.zfleet` in your user folder. On a robot with the
boot service, first run `sudo systemctl disable --now zenith` and delete its service file.

## 9. Problems

| Problem | Try |
|---|---|
| `waiting for the router` on the robot | Is `zfleet station` running? Is `connect` right? Does `ping` reach the control PC? Is TCP 7447 allowed in its firewall? Some guest and campus Wi-Fi blocks devices from reaching each other |
| `refuses this robot` | Wrong or missing `ZFLEET_PASSWORD` |
| `robot id already alive` | Two robots use the same `robot.id`, or the agent is already running, perhaps as a service |
| `rclpy is not importable` | Source ROS in this terminal, and create `.venv` with `--system-site-packages`, using the Python version of your ROS |
| Driver or plugin not found | Start the agent from the `zenith` folder |
| `OpenCV is missing` | `pip install -e ".[video]"` |
| Windows asks about `zenohd` | Expected once for `zfleet station`, and again if `zenohd.exe` moves or you switch between Private and Public networks |
| Port already in use | Another station is running, or use `--tcp-port`, `--ws-port` and `--http-port` |
| No World button | Use `zenith-full` (its World service is for Windows), or build it with [Rust](https://rustup.rs): `cd world`, then `cargo build --release`. After `--no-world`, start once with `--world` |

The router's log is `.zfleet/router.log` in your user folder on the control PC.
