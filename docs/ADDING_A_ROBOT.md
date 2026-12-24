# Adding a robot

A ROS 2 robot (Humble or Jazzy) needs only a YAML file. A non-ROS robot needs one driver file.

## ROS 2 robot

1. On the robot: `source /opt/ros/<distro>/setup.bash` (and your workspace), start its stack.
2. `zfleet new --discover` asks questions and proposes topic names from the running graph. Without prompts:
   `zfleet new --yes --id bot1 --name "Bot 1" --router 192.168.1.10 --mode both --camera webcam:0`
3. `zfleet check configs/bot1.yaml` lists problems and probes cameras and topics (`--offline` skips probing).
4. `zfleet agent configs/bot1.yaml`

`configs/template.yaml` documents every key. Remove or `null` a `driver` section to switch that part off.

- Topics without a leading `/` live under `driver.namespace`; `{id}` there becomes the robot id.
- Namespaced TF (several robots on one ROS domain): `tf_namespaced: true`.
- A vendor velocity message: set `cmd_vel.type: pkg/msg/Type` (it must have a `.twist`) and put constant
  fields in `cmd_vel.fields`.
- A limit of 0 disables that axis: `vy: 0` for a robot that cannot strafe.
- The e-stop lock topic only works through a `twist_mux`. Keep a physical stop.

## Several identical robots

`zfleet agent configs/microduck.yaml --set robot.id=duck2`

## Non-ROS robot, sensor or feature

`zfleet plugin new driver|module|panel <name>` writes a working file in `plugins/agent/` or `plugins/ui/`.
Camera sources use the same folder (`wizard.plugin_new("camera", name)`). Select it in YAML with
`driver.type`, `video.cameras[].source` or `modules.<name>`. Every key you accept goes in the class `DEFAULTS`,
otherwise the config is rejected. `plugins/agent/battery_alarm.py` is a small working module. The contract
is `zfleet/api.py`.

## First test on real hardware

Lift the wheels off the ground. Check drive direction, then e-stop, then pull the network and confirm the
robot stops.

## DJI RoboMaster EP

Uses the plaintext SDK ([protocol](https://robomaster-dev.readthedocs.io/en/latest/text_sdk/protocol_api.html),
[connection modes](https://robomaster-dev.readthedocs.io/en/latest/text_sdk/connection.html)) through
`plugins/agent/robomaster.py`. The agent runs on a PC or small computer that can reach the robot and the router
of the control PC. Video needs `pip install zfleet[video]`. Not yet tested on a robot.

> **Safety.** DJI documents no command timeout for the plaintext SDK. The agent's deadman stops the robot only
> while the agent can still reach it. If the Wi-Fi or USB link drops, or the agent computer dies while the robot
> is moving, the robot may keep moving. Keep it in a closed area, keep limits low and be able to switch it off.

Run from the repository folder, so the plugin is found: `zfleet agent configs/robomaster-ep.yaml`.

| `driver.connection` | Robot switch | Robot address |
|---|---|---|
| `direct` | direct mode, computer joins the robot's Wi-Fi | 192.168.2.1 |
| `usb` | any; the computer needs RNDIS | 192.168.42.2 |
| `router` | networking mode, joined with the RoboMaster app | DHCP, set `driver.ip` |

With `router` and no `ip`, the agent listens 3 s on UDP 40926 and connects only if exactly one unconnected robot
announces itself. Finding a robot by serial number is part of DJI's Python SDK, not the plaintext protocol, and
is not implemented.

Ports: TCP 40923 commands, TCP 40921 video, UDP 40924 push (allow it in the firewall).

**Several EPs:** put all in networking mode on one router, give each a DHCP reservation, run one agent each:

```
zfleet agent configs/robomaster-ep.yaml --set robot.id=ep1 --set driver.ip=192.168.1.51
zfleet agent configs/robomaster-ep.yaml --set robot.id=ep2 --set driver.ip=192.168.1.52
```

On one computer only the first agent gets UDP 40924; the others poll position over TCP instead.

- Position shown in the inspector is odometry since power-on. It drifts and is not a map position.
- In `gimbal_lead` mode the chassis ignores turn commands.
- DJI's y axis points right and its z turn is clockwise; this is taken from the SDK examples, so check strafe and
  turn direction with the wheels off the ground first.
- No blaster, armour or target-recognition commands are sent.

**RoboMaster S1:** DJI's SDK documentation covers the plaintext SDK for the EP only. No S1 config is provided.
