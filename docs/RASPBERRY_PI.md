# Raspberry Pi starter robot

Two drive motors, one camera, no ROS. Copy it and change it. **Nothing here has been run on a real Pi, motor
driver or Arduino yet.** The driver is tested on a PC with fakes.

## Parts and wiring

| Part | Connect to | Pi BCM pin (board pin) |
|---|---|---|
| Driver left IN1 / AIN1 | GPIO | 5 (29) |
| Driver left IN2 / AIN2 | GPIO | 6 (31) |
| Driver left ENA / PWMA | GPIO | 12 (32) |
| Driver right IN3 / BIN1 | GPIO | 16 (36) |
| Driver right IN4 / BIN2 | GPIO | 20 (38) |
| Driver right ENB / PWMB | GPIO | 13 (33) |
| Driver GND, motor battery -, Pi GND | **all joined (common ground)** | GND (34, 39) |
| Driver motor supply | motor battery + | never the Pi |
| TB6612 VCC | Pi 3.3 V | (1) |
| TB6612 STBY | Pi 3.3 V, or the watchdog below | (17) |
| Camera | USB webcam, or Pi camera module ribbon | |

- **Never power motors from the Pi's 5 V pin.** Motor current resets or damages the Pi. Use a separate battery.
- L298N: remove the ENA and ENB jumpers so the Pi controls them.
- With `motors.type: serial`, the Arduino or ESP32 drives the motor driver and the Pi connects by USB only.

## Install

Raspberry Pi OS 64-bit.

```
sudo apt update && sudo apt full-upgrade
sudo apt install -y git python3-venv python3-opencv python3-gpiozero python3-serial python3-picamera2
git clone <this repository> zenith && cd zenith
python3 -m venv --system-site-packages .venv
.venv/bin/pip install -e .
```

`--system-site-packages` lets the venv see the apt packages. Run commands from the repository folder, so the
plugin is found.

## First run, no motors

Set `connect` in `configs/raspberry-pi.yaml` to your control PC (running `zfleet station`), leave
`motors.type: print`, then:

```
.venv/bin/zfleet check configs/raspberry-pi.yaml
.venv/bin/zfleet agent configs/raspberry-pi.yaml
```

Drive from the UI and watch the left and right values. This also runs on any PC.

## Wheels off the ground

1. Put the robot on a box so the wheels cannot touch anything.
2. Set `motors.type: gpio` (or `serial`), keep the limits low.
3. Press forward: both wheels must go forward. Set `invert: true` on a side that does not.
4. Turn left: the right wheel goes forward, the left goes back.
5. Release, press e-stop, close the browser and switch the Pi's Wi-Fi off. The wheels must stop each time.
6. Stop the agent with Ctrl+C. The wheels must stop.

## When software cannot stop the motors

Motors stop on halt, on agent exit, on Ctrl+C, on `systemctl stop` and on Python errors.
**A GPIO motor can keep running if the Pi freezes, or the agent is killed with `kill -9` or by running out of
memory.** Guard against it with one of these, and keep a power switch within reach:

- **Serial option:** the microcontroller stops by itself after 0.5 s without a command.
- **Hardware watchdog on the enable line:** set `motors.heartbeat` to a free pin (for example 26). It toggles
  every 0.1 s while the agent runs. Feed it to a retriggerable monostable or watchdog board that holds TB6612
  `STBY` high only while pulses arrive, with a pull-down resistor on `STBY`.

One gap remains: the agent's deadman is what stops a held speed. If only its control thread hung while the
process stayed alive, the last speed would keep being applied by either option.

## Arduino or ESP32 sketch (serial)

Protocol: one line `M <left> <right>` with values -255..255. Change the pins to match your board. Not compiled.

```cpp
const int PINS[2][3] = {{2, 4, 5}, {7, 8, 6}};  // [cheesecake] IN1, IN2, PWM for left and right
char line[32];
size_t used = 0;
unsigned long lastLine = 0;

void motor(const int *p, int v) {
  v = constrain(v, -255, 255);
  digitalWrite(p[0], v > 0);
  digitalWrite(p[1], v < 0);
  analogWrite(p[2], abs(v));
}

void stopAll() { motor(PINS[0], 0); motor(PINS[1], 0); }

void setup() {
  for (auto &side : PINS)
    for (int pin : side) pinMode(pin, OUTPUT);
  stopAll();
  Serial.begin(115200);
}

void loop() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n') {
      line[used] = 0;
      int left, right;
      if (sscanf(line, "M %d %d", &left, &right) == 2) {
        motor(PINS[0], left);
        motor(PINS[1], right);
        lastLine = millis();
      }
      used = 0;
    } else if (used < sizeof(line) - 1) {
      line[used++] = c;
    }
  }
  if (millis() - lastLine > 500) stopAll();  // [cheesecake] silence = stop
}
```

On Linux, add your user to the `dialout` group if the port is refused.

## Camera and video

- **USB webcam:** `source: webcam`, `device: 0`.
- **Pi camera module:** set `source: picamera2`. It uses the libcamera stack through
  [Picamera2](https://pip.raspberrypi.com/documents/RP-008156-DS), provided by `basic_robot.py`. Raspberry Pi
  forum answers say OpenCV's `VideoCapture` only handles simple V4L2 devices
  ([thread](https://forums.raspberrypi.com/viewtopic.php?t=372690)); this is not verified on current Pi OS.
- **JPEG is the default.** A Pi 5 has no hardware H.264 encoder; a Pi 4 has one
  ([Raspberry Pi white paper](https://pip-assets.raspberrypi.com/categories/685-app-notes-guides-whitepapers/documents/RP-010033-WP-1-H.264%20encoding%20performance%20on%20Raspberry%20Pi%205_series%20computers.pdf)).
  For H.264: `pip install av`, `codec: h264`. That encodes in software with libx264. On a Pi 4,
  `encoder: h264_v4l2m2m` selects the hardware encoder, if your PyAV build includes it (not tested).

## Start at boot

`/etc/systemd/system/zfleet.service`, with your user and path:

```ini
[Unit]
Description=zfleet agent
After=network-online.target
Wants=network-online.target

[Service]
User=pi
SupplementaryGroups=gpio dialout video
WorkingDirectory=/home/pi/zenith
ExecStart=/home/pi/zenith/.venv/bin/zfleet agent configs/raspberry-pi.yaml
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

```
sudo systemctl daemon-reload && sudo systemctl enable --now zfleet
journalctl -u zfleet -f
```

## Adding a lidar

The `basic` driver has no map. For SLAM and navigation, install ROS 2, run your lidar, base, `slam_toolbox`
and Nav2 nodes, and switch the config to `driver.type: ros2` (see `configs/slam-biped.yaml` and
`ADDING_A_ROBOT.md`). The motors then need a ROS node that subscribes to `cmd_vel`; `mix` and `set_motors`
from this driver are the starting point. Raspberry Pi OS has no official ROS 2 packages, so use Ubuntu or a
container.

## Your own robot

1. Copy `plugins/agent/basic_robot.py` to `plugins/agent/my_robot.py`.
2. Change `@driver("basic")` to `@driver("my_robot")`, and delete the `PiCamera` class from the copy
   (a camera name can only be registered once).
3. Edit `set_motors`. Keep `(0, 0)` meaning stop.
4. Copy `configs/raspberry-pi.yaml` and set `driver.type: my_robot`.

`zfleet new -- --driver basic` writes a config for this driver (or run `zfleet new` and answer `basic`).
