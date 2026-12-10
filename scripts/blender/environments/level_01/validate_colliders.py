"""Check collision proxies against the export contract.

  python3 scripts/blender/run.py scripts/blender/environments/level_01/validate_colliders.py
  ... --arg allow_review=1     treat review/orphan proxies as warnings
"""
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "lib"))
import ic_colliders  # noqa: E402
ic_colliders.reload_all()
from ic_colliders import proxy, rules, validate  # noqa: E402

args = globals().get("ARGS", {})
# Same view as export_level.py: a collapsed/hidden Colliders collection is shown for export.
with proxy.colliders_shown():
    errors, warnings, total = validate.run(rules.load(HERE / "collider_rules.json"), args.get("allow_review") == "1")
validate.print_result(errors, warnings, total)
if errors:
    # the MCP addon drops stdout when a script raises, so carry the details in the message
    raise RuntimeError("validation failed:\n  " + "\n  ".join(errors))
