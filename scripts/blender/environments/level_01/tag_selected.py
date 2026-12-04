"""Set collision metadata on the selected objects.

On a SOURCE object (Land Elements) this overrides its rule on the next sync:
  --arg kind=wall --arg fit=islands_box --arg tags=climbable --arg surface=wood
  --arg skip=1          never generate a proxy for it
  --arg clear=1         remove the overrides
On a hand-made COL_* object (put it in Colliders_Manual) this makes it a valid collider:
  --arg kind=wall --arg shape=box

  python3 scripts/blender/run.py scripts/blender/environments/level_01/tag_selected.py --arg kind=rock
"""
import bpy

args = globals().get("ARGS", {})
sel = bpy.context.selected_objects
if not sel:
    raise RuntimeError("nothing selected")
for o in sel:
    is_col = o.name.startswith("COL_")
    if args.get("clear") == "1":
        for k in ("ic_kind", "ic_fit", "ic_surface", "ic_tags", "ic_skip", "ic_shape"):
            if k in o.keys():
                del o[k]
    for key in ("kind", "fit", "surface", "tags", "shape"):
        if key in args:
            o[f"ic_{key}"] = args[key]
    if args.get("skip") == "1":
        o["ic_skip"] = 1
    if is_col:
        o.setdefault("ic_status", "manual")
        o.setdefault("ic_id", o.name)
        o.setdefault("ic_params", "{}")
        o.display_type = "WIRE"
        o.hide_render = True
    print(o.name, {k: o[k] for k in o.keys() if k.startswith("ic_")})
