#!/usr/bin/env python3
"""Run Python inside a live Blender session via the Blender MCP addon socket.

The addon (Blender > N panel > BlenderMCP > Connect) listens on 127.0.0.1:9876
and executes code in Blender's main thread, against whatever .blend is open.

Usage:
    python3 scripts/blender/run.py scripts/blender/environments/level_01/inspect_scene.py
    python3 scripts/blender/run.py -c "import bpy; print(bpy.data.filepath)"
    python3 scripts/blender/run.py --expect level_01.blend some_script.py
    python3 scripts/blender/run.py some_script.py --arg force=Wall.012   # → ARGS dict

Target check: a script at scripts/blender/<category>/<stem>/x.py only runs when
public/models/<category>/<stem>.blend is the open file. --expect overrides the
inferred target; --any-file disables the check.

Anything the script prints is returned and shown here. Exit code is 1 on error.
Changes are NOT saved automatically; call bpy.ops.wm.save_mainfile() in the
script, or save from Blender, when you're happy with the result.
"""
import argparse
import json
import socket
import sys
from pathlib import Path

HOST, PORT = "127.0.0.1", 9876
BLENDER_SCRIPTS = Path(__file__).resolve().parent


def infer_target(script: Path):
    """scripts/blender/<category>/<stem>/x.py -> public/models/<category>/<stem>.blend"""
    try:
        parts = script.relative_to(BLENDER_SCRIPTS).parts
    except ValueError:
        return None
    if len(parts) < 3 or parts[0] == "lib":
        return None  # category-wide script, e.g. characters/rerig_to_ual_skeleton.py
    return f"public/models/{parts[0]}/{parts[1]}.blend"


def send(code: str, timeout: float) -> dict:
    with socket.create_connection((HOST, PORT), timeout=timeout) as s:
        s.sendall(json.dumps({"type": "execute_code", "params": {"code": code}}).encode())
        buf = b""
        while True:
            chunk = s.recv(65536)
            if not chunk:
                break
            buf += chunk
            try:
                return json.loads(buf)
            except json.JSONDecodeError:
                continue
    raise RuntimeError("Connection closed before a full response arrived")


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("script", nargs="?", help="path to a .py file to run in Blender")
    p.add_argument("-c", "--code", help="inline code to run instead of a file")
    p.add_argument("--expect", help="abort unless the open .blend path ends with this")
    p.add_argument("--any-file", action="store_true", help="skip the open-file check")
    p.add_argument("--arg", action="append", default=[], metavar="KEY=VAL",
                   help="pass a value to the script as ARGS['KEY'] (repeatable)")
    p.add_argument("--timeout", type=float, default=300.0)
    args = p.parse_args()

    if args.code:
        code, name = args.code, "<inline>"
    elif args.script:
        path = Path(args.script).resolve()
        code, name = path.read_text(), str(path)
    else:
        p.error("give a script path or -c CODE")

    expect = args.expect
    if not expect and not args.code:
        expect = infer_target(path)
    if args.any_file:
        expect = None

    script_args = dict(a.split("=", 1) if "=" in a else (a, "1") for a in args.arg)
    prelude = f"__file__ = {name!r}\nARGS = {script_args!r}\n"
    if expect:
        prelude += (
            "import bpy\n"
            f"if not bpy.data.filepath.endswith({expect!r}):\n"
            f"    raise RuntimeError('Open file is ' + repr(bpy.data.filepath) + ', expected *{expect}')\n"
        )

    try:
        resp = send(prelude + code, args.timeout)
    except OSError as e:
        print(f"Cannot reach Blender on {HOST}:{PORT} ({e}). Is the MCP addon connected?", file=sys.stderr)
        return 1

    if resp.get("status") != "success":
        print(resp.get("message", resp), file=sys.stderr)
        return 1
    out = resp.get("result", {}).get("result", "")
    if out:
        print(out, end="" if out.endswith("\n") else "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
