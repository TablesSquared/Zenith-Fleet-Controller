# Zenith

Control one robot or a whole fleet from one PC, over [Zenoh](https://zenoh.io) only. The control PC runs the
**station**. Each robot runs an **agent** that turns commands into whatever that robot understands.

![The command wheel on a selected robot](docs/images/command-wheel.png)

- Live SLAM map with every robot on it. Zoom out to the streets and the globe.
- Drive with the keyboard, a gamepad or the on-screen stick. Click the map to send robots to a place.
- Camera video over Zenoh, with no web server on the robot.
- Each robot can have SLAM, video, both or neither.
- Ready configs: TITA, SLAM biped, microduck, RoboMaster EP, Raspberry Pi, and a commented template.
- Robots, sensors, cameras and screen panels are plugins.
- Optional **World layers**: public aircraft, satellites, traffic cameras, earthquakes and more on the globe.

> **Status:** tested with simulated robots on Windows, and the agent also on Linux. **Not yet run on a real
> robot.** Read the [first test](docs/INSTALL.md#5-first-test-on-a-real-robot) before you drive one.

## Quick start

You need Python 3.9 or newer. Building from source also needs Node.js; the release downloads already include the
built interface.

```
python -m venv .venv
.venv\Scripts\activate            # Linux and macOS: source .venv/bin/activate
pip install -e ".[video]"
zfleet setup                      # downloads the Zenoh router once
cd ui && npm ci && npm run build && cd ..     # source checkout only
zfleet demo                       # three simulated robots, opens the browser
```

The command line tool is called `zfleet`.

## Read next

| Document | For |
|---|---|
| [Installation](docs/INSTALL.md) | Control PC, robots, start at boot, passwords, problems |
| [Config wizard](docs/WIZARD.md) | Make a config for your robot |
| [User guide](docs/USER_GUIDE.md) | Every screen, driving, goals, controls |
| [Adding a robot](docs/ADDING_A_ROBOT.md) | Config files, drivers, RoboMaster EP |
| [Raspberry Pi starter](docs/RASPBERRY_PI.md) | Build a basic robot from scratch |
| [Adding a panel](docs/ADDING_A_PANEL.md) | Extend the interface |
| [World layers](docs/WORLD.md) | Data sources and rules of the optional extension |
| [Design](docs/DESIGN.md) | How it works inside |

## Two downloads

`zenith-core` is robot control only. `zenith-full` adds the World layers, off until you turn them on.
`python tools/release.py` builds both. World layers can also be removed from a source checkout: delete `world/`
and `ui/src/world/`, then build the interface again.
