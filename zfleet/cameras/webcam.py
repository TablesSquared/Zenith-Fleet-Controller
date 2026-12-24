"""`webcam` camera: an OpenCV index, path or URL."""
import threading

from ..api import Camera, camera
from . import COMMON, Slot


@camera("webcam")
class Webcam(Camera):
    DEFAULTS = {**COMMON, "device": None}  # [cheesecake] null = index 0

    def start(self):
        import cv2
        device = self.cfg.get("device")
        device = 0 if device is None else int(device) if str(device).isdigit() else str(device)
        cap = cv2.VideoCapture(device)
        if not cap.isOpened():
            cap.release()
            raise OSError(f"cannot open camera {device!r}")
        for key, prop in (("width", cv2.CAP_PROP_FRAME_WIDTH), ("height", cv2.CAP_PROP_FRAME_HEIGHT),
                          ("fps", cv2.CAP_PROP_FPS)):
            if self.cfg.get(key):
                cap.set(prop, self.cfg[key])
        self._slot, self._stop = Slot(), threading.Event()
        # [cheesecake] drain continuously so the driver buffer never holds old frames
        self._thread = threading.Thread(target=self._grab, args=(cap, self._stop, self._slot), daemon=True)
        self._thread.start()

    @staticmethod
    def _grab(cap, stop, slot):
        try:
            while not stop.is_set():
                ok, frame = cap.read()
                if ok:
                    slot.put(frame)
                else:
                    stop.wait(0.05)
        finally:
            cap.release()  # [cheesecake] released by its reader, never mid-read

    def read(self, timeout=1.0):
        return self._slot.take(timeout)

    def stop(self):
        if getattr(self, "_thread", None):
            self._stop.set()
            self._thread.join(2)
            self._thread = None
