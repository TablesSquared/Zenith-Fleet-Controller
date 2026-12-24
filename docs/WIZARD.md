# Config wizard

Every robot has one YAML config. `zfleet new` asks a few questions and writes it. Is there already a
[ready config](INSTALL.md#4-notes-for-each-robot) for your robot? Use that instead.

Run it on the robot, or on any PC and copy the file over. If `.venv` is not active, write `.venv/bin/zfleet`
(Windows: `.venv\Scripts\zfleet`).

## Example

Press Enter to accept the value in brackets.

```
$ zfleet new
Robot name [Robot 1]: Scout
Robot id [scout]:
Router (control PC) IP [127.0.0.1]: 192.168.1.10
SLAM, webcam or both [both]: both
Driver (ros2, basic or sim) [ros2]: ros2
Max vx [0.3]: 0.3
Max vy [0.3]: 0
Max wz [1.0]: 1.0
Map origin lat,lng,heading (optional) []:
Cameras, comma separated source[:device or topic] [webcam:0]:
ROS namespace []:
Wrote configs/scout.yaml. Next: zfleet check configs/scout.yaml
```

## The questions

| Question | Answer |
|---|---|
| Robot name | What you see in the interface |
| Robot id | Unique for each robot: `a-z`, `0-9`, `_`, `-`, at most 32 characters |
| Router IP | The control PC's address. Port 7447 is added for you |
| SLAM, webcam or both | `slam`: map and goals. `webcam`: video only. `both`: everything. You can drive in all three |
| Driver | `ros2`: a ROS 2 robot. `basic`: two motors on a Raspberry Pi or Arduino, no ROS, no SLAM. `sim`: a simulated robot for trying things |
| Max vx, vy, wz | Top speed forward (m/s), sideways (m/s) and turning (rad/s). Start low. `0` disables that axis, so use `vy` 0 for a robot that cannot strafe |
| Map origin | Only for the globe: latitude, longitude, and compass heading of the map's +x axis, such as `1.2834,103.8607,0` |
| Cameras | See below. Not asked for `slam` |
| ROS namespace | `ros2` only. Empty for most robots. `/{id}` uses the robot id |
| Motors | `basic` only. `print`: no hardware, shows the values. `gpio`: a motor driver on the Pi's pins. `serial`: an Arduino or ESP32 on USB |

**Cameras** are separated by commas:

| Answer | Means |
|---|---|
| `webcam:0` | First USB camera |
| `webcam:/dev/video2` | A specific device |
| `webcam:rtsp://192.168.1.60/stream` | A network camera |
| `ros_image:/camera/image_raw` | A ROS image topic |
| `test` | A moving test picture |

## Let it find the ROS topics

Start the robot's software, source ROS in the same terminal, then:

```
zfleet new --discover
```

It looks at what is running and fills in the topics for driving, odometry, map, lidar, path, battery, navigation and
cameras. Check the list it prints; it can guess wrong when a robot has several of one kind. Not yet tried on a real
robot.

## Without questions

Any answer can be given as an option, and that question is skipped. `--yes` uses the defaults for the rest.

```
zfleet new --yes --name "Mapper" --mode slam --router 192.168.1.10 --vy 0
zfleet new --yes --name "Cam 1" --mode webcam --router 192.168.1.10 --camera webcam:0
zfleet new --yes --name "Pi Rover" --driver basic --motors gpio --router 192.168.1.10
```

The file goes to `configs/<id>.yaml`; `--out` changes that. An existing file is never replaced unless you add
`--force`. `zfleet new --help` lists every option.

## Check the config

```
zfleet check configs/scout.yaml
```

On the robot this opens each webcam and looks for each ROS topic. Every problem comes with a fix:

```
problem: rclpy is not importable
  fix: source /opt/ros/<distro>/setup.bash on the robot
configs/scout.yaml: 1 problem(s)
```

On another PC, add `--offline` to check only the file. A ROS 2 config still reports `rclpy` there; that is expected.
When it says `ok`, [start the agent](INSTALL.md#3-robot).

## Change it later

Open the file in a text editor. [`configs/template.yaml`](../configs/template.yaml) explains every setting. The
wizard does not ask about these:

| Setting | For |
|---|---|
| `robot.image`, `robot.image_top` | The robot's picture from the side and from above: a built-in name (`tita`, `biped`, `microduck`, `robomaster`, `basic`, `generic`) or your own PNG, WebP, JPEG or SVG up to 512 KB |
| `robot.footprint_radius` | The robot's size on the map, in metres |
| `slam.map_frame` | Robots with the same name share one map. Only do this if their maps have the same origin |
| `driver.motors` | The pins of a `gpio` robot. The wizard writes the ones in the [Pi guide](RASPBERRY_PI.md) |
| `safety` | How fast the robot stops when commands stop arriving |

To try one change without editing the file: `zfleet agent configs/scout.yaml --set limits.vx=0.1`.

## Other generators

`zfleet plugin new driver|module|panel <name>` writes a working starting file for a new kind of robot, a robot
feature or a screen panel. See [Adding a robot](ADDING_A_ROBOT.md) and [Adding a panel](ADDING_A_PANEL.md).
