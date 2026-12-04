"""Generate / update collision proxies so they keep up with the level.

States (custom prop ic_status on each proxy):
  auto    generated and untouched; regenerated whenever its source changes
  manual  edited by hand (detected automatically) or set by the designer; never overwritten
  review  manual proxy whose source changed since; magenta until accepted
  orphan  source deleted; moved to Colliders_Review
"""
from __future__ import annotations

from collections import defaultdict

import bpy

from . import fit, proxy, rules


def sources(table: dict) -> list:
    """Snapshot of source objects (a list: adding proxies invalidates live collection views)."""
    out, seen = [], set()
    for cname in table["source_collections"]:
        col = bpy.data.collections.get(cname)
        if col is None:
            raise RuntimeError(f"source collection {cname!r} not found")
        for obj in list(col.all_objects):
            if obj.type == "MESH" and not obj.name.startswith("COL_") and obj.name not in seen:
                seen.add(obj.name)
                out.append(obj)
    return sorted(out, key=lambda o: o.name)


def hide_legacy(table: dict, report: dict):
    hidden = proxy.collection("HIDDEN")
    for name in table.get("legacy_hide", []):
        obj = bpy.data.objects.get(name)
        if obj is None:
            continue
        if obj.visible_get() or obj.name not in hidden.objects:
            proxy.move_to(obj, hidden)
            obj.hide_set(True)
            obj.hide_render = True
            report["legacy_hidden"].append(name)


def run(table: dict, create_missing: bool = True, force: set[str] | None = None) -> dict:
    force = force or set()
    report = defaultdict(list)
    hide_legacy(table, report)
    proxy.root()

    by_uid = defaultdict(list)
    for obj in bpy.data.objects:
        if proxy.is_proxy(obj):
            by_uid[obj["ic_source_uid"]].append(obj)

    # hand edits → manual (sticky)
    for plist in by_uid.values():
        for p in plist:
            if p.get("ic_status") == "auto" and proxy.proxy_hash(p) != p.get("ic_gen_hash"):
                p["ic_status"] = "manual"
                report["became_manual"].append(p.name)

    live_uids = set()
    for src in sources(table):
        rule = rules.match(src, table)
        if rule is None:
            report["unmatched"].append(src.name)
            continue
        uid = proxy.ensure_uid(src)
        live_uids.add(uid)
        existing = by_uid.get(uid, [])

        if rule["fit"] == "skip":
            for p in existing:
                if p.get("ic_status") == "auto":
                    proxy.delete(p)
                    report["removed"].append(p.name)
            report["skipped"].append(src.name)
            continue

        h = proxy.source_hash(src, rule)
        forced = "all" in force or src.name in force or any(p.name in force for p in existing)
        hand = [p for p in existing if p.get("ic_status") in ("manual", "review")]

        if hand and not forced:
            changed = any(p.get("ic_src_hash") != h for p in hand)
            for p in hand:
                if changed and p.get("ic_status") != "review":
                    p["ic_status"] = "review"
                proxy.style(p, flagged=p.get("ic_status") == "review")
            report["review" if changed else "manual"].append(src.name)
            continue

        if existing and not forced and all(p.get("ic_src_hash") == h for p in existing):
            report["unchanged"].append(src.name)
            continue

        if not existing and not create_missing:
            report["missing"].append(src.name)
            continue

        for p in existing:
            proxy.delete(p)
        parts = fit.fit(src, rule)
        if not parts:
            report["empty_fit"].append(src.name)
            continue
        for i, part in enumerate(parts):
            proxy.create(src, part, i, len(parts), rule, h, uid)
        report["updated" if existing else "created"].append(f"{src.name} ({len(parts)})")

    # orphans
    review_col = proxy.collection(proxy.REVIEW, proxy.root())
    for uid, plist in by_uid.items():
        if uid in live_uids:
            continue
        for p in plist:
            if p.name not in bpy.data.objects:
                continue
            if p.get("ic_status") != "orphan":
                mw = p.matrix_world.copy()
                p.parent = None
                p.matrix_world = mw
                p["ic_status"] = "orphan"
                proxy.move_to(p, review_col)
                proxy.style(p, flagged=True)
            report["orphan"].append(p.name)

    proxies = [o for o in bpy.data.objects if proxy.is_proxy(o)]
    report["_total_proxies"] = len(proxies)
    report["_total_tris"] = sum(proxy.tri_count(o) for o in proxies)
    return report


def print_report(report: dict):
    order = ["legacy_hidden", "created", "updated", "unchanged", "became_manual", "manual", "review",
             "orphan", "removed", "skipped", "missing", "empty_fit", "unmatched"]
    for key in order:
        items = report.get(key) or []
        if not items:
            continue
        show = items if key not in ("unchanged", "skipped") else items[:6] + (["…"] if len(items) > 6 else [])
        print(f"{key:14s} {len(items):4d}  {', '.join(show)}")
    print(f"{'TOTAL':14s} {report['_total_proxies']:4d} proxies, {report['_total_tris']} triangles")
