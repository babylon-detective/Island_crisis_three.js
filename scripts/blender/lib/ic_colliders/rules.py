"""Collider rule tables: which fit/kind/tags apply to which source object."""
from __future__ import annotations

import fnmatch
import json
from pathlib import Path

KINDS = {"terrain", "floor", "platform", "roof", "stair", "ramp", "wall", "pillar", "rock", "prop", "trunk"}
FITS = {"aabb", "box", "islands_box", "islands_cylinder", "cylinder", "convex", "copy", "decimate", "trunks", "skip"}

# Per-object overrides a designer can set as custom properties on the *source* object.
OVERRIDE_KEYS = {"ic_kind": "kind", "ic_fit": "fit", "ic_surface": "surface"}


def load(path: str | Path) -> dict:
    data = json.loads(Path(path).read_text())
    for i, r in enumerate(data["rules"]):
        r.setdefault("_name", f"{i}:{r['match'][0]}")
        if r.get("fit") != "skip":
            if r.get("kind") not in KINDS:
                raise ValueError(f"rule {r['_name']}: unknown kind {r.get('kind')!r}")
            if r.get("fit", "aabb") not in FITS:
                raise ValueError(f"rule {r['_name']}: unknown fit {r.get('fit')!r}")
    return data


def match(obj, table: dict) -> dict | None:
    """Return the effective rule for obj (rule + per-object overrides), or None if unmatched."""
    if obj.get("ic_skip"):
        return {"fit": "skip", "_name": "object:ic_skip"}
    rule = None
    for r in table["rules"]:
        if any(fnmatch.fnmatchcase(obj.name, pat) for pat in r["match"]):
            rule = {k: v for k, v in r.items() if k != "match"}
            break
    overrides = {dst: obj[src] for src, dst in OVERRIDE_KEYS.items() if src in obj.keys()}
    if "ic_tags" in obj.keys():
        overrides["tags"] = [t.strip() for t in str(obj["ic_tags"]).split(",") if t.strip()]
    if rule is None:
        if "kind" not in overrides:
            return None
        rule = {"fit": "aabb", "_name": "object:override"}
    rule.update(overrides)
    for k, v in table.get("defaults", {}).items():
        rule.setdefault(k, v)
    return rule
