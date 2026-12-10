"""Geometry helpers for level-building scripts (merging, cleanup, scattering, sway data).

Entry scripts do:
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "lib"))
    import ic_geo; ic_geo.reload_all()

Never iterate a bmesh you don't hold in a variable: a temporary bmesh can be
freed mid-iteration and crash Blender. Always free() bmeshes explicitly.
"""
import importlib
import sys
from pathlib import Path

_ORDER = ("mesh_ops", "scatter", "sway", "level")


def reload_all():
    for name in _ORDER:
        if not (Path(__file__).parent / f"{name}.py").exists():
            continue
        full = f"{__name__}.{name}"
        if full in sys.modules:
            importlib.reload(sys.modules[full])
        else:
            importlib.import_module(full)
