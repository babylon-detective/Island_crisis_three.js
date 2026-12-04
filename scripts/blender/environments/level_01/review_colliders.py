"""List and select proxies that need attention; optionally accept them.

  python3 scripts/blender/run.py scripts/blender/environments/level_01/review_colliders.py
      selects every review/orphan proxy and prints them
  ... --arg accept=selected     mark the selected review proxies as reviewed (status manual)
  ... --arg accept=all          same, for every review proxy
  ... --arg status=manual       list/select proxies with another status instead
"""
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "lib"))
import ic_colliders  # noqa: E402
ic_colliders.reload_all()
from ic_colliders import proxy, rules  # noqa: E402

import bpy  # noqa: E402

args = globals().get("ARGS", {})
accept = args.get("accept")
if accept:
    table = rules.load(HERE / "collider_rules.json")
    pool = bpy.context.selected_objects if accept == "selected" else bpy.data.objects
    done = []
    for p in pool:
        if proxy.is_proxy(p) and p.get("ic_status") == "review" and p.parent is not None:
            rule = rules.match(p.parent, table)
            if rule:
                p["ic_src_hash"] = proxy.source_hash(p.parent, rule)
            p["ic_status"] = "manual"
            proxy.style(p)
            done.append(p.name)
    print(f"accepted {len(done)}: {', '.join(done)}")
else:
    wanted = set(args.get("status", "review,orphan").split(","))
    hits = [o for o in bpy.data.objects if proxy.is_proxy(o) and o.get("ic_status") in wanted]
    for o in bpy.context.selected_objects:
        o.select_set(False)
    for o in hits:
        if o.visible_get():
            o.select_set(True)
        print(f"{o.get('ic_status'):7s} {o.name:44s} source={o.get('ic_source')}")
    if hits and hits[0].visible_get():
        bpy.context.view_layer.objects.active = hits[0]
    print(f"{len(hits)} proxies with status {sorted(wanted)} (selected)")
