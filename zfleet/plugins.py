"""Built-in and drop-in plugin discovery."""
import importlib.util
import logging
import sys
import threading
from pathlib import Path

from .api import REGISTRY

log = logging.getLogger("zfleet.plugins")
_lock = threading.RLock()
_loaded = {}  # [cheesecake] resolved file -> None or the error text
_entry_points_done = False


def folders(root=None):
    """plugins/agent beside the source tree and in the working directory."""
    roots = [Path(root)] if root else [Path(__file__).resolve().parents[1], Path.cwd()]
    return list(dict.fromkeys((r / "plugins" / "agent").resolve() for r in roots))


def load_folder(folder):
    """Load each file once. A broken file registers nothing. Returns problems."""
    problems = []
    folder = Path(folder)
    with _lock:
        for path in sorted(folder.glob("*.py")) if folder.is_dir() else ():
            if path.name.startswith("_"):
                continue
            key = str(path.resolve())
            if key not in _loaded:
                name, number = "zfleet_plugin_" + path.stem, 1
                while name in sys.modules:
                    number += 1
                    name = "zfleet_plugin_%s_%d" % (path.stem, number)
                before = {kind: dict(found) for kind, found in REGISTRY.items()}
                try:
                    spec = importlib.util.spec_from_file_location(name, path)
                    sys.modules[name] = mod = importlib.util.module_from_spec(spec)
                    spec.loader.exec_module(mod)
                    _loaded[key] = None
                except Exception as exc:
                    sys.modules.pop(name, None)
                    for kind, found in before.items():  # [cheesecake] undo half a plugin
                        REGISTRY[kind].clear()
                        REGISTRY[kind].update(found)
                    _loaded[key] = "plugin %s failed to load: %s. Fix or remove it." % (path, exc)
                    log.error(_loaded[key])
            if _loaded[key]:
                problems.append(_loaded[key])
    return problems


def load_plugins(root=None):
    global _entry_points_done
    with _lock:
        from .drivers import load_builtins as drivers
        from .modules import load_builtins as modules
        drivers()
        modules()
        for folder in folders(root):
            load_folder(folder)
        if not _entry_points_done:
            _entry_points_done = True
            try:
                from importlib.metadata import entry_points
                eps = entry_points()
                found = eps.select(group="zfleet.plugins") if hasattr(eps, "select") else eps.get("zfleet.plugins", ())
                for ep in found:
                    try:
                        obj = ep.load()  # [cheesecake] a module registers on import; a function is called
                        if callable(obj):
                            obj()
                    except Exception:
                        log.exception("could not load entry point %s", ep.name)
            except Exception:
                log.exception("could not inspect zfleet.plugins entry points")
    return REGISTRY


def resolve(kind, name):
    return REGISTRY[kind].get(name)
