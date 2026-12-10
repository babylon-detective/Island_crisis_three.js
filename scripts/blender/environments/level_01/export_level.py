"""Validate colliders, then export public/models/environments/level_01.glb.

  python3 scripts/blender/run.py scripts/blender/environments/level_01/export_level.py
  ... --arg allow_review=1   export even with review/orphan proxies (as warnings)

Uses the glTF settings stored in the .blend (export_apply, export_extras, use_visible),
so hidden objects such as COL_Static stay out of the GLB. The Colliders collections are
shown for the export even if you hid them in the Outliner.
"""
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "lib"))
import ic_colliders  # noqa: E402
ic_colliders.reload_all()
from ic_colliders import proxy, rules, validate  # noqa: E402

import bpy  # noqa: E402

args = globals().get("ARGS", {})
# Colliders hidden with the eye icon would be dropped (use_visible): show them for
# the export, then restore the designer's view.
with proxy.colliders_shown() as shown:
    if shown:
        print(f"showing for export: {', '.join(shown)}")
    errors, warnings, total = validate.run(rules.load(HERE / "collider_rules.json"), args.get("allow_review") == "1")
    validate.print_result(errors, warnings, total)
    if errors:
        raise RuntimeError("not exporting, validation failed:\n  " + "\n  ".join(errors))

    out = Path(bpy.data.filepath).with_suffix(".glb")
    stored = dict(bpy.context.scene.get("glTF2ExportSettings", {}))
    # export_attributes: custom "_"-prefixed attributes such as the trees' _SWAY data
    settings = {"export_apply": True, "export_extras": True, "use_visible": True, **stored,
                "export_attributes": True}
    bpy.ops.export_scene.gltf(filepath=str(out), export_format="GLB", **settings)
print(f"exported {out} ({out.stat().st_size / 1e6:.1f} MB) with {settings}")
