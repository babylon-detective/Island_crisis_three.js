"""Bring collision proxies up to date with Land Elements (creates missing ones too).

  python3 scripts/blender/run.py scripts/blender/environments/level_01/sync_colliders.py
  ... --arg force=Wall.012,Stairs      regenerate these even if hand-edited (force=all: everything)
  ... --arg create=0                   only update existing proxies, list missing ones

Does not save the open file. A copy of it from before the sync is written to
level_01.pre-sync.blend (skip with --arg backup=0). Check the viewport, then save.
"""
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "lib"))
import ic_colliders  # noqa: E402
ic_colliders.reload_all()
from ic_colliders import rules, sync  # noqa: E402

import bpy  # noqa: E402

args = globals().get("ARGS", {})
table = rules.load(HERE / "collider_rules.json")

# Safety net: scripts run from the MCP timer may not land on Blender's undo stack,
# so keep a copy of the file as it was before this sync (overwritten each run).
if args.get("backup", "1") != "0" and bpy.data.filepath:
    bak = Path(bpy.data.filepath).with_suffix(".pre-sync.blend")
    bpy.ops.wm.save_as_mainfile(filepath=str(bak), copy=True)
    print(f"backup: {bak.name}")
try:
    bpy.ops.ed.undo_push(message="before collider sync")
except RuntimeError:
    pass

force = {s.strip() for s in args.get("force", "").split(",") if s.strip()}
report = sync.run(table, create_missing=args.get("create", "1") != "0", force=force)
sync.print_report(report)
try:
    bpy.ops.ed.undo_push(message="collider sync")
except RuntimeError:
    pass
