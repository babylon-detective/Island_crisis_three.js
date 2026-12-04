"""Collision-proxy tooling for Island Crisis levels. See scripts/blender/README.md.

Entry scripts do:
    import sys; from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "lib"))
    import ic_colliders; ic_colliders.reload_all()
"""
import importlib
import sys

_ORDER = ("fit", "proxy", "rules", "validate", "sync")


def reload_all():
    """Re-import submodules so script edits apply without restarting Blender."""
    for name in _ORDER:
        full = f"{__name__}.{name}"
        if full in sys.modules:
            importlib.reload(sys.modules[full])
        else:
            importlib.import_module(full)
