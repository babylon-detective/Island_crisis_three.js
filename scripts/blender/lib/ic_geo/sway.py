"""Per-vertex sway data for real-time wind (read by the game's tree sway shader).

Attribute `_SWAY` (point domain, float vector). The leading underscore makes the glTF
exporter write it as a custom attribute (needs export_attributes=True); three's
GLTFLoader exposes it as geometry attribute `_sway`.

  x  bend weight   0 at the trunk base → 1 at the crown tips (height and reach)
  y  phase         0..1, constant per loose part (branch / leaf card), desyncs motion
  z  flutter       1 on leaf cards, 0 on wood
"""
from __future__ import annotations

import numpy as np

from . import mesh_ops

ATTR = "_SWAY"


def bake(me, leaf_vertex: np.ndarray | None = None, seed: int = 0, base_stiff: float = 0.12) -> dict:
    """Compute _SWAY for a tree mesh whose origin is the trunk base (z up).

    base_stiff: fraction of the height that doesn't bend at all (root/lower trunk).
    """
    n = len(me.vertices)
    co = np.empty(n * 3)
    me.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3)
    h = np.clip(co[:, 2] / max(co[:, 2].max(), 1e-6), 0, 1)
    r = np.hypot(co[:, 0], co[:, 1])
    r = r / max(r.max(), 1e-6)
    h = np.clip((h - base_stiff) / (1 - base_stiff), 0, 1)
    weight = np.clip(0.75 * h ** 1.6 + 0.35 * r ** 1.2 * h ** 0.5, 0, 1)

    rng = np.random.default_rng(seed)
    phase = np.zeros(n)
    for idx in mesh_ops.island_indices(me):
        phase[idx] = rng.random()
    flutter = np.zeros(n) if leaf_vertex is None else leaf_vertex.astype(float)

    if ATTR in me.attributes:
        me.attributes.remove(me.attributes[ATTR])
    a = me.attributes.new(ATTR, "FLOAT_VECTOR", "POINT")
    a.data.foreach_set("vector", np.stack([weight, phase, flutter], 1).astype(np.float32).ravel())
    return {"weight_mean": float(weight.mean()), "leaf_verts": int(flutter.sum())}
