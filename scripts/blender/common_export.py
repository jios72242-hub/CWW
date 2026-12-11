"""Dual exporter for CWW shelter buildings & walls: MuJoCo MJCF + Three.js GLB.

Runs inside headless Blender (`PYTHONDONTWRITEBYTECODE=1 blender -b -P ...`).

Coordinate Systems:
  - Authoring & MuJoCo Canonical Frame: +Z up, +X front, +Y viewer-right, -Y viewer-left.
    Resting base sits flush at z = 0.000 m in MuJoCo `model.xml`.
  - Three.js GLB Frame: +Y up, +Z front, +X viewer-right.
    Proper rotation (det = +1): (x_gl, y_gl, z_gl) = (y_bl, z_bl, x_bl).
    Preserves exact `buildingModels.ts` / `wallModels.ts` vertical Y offset and
    named animated child nodes (`spinner`, `radar`, `arc`, `turbine`, `pedalWheel`,
    `pedalWheelR`, `sway`, `jaw`, `pulse`, `rider`, `throwArm`, `throwStone`, `swim`).
"""

from __future__ import annotations

import os
import sys

sys.dont_write_bytecode = True

import dataclasses
import json
import math
import struct
from typing import Any, Sequence

try:
    import bmesh
    import bpy
    import mathutils
except ImportError:  # Standalone Python outside Blender (e.g. uv run)
    bmesh = None  # type: ignore[assignment]
    bpy = None  # type: ignore[assignment]
    mathutils = None  # type: ignore[assignment]

_DEFAULT_PLUGIN_SCRIPTS = "/home/yue/.gemini/config/plugins/robotics/skills/blender-creation/scripts"
_PLUGIN_SCRIPTS = os.environ.get("BLENDER_CREATION_SCRIPTS", _DEFAULT_PLUGIN_SCRIPTS)
if _PLUGIN_SCRIPTS not in sys.path:
    sys.path.insert(0, _PLUGIN_SCRIPTS)

if bpy is not None:
    import blender_mesh_utils as bmu
else:
    bmu = None  # type: ignore[assignment]
import common_materials as cm


@dataclasses.dataclass
class AnimatedPartSpec:
    """Describes an articulated / animated child node for both MuJoCo and Three.js."""

    name: str
    objects: list[bpy.types.Object]
    pivot_bl: tuple[float, float, float]
    parent_name: str | None = None
    # Optional mount rotation in Three.js Euler XYZ (radians) applied to a parent wrapper
    # so the animated child itself starts at identity rest rotation (0, 0, 0).
    mount_rot_euler_gl: tuple[float, float, float] | None = None
    # Initial rest rotation in Three.js Euler XYZ (only used by `throwArm` = (-1.8, 0, 0)).
    init_rot_euler_gl: tuple[float, float, float] | None = None
    extras: dict[str, Any] = dataclasses.field(default_factory=dict)
    # Optional MuJoCo joint specification; None = rigid / decorative in MuJoCo.
    # Dict keys: type ('hinge'|'slide'), axis (x,y,z), range (lo,hi), damping, armature, mass_kg
    mj_joint: dict[str, Any] | None = None


@dataclasses.dataclass
class ColliderBoxSpec:
    """Analytic box collider in Blender/MuJoCo coordinates."""

    name: str
    center_bl: tuple[float, float, float]
    half_extents_bl: tuple[float, float, float]
    rgba: tuple[float, float, float, float] = (0.20, 0.75, 0.35, 0.50)
    mass_kg: float | None = None


@dataclasses.dataclass
class UpperHullSpec:
    """Clipped convex hull collider generated from visual objects."""

    name: str
    clip_bounds_bl: tuple[tuple[float, float, float], tuple[float, float, float]]
    source_objects: list[bpy.types.Object] | None = None
    rgba: tuple[float, float, float, float] = (0.25, 0.55, 0.90, 0.45)
    max_verts: int = 64


@dataclasses.dataclass
class AssetDescriptor:
    """Complete dual-export asset specification."""

    asset_id: str          # e.g. "water_purifier_lv1" or "camp_core_lv5"
    asset_key: str         # e.g. "water_purifier:lv1" or "camp_core:stage5"
    static_objects: list[bpy.types.Object]
    animated_parts: list[AnimatedPartSpec] = dataclasses.field(default_factory=list)
    # Authoritative collision footprint in MuJoCo X/Y (half_x_mj = halfZ_three, half_y_mj = halfX_three)
    base_half_xy_mj: tuple[float, float] = (0.84, 0.81)
    base_offset_xy_mj: tuple[float, float] = (0.0, 0.0)
    base_height_z_mj: float = 0.28
    # Optional explicit colliders; if empty, auto-generates base box + upper clipped hulls.
    explicit_boxes: list[ColliderBoxSpec] = dataclasses.field(default_factory=list)
    upper_hulls: list[UpperHullSpec] = dataclasses.field(default_factory=list)
    total_mass_kg: float = 120.0
    is_camp_core: bool = False
    bake_samples: int = 6
    crease_deg: float = 35.0
    # When True, sets z_min of MuJoCo model to 0.000 m while preserving Three.js Y elevation.
    normalize_mujoco_z0: bool = True


def _compute_world_aabb(objs: Sequence[bpy.types.Object]) -> tuple[mathutils.Vector, mathutils.Vector]:
    bpy.context.view_layer.update()
    bmin = mathutils.Vector((1e9, 1e9, 1e9))
    bmax = mathutils.Vector((-1e9, -1e9, -1e9))
    for obj in objs:
        if obj is None or obj.type != "MESH" or len(obj.data.vertices) == 0:
            continue
        mw = obj.matrix_world
        for v in obj.data.vertices:
            wp = mw @ v.co
            for k in range(3):
                bmin[k] = min(bmin[k], wp[k])
                bmax[k] = max(bmax[k], wp[k])
    if bmin.x > bmax.x:
        return mathutils.Vector((0.0, 0.0, 0.0)), mathutils.Vector((0.1, 0.1, 0.1))
    return bmin, bmax


def _split_object_by_special_materials(
    objs: Sequence[bpy.types.Object],
    prefix: str,
) -> tuple[list[bpy.types.Object], list[bpy.types.Object]]:
    """Splits `objs` into (opaque_objs, special_objs) where special = glass/glow/port."""
    opaque: list[bpy.types.Object] = []
    special: list[bpy.types.Object] = []
    for o in objs:
        if o is None or o.type != "MESH" or len(o.data.polygons) == 0:
            continue
        role = str(o.get("mat_role") or "")
        if not role and o.material_slots and o.material_slots[0].material:
            role = o.material_slots[0].material.name
        if cm.is_special_material(role):
            special.append(o)
        else:
            opaque.append(o)
    return opaque, special


def _join_by_material_bucket(
    objs: Sequence[bpy.types.Object],
    name_prefix: str,
) -> dict[str, bpy.types.Object]:
    """Joins `objs` into one mesh per material role (or 'atlas' for opaque if already baked).

    Returns mapping `bucket_key -> joined bpy.types.Object`.
    """
    buckets: dict[str, list[bpy.types.Object]] = {}
    for o in objs:
        if o is None or o.type != "MESH" or len(o.data.polygons) == 0:
            continue
        role = str(o.get("mat_role") or "")
        if not role and o.material_slots and o.material_slots[0].material:
            role = str(o.material_slots[0].material.get("mat_role") or o.material_slots[0].material.name)
        key = role if cm.is_special_material(role) else "atlas"
        buckets.setdefault(key, []).append(o)

    out: dict[str, bpy.types.Object] = {}
    for key, grp in buckets.items():
        if key == "atlas":
            joined = cm.join_objects(f"{name_prefix}_atlas", grp, mat_role=None)
        else:
            joined = cm.join_objects(f"{name_prefix}_{key}", grp, mat_role=key)
        if joined is not None:
            out[key] = joined
    return out


def _estimate_hull_volume_m3(obj: bpy.types.Object) -> float:
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    if len(bm.verts) < 4:
        bm.free()
        return 1e-6
    bm.verts.ensure_lookup_table()
    ref = bm.verts[0].co
    vol6 = 0.0
    for f in bm.faces:
        if len(f.verts) >= 3:
            v0 = f.verts[0].co - ref
            v1 = f.verts[1].co - ref
            v2 = f.verts[2].co - ref
            vol6 += float(v0.dot(v1.cross(v2)))
    bm.free()
    return max(abs(vol6) / 6.0, 1e-6)


def _format_mj_material_tag(mat_role: str) -> str:
    preset = cm.CWW_MATERIAL_PRESETS.get(mat_role, cm.CWW_MATERIAL_PRESETS["mat_steel"])
    r, g, b, a = cm.srgb_tuple_to_lin_rgba(preset["srgb"], preset.get("alpha", 1.0))
    # MuJoCo material rgba uses linear or sRGB? MuJoCo parses rgba in [0,1] directly into Filament sRGB-ish basecolor;
    # using normalized sRGB tuple gives vivid comic fidelity matching basecolor PNGs.
    sr, sg, sb = (c / 255.0 for c in preset["srgb"])
    rough = float(preset.get("roughness", 0.4))
    metal = float(preset.get("metallic", 0.0))
    em = float(preset.get("emission", 0.0))
    attrs = [
        f'name="{mat_role}"',
        f'rgba="{sr:.4f} {sg:.4f} {sb:.4f} {a:.4f}"',
        f'metallic="{metal:.3f}"',
        f'roughness="{rough:.3f}"',
    ]
    if em > 0.0:
        attrs.append(f'emission="{min(em, 2.0):.3f}"')
    return "    <material " + " ".join(attrs) + "/>"


def _build_auto_upper_hulls(
    desc: AssetDescriptor,
    opaque_and_special_static: Sequence[bpy.types.Object],
    z_min_bl: float,
    z_max_bl: float,
    base_top_bl: float,
    mj_meshes_dir: str,
) -> list[dict[str, Any]]:
    """Generates plane-clipped upper convex hulls covering visual geometry above `base_top_bl`."""
    hulls: list[dict[str, Any]] = []
    if desc.upper_hulls:
        for spec in desc.upper_hulls:
            srcs = spec.source_objects if spec.source_objects else list(opaque_and_special_static)
            out_obj = os.path.join(mj_meshes_dir, f"{spec.name}.obj")
            try:
                col_obj = bmu.export_convex_hull_col(
                    srcs,
                    out_obj,
                    clip_bounds_world_m=spec.clip_bounds_bl,
                    max_verts=spec.max_verts,
                    name=spec.name,
                    body_pos=(0.0, 0.0, z_min_bl),
                )
                vol = _estimate_hull_volume_m3(col_obj)
                hulls.append({"name": spec.name, "file": f"{spec.name}.obj", "rgba": spec.rgba, "vol": vol, "obj": col_obj})
            except ValueError:
                continue
        return hulls

    # Default automatic 2-tier upper slicing above base_top_bl with 2mm seam overlap
    upper_span = z_max_bl - base_top_bl
    if upper_span <= 0.03:
        return hulls

    n_slices = 3 if upper_span > 1.4 else (2 if upper_span > 0.55 else 1)
    bmin, bmax = _compute_world_aabb(opaque_and_special_static)
    pad = 0.02
    for s_idx in range(n_slices):
        z_lo = base_top_bl + (s_idx / n_slices) * upper_span - 0.004
        z_hi = base_top_bl + ((s_idx + 1) / n_slices) * upper_span + 0.004
        cmin = (float(bmin.x - pad), float(bmin.y - pad), float(z_lo))
        cmax = (float(bmax.x + pad), float(bmax.y + pad), float(z_hi))
        hname = f"{desc.asset_id}_upper_{s_idx}_col"
        out_obj = os.path.join(mj_meshes_dir, f"{hname}.obj")
        try:
            col_obj = bmu.export_convex_hull_col(
                list(opaque_and_special_static),
                out_obj,
                clip_bounds_world_m=(cmin, cmax),
                max_verts=64,
                name=hname,
                body_pos=(0.0, 0.0, z_min_bl),
            )
            vol = _estimate_hull_volume_m3(col_obj)
            hulls.append({
                "name": hname,
                "file": f"{hname}.obj",
                "rgba": (0.25, 0.55, 0.90, 0.45),
                "vol": vol,
                "obj": col_obj,
            })
        except ValueError:
            continue
    return hulls


def _export_mujoco_bundle(
    desc: AssetDescriptor,
    static_buckets: dict[str, bpy.types.Object],
    part_buckets_map: dict[str, dict[str, bpy.types.Object]],
    mj_dir: str,
    z_min_bl: float,
    z_max_bl: float,
) -> dict[str, Any]:
    """Exports `model.xml` + `meshes/*.obj` for MuJoCo in canonical UP_POSZ_FORWARD_POSX_RIGHT_NEGY."""
    mj_meshes_dir = os.path.join(mj_dir, "meshes")
    os.makedirs(mj_meshes_dir, exist_ok=True)

    z_shift = -z_min_bl if desc.normalize_mujoco_z0 else 0.0
    root_origin_bl = (0.0, 0.0, -z_shift)  # Subtracting (-z_shift) shifts vertices by +z_shift

    mesh_tags: list[str] = []
    special_mats_used: set[str] = set()
    root_vis_geoms: list[str] = []
    child_bodies_xml: list[str] = []
    contact_excludes: list[str] = []
    col_records: list[dict[str, Any]] = []
    temp_col_objs: list[bpy.types.Object] = []

    # 1. Export root static visual meshes
    for bucket_key, obj in static_buckets.items():
        mname = f"{desc.asset_id}_{bucket_key}_vis"
        out_obj = os.path.join(mj_meshes_dir, f"{mname}.obj")
        bmu.finalize_and_export_obj(
            obj,
            out_obj,
            crease_deg=desc.crease_deg,
            body_pos=root_origin_bl,
            ensure_uvs=True,
        )
        mesh_tags.append(f'    <mesh name="{mname}" file="{mname}.obj" inertia="shell"/>')
        mat_ref = f"{desc.asset_id}_atlas" if bucket_key == "atlas" else bucket_key
        if bucket_key != "atlas":
            special_mats_used.add(bucket_key)
        root_vis_geoms.append(f'      <geom name="{mname}" class="visual" mesh="{mname}" material="{mat_ref}"/>')

    # 2. Export animated parts (either as articulated child <body>s or rigid geoms if no mj_joint)
    part_by_name = {p.name: p for p in desc.animated_parts}
    children_of: dict[str | None, list[AnimatedPartSpec]] = {}
    for p in desc.animated_parts:
        children_of.setdefault(p.parent_name, []).append(p)

    def _emit_part_xml(
        part: AnimatedPartSpec,
        parent_body_name: str,
        parent_origin_bl: tuple[float, float, float],
        indent: str,
        parent_lines: list[str] | None = None,
        parent_vis_objs: list[bpy.types.Object] | None = None,
    ) -> None:
        buckets = part_buckets_map.get(part.name, {})
        if not buckets:
            return
        if part.mj_joint is not None:
            px, py, pz = part.pivot_bl
            rel_x = px - parent_origin_bl[0]
            rel_y = py - parent_origin_bl[1]
            rel_z = pz - parent_origin_bl[2]
            body_name = f"{desc.asset_id}_{part.name}"
            jspec = part.mj_joint
            jtype = str(jspec.get("type", "hinge"))
            jaxis = jspec.get("axis", (0.0, 0.0, 1.0))
            jrange = jspec.get("range", (-math.pi, math.pi))
            jdamp = float(jspec.get("damping", 0.35))
            jarm = float(jspec.get("armature", 0.02))
            lines = [
                f'{indent}<body name="{body_name}" pos="{rel_x:.5f} {rel_y:.5f} {rel_z:.5f}">',
                f'{indent}  <joint name="{part.name}_joint" type="{jtype}" axis="{jaxis[0]} {jaxis[1]} {jaxis[2]}" range="{jrange[0]:.5f} {jrange[1]:.5f}" damping="{jdamp:.4f}" armature="{jarm:.4f}"/>',
            ]
            part_vis_objs = []
            for bucket_key, obj in buckets.items():
                mname = f"{desc.asset_id}_{part.name}_{bucket_key}_vis"
                out_obj = os.path.join(mj_meshes_dir, f"{mname}.obj")
                bmu.finalize_and_export_obj(
                    obj,
                    out_obj,
                    crease_deg=desc.crease_deg,
                    body_pos=part.pivot_bl,
                    ensure_uvs=True,
                )
                mesh_tags.append(f'    <mesh name="{mname}" file="{mname}.obj" inertia="shell"/>')
                mat_ref = f"{desc.asset_id}_atlas" if bucket_key == "atlas" else bucket_key
                if bucket_key != "atlas":
                    special_mats_used.add(bucket_key)
                lines.append(f'{indent}  <geom name="{mname}" class="visual" mesh="{mname}" material="{mat_ref}"/>')
                part_vis_objs.append(obj)

            for sub in children_of.get(part.name, []):
                if sub.mj_joint is None:
                    _emit_part_xml(sub, body_name, part.pivot_bl, indent + "  ", parent_lines=lines, parent_vis_objs=part_vis_objs)

            # Collision hull for child body (includes any rigid sub-parts like throwStone)
            col_name = f"{desc.asset_id}_{part.name}_col"
            col_path = os.path.join(mj_meshes_dir, f"{col_name}.obj")
            try:
                col_obj = bmu.export_convex_hull_col(
                    part_vis_objs,
                    col_path,
                    max_verts=64,
                    name=col_name,
                    body_pos=part.pivot_bl,
                )
                temp_col_objs.append(col_obj)
                mesh_tags.append(f'    <mesh name="{col_name}" file="{col_name}.obj" maxhullvert="64"/>')
                vol = _estimate_hull_volume_m3(col_obj)
                mass_override = jspec.get("mass_kg")
                rec_idx = len(col_records)
                col_records.append({"vol": vol, "mass_override": mass_override})
                lines.append(
                    f'{indent}  <geom name="{col_name}" class="collision" mesh="{col_name}" rgba="0.95 0.55 0.15 0.50" mass="__MASS_{rec_idx}__"/>'
                )
            except ValueError:
                r_fb = 0.04
                vol = (4.0 / 3.0) * math.pi * (r_fb ** 3)
                rec_idx = len(col_records)
                col_records.append({"vol": vol, "mass_override": jspec.get("mass_kg", 0.5)})
                lines.append(
                    f'{indent}  <geom name="{col_name}" class="collision" type="sphere" size="{r_fb:.4f}" rgba="0.95 0.55 0.15 0.50" mass="__MASS_{rec_idx}__"/>'
                )

            contact_excludes.append(f'    <exclude name="excl_{parent_body_name}_{part.name}" body1="{parent_body_name}" body2="{body_name}"/>')
            for sub in children_of.get(part.name, []):
                if sub.mj_joint is not None:
                    _emit_part_xml(sub, body_name, part.pivot_bl, indent + "  ")
            lines.append(f"{indent}</body>")
            child_bodies_xml.extend(lines)
        else:
            # Non-jointed part: attach to parent_lines (or root_vis_geoms if top-level)
            target_lines = parent_lines if parent_lines is not None else root_vis_geoms
            geom_indent = indent if parent_lines is not None else "      "
            for bucket_key, obj in buckets.items():
                mname = f"{desc.asset_id}_{part.name}_{bucket_key}_vis"
                out_obj = os.path.join(mj_meshes_dir, f"{mname}.obj")
                bmu.finalize_and_export_obj(
                    obj,
                    out_obj,
                    crease_deg=desc.crease_deg,
                    body_pos=parent_origin_bl,
                    ensure_uvs=True,
                )
                mesh_tags.append(f'    <mesh name="{mname}" file="{mname}.obj" inertia="shell"/>')
                mat_ref = f"{desc.asset_id}_atlas" if bucket_key == "atlas" else bucket_key
                if bucket_key != "atlas":
                    special_mats_used.add(bucket_key)
                target_lines.append(f'{geom_indent}<geom name="{mname}" class="visual" mesh="{mname}" material="{mat_ref}"/>')
                if parent_vis_objs is not None:
                    parent_vis_objs.append(obj)
            for sub in children_of.get(part.name, []):
                _emit_part_xml(sub, parent_body_name, parent_origin_bl, indent, parent_lines=parent_lines, parent_vis_objs=parent_vis_objs)

    for top_part in children_of.get(None, []):
        _emit_part_xml(top_part, desc.asset_id, root_origin_bl, "      ")

    # 3. Root body collision geoms (baseline footprint box + upper silhouette hulls)
    root_col_geoms: list[str] = []
    if desc.explicit_boxes:
        for bspec in desc.explicit_boxes:
            cx, cy, cz = bspec.center_bl
            hx, hy, hz = bspec.half_extents_bl
            vol = max(8.0 * hx * hy * hz, 1e-6)
            rec_idx = len(col_records)
            col_records.append({"vol": vol, "mass_override": bspec.mass_kg})
            r, g, b, a = bspec.rgba
            root_col_geoms.append(
                f'      <geom name="{bspec.name}" class="collision" type="box" '
                f'pos="{cx:.5f} {cy:.5f} {cz + z_shift:.5f}" size="{hx:.5f} {hy:.5f} {hz:.5f}" '
                f'rgba="{r:.3f} {g:.3f} {b:.3f} {a:.3f}" mass="__MASS_{rec_idx}__"/>'
            )
    else:
        hx_mj, hy_mj = desc.base_half_xy_mj
        ox_mj, oy_mj = desc.base_offset_xy_mj
        hz_base = max(0.05, 0.5 * desc.base_height_z_mj)
        base_vol = max(8.0 * hx_mj * hy_mj * hz_base, 1e-6)
        rec_idx = len(col_records)
        col_records.append({"vol": base_vol, "mass_override": None})
        root_col_geoms.append(
            f'      <geom name="{desc.asset_id}_base_col" class="collision" type="box" '
            f'pos="{ox_mj:.5f} {oy_mj:.5f} {hz_base:.5f}" size="{hx_mj:.5f} {hy_mj:.5f} {hz_base:.5f}" '
            f'rgba="0.200 0.750 0.350 0.500" mass="__MASS_{rec_idx}__"/>'
        )
        all_static_vis = list(static_buckets.values())
        for p in desc.animated_parts:
            if p.mj_joint is None:
                all_static_vis.extend(part_buckets_map.get(p.name, {}).values())
        base_top_bl = z_min_bl + 2.0 * hz_base
        upper_hulls = _build_auto_upper_hulls(
            desc,
            all_static_vis,
            z_min_bl,
            z_max_bl,
            base_top_bl,
            mj_meshes_dir,
        )
        for uh in upper_hulls:
            temp_col_objs.append(uh["obj"])
            mesh_tags.append(f'    <mesh name="{uh["name"]}" file="{uh["file"]}" maxhullvert="64"/>')
            rec_idx = len(col_records)
            col_records.append({"vol": uh["vol"], "mass_override": None})
            r, g, b, a = uh["rgba"]
            root_col_geoms.append(
                f'      <geom name="{uh["name"]}" class="collision" mesh="{uh["name"]}" '
                f'rgba="{r:.3f} {g:.3f} {b:.3f} {a:.3f}" mass="__MASS_{rec_idx}__"/>'
            )

    # Distribute total_mass_kg proportionally by hull/box volume (with optional overrides)
    fixed_mass = sum(float(r["mass_override"]) for r in col_records if r["mass_override"] is not None)
    rem_mass = max(1.0, float(desc.total_mass_kg) - fixed_mass)
    free_vol = sum(float(r["vol"]) for r in col_records if r["mass_override"] is None)
    masses: list[float] = []
    for r in col_records:
        if r["mass_override"] is not None:
            masses.append(max(0.05, float(r["mass_override"])))
        else:
            frac = float(r["vol"]) / max(free_vol, 1e-9)
            masses.append(max(0.05, rem_mass * frac))

    # 4. Assemble model.xml
    aid = desc.asset_id
    special_mat_xml = [_format_mj_material_tag(m) for m in sorted(special_mats_used)]
    xml_lines = [
        f'<mujoco model="{aid}">',
        '  <compiler angle="radian" meshdir="meshes" texturedir="textures" autolimits="true"/>',
        "",
        "  <default>",
        '    <default class="visual">',
        '      <geom group="2" type="mesh" contype="0" conaffinity="0" density="0" mass="0"/>',
        "    </default>",
        '    <default class="collision">',
        '      <geom group="3" type="mesh" contype="1" conaffinity="1" condim="4" friction="0.75 0.02 0.005" solref="0.004 1" margin="0" rgba="0.200 0.750 0.350 0.500"/>',
        "    </default>",
        "  </default>",
        "",
        "  <asset>",
        f'    <texture name="{aid}_basecolor" type="2d" file="{aid}_basecolor.png" colorspace="sRGB"/>',
        f'    <texture name="{aid}_roughness" type="2d" file="{aid}_roughness.png" colorspace="linear"/>',
        f'    <texture name="{aid}_normal" type="2d" file="{aid}_normal.png" colorspace="linear"/>',
        f'    <texture name="{aid}_metallic" type="2d" file="{aid}_metallic.png" colorspace="linear"/>',
        "",
        f'    <material name="{aid}_atlas" rgba="1 1 1 1" metallic="1.0" roughness="1.0">',
        f'      <layer texture="{aid}_basecolor" role="rgb"/>',
        f'      <layer texture="{aid}_roughness" role="roughness"/>',
        f'      <layer texture="{aid}_normal" role="normal"/>',
        f'      <layer texture="{aid}_metallic" role="metallic"/>',
        "    </material>",
        *special_mat_xml,
        "",
        *mesh_tags,
        "  </asset>",
        "",
        "  <worldbody>",
        f'    <body name="{aid}" pos="0 0 0" quat="1 0 0 0">',
        *root_vis_geoms,
        *root_col_geoms,
        *child_bodies_xml,
        "    </body>",
        "  </worldbody>",
    ]
    if contact_excludes:
        xml_lines.extend(["", "  <contact>", *contact_excludes, "  </contact>"])
    xml_lines.append("</mujoco>")

    xml_text = "\n".join(xml_lines) + "\n"
    for idx, mval in enumerate(masses):
        xml_text = xml_text.replace(f"__MASS_{idx}__", f"{mval:.4f}")

    xml_path = os.path.join(mj_dir, "model.xml")
    with open(xml_path, "w", encoding="utf-8") as f:
        f.write(xml_text)

    # Remove temporary Blender collision hull objects so GLB export stays purely visual
    for cobj in temp_col_objs:
        if cobj is not None and cobj.name in bpy.data.objects:
            cdata = cobj.data
            bpy.data.objects.remove(cobj, do_unlink=True)
            if cdata is not None and cdata.users == 0:
                bpy.data.meshes.remove(cdata)

    return {
        "model_xml": xml_path,
        "z_shift_mj": z_shift,
        "total_mass_kg": sum(masses),
        "n_colliders": len(masses),
    }


def _make_gltf_atlas_material(web_basecolor_path: str) -> bpy.types.Material:
    mat_name = "mat_cww_atlas"
    old = bpy.data.materials.get(mat_name)
    if old is not None:
        bpy.data.materials.remove(old)
    mat = bpy.data.materials.new(mat_name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = 0.75
    bsdf.inputs["Metallic"].default_value = 0.0
    tex = nt.nodes.new("ShaderNodeTexImage")
    img = bpy.data.images.load(os.path.abspath(web_basecolor_path), check_existing=False)
    img.colorspace_settings.name = "sRGB"
    tex.image = img
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def _transform_mesh_bl_to_gltf_frame(
    obj: bpy.types.Object,
    pivot_bl: tuple[float, float, float] = (0.0, 0.0, 0.0),
    mount_rot_euler_gl: tuple[float, float, float] | None = None,
) -> None:
    """Bakes world transform, subtracts `pivot_bl`, applies `Rz(-pi/2)` (+ optional inverse mount)
    so `export_scene.gltf(export_yup=True)` lands directly at Three.js `(x_gl, y_gl, z_gl) = (y_bl, z_bl, x_bl)`.
    """
    bpy.context.view_layer.update()
    mw = obj.matrix_world.copy()
    obj.matrix_world = mathutils.Matrix.Identity(4)

    # Map Blender (x, y, z) -> pre-Yup (y, -x, z), which export_yup=True maps to glTF (y, z, x).
    rz_neg90 = mathutils.Matrix.Rotation(-math.pi / 2.0, 4, "Z")
    t_piv = mathutils.Matrix.Translation((-float(pivot_bl[0]), -float(pivot_bl[1]), -float(pivot_bl[2])))
    mat_total = rz_neg90 @ t_piv @ mw

    if mount_rot_euler_gl is not None:
        # In pre-Yup Blender space, glTF axes (X_gl, Y_gl, Z_gl) correspond to Blender (X_pre, Z_pre, -Y_pre).
        # Express the Three.js mount rotation in pre-Yup Blender space, then invert it on local vertices.
        rx_gl, ry_gl, rz_gl = mount_rot_euler_gl
        q_gl = mathutils.Euler((rx_gl, ry_gl, rz_gl), "XYZ").to_quaternion()
        # Proper mapping from pre-Yup Blender to glTF is Rx(-pi/2).
        r_yup = mathutils.Matrix.Rotation(-math.pi / 2.0, 3, "X")
        m_mount_pre = (r_yup.inverted() @ q_gl.to_matrix() @ r_yup).to_4x4()
        mat_total = m_mount_pre.inverted() @ mat_total

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.transform(bm, matrix=mat_total, verts=bm.verts[:])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def _export_threejs_glb(
    desc: AssetDescriptor,
    static_buckets: dict[str, bpy.types.Object],
    part_buckets_map: dict[str, dict[str, bpy.types.Object]],
    web_basecolor_path: str,
    glb_path: str,
) -> dict[str, Any]:
    """Exports Three.js `.glb` preserving exact Y origin, named animated nodes, and extras."""
    os.makedirs(os.path.dirname(os.path.abspath(glb_path)), exist_ok=True)
    atlas_mat = _make_gltf_atlas_material(web_basecolor_path)

    export_objs: list[bpy.types.Object] = []

    def _apply_atlas_if_opaque(obj: bpy.types.Object, bucket_key: str) -> None:
        if bucket_key == "atlas":
            obj.data.materials.clear()
            obj.data.materials.append(atlas_mat)
        else:
            # Ensure glass/glow/port material name stays clean without numeric suffix
            if obj.material_slots and obj.material_slots[0].material:
                obj.material_slots[0].material.name = bucket_key

    # 1. Static meshes (at world origin, preserving exact Three.js Y elevation)
    for bucket_key, obj in static_buckets.items():
        _apply_atlas_if_opaque(obj, bucket_key)
        _transform_mesh_bl_to_gltf_frame(obj, pivot_bl=(0.0, 0.0, 0.0))
        obj.location = (0.0, 0.0, 0.0)
        obj.rotation_euler = (0.0, 0.0, 0.0)
        export_objs.append(obj)

    # 2. Animated nodes (recursive hierarchy: e.g. throwStone -> throwArm)
    node_by_name: dict[str, bpy.types.Object] = {}
    children_of: dict[str | None, list[AnimatedPartSpec]] = {}
    for p in desc.animated_parts:
        children_of.setdefault(p.parent_name, []).append(p)

    r_yup = mathutils.Matrix.Rotation(-math.pi / 2.0, 3, "X")

    def _gl_euler_to_pre_yup(eul_gl: tuple[float, float, float]) -> mathutils.Euler:
        m_gl = mathutils.Euler(eul_gl, "XYZ").to_matrix()
        m_pre = r_yup.inverted() @ m_gl @ r_yup
        return m_pre.to_euler("XYZ")

    def _bl_pos_to_pre_yup(pos_bl: tuple[float, float, float]) -> tuple[float, float, float]:
        # Rz(-pi/2): (x, y, z) -> (y, -x, z)
        return (float(pos_bl[1]), -float(pos_bl[0]), float(pos_bl[2]))

    def _emit_gltf_part(part: AnimatedPartSpec, parent_obj: bpy.types.Object | None, parent_piv_bl: tuple[float, float, float]) -> None:
        buckets = part_buckets_map.get(part.name, {})
        if not buckets:
            return

        rel_bl = (
            part.pivot_bl[0] - parent_piv_bl[0],
            part.pivot_bl[1] - parent_piv_bl[1],
            part.pivot_bl[2] - parent_piv_bl[2],
        )
        rel_pre = _bl_pos_to_pre_yup(rel_bl)

        attach_parent = parent_obj
        if part.mount_rot_euler_gl is not None:
            mount_empty = bpy.data.objects.new(f"{part.name}_mount", None)
            bpy.context.scene.collection.objects.link(mount_empty)
            if attach_parent is not None:
                mount_empty.parent = attach_parent
            mount_empty.location = rel_pre
            mount_empty.rotation_euler = _gl_euler_to_pre_yup(part.mount_rot_euler_gl)
            export_objs.append(mount_empty)
            attach_parent = mount_empty
            node_loc = (0.0, 0.0, 0.0)
        else:
            node_loc = rel_pre

        # If single mesh bucket, the mesh itself can carry `part.name`; if multi-material, use an Empty parent named `part.name`
        if len(buckets) == 1 and not children_of.get(part.name):
            bkey, mesh_obj = next(iter(buckets.items()))
            _apply_atlas_if_opaque(mesh_obj, bkey)
            _transform_mesh_bl_to_gltf_frame(mesh_obj, pivot_bl=part.pivot_bl, mount_rot_euler_gl=part.mount_rot_euler_gl)
            mesh_obj.name = part.name
            if attach_parent is not None:
                mesh_obj.parent = attach_parent
            mesh_obj.location = node_loc
            mesh_obj.rotation_euler = (
                _gl_euler_to_pre_yup(part.init_rot_euler_gl) if part.init_rot_euler_gl is not None else (0.0, 0.0, 0.0)
            )
            for k, v in part.extras.items():
                mesh_obj[k] = v
            export_objs.append(mesh_obj)
            node_by_name[part.name] = mesh_obj
        else:
            part_empty = bpy.data.objects.new(part.name, None)
            bpy.context.scene.collection.objects.link(part_empty)
            if attach_parent is not None:
                part_empty.parent = attach_parent
            part_empty.location = node_loc
            part_empty.rotation_euler = (
                _gl_euler_to_pre_yup(part.init_rot_euler_gl) if part.init_rot_euler_gl is not None else (0.0, 0.0, 0.0)
            )
            for k, v in part.extras.items():
                part_empty[k] = v
            export_objs.append(part_empty)
            node_by_name[part.name] = part_empty

            for bkey, mesh_obj in buckets.items():
                _apply_atlas_if_opaque(mesh_obj, bkey)
                _transform_mesh_bl_to_gltf_frame(mesh_obj, pivot_bl=part.pivot_bl, mount_rot_euler_gl=part.mount_rot_euler_gl)
                mesh_obj.name = f"{part.name}_{bkey}"
                mesh_obj.parent = part_empty
                mesh_obj.location = (0.0, 0.0, 0.0)
                mesh_obj.rotation_euler = (0.0, 0.0, 0.0)
                export_objs.append(mesh_obj)

            for sub in children_of.get(part.name, []):
                _emit_gltf_part(sub, part_empty, part.pivot_bl)

    for top_part in children_of.get(None, []):
        _emit_gltf_part(top_part, None, (0.0, 0.0, 0.0))

    # Select only visual export objects and export GLB
    if bpy.context.active_object and bpy.context.active_object.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    for o in bpy.data.objects:
        o.select_set(False)
    for o in export_objs:
        o.hide_viewport = False
        o.select_set(True)
    if export_objs:
        bpy.context.view_layer.objects.active = export_objs[0]

    bpy.ops.export_scene.gltf(
        filepath=os.path.abspath(glb_path),
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=False,
        export_extras=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_draco_mesh_compression_enable=False,
        export_tangents=False,
        export_attributes=False,
        export_normals=True,
        export_texcoords=True,
    )

    quantize_glb_khr_mesh_quantization(os.path.abspath(glb_path))

    return {
        "glb_path": os.path.abspath(glb_path),
        "glb_bytes": os.path.getsize(glb_path),
        "animated_nodes": sorted(node_by_name.keys()),
    }


def quantize_glb_khr_mesh_quantization(glb_path: str) -> dict[str, Any]:
    """Quantizes `NORMAL` (FLOAT32 VEC3 -> BYTE normalized, byteStride=4) and
    `TEXCOORD_0` (FLOAT32 VEC2 -> UNSIGNED_SHORT normalized) in a glTF 2.0 GLB
    using `KHR_mesh_quantization`, while keeping `POSITION` as exact FLOAT32 VEC3.
    """
    abs_path = os.path.abspath(glb_path)
    with open(abs_path, "rb") as f:
        raw = f.read()
    if len(raw) < 20:
        raise ValueError(f"Invalid GLB (too short): {abs_path}")
    magic, version, _ = struct.unpack("<III", raw[:12])
    if magic != 0x46546C67 or version != 2:
        raise ValueError(f"Not a glTF 2.0 GLB: {abs_path}")

    pos = 12
    json_bytes: bytes | None = None
    bin_bytes = b""
    while pos + 8 <= len(raw):
        clen, ctype = struct.unpack("<II", raw[pos : pos + 8])
        cdata = raw[pos + 8 : pos + 8 + clen]
        pos += 8 + clen
        if ctype == 0x4E4F534A:
            json_bytes = cdata
        elif ctype == 0x004E4942:
            bin_bytes = cdata
    if json_bytes is None:
        raise ValueError(f"Missing JSON chunk in GLB: {abs_path}")

    gltf: dict[str, Any] = json.loads(json_bytes.decode("utf-8"))
    accessors: list[dict[str, Any]] = gltf.get("accessors", [])
    buffer_views: list[dict[str, Any]] = gltf.get("bufferViews", [])

    bv_ref_count: dict[int, int] = {}
    for acc in accessors:
        bvi = acc.get("bufferView")
        if bvi is not None:
            bv_ref_count[bvi] = bv_ref_count.get(bvi, 0) + 1
    for img in gltf.get("images", []):
        bvi = img.get("bufferView")
        if bvi is not None:
            bv_ref_count[bvi] = bv_ref_count.get(bvi, 0) + 1

    normal_acc_ids: set[int] = set()
    texcoord_acc_ids: set[int] = set()
    other_acc_ids: set[int] = set()
    for mesh in gltf.get("meshes", []):
        for prim in mesh.get("primitives", []):
            if "indices" in prim:
                other_acc_ids.add(prim["indices"])
            for attr, acc_id in prim.get("attributes", {}).items():
                if attr == "NORMAL":
                    normal_acc_ids.add(acc_id)
                elif attr == "TEXCOORD_0":
                    texcoord_acc_ids.add(acc_id)
                else:
                    other_acc_ids.add(acc_id)
            for tgt in prim.get("targets", []):
                for acc_id in tgt.values():
                    other_acc_ids.add(acc_id)
    for anim in gltf.get("animations", []):
        for samp in anim.get("samplers", []):
            other_acc_ids.add(samp["input"])
            other_acc_ids.add(samp["output"])
    for skin in gltf.get("skins", []):
        if "inverseBindMatrices" in skin:
            other_acc_ids.add(skin["inverseBindMatrices"])

    bv_slices: list[bytes] = [
        bin_bytes[bv.get("byteOffset", 0) : bv.get("byteOffset", 0) + bv.get("byteLength", 0)]
        for bv in buffer_views
    ]

    def _read_floats(acc_idx: int, n_comp: int) -> list[tuple[float, ...]]:
        acc = accessors[acc_idx]
        bv = buffer_views[acc["bufferView"]]
        base_off = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
        stride = bv.get("byteStride") or (4 * n_comp)
        count = int(acc["count"])
        fmt = "<" + ("f" * n_comp)
        return [struct.unpack_from(fmt, bin_bytes, base_off + i * stride) for i in range(count)]

    def _assign_bv(acc_idx: int, new_data: bytes, byte_stride: int | None) -> None:
        acc = accessors[acc_idx]
        old_bvi = int(acc["bufferView"])
        if bv_ref_count.get(old_bvi, 1) == 1:
            target_bvi = old_bvi
            bv = buffer_views[target_bvi]
        else:
            bv_ref_count[old_bvi] -= 1
            bv = dict(buffer_views[old_bvi])
            target_bvi = len(buffer_views)
            buffer_views.append(bv)
            bv_slices.append(b"")
            bv_ref_count[target_bvi] = 1
            acc["bufferView"] = target_bvi
        bv_slices[target_bvi] = new_data
        bv["byteLength"] = len(new_data)
        if byte_stride is not None:
            bv["byteStride"] = byte_stride
        else:
            bv.pop("byteStride", None)
        acc.pop("byteOffset", None)

    quantized_any = False

    for acc_idx in sorted(normal_acc_ids - other_acc_ids - texcoord_acc_ids):
        acc = accessors[acc_idx]
        if acc.get("componentType") == 5126 and acc.get("type") == "VEC3":
            vecs = _read_floats(acc_idx, 3)
            buf = bytearray(len(vecs) * 4)
            for i, (nx, ny, nz) in enumerate(vecs):
                qx = max(-127, min(127, int(round(max(-1.0, min(1.0, nx)) * 127.0))))
                qy = max(-127, min(127, int(round(max(-1.0, min(1.0, ny)) * 127.0))))
                qz = max(-127, min(127, int(round(max(-1.0, min(1.0, nz)) * 127.0))))
                struct.pack_into("<bbbB", buf, i * 4, qx, qy, qz, 0)
            _assign_bv(acc_idx, bytes(buf), 4)
            acc["componentType"] = 5120
            acc["normalized"] = True
            acc.pop("min", None)
            acc.pop("max", None)
            quantized_any = True
        elif acc.get("componentType") == 5120 and acc.get("normalized"):
            quantized_any = True

    for acc_idx in sorted(texcoord_acc_ids - other_acc_ids - normal_acc_ids):
        acc = accessors[acc_idx]
        if acc.get("componentType") == 5126 and acc.get("type") == "VEC2":
            uvs = _read_floats(acc_idx, 2)
            if all(-1e-4 <= u <= 1.0 + 1e-4 and -1e-4 <= v <= 1.0 + 1e-4 for u, v in uvs):
                buf = bytearray(len(uvs) * 4)
                for i, (u, v) in enumerate(uvs):
                    qu = max(0, min(65535, int(round(max(0.0, min(1.0, u)) * 65535.0))))
                    qv = max(0, min(65535, int(round(max(0.0, min(1.0, v)) * 65535.0))))
                    struct.pack_into("<HH", buf, i * 4, qu, qv)
                _assign_bv(acc_idx, bytes(buf), None)
                acc["componentType"] = 5123
                acc["normalized"] = True
                acc.pop("min", None)
                acc.pop("max", None)
                quantized_any = True
        elif acc.get("componentType") == 5123 and acc.get("normalized"):
            quantized_any = True

    if quantized_any:
        for key in ("extensionsUsed", "extensionsRequired"):
            exts = gltf.setdefault(key, [])
            if "KHR_mesh_quantization" not in exts:
                exts.append("KHR_mesh_quantization")

    new_bin = bytearray()
    for bvi, bv in enumerate(buffer_views):
        pad = (-len(new_bin)) % 4
        if pad:
            new_bin.extend(b"\x00" * pad)
        bv["byteOffset"] = len(new_bin)
        slice_data = bv_slices[bvi]
        bv["byteLength"] = len(slice_data)
        new_bin.extend(slice_data)
    end_pad = (-len(new_bin)) % 4
    if end_pad:
        new_bin.extend(b"\x00" * end_pad)

    if gltf.get("buffers"):
        gltf["buffers"][0]["byteLength"] = len(new_bin)

    new_json = json.dumps(gltf, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    j_pad = (-len(new_json)) % 4
    if j_pad:
        new_json += b" " * j_pad

    total_new_len = 12 + 8 + len(new_json) + 8 + len(new_bin)
    out = bytearray()
    out.extend(struct.pack("<III", 0x46546C67, 2, total_new_len))
    out.extend(struct.pack("<II", len(new_json), 0x4E4F534A))
    out.extend(new_json)
    out.extend(struct.pack("<II", len(new_bin), 0x004E4942))
    out.extend(new_bin)

    with open(abs_path, "wb") as f:
        f.write(out)

    return {
        "glb_path": abs_path,
        "before_bytes": len(raw),
        "after_bytes": len(out),
        "quantized": quantized_any,
    }


def export_dual_asset(
    desc: AssetDescriptor,
    *,
    mujoco_root: str = "assets/mujoco",
    glb_root: str = "public/assets/models",
    scratch_dir: str | None = None,
) -> dict[str, Any]:
    """Packs shared UV atlas, bakes 4-channel PBR maps, and writes MuJoCo bundle + Three.js GLB."""
    mj_dir = os.path.abspath(os.path.join(mujoco_root, desc.asset_id))
    mj_tex_dir = os.path.join(mj_dir, "textures")
    glb_path = os.path.abspath(os.path.join(glb_root, f"{desc.asset_id}.glb"))

    if scratch_dir:
        os.makedirs(scratch_dir, exist_ok=True)
        web_tex_path = os.path.join(scratch_dir, f"{desc.asset_id}_web_basecolor.jpg")
    else:
        web_tex_path = os.path.join(mj_tex_dir, f"{desc.asset_id}_web_basecolor.jpg")

    # 1. Join static meshes and each animated part's meshes by material bucket
    static_buckets = _join_by_material_bucket(desc.static_objects, f"{desc.asset_id}_static")
    part_buckets_map: dict[str, dict[str, bpy.types.Object]] = {}
    for p in desc.animated_parts:
        part_buckets_map[p.name] = _join_by_material_bucket(p.objects, f"{desc.asset_id}_{p.name}")

    all_vis: list[bpy.types.Object] = list(static_buckets.values())
    for pmap in part_buckets_map.values():
        all_vis.extend(pmap.values())

    opaque_vis = [o for o in all_vis if not cm.is_special_material(str(o.get("mat_role") or ""))]
    # Note: _join_by_material_bucket puts multi-material opaque meshes into 'atlas' bucket without o['mat_role'] special
    opaque_vis = []
    for k, o in static_buckets.items():
        if k == "atlas":
            opaque_vis.append(o)
    for pmap in part_buckets_map.values():
        for k, o in pmap.items():
            if k == "atlas":
                opaque_vis.append(o)

    bmin, bmax = _compute_world_aabb(all_vis)
    mj_res = 1024 if desc.is_camp_core else 512
    web_res = 512 if desc.is_camp_core else 256

    # 2. Pack 1 shared UV atlas & bake Cycles 4-channel PBR maps + web basecolor
    tex_paths = cm.pack_and_bake_cww_pbr(
        desc.asset_id,
        opaque_vis,
        all_vis,
        mj_tex_dir,
        web_tex_path,
        mj_res=mj_res,
        web_res=web_res,
        samples=desc.bake_samples,
    )

    # 3. Export MuJoCo MJCF bundle
    mj_info = _export_mujoco_bundle(
        desc,
        static_buckets,
        part_buckets_map,
        mj_dir,
        float(bmin.z),
        float(bmax.z),
    )

    # 4. Export Three.js GLB (mutates Blender meshes into glTF pre-Yup local frame)
    glb_info = _export_threejs_glb(
        desc,
        static_buckets,
        part_buckets_map,
        tex_paths["web_basecolor"],
        glb_path,
    )

    # Clean up temporary web_basecolor file if stored inside mj_tex_dir so mj_tex_dir has only 4 PNGs
    if not scratch_dir and os.path.exists(web_tex_path):
        os.remove(web_tex_path)

    tri_count = sum(
        sum(max(1, len(p.vertices) - 2) for p in o.data.polygons)
        for o in all_vis
        if o is not None and o.data is not None
    )

    return {
        "asset_id": desc.asset_id,
        "asset_key": desc.asset_key,
        "tris": tri_count,
        "bounds_bl_min": [round(float(x), 4) for x in bmin],
        "bounds_bl_max": [round(float(x), 4) for x in bmax],
        "mujoco": mj_info,
        "glb": glb_info,
    }
