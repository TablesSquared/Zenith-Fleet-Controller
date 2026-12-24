"""Built-in camera sources. Importing this package registers them."""
import threading

# [cheesecake] keys every camera accepts; the video module uses all but the source-specific ones
COMMON = {"id": "", "name": "", "codec": "jpeg", "width": 0, "height": 0, "fps": 15,
          "quality": 80, "encoder": "libx264", "encoder_options": {}, "bitrate": 1500000, "keyframe_s": 1.0}


class Slot:
    """One-frame mailbox: the newest value wins."""

    def __init__(self):
        self._cond = threading.Condition()
        self._value = None

    def put(self, value):
        with self._cond:
            self._value = value
            self._cond.notify()

    def take(self, timeout):
        with self._cond:
            if self._value is None:
                self._cond.wait(timeout)
            value, self._value = self._value, None
            return value


from . import ros_image, test, webcam  # noqa: E402,F401
