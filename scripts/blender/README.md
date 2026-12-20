# Blender scripts

Python scripts that modify `.blend` sources before GLB export. The folder mirrors
`public/models/`:

```
scripts/blender/
  run.py                         # sends a script to the live Blender session
  lib/ic_colliders/              # shared collision-proxy code (imported, never run directly)
  environments/
    level_01/*.py                # only for public/models/environments/level_01.blend
  characters/
    rerig_to_ual_skeleton.py     # category-wide: any character .blend
    rename_rigify_to_ual.py
    fix_weights.py               # rebuild skin weights (Ideal_Low_Poly_Male_01)
    retarget_rigify_poses.py     # old Rigify-control poses → UAL skeleton
    export_character.py          # write the .glb beside the .blend
  animations/
  items/build_items.py           # category-wide: every public/models/items/*.glb
```

- `<category>/<stem>/*.py` targets `public/models/<category>/<stem>.blend`.
  `run.py` refuses to run it if a different file is open in Blender.
- `<category>/*.py` scripts apply to any file in that category, so there's no
  target check.
- Keep scripts out of `public/`. Vite copies `public/` into `dist/` unchanged, so
  they would be deployed.

## Running

Blender must be open with the Blender MCP addon connected (port 9876).

```bash
python3 scripts/blender/run.py scripts/blender/environments/level_01/sync_colliders.py
python3 scripts/blender/run.py -c "import bpy; print(len(bpy.data.objects))"
python3 scripts/blender/run.py some/script.py --arg force=Wall.012   # → ARGS["force"]
python3 scripts/blender/run.py --any-file some/script.py            # skip the target check
```

The runner prints whatever the script prints and exits with code 1 on error. If a
script raises, the addon drops its printed output and only the error message comes
back. Scripts don't save the open file.

## Collision proxies (`environments/level_01/`)

Every visual mesh in **Land Elements** gets simple invisible collision proxies:
boxes, cylinders, capsules, convex hulls, or a copy/decimated copy of the mesh. They
live in `Colliders_<kind>` sub-collections. Each proxy is named `COL_<kind>_<source>`
and carries `ic_*` custom properties, which export as glTF extras and drive the
runtime `CollisionWorld` (`src/systems/collision/`).

| Script | Does |
|---|---|
| `sync_colliders.py` | Creates missing proxies and regenerates changed ones. Writes `level_01.pre-sync.blend` first. |
| `validate_colliders.py` | Checks the export contract: metadata, sizes, triangle budgets, stair rises, visibility. |
| `review_colliders.py` | Selects `review`/`orphan` proxies. `--arg accept=selected\|all` marks them reviewed. |
| `tag_selected.py` | Per-object overrides: `--arg kind=rock --arg fit=convex --arg tags=climbable`, `--arg skip=1`, `--arg clear=1`. |
| `export_level.py` | Validates, then writes `level_01.glb` with the .blend's stored glTF settings. |
| `generate_terrain.py` | Rebuilds the single all-quad `Terrain` (land, beaches, seabed) from the old blocks (`Landscape`, `Landscape.001`, `Central Plane`, kept hidden in `HIDDEN` as the height reference). Pins the ground under floors, tiles, trees and rocks. `--arg seed=` / `hills=` / `grid=`. Writes `level_01.pre-terrain.blend` first (`--arg backup=0` skips it). Run `sync_colliders.py` afterwards. |
| `build_tower.py` | Builds the cyberpunk-Islamic tower on the original footprint and floor heights (read from `ORIG_*`). It has an open arcade at beach level; three floors of pointed-arch windows with lattice screens, ablaq arches and alfiz frames; the east portal; a muqarnas cornice; a merlon parapet; and an octagonal roof kiosk with a teal dome. A spiral stair (0.19 m rise) climbs from the beach floor through square stairwells to the kiosk. The output is the `Tower_*` objects. Writes `.pre-tower.blend`. |
| `build_pavilion.py` | Rebuilds the Pavilion as a hexagonal domed kiosk (`Pavilion_*`) on its original centre, radius and eave height. Writes `.pre-pavilion.blend`. |
| `rebuild_stairs.py` | Rebuilds the outdoor east `Stairs` at character scale (≈0.19 m rise, 0.30 m tread, mid landing, parapets) from the terrain up to the floor-1 portal. It uses the tower's style: stone, teal risers, ridged coping, a thin neon line. Re-run `generate_terrain.py` after it. |
| `build_forests.py` | Builds the `TPL_Tree_Leafy` / `TPL_Tree_Bare` templates (decimated, `_SWAY` data) and the `Forest_Leafy` / `Forest_Bare` instances: originals kept in place, plus scattered new trees (`--arg leafy=` / `bare=` / `seed=`). |

Originals replaced by these scripts are kept in `HIDDEN` as `ORIG_<name>`, and they are what a re-run reads.

**Building style:** the materials are defined in `lib/ic_geo/islamic.py` and created when missing: `Stone`,
`Stone_Dark`, `Tile_Teal`, `Metal_Dark`, `Gold`, and the emissive `Neon_Cyan` / `Neon_Magenta` at strength 1.
The game has no bloom, so keep the neon subtle. Each generated object holds loose parts that make sensible
`islands_box` colliders: an arch head starts at its springing line, so the opening below it stays walkable.
Pure ornament goes in `*_Trim`, and the neon in `*_Neon`. Neither gets a collider.
Templates (`TPL_*`) sit in `HIDDEN` too. Instances are linked duplicates, so the GLB stores each tree
mesh once.

**Tree sway data:** `_SWAY` is a point float-vector attribute: x is the bend weight (0 at the base, 1 at
the tips), y is the per-branch phase, and z is the leaf flutter flag. `export_level.py` exports it
(`export_attributes`), and `src/systems/TreeSwaySystem.ts` animates it in game.

`collider_rules.json` maps source names to `kind`, `fit` and `tags`. The first match
wins, and an unmatched object is reported, never guessed.

| Fit | Produces |
|---|---|
| `aabb` | One box from the local bounds |
| `islands_box` | One box per loose part, rotated about Z to fit |
| `cylinder` | A cylinder |
| `convex` | A convex hull, capped at `max_faces` |
| `copy` | A copy of the mesh |
| `decimate` | A decimated copy, about `target_tris` triangles |
| `trunks` | Capsules on tree trunks. `mode: single` takes the lowest part; `mode: tall` takes every part taller than `min_island_height`. |
| `skip` | Nothing |

### Keeping up with level edits

Proxies are parented to their source, so **moving, rotating or scaling** a source needs
no re-run. After **editing a source's mesh** (or a rule), run `sync_colliders.py`:

| Status | Meaning |
|---|---|
| `auto` | Untouched. It is regenerated when its source changes. |
| `manual` | You edited the proxy, which is detected automatically. Sync never overwrites it. |
| `review` | A manual proxy whose source changed afterwards. It shows magenta; fix it, then run `review_colliders.py --arg accept=selected`. Or regenerate it with `sync_colliders.py --arg force=<source or proxy name>` (`force=all` regenerates everything). |
| `orphan` | Its source was deleted. It moves to `Colliders_Review`; delete it or re-parent it. |

Because each proxy is parented to its source, the Outliner also lists it greyed-out under
that model in Land Elements. It is still linked only to `Colliders_<kind>`. To hide those
entries, turn off Outliner → Filter → *Children*. If the models seem to have vanished and
only wireframes show, the viewport is probably in Local View; press Numpad `/` to leave it.

Hand-made colliders go in any collection, named `COL_*`; tag them with `tag_selected.py
--arg kind=wall --arg shape=box`.

The export uses `use_visible`, so a hidden proxy is left out of the GLB. You can hide the
`Colliders` collections with the eye icon while you work: `export_level.py` and
`validate_colliders.py` show them for the duration and then restore your view. Proxies
hidden one by one are a validation error. They display as wireframe and are hidden in
renders. In the viewport, set Shading → Color → *Object*
to see the colours by kind. The legacy `COL_Static` sits hidden in `HIDDEN`, so it is
not exported.

### Typical loop

1. Edit the level in Blender.
2. `sync_colliders.py`: read the report, then look at anything in `review`/`orphan`.
3. Adjust proxies by hand where the auto-fit is off.
4. `export_level.py`, then save the .blend.
5. Check in game: `npm run dev`, open `#debug`, Collision → *Show Wireframes*.

## Items (`items/`)

`items/build_items.py` generates every item GLB in `public/models/items/` from code
(bmesh, helpers in `lib/ic_items/`). It is category-wide, builds in a temporary
collection and removes it after export, so the open file is unchanged.

```bash
python3 scripts/blender/run.py scripts/blender/items/build_items.py
python3 scripts/blender/run.py scripts/blender/items/build_items.py --arg only=iron_sword,ether
```

Material names must exist in `public/models/materials/materials.json` (the runtime
re-applies those colours). No textures or vertex colours: lighting is dynamic.

The character rig scripts can also be pasted into Blender's Scripting workspace.
Set `UAL_GLB_PATH` first.
