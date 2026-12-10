"""Placing objects on the terrain: ground raycasts, footprint avoidance, Poisson spacing."""
from __future__ import annotations

import math

import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

DOWN = Vector((0, 0, -1))


def bvh(objs):
    verts, polys = [], []
    for o in objs:
        M = o.matrix_world
        base = len(verts)
        verts.extend(M @ v.co for v in o.data.vertices)
        polys.extend([base + i for i in p.vertices] for p in o.data.polygons)
    return BVHTree.FromPolygons(verts, polys) if polys else None


class Ground:
    def __init__(self, terrain_obj):
        self.tree = bvh([terrain_obj])

    def sample(self, x: float, y: float):
        """(z, slope) at x, y; slope = tan of the surface angle. None off the mesh."""
        h = self.tree.ray_cast(Vector((x, y, 500.0)), DOWN)
        if h[0] is None:
            return None
        n = h[1]
        return h[0].z, math.sqrt(max(0.0, 1 - n.z * n.z)) / max(abs(n.z), 1e-6)


class Blockers:
    """Top-down footprint test against a set of objects (buildings, tiles, rocks...)."""

    def __init__(self, objs, below: float = 40.0):
        self.tree = bvh(objs)
        self.below = below

    def hit(self, x: float, y: float, radius: float) -> bool:
        if self.tree is None:
            return False
        pts = [(x, y)] + [(x + radius * math.cos(a), y + radius * math.sin(a))
                          for a in np.linspace(0, 2 * math.pi, 12, endpoint=False)]
        for px, py in pts:
            h = self.tree.ray_cast(Vector((px, py, 500.0)), DOWN)
            if h[0] is not None and h[0].z < self.below:
                return True
        return False


def poisson(rng, center, r_min, r_max, count, accept, radius_of, overlap, placed, tries=6000):
    """Dart-throwing in an annulus around `center`.

    A candidate draws u in [0, 1) (its size); radius_of(u) is its canopy radius in metres.
    Two trees must be at least overlap * (r_a + r_b) apart.
    accept(x, y, u) -> ground z or None.
    placed: list of (x, y, radius) already present (kept, also used for spacing).
    Returns the new [(x, y, z, u)], possibly fewer than `count`.
    """
    out = []
    for _ in range(tries):
        if len(out) >= count:
            break
        a = rng.uniform(0, 2 * math.pi)
        d = math.sqrt(rng.uniform(r_min * r_min, r_max * r_max))
        x, y = center[0] + d * math.cos(a), center[1] + d * math.sin(a)
        u = rng.uniform(0.0, 1.0)
        r = radius_of(u)
        if any(math.hypot(x - px, y - py) < overlap * (r + pr) for px, py, pr in placed):
            continue
        z = accept(x, y, u)
        if z is None:
            continue
        placed.append((x, y, r))
        out.append((x, y, z, u))
    return out


def similarity(src: np.ndarray, dst: np.ndarray):
    """Least-squares similarity (Umeyama): dst ≈ s R src + t. Returns 4x4 numpy matrix, s."""
    ms, md = src.mean(0), dst.mean(0)
    a, b = src - ms, dst - md
    U, S, Vt = np.linalg.svd(b.T @ a / len(src))
    d = np.sign(np.linalg.det(U @ Vt))
    D = np.diag([1, 1, d])
    R = U @ D @ Vt
    s = float((S * np.diag(D)).sum() / (a * a).sum() * len(src))
    M = np.eye(4)
    M[:3, :3] = s * R
    M[:3, 3] = md - s * R @ ms
    return M, s
