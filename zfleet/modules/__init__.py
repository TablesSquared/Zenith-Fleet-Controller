"""Built-in agent modules."""
from ..api import module


def load_builtins():
    from . import telemetry, slam, video
    return telemetry, slam, video
