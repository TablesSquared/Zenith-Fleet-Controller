"""`ros_image` camera: sensor_msgs Image or CompressedImage."""
import numpy as np

from ..api import Camera, camera
from . import COMMON, Slot

# [cheesecake] encoding -> (channels, OpenCV conversion to BGR)
ENCODINGS = {
    "bgr8": (3, None), "rgb8": (3, "COLOR_RGB2BGR"), "bgra8": (4, "COLOR_BGRA2BGR"),
    "rgba8": (4, "COLOR_RGBA2BGR"), "mono8": (1, "COLOR_GRAY2BGR"),
    "yuv422": (2, "COLOR_YUV2BGR_UYVY"), "uyvy": (2, "COLOR_YUV2BGR_UYVY"),
    "yuv422_yuy2": (2, "COLOR_YUV2BGR_YUY2"), "yuyv": (2, "COLOR_YUV2BGR_YUY2"),
}


def image_to_bgr(msg):
    if msg.encoding not in ENCODINGS:
        raise ValueError(f"unsupported image encoding '{msg.encoding}'")
    channels, convert = ENCODINGS[msg.encoding]
    rows = np.frombuffer(bytes(msg.data), np.uint8).reshape(msg.height, msg.step)
    img = rows[:, :msg.width * channels].reshape(msg.height, msg.width, channels)  # [cheesecake] drop row padding
    if convert:
        import cv2
        return cv2.cvtColor(img, getattr(cv2, convert))
    return img


def compressed_to_bgr(msg):
    import cv2
    img = cv2.imdecode(np.frombuffer(bytes(msg.data), np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("cannot decode compressed image")
    return img


@camera("ros_image")
class RosImage(Camera):
    DEFAULTS = {**COMMON, "topic": "", "compressed": None}  # [cheesecake] null = guess from the topic name
    node = None

    def start(self):
        from ..drivers.ros2 import create_node, destroy_node, node_names
        topic = self.cfg.get("topic")
        if not topic:
            raise ValueError("ros_image camera needs 'topic'")
        compressed = self.cfg.get("compressed")
        if compressed is None:
            compressed = topic.rstrip("/").endswith("compressed")
        self._convert = compressed_to_bgr if compressed else image_to_bgr
        namespace, safe = node_names(self.ctx.config.get("driver", {}), self.ctx.robot_id)
        cam = "".join(c if c.isalnum() else "_" for c in str(self.cfg.get("id") or "cam"))
        self.node = create_node(f"zfleet_{safe}_{cam}", namespace)
        try:
            from rclpy.qos import qos_profile_sensor_data
            from sensor_msgs.msg import CompressedImage, Image
            self._slot = Slot()  # [cheesecake] keep the raw message; convert only what gets used
            self.node.create_subscription(CompressedImage if compressed else Image, topic,
                                          self._slot.put, qos_profile_sensor_data)
        except Exception:
            destroy_node(self.node)
            self.node = None
            raise

    def read(self, timeout=1.0):
        msg = self._slot.take(timeout)
        return None if msg is None else self._convert(msg)

    def stop(self):
        if self.node is not None:
            from ..drivers.ros2 import destroy_node
            destroy_node(self.node)
            self.node = None
