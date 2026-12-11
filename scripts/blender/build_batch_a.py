"""Build & dual-export Batch A (23 variants): Core Living, Storage & Utility Buildings.

Assets built:
  1. camp_core_lv1 .. camp_core_lv5   (keys: camp_core:stage1 .. camp_core:stage5)
  2. dormitory_lv1 .. dormitory_lv3   (keys: dormitory:lv1 .. dormitory:lv3)
  3. storage_chest_lv1 .. lv3         (keys: storage_chest:lv1 .. lv3)
  4. water_purifier_lv1 .. lv3        (keys: water_purifier:lv1 .. lv3)
  5. sea_purifier_lv1 .. lv3          (keys: sea_purifier:lv1 .. lv3)
  6. respawn_beacon_lv1 .. lv3        (keys: respawn_beacon:lv1 .. lv3)
  7. golden_toilet_lv1 .. lv3         (keys: golden_toilet:lv1 .. lv3)

Run inside headless Blender:
  PYTHONDONTWRITEBYTECODE=1 "$HOME/.local/bin/blender" -b -P scripts/blender/build_batch_a.py
"""

from __future__ import annotations

import os
import sys

sys.dont_write_bytecode = True

import argparse
import json
import math
from typing import Sequence

import bmesh
import bpy
import mathutils

_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
_REPO_ROOT = os.path.abspath(os.path.join(_SCRIPT_DIR, "..", ".."))
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

_PLUGIN_SCRIPTS = os.environ.get(
    "BLENDER_CREATION_SCRIPTS",
    "/home/yue/.gemini/config/plugins/robotics/skills/blender-creation/scripts",
)
if _PLUGIN_SCRIPTS not in sys.path:
    sys.path.insert(0, _PLUGIN_SCRIPTS)

import blender_mesh_utils as bmu
import common_export as ce
import common_materials as cm


# ---------------------------------------------------------------------------
# Coordinate conversion helpers: Three.js (x_gl, y_gl, z_gl) -> Blender (x_bl, y_bl, z_bl)
# Proper rotation: (x_gl, y_gl, z_gl) = (y_bl, z_bl, x_bl)
# Inverse:         (x_bl, y_bl, z_bl) = (z_gl, x_gl, y_gl)
# ---------------------------------------------------------------------------

def gl_to_bl(x_gl: float, y_gl: float, z_gl: float) -> tuple[float, float, float]:
    return (float(z_gl), float(x_gl), float(y_gl))


# ---------------------------------------------------------------------------
# Low-poly / Comic Geometry Helpers
# ---------------------------------------------------------------------------

def add_box(
    name: str,
    size_xyz: tuple[float, float, float],
    *,
    center: tuple[float, float, float] = (0.0, 0.0, 0.0),
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
    bevel: float = 0.0,
    mat_role: str = "mat_wood_deck",
) -> bpy.types.Object:
    """Wrapper: uses beveled box when bevel > 0, crisp 12-tri box when bevel == 0."""
    if bevel > 1e-5:
        return cm.make_beveled_box(name, size_xyz, center=center, rot_euler=rot_euler, bevel=bevel, mat_role=mat_role)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=size_xyz, verts=bm.verts[:])
    return cm._finalize_bm_to_object(bm, name, mat_role, location=center, rot_euler=rot_euler, smooth=False)


def make_directed_box(
    name: str,
    start_xyz: tuple[float, float, float],
    end_xyz: tuple[float, float, float],
    width_x: float,
    width_y: float,
    *,
    bevel: float = 0.0,
    mat_role: str = "mat_steel",
) -> bpy.types.Object:
    a = mathutils.Vector(start_xyz)
    b = mathutils.Vector(end_xyz)
    mid = 0.5 * (a + b)
    diff = b - a
    length = max(float(diff.length), 1e-4)
    rot = diff.normalized().to_track_quat("Z", "Y").to_euler()
    return add_box(
        name,
        (width_x, width_y, length),
        center=(mid.x, mid.y, mid.z),
        rot_euler=(rot.x, rot.y, rot.z),
        bevel=bevel,
        mat_role=mat_role,
    )


def make_gable_prism(
    name: str,
    width_y: float,
    height_z: float,
    depth_x: float,
    *,
    center: tuple[float, float, float] = (0.0, 0.0, 0.0),
    mat_role: str = "mat_wood_light",
) -> bpy.types.Object:
    """Triangular gable prism spanning Y in [-width_y/2, +width_y/2], Z in [0, height_z] around center."""
    hy = 0.5 * float(width_y)
    hx = 0.5 * float(depth_x)
    hz = float(height_z)
    bm = bmesh.new()
    f0 = bm.faces.new((
        bm.verts.new((-hx, -hy, 0.0)),
        bm.verts.new((-hx, hy, 0.0)),
        bm.verts.new((-hx, 0.0, hz)),
    ))
    f1 = bm.faces.new((
        bm.verts.new((hx, hy, 0.0)),
        bm.verts.new((hx, -hy, 0.0)),
        bm.verts.new((hx, 0.0, hz)),
    ))
    v_f = f0.verts
    v_b = f1.verts
    bm.faces.new((v_f[0], v_b[1], v_b[0], v_f[1]))
    bm.faces.new((v_f[1], v_b[0], v_b[2], v_f[2]))
    bm.faces.new((v_f[2], v_b[2], v_b[1], v_f[0]))
    return cm._finalize_bm_to_object(bm, name, mat_role, location=center, smooth=False)


def make_swept_tube_poly(
    name: str,
    points_xyz: Sequence[tuple[float, float, float]] | Sequence[tuple[float, float, float, float]],
    radius: float = 0.035,
    *,
    subdivs_per_seg: int = 4,
    radial_segs: int = 8,
    mat_role: str = "mat_pipe_cyan",
    flange_ends: bool = False,
    flange_mat: str = "mat_brass",
) -> list[bpy.types.Object]:
    """Low-poly Catmull-Rom swept tube with parallel-transport frames and optional end collars."""
    pts_v: list[mathutils.Vector] = []
    radii: list[float] = []
    for p in points_xyz:
        pts_v.append(mathutils.Vector((float(p[0]), float(p[1]), float(p[2]))))
        radii.append(float(p[3]) if len(p) >= 4 else float(radius))

    if len(pts_v) < 2:
        return []

    # Catmull-Rom spline sampling
    samples_p: list[mathutils.Vector] = []
    samples_r: list[float] = []
    n_pts = len(pts_v)
    for i in range(n_pts - 1):
        p0 = pts_v[max(0, i - 1)]
        p1 = pts_v[i]
        p2 = pts_v[i + 1]
        p3 = pts_v[min(n_pts - 1, i + 2)]
        r1 = radii[i]
        r2 = radii[i + 1]
        steps = max(1, int(subdivs_per_seg))
        for s in range(steps):
            t = s / steps
            t2 = t * t
            t3 = t2 * t
            pos = 0.5 * (
                (2.0 * p1)
                + (-p0 + p2) * t
                + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
                + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
            )
            samples_p.append(pos)
            samples_r.append(r1 + (r2 - r1) * t)
    samples_p.append(pts_v[-1])
    samples_r.append(radii[-1])

    # Parallel-transport rings
    bm = bmesh.new()
    rings: list[list[bmesh.types.BMVert]] = []
    n_rad = max(5, int(radial_segs))
    t0 = (samples_p[1] - samples_p[0]).normalized()
    up = mathutils.Vector((0.0, 0.0, 1.0)) if abs(t0.z) < 0.9 else mathutils.Vector((1.0, 0.0, 0.0))
    normal = up.cross(t0).normalized()
    binormal = t0.cross(normal).normalized()
    prev_tan = t0

    for idx, (pos, rad) in enumerate(zip(samples_p, samples_r)):
        if idx == 0:
            tan = t0
        elif idx == len(samples_p) - 1:
            tan = (samples_p[-1] - samples_p[-2]).normalized()
        else:
            tan = (samples_p[idx + 1] - samples_p[idx - 1]).normalized()
        if idx > 0:
            rot_q = prev_tan.rotation_difference(tan)
            normal = (rot_q @ normal).normalized()
            binormal = tan.cross(normal).normalized()
            prev_tan = tan
        ring: list[bmesh.types.BMVert] = []
        rr = max(0.002, rad)
        for j in range(n_rad):
            a = (j / n_rad) * math.tau
            offset = (normal * math.cos(a) + binormal * math.sin(a)) * rr
            ring.append(bm.verts.new(pos + offset))
        rings.append(ring)

    for i in range(len(rings) - 1):
        r_a = rings[i]
        r_b = rings[i + 1]
        for j in range(n_rad):
            jn = (j + 1) % n_rad
            bm.faces.new((r_a[j], r_b[j], r_b[jn], r_a[jn]))

    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])

    tube = cm._finalize_bm_to_object(bm, name, mat_role, smooth=True, crease_deg=42.0)
    out = [tube]

    if flange_ends and len(pts_v) >= 2:
        for idx, (a, b, r_end) in enumerate((
            (pts_v[0], pts_v[1], radii[0]),
            (pts_v[-1], pts_v[-2], radii[-1]),
        )):
            d = b - a
            if d.length > 1e-5:
                rot = d.normalized().to_track_quat("Z", "Y").to_euler()
                out.append(
                    cm.make_cylinder(
                        f"{name}_collar_{idx}",
                        r_end * 1.42,
                        r_end * 1.42,
                        r_end * 1.25,
                        segments=10,
                        center=(a.x, a.y, a.z),
                        rot_euler=(rot.x, rot.y, rot.z),
                        bevel=0.002,
                        mat_role=flange_mat,
                        smooth=True,
                    )
                )
    return out


def add_gauge(
    col: list[bpy.types.Object],
    prefix: str,
    center_bl: tuple[float, float, float],
    radius: float,
    *,
    facing: str = "+X",
    bezel_mat: str = "mat_brass",
) -> None:
    """Adds a dial gauge with white face, bezel, tick ring, needle, and center hub."""
    cx, cy, cz = center_bl
    if facing == "+X":
        rot_cyl = (0.0, math.pi / 2, 0.0)
        dx, dy = 0.025, 0.0
        n_center = (cx + 0.032, cy + radius * 0.14, cz + radius * 0.18)
        n_rot = (0.5, 0.0, 0.0)
        hub_center = (cx + 0.034, cy, cz)
    elif facing == "-Y":
        rot_cyl = (math.pi / 2, 0.0, 0.0)
        dx, dy = 0.0, -0.025
        n_center = (cx + radius * 0.14, cy - 0.032, cz + radius * 0.18)
        n_rot = (0.0, -0.5, 0.0)
        hub_center = (cx, cy - 0.034, cz)
    else:  # "+Y"
        rot_cyl = (math.pi / 2, 0.0, 0.0)
        dx, dy = 0.0, 0.025
        n_center = (cx + radius * 0.14, cy + 0.032, cz + radius * 0.18)
        n_rot = (0.0, 0.5, 0.0)
        hub_center = (cx, cy + 0.034, cz)

    col.append(cm.make_cylinder(f"{prefix}_face", radius, radius, 0.048, segments=10, center=(cx, cy, cz), rot_euler=rot_cyl, bevel=0.0, mat_role="mat_ceramic_white"))
    col.append(cm.make_torus(f"{prefix}_bezel", radius, radius * 0.18, major_seg=10, minor_seg=4, center=(cx + dx, cy + dy, cz), rot_euler=rot_cyl, mat_role=bezel_mat))
    col.append(add_box(f"{prefix}_needle", (0.014, 0.014, radius * 0.85), center=n_center, rot_euler=n_rot, mat_role="mat_hull_red"))
    col.append(cm.make_cylinder(f"{prefix}_hub", radius * 0.16, radius * 0.16, 0.016, segments=6, center=hub_center, rot_euler=rot_cyl, bevel=0.0, mat_role="mat_dark_steel", smooth=False))


def add_handwheel(
    col: list[bpy.types.Object],
    prefix: str,
    center_bl: tuple[float, float, float],
    radius: float,
    *,
    axis: str = "X",
    wheel_mat: str = "mat_hull_red",
    hub_mat: str = "mat_brass",
) -> None:
    """Adds a 4-spoke handwheel oriented perpendicular to `axis` ('X', 'Y', or 'Z')."""
    cx, cy, cz = center_bl
    if axis == "X":
        rot = (0.0, math.pi / 2, 0.0)
        spoke_rot_fn = lambda a: (a, 0.0, 0.0)
        spoke_sz = (0.022, radius * 1.75, 0.024)
    elif axis == "Y":
        rot = (math.pi / 2, 0.0, 0.0)
        spoke_rot_fn = lambda a: (0.0, a, 0.0)
        spoke_sz = (radius * 1.75, 0.022, 0.024)
    else:  # "Z"
        rot = (0.0, 0.0, 0.0)
        spoke_rot_fn = lambda a: (0.0, 0.0, a)
        spoke_sz = (radius * 1.75, 0.024, 0.022)

    col.append(cm.make_torus(f"{prefix}_rim", radius, max(0.016, radius * 0.22), major_seg=10, minor_seg=4, center=(cx, cy, cz), rot_euler=rot, mat_role=wheel_mat))
    col.append(cm.make_cylinder(f"{prefix}_hub", radius * 0.35, radius * 0.35, 0.045, segments=6, center=(cx, cy, cz), rot_euler=rot, bevel=0.0, mat_role=hub_mat))
    for i in range(2):
        a = (i / 2) * math.pi / 2
        col.append(add_box(f"{prefix}_sp_{i}", spoke_sz, center=(cx, cy, cz), rot_euler=spoke_rot_fn(a), mat_role=wheel_mat))


def add_barrel(
    col: list[bpy.types.Object],
    prefix: str,
    cx: float,
    cy: float,
    z_bot: float,
    radius: float,
    height: float,
    body_mat: str,
    hoop_mat: str = "mat_dark_steel",
) -> None:
    col.append(cm.make_cylinder(f"{prefix}_body", radius, radius * 0.92, height, segments=10, center=(cx, cy, z_bot + 0.5 * height), bevel=0.0, mat_role=body_mat))
    for t in (0.24, 0.76):
        col.append(cm.make_torus(f"{prefix}_hoop_{t}", radius * 0.99, 0.018, major_seg=10, minor_seg=4, center=(cx, cy, z_bot + height * t), mat_role=hoop_mat))


def add_crate(
    col: list[bpy.types.Object],
    prefix: str,
    cx: float,
    cy: float,
    z_bot: float,
    size: float,
    *,
    rot_z: float = 0.0,
) -> None:
    col.append(add_box(f"{prefix}_box", (size, size, size * 0.9), center=(cx, cy, z_bot + size * 0.45), rot_euler=(0.0, 0.0, rot_z), bevel=0.005, mat_role="mat_wood_deck"))
    col.append(add_box(f"{prefix}_lid", (size * 1.06, size * 1.06, 0.045), center=(cx, cy, z_bot + size * 0.90), rot_euler=(0.0, 0.0, rot_z), mat_role="mat_wood_trim"))
    col.append(add_box(f"{prefix}_band", (size * 1.03, size * 1.03, 0.04), center=(cx, cy, z_bot + size * 0.25), rot_euler=(0.0, 0.0, rot_z), mat_role="mat_wood_trim"))


def add_rope_coil(
    col: list[bpy.types.Object],
    prefix: str,
    cx: float,
    cy: float,
    z_bot: float,
    radius: float,
    turns: int = 3,
) -> None:
    for i in range(turns):
        col.append(cm.make_torus(f"{prefix}_t{i}", max(0.04, radius - i * 0.025), 0.026, major_seg=9, minor_seg=4, center=(cx, cy, z_bot + 0.028 + i * 0.044), mat_role="mat_rope_tan"))


def add_dorm_base(col: list[bpy.types.Object], prefix: str = "base") -> None:
    """Standard facility base scaled/adjusted slightly in X so ports fit within dormitory Lv1 halfZ=0.80."""
    col.extend(cm.make_plank_deck(f"{prefix}_deck", 1.44, 1.48, 0.18, plank_count=5, center=(0.0, 0.0, 0.25), bevel=0.006, gap=0.016, mat_role="mat_wood_deck"))
    for idx, (cx, cy, sx, sy) in enumerate((
        (0.70, 0.0, 0.10, 1.50),
        (-0.70, 0.0, 0.10, 1.50),
        (0.0, 0.72, 1.48, 0.10),
        (0.0, -0.72, 1.48, 0.10),
    )):
        col.append(add_box(f"{prefix}_rim_{idx}", (sx, sy, 0.06), center=(cx, cy, 0.15), mat_role="mat_dark_steel"))
    for sx in (-1, 1):
        for sy in (-1, 1):
            tag = f"{'p' if sx > 0 else 'n'}{'p' if sy > 0 else 'n'}"
            col.append(add_box(f"{prefix}_br_{tag}", (0.20, 0.22, 0.04), center=(sx * 0.64, sy * 0.66, 0.352), mat_role="mat_steel"))
            col.append(cm.make_cylinder(f"{prefix}_cb_{tag}", 0.048, 0.044, 0.056, segments=6, center=(sx * 0.64, sy * 0.66, 0.384), bevel=0.0, mat_role="mat_dark_steel", smooth=False))
    col.append(add_box(f"{prefix}_mount", (0.90, 0.92, 0.05), center=(0.0, 0.0, 0.37), mat_role="mat_rust_iron"))
    for y_pos, role, pname in (
        (-0.42, "mat_port_red", "pr"),
        (0.0, "mat_port_blue", "pb"),
        (0.42, "mat_port_yellow", "py"),
    ):
        col.append(add_box(f"{prefix}_{pname}_h", (0.10, 0.18, 0.15), center=(0.71, y_pos, 0.40), mat_role="mat_dark_steel"))
        col.append(add_box(f"{prefix}_{pname}", (0.08, 0.13, 0.11), center=(0.75, y_pos, 0.40), mat_role=role))


# ---------------------------------------------------------------------------
# 1. CAMP CORE (Stages 1..5)
# ---------------------------------------------------------------------------

def build_camp_core(stage: int) -> ce.AssetDescriptor:
    assert 1 <= stage <= 5
    static_objs: list[bpy.types.Object] = []
    anim_parts: list[ce.AnimatedPartSpec] = []

    # Authoritative collision footprint per level (BASELINE.md)
    lv_box = {1: (2.34, 2.38), 2: (2.38, 2.42)}.get(stage, (2.42, 2.46))
    # Deck spans <= footprint bounds & >= 4.6m in X and Y
    deck_x = 4.64 if stage == 1 else (4.72 if stage == 2 else 4.80)
    deck_y = 4.68 if stage == 1 else (4.76 if stage == 2 else 4.84)

    deck_top = 0.31
    hx = -0.30  # center X_bl (= z_gl)
    hy = 0.0    # center Y_bl (= x_gl)
    hw_y = 1.38 # half width along Y_bl (x_gl)
    hd_x = 1.42 # half depth along X_bl (z_gl)
    over = 0.34
    two_story = stage >= 2
    f1 = 1.06 if two_story else 1.14
    f2 = 0.94 if two_story else 0.0
    wall_top = deck_top + f1 + f2
    rise = 0.90 if two_story else 0.62
    ridge_z = wall_top + rise
    run = hw_y + over
    slope = math.atan2(rise, run)
    panel_len = math.hypot(run, rise)
    roof_depth_x = hd_x * 2 + over * 2
    roof_z_at = lambda y: ridge_z - math.tan(slope) * abs(y - hy)
    door_y = hy - 0.45
    win_y = hy + 0.62

    # --- Deck: bottom at z_bl = 0.09, top at 0.31 ---
    static_objs.append(add_box("cc_deck_core", (deck_x - 0.14, deck_y - 0.14, 0.22), center=(0.0, 0.0, 0.20), bevel=0.010, mat_role="mat_wood_deck"))
    rim_hx = 0.5 * deck_x
    rim_hy = 0.5 * deck_y
    static_objs.append(add_box("cc_rim_f", (0.14, deck_y, 0.12), center=(rim_hx - 0.07, 0.0, 0.245), bevel=0.008, mat_role="mat_wood_trim"))
    static_objs.append(add_box("cc_rim_b", (0.14, deck_y, 0.12), center=(-rim_hx + 0.07, 0.0, 0.245), bevel=0.008, mat_role="mat_wood_trim"))
    static_objs.append(add_box("cc_rim_r", (deck_x - 0.28, 0.14, 0.12), center=(0.0, rim_hy - 0.07, 0.245), bevel=0.008, mat_role="mat_wood_trim"))
    static_objs.append(add_box("cc_rim_l", (deck_x - 0.28, 0.14, 0.12), center=(0.0, -rim_hy + 0.07, 0.245), bevel=0.008, mat_role="mat_wood_trim"))

    # Proud deck battens (planks running along X_bl)
    for idx, by in enumerate((-2.0, -1.5, -1.0, -0.5, 0.0, 0.5, 1.0, 1.5, 2.0)):
        static_objs.append(add_box(f"cc_batten_{idx}", (deck_x - 0.32, 0.08, 0.045), center=(0.0, by, 0.325), mat_role="mat_wood_plank_dark"))

    # Corner bumpers & front utility ports
    for sx in (-1, 1):
        for sy in (-1, 1):
            static_objs.append(add_box(f"cc_bumper_{sx}_{sy}", (0.28, 0.28, 0.26), center=(sx * (rim_hx - 0.15), sy * (rim_hy - 0.15), 0.23), bevel=0.008, mat_role="mat_wood_trim"))
    static_objs.append(add_box("cc_port_plate", (0.12, 0.54, 0.06), center=(rim_hx - 0.08, -1.28, 0.32), mat_role="mat_dark_steel"))
    for role, py, pname in (("mat_port_red", -1.42, "pr"), ("mat_port_blue", -1.14, "pb"), ("mat_port_yellow", 1.16, "py")):
        static_objs.append(add_box(f"cc_{pname}", (0.12, 0.20, 0.16), center=(rim_hx - 0.08, py, 0.42), mat_role=role))

    # Front porch step + steel threshold
    static_objs.append(add_box("cc_step", (0.34, 1.04, 0.13), center=(hx + hd_x + 0.50, door_y, 0.27), bevel=0.006, mat_role="mat_wood_trim"))
    static_objs.append(add_box("cc_tread", (0.12, 1.12, 0.06), center=(hx + hd_x + 0.34, door_y, 0.34), mat_role="mat_dark_steel"))

    # Anchor blocks under house corners
    for sx in (-1, 1):
        for sy in (-1, 1):
            static_objs.append(add_box(f"cc_anchor_{sx}_{sy}", (0.28, 0.28, 0.10), center=(hx + sx * hd_x, hy + sy * hw_y, deck_top + 0.03), mat_role="mat_dark_steel"))

    # --- House Shell ---
    static_objs.append(add_box("cc_f1_shell", (hd_x * 2, hw_y * 2, f1), center=(hx, hy, deck_top + 0.5 * f1), bevel=0.010, mat_role="mat_wood_deck"))
    if two_story:
        static_objs.append(add_box("cc_f2_shell", (hd_x * 2 - 0.08, hw_y * 2 - 0.08, f2), center=(hx, hy, deck_top + f1 + 0.5 * f2), bevel=0.010, mat_role="mat_wood_deck"))

    # Heavy corner posts & eave beams
    for sx in (-1, 1):
        for sy in (-1, 1):
            static_objs.append(add_box(f"cc_post_{sx}_{sy}", (0.21, 0.21, wall_top - deck_top + 0.10), center=(hx + sx * hd_x, hy + sy * hw_y, 0.5 * (wall_top + deck_top)), mat_role="mat_wood_trim"))
    static_objs.append(add_box("cc_eave_f", (0.15, hw_y * 2 + 0.24, 0.13), center=(hx + hd_x + 0.03, hy, wall_top + 0.02), mat_role="mat_wood_trim"))
    static_objs.append(add_box("cc_eave_b", (0.15, hw_y * 2 + 0.24, 0.13), center=(hx - hd_x - 0.03, hy, wall_top + 0.02), mat_role="mat_wood_trim"))
    static_objs.append(add_box("cc_eave_r", (hd_x * 2 + 0.24, 0.15, 0.13), center=(hx, hy + hw_y + 0.03, wall_top + 0.02), mat_role="mat_wood_trim"))
    if two_story:
        static_objs.append(add_box("cc_band_f", (0.13, hw_y * 2 + 0.16, 0.13), center=(hx + hd_x + 0.04, hy, deck_top + f1), mat_role="mat_wood_trim"))
        static_objs.append(add_box("cc_band_r", (hd_x * 2 + 0.16, 0.13, 0.13), center=(hx, hy + hw_y + 0.04, deck_top + f1), mat_role="mat_wood_trim"))

    # Vertical plank battens (front & right visible walls)
    for i in range(-4, 5):
        by = hy + i * 0.28
        if (door_y - 0.44 < by < door_y + 0.44) or (win_y - 0.34 < by < win_y + 0.34):
            continue
        static_objs.append(add_box(f"cc_bat_f_{i}", (0.07, 0.11, f1 - 0.18), center=(hx + hd_x + 0.035, by, deck_top + 0.5 * f1), mat_role="mat_wood_plank_dark"))
    for i in range(-4, 5):
        bx = hx + i * 0.28
        if hx - 0.90 < bx < hx - 0.18:
            continue
        static_objs.append(add_box(f"cc_bat_r_{i}", (0.11, 0.07, f1 - 0.18), center=(bx, hy + hw_y + 0.035, deck_top + 0.5 * f1), mat_role="mat_wood_plank_dark"))
    static_objs.append(add_box("cc_mid_f", (0.08, hw_y * 2 + 0.06, 0.08), center=(hx + hd_x + 0.035, hy, deck_top + f1 * 0.52), mat_role="mat_wood_trim"))
    static_objs.append(add_box("cc_mid_r", (hd_x * 2 + 0.06, 0.08, 0.08), center=(hx, hy + hw_y + 0.035, deck_top + f1 * 0.52), mat_role="mat_wood_trim"))

    # Front door, iron straps, handle, notice board, barred window & tin patch
    door_h = 0.94
    front_x = hx + hd_x
    static_objs.append(add_box("cc_door_frame", (0.09, 0.76, door_h + 0.12), center=(front_x + 0.03, door_y, deck_top + 0.5 * (door_h + 0.12)), mat_role="mat_wood_trim"))
    static_objs.append(add_box("cc_door_leaf", (0.08, 0.60, door_h), center=(front_x + 0.07, door_y, deck_top + 0.5 * door_h), mat_role="mat_wood_plank_dark"))
    static_objs.append(add_box("cc_dstrap_0", (0.03, 0.62, 0.08), center=(front_x + 0.115, door_y, deck_top + 0.30), mat_role="mat_dark_steel"))
    static_objs.append(add_box("cc_dstrap_1", (0.03, 0.62, 0.08), center=(front_x + 0.115, door_y, deck_top + 0.72), mat_role="mat_dark_steel"))
    static_objs.append(cm.make_torus("cc_door_ring", 0.052, 0.015, major_seg=8, minor_seg=4, center=(front_x + 0.125, door_y + 0.19, deck_top + 0.52), rot_euler=(0.0, math.pi / 2, 0.0), mat_role="mat_brass"))

    # Notice board
    static_objs.append(add_box("cc_notice", (0.025, 0.26, 0.20), center=(front_x + 0.05, door_y + 0.46, deck_top + 1.02), mat_role="mat_canvas"))

    # Barred ground-floor window
    static_objs.append(add_box("cc_win1_pane", (0.07, 0.54, 0.44), center=(front_x + 0.02, win_y, deck_top + 0.70), mat_role="mat_dark_steel"))
    static_objs.append(add_box("cc_win1_sill", (0.13, 0.62, 0.07), center=(front_x + 0.05, win_y, deck_top + 0.45), mat_role="mat_wood_trim"))
    static_objs.append(add_box("cc_win1_lint", (0.11, 0.62, 0.06), center=(front_x + 0.05, win_y, deck_top + 0.94), mat_role="mat_wood_trim"))
    for idx, dy in enumerate((-0.17, 0.0, 0.17)):
        static_objs.append(cm.make_cylinder(f"cc_w1bar_{idx}", 0.015, 0.015, 0.44, segments=5, center=(front_x + 0.07, win_y + dy, deck_top + 0.70), bevel=0.0, mat_role="mat_steel", smooth=False))

    # Bolted tin patch on front wall
    static_objs.append(add_box("cc_tin_f", (0.045, 0.36, 0.56), center=(front_x + 0.05, hy + 0.15, deck_top + 0.62), mat_role="mat_steel"))

    if two_story:
        uz = deck_top + f1 + 0.44
        static_objs.append(add_box("cc_win2_pane", (0.07, 0.50, 0.40), center=(front_x - 0.01, hy + 0.55, uz), mat_role="mat_dark_steel"))
        static_objs.append(add_box("cc_win2_top", (0.11, 0.58, 0.06), center=(front_x + 0.02, hy + 0.55, uz + 0.23), mat_role="mat_wood_trim"))
        static_objs.append(add_box("cc_win2_bot", (0.11, 0.58, 0.06), center=(front_x + 0.02, hy + 0.55, uz - 0.23), mat_role="mat_wood_trim"))
        for idx, dy in enumerate((-0.16, 0.0, 0.16)):
            static_objs.append(cm.make_cylinder(f"cc_w2bar_{idx}", 0.014, 0.014, 0.40, segments=5, center=(front_x + 0.03, hy + 0.55 + dy, uz), bevel=0.0, mat_role="mat_steel", smooth=False))
        static_objs.append(add_box("cc_win2_awn", (0.22, 0.68, 0.045), center=(front_x + 0.12, hy + 0.55, uz + 0.32), rot_euler=(0.0, 0.38, 0.0), mat_role="mat_rust_iron"))

    # Hanging porch lantern (`pulse` animated core)
    lx = front_x + 0.22
    ly = hy - hw_y + 0.14
    static_objs.append(add_box("cc_lan_arm", (0.34, 0.06, 0.06), center=(lx - 0.15, ly, deck_top + 1.14), mat_role="mat_dark_steel"))
    static_objs.append(add_box("cc_lan_post", (0.05, 0.05, 0.22), center=(lx - 0.02, ly, deck_top + 1.03), mat_role="mat_dark_steel"))
    static_objs.append(cm.make_cylinder("cc_lan_cage", 0.085, 0.095, 0.17, segments=6, center=(lx, ly, deck_top + 0.85), bevel=0.0, mat_role="mat_brass", smooth=False))
    static_objs.append(cm.make_cone("cc_lan_cap", 0.12, 0.11, segments=6, center=(lx, ly, deck_top + 0.99), mat_role="mat_brass", smooth=False))
    static_objs.append(cm.make_cylinder("cc_lan_bot", 0.095, 0.095, 0.045, segments=6, center=(lx, ly, deck_top + 0.74), bevel=0.0, mat_role="mat_brass", smooth=False))
    lan_glow = cm.make_cylinder("cc_lan_glow", 0.055, 0.055, 0.13, segments=6, center=(lx, ly, deck_top + 0.85), bevel=0.0, mat_role="mat_glow_yellow", smooth=False)
    anim_parts.append(ce.AnimatedPartSpec(name="pulse", objects=[lan_glow], pivot_bl=(lx, ly, deck_top + 0.85), mj_joint=None))

    # Right face (+Y_bl): side door, tin patch, drainpipe w/ valve
    ry0 = hy + hw_y
    static_objs.append(add_box("cc_sdoor", (0.68, 0.08, 1.02), center=(hx - 0.55, ry0 + 0.02, deck_top + 0.51), mat_role="mat_wood_plank_dark"))
    static_objs.append(add_box("cc_sdstrap_0", (0.72, 0.045, 0.09), center=(hx - 0.55, ry0 + 0.075, deck_top + 0.30), mat_role="mat_dark_steel"))
    static_objs.append(add_box("cc_sdstrap_1", (0.72, 0.045, 0.09), center=(hx - 0.55, ry0 + 0.075, deck_top + 0.74), mat_role="mat_dark_steel"))
    static_objs.append(add_box("cc_tin_r", (0.52, 0.05, 0.64), center=(hx + 0.85, ry0 + 0.045, deck_top + 0.55), mat_role="mat_steel"))
    static_objs.append(cm.make_cylinder("cc_drain", 0.048, 0.048, wall_top - deck_top + 0.18, segments=6, center=(hx + 1.18, ry0 + 0.12, 0.5 * (wall_top + deck_top)), bevel=0.0, mat_role="mat_dark_steel"))
    static_objs.append(cm.make_cylinder("cc_drain_c", 0.075, 0.075, 0.11, segments=6, center=(hx + 1.18, ry0 + 0.12, deck_top + 0.50), bevel=0.0, mat_role="mat_copper"))
    add_handwheel(static_objs, "cc_drain_v", (hx + 1.18, ry0 + 0.19, deck_top + 0.64), 0.08, axis="Y", wheel_mat="mat_hull_red")

    if two_story:
        static_objs.append(add_box("cc_win2_r", (0.50, 0.07, 0.42), center=(hx + 0.72, ry0 + 0.01, deck_top + f1 + 0.42), mat_role="mat_dark_steel"))
        for idx, dx in enumerate((-0.16, 0.0, 0.16)):
            static_objs.append(cm.make_cylinder(f"cc_w2rbar_{idx}", 0.014, 0.014, 0.42, segments=5, center=(hx + 0.72 + dx, ry0 + 0.05, deck_top + f1 + 0.42), bevel=0.0, mat_role="mat_steel", smooth=False))

    # --- Corrugated Blue Gable Roof ---
    for s in (-1, 1):
        cy = hy + s * run * 0.5
        cz = ridge_z - rise * 0.5
        static_objs.append(
            cm.make_corrugated_sheet(
                f"cc_roof_{s}",
                roof_depth_x,
                panel_len,
                0.085,
                waves=6,
                wave_amp=0.022,
                center=(hx, cy, cz),
                rot_euler=(math.pi / 2 - s * slope, 0.0, 0.0),
                mat_role="mat_roof_blue",
            )
        )
        # Eave fascia beam
        static_objs.append(add_box(f"cc_fascia_{s}", (roof_depth_x, 0.10, 0.16), center=(hx, hy + s * (run + 0.02), ridge_z - rise - 0.04), mat_role="mat_wood_trim"))
        # Weathered rust patch on roof
        static_objs.append(add_box(f"cc_roof_rust_{s}", (0.24, panel_len * 0.86, 0.032), center=(hx + s * 0.80, cy, cz + 0.055), rot_euler=(-s * slope, 0.0, 0.0), mat_role="mat_rust_iron"))

    # Ridge beam & gable walls + attic window
    static_objs.append(cm.make_cylinder("cc_ridge", 0.11, 0.11, roof_depth_x + 0.28, segments=8, center=(hx, hy, ridge_z + 0.02), rot_euler=(0.0, math.pi / 2, 0.0), bevel=0.0, mat_role="mat_wood_trim"))
    for sx in (-1, 1):
        static_objs.append(make_gable_prism(f"cc_gable_{sx}", hw_y * 2, rise, 0.14, center=(hx + sx * (hd_x - 0.07), hy, wall_top), mat_role="mat_wood_deck"))
    static_objs.append(add_box("cc_attic_win", (0.06, 0.34, 0.26), center=(front_x - 0.04, hy - 0.52, wall_top + rise * 0.32), mat_role="mat_dark_steel"))
    static_objs.append(add_box("cc_attic_top", (0.10, 0.42, 0.06), center=(front_x + 0.01, hy - 0.52, wall_top + rise * 0.32 + 0.16), mat_role="mat_wood_trim"))
    static_objs.append(add_box("cc_attic_bot", (0.10, 0.42, 0.06), center=(front_x + 0.01, hy - 0.52, wall_top + rise * 0.32 - 0.16), mat_role="mat_wood_trim"))

    # --- Red Pennant (`sway`) on ridge mast ---
    pole_x = hx - hd_x + 0.40
    pole_h = 0.45 if stage == 1 else (0.90 if stage == 2 else 1.0)
    static_objs.append(cm.make_cylinder("cc_flag_pole", 0.052, 0.042, pole_h, segments=6, center=(pole_x, hy, ridge_z + 0.5 * pole_h), bevel=0.0, mat_role="mat_wood_trim"))
    static_objs.append(cm.make_uv_sphere("cc_flag_fin", 0.065, segments=6, rings=5, center=(pole_x, hy, ridge_z + pole_h + 0.04), mat_role="mat_brass"))

    piv_sway = (pole_x, hy, ridge_z + pole_h - 0.22)
    flag_a = add_box("cc_flag_a", (0.03, 0.34, 0.24), center=(piv_sway[0], piv_sway[1] + 0.18, piv_sway[2]), mat_role="mat_hull_red")
    flag_b = add_box("cc_flag_b", (0.03, 0.16, 0.13), center=(piv_sway[0], piv_sway[1] + 0.40, piv_sway[2] - 0.055), mat_role="mat_hull_red")
    anim_parts.append(
        ce.AnimatedPartSpec(
            name="sway",
            objects=[flag_a, flag_b],
            pivot_bl=piv_sway,
            mj_joint={"type": "hinge", "axis": (1, 0, 0), "range": (-0.25, 0.25), "damping": 0.4, "armature": 0.01, "mass_kg": 0.8},
        )
    )

    # --- Stove Flue (smoke anchor) ---
    pipe_x = -0.70
    pipe_y = 0.82
    pipe_top = 2.45 if stage == 1 else 3.90
    pipe_foot = roof_z_at(pipe_y) - 0.45
    static_objs.append(cm.make_cylinder("cc_flue", 0.088, 0.075, pipe_top - pipe_foot, segments=8, center=(pipe_x, pipe_y, 0.5 * (pipe_top + pipe_foot)), bevel=0.0, mat_role="mat_dark_steel"))
    static_objs.append(cm.make_cylinder("cc_flue_cap", 0.115, 0.115, 0.07, segments=8, center=(pipe_x, pipe_y, pipe_top + 0.02), bevel=0.0, mat_role="mat_dark_steel"))
    static_objs.append(cm.make_cylinder("cc_flue_flash", 0.15, 0.13, 0.09, segments=8, center=(pipe_x, pipe_y, roof_z_at(pipe_y) + 0.02), bevel=0.0, mat_role="mat_rust_iron"))

    # --- Deck Props ---
    static_objs.append(cm.make_cylinder("cc_pot", 0.19, 0.16, 0.23, segments=8, center=(1.50, -1.60, deck_top + 0.115), bevel=0.0, mat_role="mat_steel"))
    static_objs.append(cm.make_cylinder("cc_pot_lid", 0.13, 0.13, 0.03, segments=8, center=(1.50, -1.60, deck_top + 0.24), bevel=0.0, mat_role="mat_dark_steel"))
    add_crate(static_objs, "cc_cr0", 0.20, -1.75, deck_top, 0.42)
    add_crate(static_objs, "cc_cr1", 0.26, -1.68, deck_top + 0.40, 0.32, rot_z=0.3)
    add_rope_coil(static_objs, "cc_rope", 1.82, 1.68, deck_top, 0.19, turns=2)
    add_barrel(static_objs, "cc_bbl_b", -0.40, 1.72, deck_top, 0.23, 0.54, "mat_barrel_blue")

    # --- Stage 2+: Balcony, Leaning Ladder, Porch Awning, Under-balcony Stores ---
    if two_story:
        bal_z = deck_top + f1
        bal_y = 1.82
        bal_x = 0.05
        static_objs.append(add_box("cc_bal_frame", (1.88, 0.88, 0.12), center=(bal_x, bal_y, bal_z), bevel=0.006, mat_role="mat_wood_trim"))
        static_objs.append(add_box("cc_bal_deck", (1.82, 0.82, 0.04), center=(bal_x, bal_y, bal_z + 0.075), mat_role="mat_wood_deck"))
        for px in (-0.82, 0.92):
            static_objs.append(cm.make_cylinder(f"cc_bp_in_{px}", 0.072, 0.072, bal_z - deck_top, segments=6, center=(px, 1.46, 0.5 * (bal_z + deck_top)), bevel=0.0, mat_role="mat_wood_trim"))
            static_objs.append(cm.make_cylinder(f"cc_bp_out_{px}", 0.072, 0.072, bal_z - deck_top, segments=6, center=(px, 2.18, 0.5 * (bal_z + deck_top)), bevel=0.0, mat_role="mat_wood_trim"))
        for px in (-0.82, -0.20, 0.40, 0.92):
            static_objs.append(add_box(f"cc_rail_p_{px}", (0.085, 0.085, 0.52), center=(px, 2.18, bal_z + 0.35), mat_role="mat_wood_trim"))
        static_objs.append(add_box("cc_rail_top", (1.86, 0.10, 0.09), center=(bal_x, 2.18, bal_z + 0.62), mat_role="mat_wood_trim"))
        static_objs.append(add_box("cc_rail_mid", (1.86, 0.08, 0.075), center=(bal_x, 2.18, bal_z + 0.32), mat_role="mat_wood_trim"))

        # Leaning ladder
        foot_y, foot_z = 2.22, deck_top + 0.05
        head_y, head_z = 1.50, bal_z + 0.12
        lad_len = math.hypot(head_y - foot_y, head_z - foot_z)
        lad_ang = math.atan2(foot_y - head_y, head_z - foot_z)
        for lx_l in (0.02, 0.36):
            static_objs.append(add_box(f"cc_lad_s_{lx_l}", (0.075, 0.075, lad_len), center=(lx_l, 0.5 * (foot_y + head_y), 0.5 * (foot_z + head_z)), rot_euler=(lad_ang, 0.0, 0.0), mat_role="mat_wood_trim"))
        for i in range(1, 6):
            t = i / 6.0
            static_objs.append(add_box(f"cc_lad_r_{i}", (0.32, 0.05, 0.055), center=(0.19, foot_y + (head_y - foot_y) * t, foot_z + (head_z - foot_z) * t), rot_euler=(lad_ang, 0.0, 0.0), mat_role="mat_wood_deck"))

        static_objs.append(add_box("cc_porch_awn", (0.40, 0.92, 0.05), center=(front_x + 0.24, door_y, deck_top + 1.06), rot_euler=(0.0, 0.30, 0.0), mat_role="mat_rust_iron"))
        add_barrel(static_objs, "cc_bbl_y", -0.62, 1.76, deck_top, 0.22, 0.50, "mat_barrel_yellow")
        add_crate(static_objs, "cc_cr2", 0.34, 1.70, deck_top, 0.36)

    # --- Stage 3+: Rooftop Lookout Deck, Watch Cabin, Signal Mast, Water Tank ---
    if stage >= 3:
        lk_z = ridge_z + 0.05
        static_objs.append(add_box("cc_lk_frame", (1.02, 1.18, 0.10), center=(0.66, 0.0, lk_z), bevel=0.006, mat_role="mat_wood_trim"))
        static_objs.append(add_box("cc_lk_deck", (0.98, 1.14, 0.04), center=(0.66, 0.0, lk_z + 0.07), mat_role="mat_wood_deck"))
        for px in (0.22, 1.06):
            for py in (-0.50, 0.50):
                fz = roof_z_at(py)
                static_objs.append(cm.make_cylinder(f"cc_lk_leg_{px}_{py}", 0.058, 0.058, lk_z - fz + 0.10, segments=6, center=(px, py, 0.5 * (lk_z + fz)), bevel=0.0, mat_role="mat_wood_trim"))
        for px in (0.22, 0.64, 1.06):
            for py in (-0.54, 0.54):
                static_objs.append(add_box(f"cc_lk_rp_{px}_{py}", (0.075, 0.075, 0.42), center=(px, py, lk_z + 0.30), mat_role="mat_wood_trim"))
        static_objs.append(add_box("cc_lk_rf", (0.08, 1.18, 0.08), center=(1.06, 0.0, lk_z + 0.52), mat_role="mat_wood_trim"))
        static_objs.append(add_box("cc_lk_rl", (0.94, 0.08, 0.08), center=(0.64, -0.54, lk_z + 0.52), mat_role="mat_wood_trim"))
        static_objs.append(add_box("cc_lk_rr", (0.94, 0.08, 0.08), center=(0.64, 0.54, lk_z + 0.52), mat_role="mat_wood_trim"))

        # Watch cabin w/ lit window
        static_objs.append(add_box("cc_watch_cab", (0.48, 0.48, 0.44), center=(0.72, -0.26, lk_z + 0.29), bevel=0.006, mat_role="mat_wood_deck"))
        static_objs.append(add_box("cc_watch_roof", (0.54, 0.54, 0.07), center=(0.72, -0.26, lk_z + 0.54), mat_role="mat_wood_trim"))
        static_objs.append(add_box("cc_watch_win", (0.04, 0.24, 0.20), center=(0.97, -0.26, lk_z + 0.32), mat_role="mat_dark_steel"))
        static_objs.append(add_box("cc_watch_lit", (0.03, 0.18, 0.14), center=(0.99, -0.26, lk_z + 0.32), mat_role="mat_glow_yellow"))

        if stage < 5:
            mast_x, mast_y = 0.50, 0.35
            mast_top = 5.78 if stage >= 4 else 5.07
            static_objs.append(cm.make_cylinder("cc_sig_mast", 0.075, 0.055, mast_top - lk_z, segments=8, center=(mast_x, mast_y, 0.5 * (mast_top + lk_z)), bevel=0.0, mat_role="mat_steel"))
            for mz in (lk_z + 0.90, lk_z + 1.50):
                static_objs.append(add_box(f"cc_sig_arm_{mz}", (0.05, 0.48, 0.05), center=(mast_x, mast_y, mz), mat_role="mat_steel"))
            static_objs.append(cm.make_cylinder("cc_sig_collar", 0.12, 0.10, 0.13, segments=8, center=(mast_x, mast_y, mast_top + 0.05), bevel=0.0, mat_role="mat_brass"))
            static_objs.append(cm.make_uv_sphere("cc_sig_bulb", 0.10, segments=8, rings=5, center=(mast_x, mast_y, mast_top + 0.14), mat_role="mat_glow_cyan"))
            static_objs.append(cm.make_cone("cc_sig_cap", 0.13, 0.10, segments=8, center=(mast_x, mast_y, mast_top + 0.25), mat_role="mat_dark_steel"))

        # Rooftop water tank
        tank_x = -1.08
        static_objs.append(add_box("cc_wt_base", (0.68, 0.68, 0.12), center=(tank_x, 0.0, ridge_z + 0.06), mat_role="mat_dark_steel"))
        static_objs.append(cm.make_cylinder("cc_wt_body", 0.32, 0.31, 0.70, segments=12, center=(tank_x, 0.0, ridge_z + 0.47), bevel=0.0, mat_role="mat_steel"))
        for hz in (ridge_z + 0.30, ridge_z + 0.64):
            static_objs.append(cm.make_torus(f"cc_wt_hoop_{hz}", 0.32, 0.022, major_seg=10, minor_seg=4, center=(tank_x, 0.0, hz), mat_role="mat_dark_steel"))
        static_objs.append(cm.make_cylinder("cc_wt_lid", 0.34, 0.34, 0.08, segments=12, center=(tank_x, 0.0, ridge_z + 0.86), bevel=0.0, mat_role="mat_steel_blue"))
        static_objs.append(cm.make_cylinder("cc_wt_cap", 0.10, 0.09, 0.08, segments=8, center=(tank_x, 0.0, ridge_z + 0.94), bevel=0.0, mat_role="mat_brass"))
        static_objs.extend(
            make_swept_tube_poly(
                "cc_wt_feed",
                [(tank_x, 0.12, ridge_z + 0.94), (tank_x - 0.10, 0.50, ridge_z + 0.80), (tank_x + 0.12, 0.86, ridge_z + 0.46), (tank_x + 0.28, 0.94, ridge_z - 0.24)],
                radius=0.036,
                subdivs_per_seg=2,
                radial_segs=6,
                mat_role="mat_copper",
                flange_ends=True,
            )
        )

    # --- Stage 4+: Side Workshop Lean-to, Solar Array, Deck Signal Lamp ---
    if stage >= 4:
        wx, wy = -1.56, 1.80
        static_objs.append(add_box("cc_ws_floor", (1.22, 0.90, 0.08), center=(wx, wy, deck_top + 0.04), mat_role="mat_wood_deck"))
        static_objs.append(add_box("cc_ws_wback", (0.10, 0.90, 1.10), center=(wx - 0.58, wy, deck_top + 0.59), mat_role="mat_wood_deck"))
        static_objs.append(add_box("cc_ws_wside", (1.22, 0.10, 1.10), center=(wx, wy + 0.40, deck_top + 0.59), mat_role="mat_wood_deck"))
        static_objs.append(add_box("cc_ws_roof", (1.36, 1.12, 0.07), center=(wx, wy - 0.10, deck_top + 1.22), rot_euler=(0.28, 0.0, 0.0), bevel=0.005, mat_role="mat_steel"))
        static_objs.append(cm.make_cylinder("cc_ws_flue", 0.068, 0.058, 0.48, segments=6, center=(wx - 0.28, wy + 0.10, deck_top + 1.50), bevel=0.0, mat_role="mat_dark_steel"))
        static_objs.append(add_box("cc_ws_bench", (0.30, 0.64, 0.08), center=(wx - 0.32, wy - 0.08, deck_top + 0.56), mat_role="mat_wood_trim"))
        static_objs.append(add_box("cc_ws_vice", (0.12, 0.16, 0.14), center=(wx - 0.32, wy + 0.16, deck_top + 0.67), mat_role="mat_dark_steel"))
        static_objs.append(add_box("cc_ws_haz", (0.26, 0.26, 0.26), center=(wx + 0.32, wy - 0.24, deck_top + 0.17), bevel=0.005, mat_role="mat_hazard"))

        # Solar array on sunny right roof slope
        sp_y = 1.10
        sp_z = roof_z_at(sp_y) + 0.16
        static_objs.append(add_box("cc_sol_frame", (1.38, 1.02, 0.05), center=(0.45, sp_y, sp_z), rot_euler=(slope + 0.10, 0.0, 0.0), mat_role="mat_dark_steel"))
        static_objs.append(add_box("cc_sol_cells", (1.28, 0.94, 0.04), center=(0.45, sp_y, sp_z + 0.045), rot_euler=(slope + 0.10, 0.0, 0.0), mat_role="mat_solar_blue"))

        # Deck signal lamp
        static_objs.append(cm.make_cylinder("cc_dlamp_post", 0.058, 0.048, 1.24, segments=6, center=(1.20, 1.55, deck_top + 0.62), bevel=0.0, mat_role="mat_dark_steel"))
        static_objs.append(cm.make_cylinder("cc_dlamp_ring", 0.10, 0.13, 0.13, segments=8, center=(1.20, 1.55, deck_top + 1.33), bevel=0.0, mat_role="mat_brass"))
        static_objs.append(cm.make_cylinder("cc_dlamp_glow", 0.085, 0.085, 0.10, segments=8, center=(1.20, 1.55, deck_top + 1.34), bevel=0.0, mat_role="mat_glow_yellow"))
        static_objs.append(cm.make_cone("cc_dlamp_cap", 0.13, 0.09, segments=8, center=(1.20, 1.55, deck_top + 1.44), mat_role="mat_dark_steel"))

    # --- Stage 5: Lattice Tower, Energy Core + Arc, Windmill Turbine, Rotating Radar ---
    if stage == 5:
        t_base = ridge_z
        t_top = 7.12
        static_objs.append(add_box("cc_t5_pad", (0.90, 1.00, 0.12), center=(0.0, 0.0, t_base + 0.06), bevel=0.006, mat_role="mat_dark_steel"))
        static_objs.append(add_box("cc_t5_haz", (0.76, 0.86, 0.05), center=(0.0, 0.0, t_base + 0.13), mat_role="mat_hazard"))

        for sx in (-1, 1):
            for sy in (-1, 1):
                p0 = (sx * 0.24, sy * 0.24, t_base + 0.12)
                p1 = (sx * 0.09, sy * 0.09, t_top)
                static_objs.append(make_directed_box(f"cc_t5_leg_{sx}_{sy}", p0, p1, 0.09, 0.09, mat_role="mat_steel"))

        n_tiers = 6
        for i in range(n_tiers + 1):
            frac = i / n_tiers
            tz = t_base + 0.14 + (t_top - t_base - 0.14) * frac
            hs = 0.24 - 0.15 * frac
            static_objs.append(add_box(f"cc_t5_hx_{i}", (hs * 2 + 0.06, 0.045, 0.045), center=(0.0, 0.0, tz), mat_role="mat_steel"))
            static_objs.append(add_box(f"cc_t5_hy_{i}", (0.045, hs * 2 + 0.06, 0.045), center=(0.0, 0.0, tz), mat_role="mat_steel"))

        for sy in (-1, 1):
            static_objs.append(cm.make_directed_object(cm.make_cylinder, f"cc_guy_{sy}", (0.14, sy * 0.16, t_base + 2.2), (1.35, sy * 1.45, deck_top + 0.1), 0.018, 0.018, segments=5, bevel=0.0, mat_role="mat_rope_tan"))

        static_objs.append(cm.make_cylinder("cc_core_fr", 0.22, 0.22, 0.30, segments=10, center=(0.0, 0.0, 4.10), bevel=0.0, mat_role="mat_dark_steel"))
        static_objs.append(cm.make_cylinder("cc_core_gl", 0.17, 0.17, 0.26, segments=10, center=(0.0, 0.0, 4.10), bevel=0.0, mat_role="mat_glass_cyan"))
        static_objs.append(cm.make_cylinder("cc_core_in", 0.12, 0.12, 0.22, segments=8, center=(0.0, 0.0, 4.10), bevel=0.0, mat_role="mat_glow_cyan"))
        for cz in (3.94, 4.26):
            static_objs.append(cm.make_torus(f"cc_core_c_{cz}", 0.23, 0.024, major_seg=10, minor_seg=4, center=(0.0, 0.0, cz), mat_role="mat_copper"))

        arc_objs: list[bpy.types.Object] = []
        for idx, (ax, ay, az, ar) in enumerate((
            (0.18, 0.28, 4.26, 0.095),
            (0.22, -0.26, 3.98, 0.088),
            (-0.24, 0.07, 4.42, 0.082),
        )):
            arc_objs.append(cm.make_uv_sphere(f"cc_arc_{idx}", ar, segments=5, rings=4, center=(ax, ay, az), mat_role="mat_glow_yellow", smooth=False))
        anim_parts.append(ce.AnimatedPartSpec(name="arc", objects=arc_objs, pivot_bl=(0.0, 0.0, 4.10), mj_joint=None))

        static_objs.append(add_box("cc_turb_arm", (0.08, 0.42, 0.08), center=(0.30, 0.30, 5.15), mat_role="mat_steel"))
        piv_turb = (0.30, 0.52, 5.15)
        turb_objs: list[bpy.types.Object] = [
            cm.make_cylinder("cc_turb_hub", 0.12, 0.10, 0.22, segments=8, center=piv_turb, rot_euler=(0.0, math.pi / 2, 0.0), bevel=0.0, mat_role="mat_dark_steel"),
            cm.make_cylinder("cc_turb_cap", 0.06, 0.06, 0.09, segments=6, center=(piv_turb[0] + 0.12, piv_turb[1], piv_turb[2]), rot_euler=(0.0, math.pi / 2, 0.0), bevel=0.0, mat_role="mat_brass"),
        ]
        for i in range(4):
            a = i * math.pi / 2
            turb_objs.append(
                add_box(
                    f"cc_turb_b_{i}",
                    (0.035, 0.13, 0.60),
                    center=(piv_turb[0] + 0.05, piv_turb[1] - math.sin(a) * 0.38, piv_turb[2] + math.cos(a) * 0.38),
                    rot_euler=(a, 0.0, 0.0),
                    mat_role="mat_steel",
                )
            )
        anim_parts.append(
            ce.AnimatedPartSpec(
                name="turbine",
                objects=turb_objs,
                pivot_bl=piv_turb,
                mj_joint={"type": "hinge", "axis": (1, 0, 0), "range": (-math.pi, math.pi), "damping": 0.3, "armature": 0.01, "mass_kg": 2.5},
            )
        )

        static_objs.append(cm.make_cylinder("cc_rad_post", 0.09, 0.07, 0.50, segments=8, center=(0.0, 0.0, t_top - 0.05), bevel=0.0, mat_role="mat_steel"))
        piv_rad = (0.0, 0.0, t_top + 0.20)
        dish_prof = [
            (0.01, 0.00), (0.24, 0.04), (0.46, 0.14), (0.64, 0.30),
            (0.68, 0.34), (0.63, 0.36), (0.58, 0.31), (0.42, 0.18), (0.20, 0.08), (0.01, 0.05),
        ]
        dish_tilt = (0.0, 0.68, 0.0)
        dish_c = (0.10, 0.0, piv_rad[2] + 0.22)
        rad_objs: list[bpy.types.Object] = [
            cm.make_cylinder("cc_rad_base", 0.13, 0.10, 0.16, segments=8, center=(0.0, 0.0, piv_rad[2] - 0.05), bevel=0.0, mat_role="mat_dark_steel"),
            cm.make_lathe("cc_rad_dish", dish_prof, segments=14, center=dish_c, rot_euler=dish_tilt, mat_role="mat_steel"),
            cm.make_torus("cc_rad_rim", 0.66, 0.024, major_seg=14, minor_seg=4, center=(dish_c[0] + math.sin(0.68) * 0.33, 0.0, dish_c[2] + math.cos(0.68) * 0.33), rot_euler=dish_tilt, mat_role="mat_copper"),
            cm.make_cylinder("cc_rad_feed", 0.022, 0.022, 0.56, segments=6, center=(dish_c[0] + math.sin(0.68) * 0.30, 0.0, dish_c[2] + math.cos(0.68) * 0.30), rot_euler=dish_tilt, bevel=0.0, mat_role="mat_copper"),
            cm.make_uv_sphere("cc_rad_tip", 0.068, segments=6, rings=5, center=(dish_c[0] + math.sin(0.68) * 0.58, 0.0, dish_c[2] + math.cos(0.68) * 0.58), mat_role="mat_port_red"),
        ]
        anim_parts.append(
            ce.AnimatedPartSpec(
                name="radar",
                objects=rad_objs,
                pivot_bl=piv_rad,
                mj_joint={"type": "hinge", "axis": (0, 0, 1), "range": (-math.pi, math.pi), "damping": 0.5, "armature": 0.02, "mass_kg": 4.5},
            )
        )

        static_objs.append(cm.make_cylinder("cc_top_bcol", 0.12, 0.10, 0.16, segments=8, center=(0.0, 0.0, t_top), bevel=0.0, mat_role="mat_brass"))
        static_objs.append(cm.make_uv_sphere("cc_top_bulb", 0.095, segments=6, rings=5, center=(0.0, 0.0, t_top + 0.10), mat_role="mat_glow_cyan"))
        static_objs.append(cm.make_cone("cc_top_cap", 0.13, 0.11, segments=8, center=(0.0, 0.0, t_top + 0.22), mat_role="mat_dark_steel"))

        for sx in (-1, 1):
            for sy in (-1, 1):
                static_objs.append(add_box(f"cc_arm_{sx}_{sy}", (0.06, 0.14, 0.60), center=(hx + sx * (hd_x + 0.12), hy + sy * (hw_y - 0.07), deck_top + 0.34), mat_role="mat_dark_steel"))
        static_objs.append(add_box("cc_haz_door", (0.05, 0.60, 0.14), center=(front_x + 0.05, door_y, deck_top + 1.16), mat_role="mat_hazard"))

    # Tight overlapping upper collision hulls
    upper_hulls: list[ce.UpperHullSpec] = [
        ce.UpperHullSpec("cc_house_col", ((-1.85, -1.55, 0.34), (1.42, 1.55, wall_top + 0.06))),
        ce.UpperHullSpec("cc_roof_col", ((-2.10, -1.82, wall_top - 0.06), (1.50, 1.82, ridge_z + 0.16))),
        ce.UpperHullSpec("cc_crates_l_col", ((-0.08, -2.04, 0.34), (0.52, -1.46, 1.08))),
        ce.UpperHullSpec("cc_pot_col", ((1.26, -1.84, 0.34), (1.74, -1.36, 0.62))),
        ce.UpperHullSpec("cc_lan_col", ((1.10, -1.42, 0.96), (1.56, -1.04, 1.56))),
        ce.UpperHullSpec("cc_flue_col", ((-0.95, 0.62, ridge_z - 0.50), (-0.45, 1.02, pipe_top + 0.15))),
        ce.UpperHullSpec("cc_flag_col", ((pole_x - 0.16, hy - 0.16, ridge_z - 0.05), (pole_x + 0.16, hy + 0.56, ridge_z + pole_h + 0.16))),
    ]
    if stage == 1:
        upper_hulls.append(ce.UpperHullSpec("cc_barrel_r_col", ((-0.70, 1.44, 0.34), (-0.10, 2.02, 0.92))))
    if two_story:
        upper_hulls.append(ce.UpperHullSpec("cc_balcony_col", ((-1.05, 1.35, 0.34), (1.15, 2.35, deck_top + f1 + 0.72))))
        upper_hulls.append(ce.UpperHullSpec("cc_awn_col", ((1.10, -1.00, 1.25), (1.62, 0.10, 1.50))))
    if stage >= 3:
        upper_hulls.append(ce.UpperHullSpec("cc_lookout_col", ((0.05, -0.70, ridge_z - 0.10), (1.30, 0.70, ridge_z + 0.75))))
        upper_hulls.append(ce.UpperHullSpec("cc_wtank_col", ((-1.55, -0.50, ridge_z - 0.05), (-0.65, 1.05, ridge_z + 1.08))))
        if stage < 5:
            mast_top = 5.78 if stage >= 4 else 5.07
            upper_hulls.append(ce.UpperHullSpec("cc_mast_col", ((0.15, 0.05, ridge_z + 0.40), (0.85, 0.65, mast_top + 0.38))))
    if stage >= 4:
        upper_hulls.append(ce.UpperHullSpec("cc_workshop_col", ((-2.35, 1.15, 0.34), (-0.80, 2.35, deck_top + 1.85))))
        upper_hulls.append(ce.UpperHullSpec("cc_dlamp_col", ((1.00, 1.35, 0.34), (1.42, 1.75, deck_top + 1.55))))
    if stage == 5:
        upper_hulls.append(ce.UpperHullSpec("cc_t5_lo_col", ((-0.55, -0.55, ridge_z - 0.05), (0.55, 0.55, 5.20))))
        upper_hulls.append(ce.UpperHullSpec("cc_t5_hi_col", ((-0.45, -0.45, 5.10), (0.45, 0.45, 7.45))))

    return ce.AssetDescriptor(
        asset_id=f"camp_core_lv{stage}",
        asset_key=f"camp_core:stage{stage}",
        static_objects=static_objs,
        animated_parts=anim_parts,
        base_half_xy_mj=lv_box,
        base_height_z_mj=0.30,
        upper_hulls=upper_hulls,
        total_mass_kg=1800.0 + stage * 450.0,
        is_camp_core=True,
        bake_samples=6,
    )


# ---------------------------------------------------------------------------
# 2. DORMITORY (Lv1..3)
# ---------------------------------------------------------------------------

def build_dormitory(level: int) -> ce.AssetDescriptor:
    assert level in (1, 2, 3)
    static_objs: list[bpy.types.Object] = []
    add_dorm_base(static_objs)

    hx_gl = {1: 0.40, 2: 0.44, 3: 0.48}[level]  # Y_bl
    hz_gl = {1: 0.38, 2: 0.41, 3: 0.45}[level]  # X_bl
    deck_z = 0.34
    floor_z = 0.44
    wall_h = {1: 0.52, 2: 0.64, 3: 0.76}[level]
    wall_top = floor_z + wall_h
    rise = {1: 0.30, 2: 0.36, 3: 0.42}[level]
    ridge_z = wall_top + rise
    eave = 0.07
    run = hx_gl + eave
    slope = math.atan2(rise, run)
    panel_len = math.hypot(run, rise)
    roof_x = hz_gl + 0.06

    # Stone footing, sill & plank floor
    static_objs.append(add_box("dm_stone", (hz_gl * 2 + 0.14, hx_gl * 2 + 0.14, 0.07), center=(0.0, 0.0, deck_z + 0.035), bevel=0.008, mat_role="mat_stone"))
    static_objs.append(add_box("dm_sill", (hz_gl * 2 + 0.06, hx_gl * 2 + 0.06, 0.06), center=(0.0, 0.0, floor_z - 0.03), mat_role="mat_wood_trim"))

    # Cabin plank walls & corner posts
    static_objs.append(add_box("dm_walls", (hz_gl * 2, hx_gl * 2, wall_h), center=(0.0, 0.0, floor_z + 0.5 * wall_h), bevel=0.008, mat_role="mat_wood_deck"))
    for sx in (-1, 1):
        for sy in (-1, 1):
            static_objs.append(add_box(f"dm_cp_{sx}_{sy}", (0.095, 0.095, wall_h + 0.10), center=(sx * hz_gl, sy * hx_gl, floor_z + 0.5 * wall_h + 0.02), mat_role="mat_wood_trim"))
    for sx in (-1, 1):
        static_objs.append(add_box(f"dm_top_fb_{sx}", (0.065, hx_gl * 2 + 0.12, 0.065), center=(sx * (hz_gl + 0.025), 0.0, wall_top - 0.05), mat_role="mat_wood_trim"))
    for sy in (-1, 1):
        static_objs.append(add_box(f"dm_top_lr_{sy}", (hz_gl * 2 + 0.12, 0.065, 0.065), center=(0.0, sy * (hx_gl + 0.025), wall_top - 0.05), mat_role="mat_wood_trim"))

    for i in range(1, 4):
        pz = floor_z + wall_h * (i / 4.0)
        static_objs.append(add_box(f"dm_clap_r_{i}", (hz_gl * 1.82, 0.02, 0.02), center=(0.0, hx_gl + 0.006, pz), mat_role="mat_wood_plank_dark"))

    for sx in (-1, 1):
        static_objs.append(make_gable_prism(f"dm_gable_{sx}", hx_gl * 2, rise, 0.08, center=(sx * (hz_gl - 0.04), 0.0, wall_top), mat_role="mat_wood_deck"))
        static_objs.append(add_box(f"dm_gbeam_{sx}", (0.05, hx_gl * 2 + 0.06, 0.05), center=(sx * (hz_gl + 0.02), 0.0, wall_top + 0.01), mat_role="mat_wood_trim"))

    for s in (-1, 1):
        cy = s * run * 0.5
        cz = ridge_z - rise * 0.5
        static_objs.append(add_box(f"dm_rbase_{s}", (roof_x * 2, panel_len, 0.055), center=(0.0, cy, cz), rot_euler=(-s * slope, 0.0, 0.0), bevel=0.005, mat_role="mat_hull_red"))
        tile_dir = mathutils.Vector((0.0, s * math.cos(slope), -math.sin(slope)))
        nrm = mathutils.Vector((0.0, s * math.sin(slope), math.cos(slope)))
        rot_t = tile_dir.normalized().to_track_quat("Z", "Y").to_euler()
        count = 4 + level
        for i in range(count):
            tx = -roof_x + 0.09 + (i * (roof_x * 2 - 0.18)) / (count - 1)
            c = mathutils.Vector((tx, cy, cz)) + nrm * 0.052
            static_objs.append(cm.make_cylinder(f"dm_tile_{s}_{i}", 0.052, 0.052, panel_len * 0.96, segments=6, center=(c.x, c.y, c.z), rot_euler=(rot_t.x, rot_t.y, rot_t.z), bevel=0.0, mat_role="mat_hull_red"))
    static_objs.append(add_box("dm_ridge", (roof_x * 2 + 0.04, 0.18, 0.10), center=(0.0, 0.0, ridge_z + 0.05), bevel=0.008, mat_role="mat_dark_steel"))

    # Stove pipe chimney
    ch_y = -0.16 * (hx_gl / 0.32)
    ch_x = -0.10 * (hz_gl / 0.32)
    surf_z = ridge_z - (abs(ch_y) / run) * rise
    static_objs.append(add_box("dm_ch_flash", (0.22, 0.22, 0.05), center=(ch_x, ch_y, surf_z + 0.03), mat_role="mat_dark_steel"))
    static_objs.append(cm.make_cylinder("dm_ch_pipe", 0.072, 0.065, 0.38, segments=8, center=(ch_x, ch_y, surf_z + 0.20), bevel=0.0, mat_role="mat_steel"))
    static_objs.append(cm.make_cylinder("dm_ch_cap", 0.095, 0.095, 0.045, segments=8, center=(ch_x, ch_y, surf_z + 0.41), bevel=0.0, mat_role="mat_dark_steel"))

    # Recessed front door (+X_bl) + doorstep + knob
    door_w, door_h, dy = 0.28, 0.46, 0.02
    static_objs.append(add_box("dm_d_rec", (0.045, door_w, door_h), center=(hz_gl + 0.01, dy, floor_z + 0.5 * door_h), mat_role="mat_dark_steel"))
    static_objs.append(add_box("dm_d_leaf", (0.035, door_w - 0.05, door_h - 0.04), center=(hz_gl + 0.038, dy, floor_z + 0.5 * door_h - 0.01), mat_role="mat_wood_light"))
    for t in (-1, 1):
        static_objs.append(add_box(f"dm_d_jamb_{t}", (0.055, 0.048, door_h + 0.06), center=(hz_gl + 0.035, dy + t * (0.5 * door_w + 0.024), floor_z + 0.5 * door_h), mat_role="mat_wood_trim"))
    static_objs.append(add_box("dm_d_lint", (0.075, door_w + 0.14, 0.055), center=(hz_gl + 0.035, dy, floor_z + door_h + 0.03), mat_role="mat_wood_trim"))
    static_objs.append(cm.make_uv_sphere("dm_d_knob", 0.026, segments=6, rings=4, center=(hz_gl + 0.06, dy + 0.08, floor_z + door_h * 0.45), mat_role="mat_brass"))
    static_objs.append(add_box("dm_d_step", (0.16, 0.42, 0.065), center=(hz_gl + 0.10, dy, deck_z + 0.035), bevel=0.005, mat_role="mat_stone"))

    # Sculpted hanging iron lantern cage (front-left)
    lan_y = -0.21
    lan_z = wall_top - 0.16
    static_objs.append(add_box("dm_lan_arm", (0.24, 0.045, 0.045), center=(hz_gl + 0.12, lan_y, lan_z), mat_role="mat_dark_steel"))
    static_objs.append(add_box("dm_lan_core", (0.10, 0.10, 0.14), center=(hz_gl + 0.22, lan_y, lan_z - 0.28), mat_role="mat_glow_yellow"))
    for ox in (-0.05, 0.05):
        for oy in (-0.05, 0.05):
            static_objs.append(add_box(f"dm_lc_{ox}_{oy}", (0.016, 0.016, 0.17), center=(hz_gl + 0.22 + ox, lan_y + oy, lan_z - 0.28), mat_role="mat_dark_steel"))
    static_objs.append(cm.make_cone("dm_lan_cap", 0.085, 0.07, segments=4, center=(hz_gl + 0.22, lan_y, lan_z - 0.18), rot_euler=(0.0, 0.0, math.pi / 4), mat_role="mat_dark_steel", smooth=False))
    static_objs.append(add_box("dm_lan_bot", (0.13, 0.13, 0.025), center=(hz_gl + 0.22, lan_y, lan_z - 0.37), mat_role="mat_dark_steel"))

    # Barred windows on right wall (+Y_bl)
    win_xs = (-0.17, 0.17) if level == 1 else ((-0.22, 0.0, 0.22) if level == 2 else (-0.26, 0.0, 0.26))
    wz = floor_z + wall_h * 0.52
    for idx, wx in enumerate(win_xs):
        static_objs.append(add_box(f"dm_win_{idx}", (0.28, 0.04, 0.28), center=(wx, hx_gl + 0.008, wz), mat_role="mat_dark_steel"))
        static_objs.append(add_box(f"dm_wt_{idx}", (0.36, 0.065, 0.05), center=(wx, hx_gl + 0.026, wz + 0.17), mat_role="mat_wood_light"))
        static_objs.append(add_box(f"dm_wb_{idx}", (0.36, 0.065, 0.05), center=(wx, hx_gl + 0.026, wz - 0.17), mat_role="mat_wood_light"))
        static_objs.append(cm.make_cylinder(f"dm_wbar1_{idx}", 0.018, 0.018, 0.28, segments=5, center=(wx - 0.07, hx_gl + 0.048, wz), bevel=0.0, mat_role="mat_dark_steel", smooth=False))
        static_objs.append(cm.make_cylinder(f"dm_wbar2_{idx}", 0.018, 0.018, 0.28, segments=5, center=(wx + 0.07, hx_gl + 0.048, wz), bevel=0.0, mat_role="mat_dark_steel", smooth=False))

    # Deck props
    add_rope_coil(static_objs, "dm_rope", hz_gl + 0.10, -hx_gl - 0.13, deck_z, 0.14, turns=2)
    add_barrel(static_objs, "dm_bbl_w", -hz_gl - 0.12, hx_gl + 0.14, deck_z, 0.14, 0.28, "mat_wood_trim")
    add_crate(static_objs, "dm_crate", hz_gl + 0.11, hx_gl + 0.13, deck_z, 0.20)

    if level >= 2:
        static_objs.append(add_box("dm_porch_pl", (0.32, 0.60, 0.07), center=(hz_gl + 0.15, dy, deck_z + 0.035), bevel=0.005, mat_role="mat_wood_deck"))
        for t in (-1, 1):
            static_objs.append(add_box(f"dm_pp_{t}", (0.065, 0.065, 0.50), center=(hz_gl + 0.26, dy + t * 0.24, deck_z + 0.28), mat_role="mat_wood_trim"))
        static_objs.append(add_box("dm_p_roof", (0.28, 0.60, 0.055), center=(hz_gl + 0.15, dy, deck_z + 0.57), rot_euler=(0.0, -0.20, 0.0), bevel=0.004, mat_role="mat_hull_red"))
        static_objs.append(add_box("dm_sign", (0.03, 0.20, 0.11), center=(hz_gl + 0.16, dy + 0.28, wall_top - 0.30), mat_role="mat_wood_trim"))
        static_objs.append(add_box("dm_bench", (0.14, 0.42, 0.05), center=(hz_gl + 0.12, -hx_gl - 0.10, deck_z + 0.22), mat_role="mat_wood_deck"))
        for i in range(4):
            static_objs.append(cm.make_cylinder(f"dm_log_{i}", 0.034, 0.034, 0.28, segments=6, center=(-0.02, -hx_gl - 0.09 + (i % 2) * 0.07, deck_z + 0.04 + (i // 2) * 0.065), rot_euler=(math.pi / 2, 0.0, 0.0), bevel=0.0, mat_role="mat_wood_trim"))
        for t in (-1, 1):
            static_objs.append(add_box(f"dm_lad_{t}", (0.04, 0.04, 0.70), center=(t * 0.11 + hz_gl * 0.1, -hx_gl - 0.09, deck_z + 0.38), rot_euler=(-0.18, 0.0, 0.0), mat_role="mat_wood_trim"))
        for i in range(4):
            static_objs.append(add_box(f"dm_lr_{i}", (0.20, 0.03, 0.03), center=(hz_gl * 0.1, -hx_gl - 0.09 + 0.03 * i, deck_z + 0.16 + i * 0.16), mat_role="mat_wood_trim"))
        add_barrel(static_objs, "dm_bbl_b", -0.05, -hx_gl - 0.14, deck_z, 0.13, 0.26, "mat_barrel_blue")

    if level >= 3:
        tank_z = ridge_z + 0.14
        static_objs.append(add_box("dm_rt_deck", (0.36, 0.42, 0.05), center=(-0.12, -0.12, tank_z), mat_role="mat_wood_deck"))
        for sx in (-1, 1):
            for sy in (-1, 1):
                static_objs.append(add_box(f"dm_rt_leg_{sx}_{sy}", (0.05, 0.05, 0.20), center=(-0.12 + sx * 0.13, -0.12 + sy * 0.16, tank_z - 0.12), mat_role="mat_wood_trim"))
        add_barrel(static_objs, "dm_rt_tank", -0.12, -0.12, tank_z + 0.02, 0.155, 0.28, "mat_barrel_blue")
        static_objs.append(cm.make_cylinder("dm_rt_cap", 0.16, 0.16, 0.04, segments=8, center=(-0.12, -0.12, tank_z + 0.32), bevel=0.0, mat_role="mat_dark_steel"))
        static_objs.append(cm.make_cylinder("dm_pen_p", 0.022, 0.020, 0.58, segments=6, center=(roof_x - 0.14, 0.12, ridge_z + 0.32), bevel=0.0, mat_role="mat_wood_trim"))
        static_objs.append(add_box("dm_pen_f", (0.025, 0.24, 0.14), center=(roof_x - 0.14, 0.24, ridge_z + 0.52), mat_role="mat_hull_red"))
        for wx in (-0.26, 0.26):
            static_objs.append(add_box(f"dm_sh_{wx}", (0.12, 0.03, 0.28), center=(wx + 0.20, hx_gl + 0.045, wz), rot_euler=(0.0, 0.0, 0.25), mat_role="mat_wood_trim"))
        static_objs.append(add_box("dm_l2_core", (0.10, 0.10, 0.13), center=(-0.18, hx_gl + 0.08, wall_top - 0.32), mat_role="mat_glow_yellow"))
        add_barrel(static_objs, "dm_bbl_y", -hz_gl - 0.12, -hx_gl - 0.12, deck_z, 0.13, 0.26, "mat_barrel_yellow")

    lv_half = {1: (0.80, 0.84), 2: (0.82, 0.86), 3: (0.84, 0.88)}[level]
    upper_hulls = [
        ce.UpperHullSpec("dm_cabin_col", ((-hz_gl - 0.26, -hx_gl - 0.26, 0.38), (hz_gl + 0.34, hx_gl + 0.26, wall_top + 0.04))),
        ce.UpperHullSpec("dm_roof_col", ((-roof_x - 0.05, -run - 0.04, wall_top - 0.05), (roof_x + 0.05, run + 0.04, ridge_z + 0.66))),
    ]

    return ce.AssetDescriptor(
        asset_id=f"dormitory_lv{level}",
        asset_key=f"dormitory:lv{level}",
        static_objects=static_objs,
        animated_parts=[],
        base_half_xy_mj=lv_half,
        base_height_z_mj=0.28,
        upper_hulls=upper_hulls,
        total_mass_kg=240.0 + level * 80.0,
    )


# ---------------------------------------------------------------------------
# 3. STORAGE CHEST (Lv1..3)
# ---------------------------------------------------------------------------

def build_storage_chest(level: int) -> ce.AssetDescriptor:
    assert level in (1, 2, 3)
    static_objs: list[bpy.types.Object] = []
    cm.add_standard_facility_base(static_objs)

    w_y = {1: 1.04, 2: 1.16, 3: 1.26}[level]  # Y_bl (x_gl)
    d_x = {1: 0.82, 2: 0.90, 3: 0.96}[level]  # X_bl (z_gl)
    body_h = {1: 0.40, 2: 0.54, 3: 0.66}[level]
    lid_h = {1: 0.16, 2: 0.20, 3: 0.24}[level]
    base_z = 0.40
    body_top = base_z + body_h
    rim_z = body_top + 0.05
    lid_top = rim_z + lid_h
    hw = 0.5 * w_y
    hd = 0.5 * d_x

    # Vault body + upper/lower trim bands
    static_objs.append(add_box("sc_body", (d_x, w_y, body_h), center=(0.0, 0.0, base_z + 0.5 * body_h), bevel=0.010, mat_role="mat_steel_blue"))
    static_objs.append(add_box("sc_bot_rim", (d_x * 1.02, w_y * 1.02, 0.07), center=(0.0, 0.0, base_z + 0.05), mat_role="mat_dark_steel"))
    static_objs.append(add_box("sc_top_rim", (d_x * 1.02, w_y * 1.02, 0.07), center=(0.0, 0.0, body_top - 0.05), mat_role="mat_dark_steel"))

    # Corner armor posts & foot plates
    for sx in (-1, 1):
        for sy in (-1, 1):
            static_objs.append(add_box(f"sc_cpost_{sx}_{sy}", (0.11, 0.11, body_h + 0.09), center=(sx * hd, sy * hw, base_z + 0.5 * body_h), mat_role="mat_dark_steel"))
            static_objs.append(add_box(f"sc_cfoot_{sx}_{sy}", (0.16, 0.16, 0.05), center=(sx * hd, sy * hw, base_z + 0.02), mat_role="mat_dark_steel"))

    # Riveted steel straps
    straps = {1: (0.30, 0.72), 2: (0.24, 0.55, 0.82), 3: (0.20, 0.45, 0.70, 0.90)}[level]
    for idx, t in enumerate(straps):
        sz = base_z + body_h * t
        static_objs.append(add_box(f"sc_strap_{idx}", (d_x + 0.05, w_y + 0.05, 0.07), center=(0.0, 0.0, sz), mat_role="mat_dark_steel"))

    # Multi-step beveled vault lid
    static_objs.append(add_box("sc_lid_rim", (d_x * 1.05, w_y * 1.05, 0.095), center=(0.0, 0.0, rim_z), bevel=0.007, mat_role="mat_dark_steel"))
    static_objs.append(add_box("sc_lid_0", (d_x * 0.97, w_y * 0.97, lid_h), center=(0.0, 0.0, rim_z + 0.05 + 0.5 * lid_h), bevel=0.014, mat_role="mat_steel_blue"))
    static_objs.append(add_box("sc_lid_1", (d_x * 0.85, w_y * 0.85, lid_h * 0.46), center=(0.0, 0.0, rim_z + 0.05 + lid_h * 1.22), bevel=0.012, mat_role="mat_steel_blue"))
    static_objs.append(add_box("sc_lid_top", (d_x * 0.68, w_y * 0.68, lid_h * 0.36), center=(0.0, 0.0, rim_z + 0.05 + lid_h * 1.62), bevel=0.010, mat_role="mat_rust_iron"))

    # Hazard front plate (+X_bl)
    static_objs.append(add_box("sc_haz", (0.032, w_y * 0.60, body_h * 0.58), center=(hd + 0.016, 0.0, base_z + body_h * 0.50), mat_role="mat_hazard"))
    static_objs.append(add_box("sc_haz_t", (0.04, w_y * 0.64, 0.045), center=(hd + 0.018, 0.0, base_z + body_h * 0.81), mat_role="mat_dark_steel"))
    static_objs.append(add_box("sc_haz_b", (0.04, w_y * 0.64, 0.045), center=(hd + 0.018, 0.0, base_z + body_h * 0.19), mat_role="mat_dark_steel"))

    # Copper hasp, padlock shackle & brass seal tag
    hasp_z = body_top - 0.12
    static_objs.append(add_box("sc_hasp", (0.05, 0.16, 0.20), center=(hd + 0.04, 0.0, hasp_z), mat_role="mat_copper"))
    static_objs.append(cm.make_torus("sc_shackle", 0.044, 0.013, major_seg=8, minor_seg=4, arc_rad=math.pi, center=(hd + 0.075, 0.0, hasp_z - 0.01), rot_euler=(0.0, math.pi / 2, 0.0), mat_role="mat_steel"))
    static_objs.append(add_box("sc_padlock", (0.05, 0.11, 0.12), center=(hd + 0.08, 0.0, hasp_z - 0.11), bevel=0.005, mat_role="mat_steel"))
    static_objs.append(add_box("sc_tag", (0.014, 0.07, 0.10), center=(hd + 0.10, 0.04, hasp_z - 0.24), mat_role="mat_brass"))

    # Left D-handle (-Y_bl) & Right rails (+Y_bl) & Rear hinges (-X_bl)
    static_objs.append(add_box("sc_dh_a", (0.08, 0.05, 0.08), center=(0.15, -hw - 0.02, base_z + body_h * 0.55), mat_role="mat_dark_steel"))
    static_objs.append(add_box("sc_dh_b", (0.08, 0.05, 0.08), center=(-0.15, -hw - 0.02, base_z + body_h * 0.55), mat_role="mat_dark_steel"))
    static_objs.append(cm.make_torus("sc_dh_arc", 0.10, 0.020, major_seg=8, minor_seg=4, arc_rad=math.pi, center=(0.0, -hw - 0.08, base_z + body_h * 0.55), rot_euler=(math.pi / 2, 0.0, math.pi), mat_role="mat_steel"))
    for sx in (-1, 1):
        static_objs.append(add_box(f"sc_rrail_{sx}", (0.26, 0.06, 0.05), center=(sx * 0.22, hw + 0.03, base_z + body_h * 0.55), mat_role="mat_steel"))
        static_objs.append(add_box(f"sc_hinge_{sx}", (0.08, 0.12, 0.17), center=(-hd - 0.02, sx * w_y * 0.28, rim_z + 0.05), mat_role="mat_dark_steel"))
        static_objs.append(cm.make_cylinder(f"sc_hpin_{sx}", 0.032, 0.032, 0.15, segments=6, center=(-hd - 0.04, sx * w_y * 0.28, rim_z + 0.12), rot_euler=(math.pi / 2, 0.0, 0.0), bevel=0.0, mat_role="mat_steel"))

    # Status lamp (`pulse`) on front-right lid rim
    lamp_x, lamp_y, lamp_z = hd - 0.10, hw - 0.13, rim_z + 0.115
    static_objs.append(cm.make_cylinder("sc_lamp_base", 0.075, 0.068, 0.05, segments=8, center=(lamp_x, lamp_y, rim_z + 0.07), bevel=0.0, mat_role="mat_dark_steel"))
    lamp_orb = cm.make_uv_sphere("sc_lamp_orb", 0.052, segments=8, rings=5, center=(lamp_x, lamp_y, lamp_z), mat_role="mat_glow_cyan")
    anim_parts = [ce.AnimatedPartSpec(name="pulse", objects=[lamp_orb], pivot_bl=(lamp_x, lamp_y, lamp_z), mj_joint=None)]

    if level == 1:
        add_crate(static_objs, "sc_cr", 0.36, -0.58, 0.34, 0.20)
        add_rope_coil(static_objs, "sc_rp", -0.40, 0.58, 0.34, 0.10, turns=2)
    if level >= 2:
        for sx in (-1, 1):
            for sy in (-1, 1):
                static_objs.append(add_box(f"sc_bcap_{sx}_{sy}", (0.11, 0.11, 0.05), center=(sx * hd, sy * hw, body_top + 0.045), mat_role="mat_brass"))
        static_objs.append(add_box("sc_lbar", (0.05, w_y * 0.68, 0.075), center=(hd + 0.06, 0.0, base_z + body_h * 0.30), mat_role="mat_dark_steel"))
        static_objs.append(add_box("sc_nameplate", (0.022, 0.24, 0.10), center=(hd + 0.02, -hw * 0.50, base_z + body_h * 0.24), mat_role="mat_steel"))
    if level >= 3:
        for sx in (-1, 1):
            static_objs.append(add_box(f"sc_lrib_{sx}", (d_x * 0.84, 0.07, 0.06), center=(0.0, sx * w_y * 0.22, lid_top + lid_h * 0.55), mat_role="mat_dark_steel"))
            static_objs.append(add_box(f"sc_lash_{sx}", (d_x * 1.02, 0.05, 0.05), center=(0.0, sx * w_y * 0.30, lid_top + lid_h * 0.56), mat_role="mat_rope_tan"))
        static_objs.append(add_box("sc_brass_bar", (0.085, w_y * 0.84, 0.07), center=(hd * 0.62, 0.0, rim_z + 0.11), bevel=0.004, mat_role="mat_brass"))
        static_objs.append(cm.make_cylinder("sc_brass_cyl", 0.05, 0.05, 0.08, segments=8, center=(hd * 0.62 + 0.07, 0.0, rim_z + 0.11), rot_euler=(0.0, math.pi / 2, 0.0), bevel=0.0, mat_role="mat_steel"))
        static_objs.append(cm.make_torus("sc_hoist", 0.065, 0.017, major_seg=8, minor_seg=4, center=(-hd * 0.20, 0.0, lid_top + lid_h * 0.62), rot_euler=(0.0, math.pi / 2, 0.0), mat_role="mat_dark_steel"))
        add_rope_coil(static_objs, "sc_rp3", 0.42, -0.54, 0.34, 0.11, turns=2)
        add_crate(static_objs, "sc_cr3", 0.38, 0.54, 0.34, 0.20)

    upper_hulls = [
        ce.UpperHullSpec("sc_body_col", ((-0.76, -0.76, 0.38), (0.76, 0.76, rim_z + 0.04))),
        ce.UpperHullSpec("sc_lid_col", ((-hd - 0.10, -hw - 0.10, rim_z - 0.02), (hd + 0.12, hw + 0.10, lid_top + lid_h * 0.78))),
    ]

    return ce.AssetDescriptor(
        asset_id=f"storage_chest_lv{level}",
        asset_key=f"storage_chest:lv{level}",
        static_objects=static_objs,
        animated_parts=anim_parts,
        base_half_xy_mj=(0.84, 0.81),
        base_height_z_mj=0.28,
        upper_hulls=upper_hulls,
        total_mass_kg=220.0 + level * 90.0,
    )


# ---------------------------------------------------------------------------
# 4. WATER PURIFIER (Lv1..3)
# ---------------------------------------------------------------------------

def _add_wp_drum_and_cradle(
    static_objs: list[bpy.types.Object],
    cx_gl: float,
    cy_gl: float,
    cz_gl: float,
    radius: float,
    half_len: float,
) -> ce.AnimatedPartSpec:
    """Horizontal cyan filter drum (`spinner`, rotating around local +Y_gl) + stationary cradle."""
    piv_bl = gl_to_bl(cx_gl, cy_gl, cz_gl)
    px, py, pz = piv_bl
    rot_x = (0.0, math.pi / 2, 0.0)

    spin_objs: list[bpy.types.Object] = [
        cm.make_cylinder("wp_drum_glass", radius, radius, half_len * 2.0, segments=12, center=piv_bl, rot_euler=rot_x, bevel=0.0, mat_role="mat_glass_cyan"),
        cm.make_cylinder("wp_drum_core", radius * 0.72, radius * 0.72, half_len * 1.88, segments=8, center=piv_bl, rot_euler=rot_x, bevel=0.0, mat_role="mat_glow_cyan"),
    ]
    for ry in (-half_len * 0.50, 0.0, half_len * 0.50):
        spin_objs.append(cm.make_torus(f"wp_drum_rib_{ry}", radius * 0.84, 0.016, major_seg=10, minor_seg=4, center=(px + ry, py, pz), rot_euler=rot_x, mat_role="mat_steel"))
    for i in range(6):
        a = (i / 6) * math.tau
        spin_objs.append(
            add_box(
                f"wp_drum_bar_{i}",
                (half_len * 1.90, 0.024, 0.042),
                center=(px, py + math.cos(a) * radius * 0.99, pz + math.sin(a) * radius * 0.99),
                rot_euler=(-a, 0.0, 0.0),
                mat_role="mat_steel",
            )
        )
    for s in (-1, 1):
        spin_objs.append(cm.make_torus(f"wp_drum_end_{s}", radius * 1.03, 0.028, major_seg=10, minor_seg=4, center=(px + s * half_len, py, pz), rot_euler=rot_x, mat_role="mat_steel"))
        spin_objs.append(cm.make_cylinder(f"wp_drum_cap_{s}", radius * 0.42, radius * 0.42, 0.05, segments=8, center=(px + s * (half_len + 0.015), py, pz), rot_euler=rot_x, bevel=0.0, mat_role="mat_dark_steel"))
        spin_objs.append(cm.make_cylinder(f"wp_drum_ax_{s}", radius * 0.14, radius * 0.14, 0.10, segments=6, center=(px + s * (half_len + 0.06), py, pz), rot_euler=rot_x, bevel=0.0, mat_role="mat_dark_steel"))

    for sx in (-0.17, 0.17):
        for sy in (-1, 1):
            static_objs.append(add_box(f"wp_crad_leg_{sx}_{sy}", (0.09, 0.08, 0.20), center=(px + sx, py + sy * radius * 0.82, pz - radius - 0.03), mat_role="mat_dark_steel"))
        static_objs.append(add_box(f"wp_crad_bar_{sx}", (0.10, radius * 1.80, 0.05), center=(px + sx, py, pz - radius - 0.12), mat_role="mat_dark_steel"))

    return ce.AnimatedPartSpec(
        name="spinner",
        objects=spin_objs,
        pivot_bl=piv_bl,
        mount_rot_euler_gl=(math.pi / 2, 0.0, 0.0),
        mj_joint={"type": "hinge", "axis": (1, 0, 0), "range": (-math.pi, math.pi), "damping": 0.25, "armature": 0.01, "mass_kg": 4.0},
    )


def build_water_purifier(level: int) -> ce.AssetDescriptor:
    assert level in (1, 2, 3)
    static_objs: list[bpy.types.Object] = []
    cm.add_standard_facility_base(static_objs)
    anim_parts: list[ce.AnimatedPartSpec] = []

    pan_gl_x, pan_gl_z = 0.32, 0.38
    pan_bl_x, pan_bl_y = pan_gl_z, pan_gl_x
    static_objs.append(add_box("wp_pan_b", (0.26, 0.30, 0.05), center=(pan_bl_x, pan_bl_y, 0.42), mat_role="mat_dark_steel"))
    static_objs.append(add_box("wp_pan_in", (0.22, 0.26, 0.025), center=(pan_bl_x, pan_bl_y, 0.455), mat_role="mat_steel"))
    for sy in (-1, 1):
        static_objs.append(add_box(f"wp_pan_w_{sy}", (0.26, 0.04, 0.11), center=(pan_bl_x, pan_bl_y + sy * 0.145, 0.485), mat_role="mat_dark_steel"))
    piv_pulse = (pan_bl_x, pan_bl_y, 0.49)
    ripple_objs = [
        cm.make_cylinder("wp_ripple", 0.105, 0.105, 0.014, segments=8, center=piv_pulse, bevel=0.0, mat_role="mat_glow_cyan"),
        cm.make_uv_sphere("wp_drop_a", 0.042, segments=6, rings=4, center=(piv_pulse[0], piv_pulse[1] + 0.02, piv_pulse[2] + 0.03), mat_role="mat_glow_cyan"),
    ]
    anim_parts.append(ce.AnimatedPartSpec(name="pulse", objects=ripple_objs, pivot_bl=piv_pulse, mj_joint=None))

    vz = 0.80 if level == 1 else (0.82 if level == 2 else 0.84)
    static_objs.append(cm.make_cylinder("wp_vlv_body", 0.082, 0.072, 0.15, segments=8, center=(pan_bl_x, pan_bl_y - 0.04, vz), bevel=0.0, mat_role="mat_copper"))
    static_objs.append(cm.make_cylinder("wp_vlv_stem", 0.045, 0.045, 0.18, segments=6, center=(pan_bl_x + 0.11, pan_bl_y - 0.04, vz), rot_euler=(0.0, math.pi / 2, 0.0), bevel=0.0, mat_role="mat_dark_steel"))
    add_handwheel(static_objs, "wp_vlv", (pan_bl_x + 0.20, pan_bl_y - 0.04, vz), 0.11, axis="X", wheel_mat="mat_hull_red")

    wt_y = 0.52 if level == 1 else 0.54
    wt_x = 0.14 if level == 1 else (0.16 if level == 2 else 0.18)
    wt_h = {1: 0.44, 2: 0.52, 3: 0.56}[level]
    wt_r = {1: 0.135, 2: 0.145, 3: 0.15}[level]
    static_objs.append(cm.make_cylinder("wp_wt_b", wt_r, wt_r * 0.96, wt_h, segments=10, center=(wt_x, wt_y, 0.42 + 0.5 * wt_h), bevel=0.0, mat_role="mat_rust_iron"))
    static_objs.append(cm.make_cylinder("wp_wt_cap", wt_r + 0.01, wt_r + 0.01, 0.05, segments=10, center=(wt_x, wt_y, 0.42 + wt_h + 0.025), bevel=0.0, mat_role="mat_dark_steel"))
    static_objs.append(cm.make_cylinder("wp_wt_top", 0.062, 0.062, 0.07, segments=8, center=(wt_x, wt_y, 0.42 + wt_h + 0.08), bevel=0.0, mat_role="mat_brass"))
    for t in (0.25, 0.72):
        static_objs.append(cm.make_torus(f"wp_wt_hp_{t}", wt_r + 0.008, 0.015, major_seg=10, minor_seg=4, center=(wt_x, wt_y, 0.42 + wt_h * t), mat_role="mat_dark_steel"))
    static_objs.append(cm.make_cylinder("wp_spigot_h", 0.022, 0.022, 0.10, segments=6, center=(wt_x, wt_y + wt_r + 0.04, 0.50), rot_euler=(math.pi / 2, 0.0, 0.0), bevel=0.0, mat_role="mat_brass"))
    static_objs.append(cm.make_cylinder("wp_spigot_v", 0.025, 0.025, 0.08, segments=6, center=(wt_x, wt_y + wt_r + 0.08, 0.46), bevel=0.0, mat_role="mat_brass"))

    if level == 1:
        bx, by = -0.18, 0.22
        static_objs.append(cm.make_cylinder("wp_bl_foot", 0.29, 0.33, 0.10, segments=12, center=(bx, by, 0.45), bevel=0.0, mat_role="mat_dark_steel"))
        static_objs.append(cm.make_cylinder("wp_bl_body", 0.315, 0.30, 0.62, segments=12, center=(bx, by, 0.81), bevel=0.0, mat_role="mat_steel"))
        static_objs.append(cm.make_cylinder("wp_bl_band", 0.318, 0.318, 0.18, segments=12, center=(bx, by, 0.62), bevel=0.0, mat_role="mat_rust_iron"))
        static_objs.append(cm.make_torus("wp_bl_fl1", 0.316, 0.024, major_seg=12, minor_seg=4, center=(bx, by, 0.86), mat_role="mat_steel"))
        static_objs.append(cm.make_cylinder("wp_bl_cone", 0.16, 0.30, 0.14, segments=12, center=(bx, by, 1.16), bevel=0.0, mat_role="mat_rust_iron"))
        static_objs.append(cm.make_cylinder("wp_bl_neck", 0.10, 0.115, 0.12, segments=8, center=(bx, by, 1.26), bevel=0.0, mat_role="mat_copper"))
        static_objs.append(cm.make_cylinder("wp_fun_cone", 0.12, 0.30, 0.34, segments=12, center=(bx, by, 1.48), bevel=0.0, mat_role="mat_steel"))
        static_objs.append(cm.make_torus("wp_fun_rim", 0.30, 0.028, major_seg=12, minor_seg=4, center=(bx, by, 1.645), mat_role="mat_steel"))
        static_objs.append(cm.make_cylinder("wp_fun_pool", 0.26, 0.26, 0.016, segments=10, center=(bx, by, 1.62), bevel=0.0, mat_role="mat_glow_cyan"))
        add_gauge(static_objs, "wp_g1", (bx + 0.31, by - 0.02, 1.00), 0.085, facing="+X")
        anim_parts.append(_add_wp_drum_and_cradle(static_objs, -0.22, 0.72, 0.24, 0.20, 0.38))
        static_objs.extend(make_swept_tube_poly("wp_p1a", [(-0.12, 0.06, 1.24), (-0.02, -0.10, 1.24), (0.14, -0.24, 1.12), (0.26, -0.24, 1.04)], 0.042, subdivs_per_seg=2, radial_segs=6, mat_role="mat_pipe_cyan", flange_ends=True))
        static_objs.extend(make_swept_tube_poly("wp_p1b", [(0.02, -0.24, 0.86), (0.20, -0.22, 0.70), (0.32, -0.02, 0.62), (0.38, 0.18, 0.72)], 0.038, subdivs_per_seg=2, radial_segs=6, mat_role="mat_pipe_cyan"))
        static_objs.extend(make_swept_tube_poly("wp_p1c", [(0.38, 0.28, 0.72), (0.37, 0.28, 0.56)], 0.026, subdivs_per_seg=2, radial_segs=6, mat_role="mat_pipe_cyan"))

    elif level == 2:
        bx, by = -0.18, 0.22
        for dx in (-0.25, 0.25):
            for dy in (-0.25, 0.25):
                static_objs.append(add_box(f"wp_leg_{dx}_{dy}", (0.065, 0.065, 0.36), center=(bx + dx, by + dy, 0.575), mat_role="mat_dark_steel"))
        static_objs.append(add_box("wp_plat", (0.64, 0.68, 0.06), center=(bx, by, 0.78), bevel=0.005, mat_role="mat_steel"))
        static_objs.append(cm.make_cylinder("wp_bl_body", 0.315, 0.30, 0.72, segments=12, center=(bx, by, 1.16), bevel=0.0, mat_role="mat_steel"))
        static_objs.append(cm.make_cylinder("wp_bl_band", 0.318, 0.318, 0.20, segments=12, center=(bx, by, 0.96), bevel=0.0, mat_role="mat_rust_iron"))
        static_objs.append(cm.make_torus("wp_bl_fl", 0.318, 0.030, major_seg=12, minor_seg=4, center=(bx, by, 1.20), mat_role="mat_steel"))
        static_objs.append(cm.make_cylinder("wp_bl_cone", 0.16, 0.30, 0.14, segments=12, center=(bx, by, 1.58), bevel=0.0, mat_role="mat_rust_iron"))
        static_objs.append(cm.make_cylinder("wp_bl_neck", 0.10, 0.115, 0.12, segments=8, center=(bx, by, 1.68), bevel=0.0, mat_role="mat_copper"))
        static_objs.append(cm.make_cylinder("wp_fun_cone", 0.13, 0.31, 0.36, segments=12, center=(bx, by, 1.90), bevel=0.0, mat_role="mat_steel"))
        static_objs.append(cm.make_torus("wp_fun_rim", 0.31, 0.028, major_seg=12, minor_seg=4, center=(bx, by, 2.075), mat_role="mat_steel"))
        static_objs.append(cm.make_cylinder("wp_fun_pool", 0.27, 0.27, 0.016, segments=10, center=(bx, by, 2.05), bevel=0.0, mat_role="mat_glow_cyan"))
        static_objs.append(add_box("wp_ctrl", (0.06, 0.42, 0.30), center=(0.13, 0.20, 1.42), bevel=0.004, mat_role="mat_steel"))
        add_gauge(static_objs, "wp_g2a", (0.18, 0.10, 1.46), 0.075, facing="+X")
        add_gauge(static_objs, "wp_g2b", (0.18, 0.29, 1.42), 0.075, facing="+X")

        cx_c, cy_c = -0.34, -0.46
        static_objs.append(add_box("wp_cc_pad", (0.34, 0.34, 0.09), center=(cx_c, cy_c, 0.44), mat_role="mat_steel"))
        static_objs.append(cm.make_cylinder("wp_cc_gl", 0.16, 0.16, 0.86, segments=10, center=(cx_c, cy_c, 0.92), bevel=0.0, mat_role="mat_glass_cyan"))
        static_objs.append(cm.make_cylinder("wp_cc_in", 0.11, 0.11, 0.78, segments=8, center=(cx_c, cy_c, 0.92), bevel=0.0, mat_role="mat_glow_cyan"))
        static_objs.append(cm.make_cylinder("wp_cc_top", 0.18, 0.18, 0.09, segments=10, center=(cx_c, cy_c, 1.40), bevel=0.0, mat_role="mat_brass"))
        static_objs.append(cm.make_cylinder("wp_cc_bot", 0.18, 0.18, 0.09, segments=10, center=(cx_c, cy_c, 0.47), bevel=0.0, mat_role="mat_brass"))
        for cz in (0.68, 0.92, 1.16):
            static_objs.append(cm.make_torus(f"wp_cc_r_{cz}", 0.166, 0.017, major_seg=10, minor_seg=4, center=(cx_c, cy_c, cz), mat_role="mat_brass"))

        static_objs.extend(make_swept_tube_poly("wp_p2_cu", [(-0.18, 0.10, 1.74), (-0.24, -0.14, 1.80), (-0.32, -0.42, 1.64), (cx_c, cy_c, 1.45)], 0.042, subdivs_per_seg=2, radial_segs=6, mat_role="mat_copper", flange_ends=True))
        anim_parts.append(_add_wp_drum_and_cradle(static_objs, -0.22, 0.74, 0.22, 0.21, 0.40))
        static_objs.extend(make_swept_tube_poly("wp_p2_a", [(-0.12, 0.06, 1.26), (-0.02, -0.10, 1.26), (0.14, -0.24, 1.14), (0.26, -0.24, 1.06)], 0.042, subdivs_per_seg=2, radial_segs=6, mat_role="mat_pipe_cyan"))
        static_objs.extend(make_swept_tube_poly("wp_p2_b", [(0.02, -0.24, 0.88), (0.20, -0.22, 0.72), (0.34, -0.02, 0.64), (0.38, 0.20, 0.74)], 0.038, subdivs_per_seg=2, radial_segs=6, mat_role="mat_pipe_cyan"))

    else:
        bx, by = -0.20, 0.22
        static_objs.append(cm.make_cylinder("wp_t3_base", 0.39, 0.36, 0.14, segments=12, center=(bx, by, 0.46), bevel=0.0, mat_role="mat_dark_steel"))
        static_objs.append(cm.make_cylinder("wp_t3_body", 0.335, 0.32, 1.50, segments=12, center=(bx, by, 1.28), bevel=0.0, mat_role="mat_steel"))
        static_objs.append(cm.make_cylinder("wp_t3_band", 0.338, 0.338, 0.22, segments=12, center=(bx, by, 1.00), bevel=0.0, mat_role="mat_rust_iron"))
        for fz in (0.72, 1.42, 2.00):
            static_objs.append(cm.make_cylinder(f"wp_t3_fl_{fz}", 0.35, 0.35, 0.08, segments=12, center=(bx, by, fz), bevel=0.0, mat_role="mat_brass"))
        for gz in (1.07, 1.71):
            static_objs.append(cm.make_torus(f"wp_t3_gl_{gz}", 0.33, 0.032, major_seg=12, minor_seg=4, center=(bx, by, gz), mat_role="mat_glow_cyan"))
        static_objs.append(cm.make_cylinder("wp_t3_cone", 0.17, 0.32, 0.16, segments=12, center=(bx, by, 2.12), bevel=0.0, mat_role="mat_rust_iron"))
        static_objs.append(cm.make_cylinder("wp_t3_fun", 0.14, 0.33, 0.38, segments=12, center=(bx, by, 2.39), bevel=0.0, mat_role="mat_steel"))
        static_objs.append(cm.make_torus("wp_t3_rim", 0.33, 0.030, major_seg=12, minor_seg=4, center=(bx, by, 2.575), mat_role="mat_brass"))
        static_objs.append(cm.make_cylinder("wp_t3_pool", 0.29, 0.29, 0.016, segments=10, center=(bx, by, 2.55), bevel=0.0, mat_role="mat_glow_cyan"))
        static_objs.append(cm.make_cylinder("wp_t3_vent", 0.085, 0.085, 0.34, segments=8, center=(bx, by, 2.86), bevel=0.0, mat_role="mat_brass"))
        static_objs.append(cm.make_uv_sphere("wp_t3_orb", 0.075, segments=6, rings=5, center=(bx, by, 3.09), mat_role="mat_glow_yellow"))

        static_objs.append(add_box("wp_cw_f", (0.14, 0.88, 0.05), center=(0.34, 0.22, 1.62), mat_role="mat_steel"))
        static_objs.append(add_box("wp_cw_s", (0.48, 0.14, 0.05), center=(0.12, -0.18, 1.62), mat_role="mat_steel"))
        for i in range(4):
            static_objs.append(add_box(f"wp_cwp_{i}", (0.04, 0.04, 0.24), center=(0.38, -0.16 + i * 0.23, 1.76), mat_role="mat_dark_steel"))
        static_objs.append(add_box("wp_cwr_f", (0.035, 0.90, 0.035), center=(0.38, 0.22, 1.88), mat_role="mat_dark_steel"))
        static_objs.append(add_box("wp_cwr_s", (0.48, 0.035, 0.035), center=(0.12, -0.18, 1.88), mat_role="mat_dark_steel"))

        static_objs.append(add_box("wp_ctrl3", (0.07, 0.48, 0.34), center=(0.13, 0.20, 1.66), bevel=0.004, mat_role="mat_steel"))
        add_gauge(static_objs, "wp_g3a", (0.18, 0.06, 1.70), 0.075, facing="+X")
        add_gauge(static_objs, "wp_g3b", (0.18, 0.26, 1.70), 0.075, facing="+X")
        add_gauge(static_objs, "wp_g3c", (0.18, 0.16, 1.50), 0.075, facing="+X")

        for tag, cx_c, cy_c, cz_c, ch in (("a", -0.30, -0.48, 0.90, 1.00), ("b", 0.40, -0.42, 1.02, 0.74)):
            static_objs.append(cm.make_cylinder(f"wp_c3_{tag}_gl", 0.15, 0.15, ch, segments=10, center=(cx_c, cy_c, cz_c), bevel=0.0, mat_role="mat_glass_cyan"))
            static_objs.append(cm.make_cylinder(f"wp_c3_{tag}_in", 0.10, 0.10, ch * 0.90, segments=8, center=(cx_c, cy_c, cz_c), bevel=0.0, mat_role="mat_glow_cyan"))
            static_objs.append(cm.make_cylinder(f"wp_c3_{tag}_t", 0.17, 0.17, 0.09, segments=10, center=(cx_c, cy_c, cz_c + 0.5 * ch + 0.045), bevel=0.0, mat_role="mat_brass"))
            static_objs.append(cm.make_cylinder(f"wp_c3_{tag}_b", 0.17, 0.17, 0.09, segments=10, center=(cx_c, cy_c, cz_c - 0.5 * ch - 0.045), bevel=0.0, mat_role="mat_brass"))

        static_objs.extend(make_swept_tube_poly("wp_p3_cu", [(-0.14, 0.06, 1.90), (-0.16, -0.16, 1.86), (-0.24, -0.40, 1.66), (-0.30, -0.48, 1.48)], 0.044, subdivs_per_seg=2, radial_segs=6, mat_role="mat_copper", flange_ends=True))
        anim_parts.append(_add_wp_drum_and_cradle(static_objs, -0.24, 0.76, 0.20, 0.22, 0.40))
        static_objs.extend(make_swept_tube_poly("wp_p3_a", [(-0.02, -0.24, 0.90), (0.18, -0.26, 0.74), (0.34, -0.04, 0.66), (0.38, 0.20, 0.76)], 0.038, subdivs_per_seg=2, radial_segs=6, mat_role="mat_pipe_cyan"))
        static_objs.extend(make_swept_tube_poly("wp_p3_b", [(0.42, -0.42, 1.46), (0.48, -0.20, 1.56), (0.44, 0.10, 1.54)], 0.034, subdivs_per_seg=2, radial_segs=6, mat_role="mat_pipe_cyan"))

    lv_half = (0.84, 0.81) if level == 1 else (0.84, 0.82)
    z_top = {1: 1.72, 2: 2.14, 3: 3.20}[level]
    upper_hulls = [
        ce.UpperHullSpec("wp_main_col", ((-0.62, -0.68, 0.38), (0.64, 0.78, min(1.55, z_top)))),
        ce.UpperHullSpec("wp_top_col", ((-0.60, -0.68, 1.45), (0.58, 0.62, z_top))),
    ]

    return ce.AssetDescriptor(
        asset_id=f"water_purifier_lv{level}",
        asset_key=f"water_purifier:lv{level}",
        static_objects=static_objs,
        animated_parts=anim_parts,
        base_half_xy_mj=lv_half,
        base_height_z_mj=0.28,
        upper_hulls=upper_hulls,
        total_mass_kg=260.0 + level * 110.0,
    )


# ---------------------------------------------------------------------------
# 5. SEA PURIFIER (Lv1..3)
# ---------------------------------------------------------------------------

def _add_ro_column(static_objs: list[bpy.types.Object], prefix: str, x_gl: float, z_gl: float, bot_z: float, h: float, r: float) -> None:
    cx, cy = z_gl, x_gl
    static_objs.append(add_box(f"{prefix}_foot", (r * 2.35, r * 2.35, 0.095), center=(cx, cy, bot_z + 0.05), mat_role="mat_dark_steel"))
    static_objs.append(cm.make_cylinder(f"{prefix}_cyl", r, r, h, segments=12, center=(cx, cy, bot_z + 0.5 * h), bevel=0.0, mat_role="mat_barrel_blue"))
    for t in (0.16, 0.54, 0.86):
        static_objs.append(cm.make_torus(f"{prefix}_band_{t}", r + 0.012, 0.020, major_seg=10, minor_seg=4, center=(cx, cy, bot_z + h * t), mat_role="mat_steel"))
    static_objs.append(cm.make_uv_sphere(f"{prefix}_dome", r, segments=10, rings=6, center=(cx, cy, bot_z + h), scale=(1.0, 1.0, 0.62), mat_role="mat_barrel_blue"))
    static_objs.append(cm.make_cylinder(f"{prefix}_nip", r * 0.26, r * 0.26, 0.08, segments=6, center=(cx, cy, bot_z + h + r * 0.60), bevel=0.0, mat_role="mat_steel"))


def build_sea_purifier(level: int) -> ce.AssetDescriptor:
    assert level in (1, 2, 3)
    static_objs: list[bpy.types.Object] = []
    cm.add_standard_facility_base(static_objs)
    anim_parts: list[ce.AnimatedPartSpec] = []

    skid_y = {1: 1.30, 2: 1.36, 3: 1.44}[level]
    skid_x = {1: 1.00, 2: 1.04, 3: 1.08}[level]
    skid_cx = -0.04 if level == 1 else -0.06
    static_objs.append(add_box("sp_cream", (skid_x, skid_y, 0.12), center=(skid_cx, 0.0, 0.42), bevel=0.006, mat_role="mat_canvas"))
    static_objs.append(add_box("sp_navy", (skid_x + 0.06, skid_y + 0.06, 0.09), center=(skid_cx, 0.0, 0.51), bevel=0.006, mat_role="mat_steel_blue"))

    if level == 1:
        _add_ro_column(static_objs, "sp_c0", -0.44, 0.10, 0.56, 0.66, 0.185)
        _add_ro_column(static_objs, "sp_c1", -0.06, -0.22, 0.56, 0.94, 0.185)
        static_objs.extend(make_swept_tube_poly("sp_p1_top", [(-0.22, -0.06, 1.70), (-0.16, -0.10, 1.85), (-0.02, -0.34, 1.85), (0.10, -0.44, 1.66)], 0.044, subdivs_per_seg=2, radial_segs=6, mat_role="mat_pipe_cyan", flange_ends=True))
        static_objs.extend(make_swept_tube_poly("sp_p1_mid", [(0.24, -0.44, 1.06), (0.34, -0.42, 0.98), (0.34, -0.24, 0.92), (0.30, -0.06, 0.94)], 0.038, subdivs_per_seg=2, radial_segs=6, mat_role="mat_pipe_cyan"))
    elif level == 2:
        _add_ro_column(static_objs, "sp_c0", -0.46, -0.34, 0.56, 0.60, 0.165)
        _add_ro_column(static_objs, "sp_c1", -0.44, 0.14, 0.56, 0.84, 0.185)
        _add_ro_column(static_objs, "sp_c2", -0.04, -0.24, 0.56, 1.18, 0.185)
        static_objs.extend(make_swept_tube_poly("sp_p2_top", [(-0.24, -0.04, 1.94), (-0.18, -0.12, 2.10), (-0.02, -0.38, 2.10), (0.14, -0.44, 1.88)], 0.044, subdivs_per_seg=2, radial_segs=6, mat_role="mat_pipe_cyan", flange_ends=True))
        static_objs.extend(make_swept_tube_poly("sp_p2_mid", [(0.30, -0.44, 1.02), (0.40, -0.42, 0.98), (0.40, -0.24, 0.96), (0.34, -0.04, 0.98)], 0.038, subdivs_per_seg=2, radial_segs=6, mat_role="mat_pipe_cyan"))
    else:
        _add_ro_column(static_objs, "sp_c0", -0.48, -0.32, 0.56, 0.66, 0.165)
        _add_ro_column(static_objs, "sp_c1", -0.46, 0.16, 0.56, 1.02, 0.185)
        _add_ro_column(static_objs, "sp_c2", -0.02, -0.24, 0.56, 1.46, 0.185)
        static_objs.append(cm.make_cylinder("sp_top_drum", 0.24, 0.24, 0.30, segments=12, center=(-0.24, -0.02, 2.44), bevel=0.0, mat_role="mat_barrel_blue"))
        for hz in (2.32, 2.56):
            static_objs.append(cm.make_torus(f"sp_td_h_{hz}", 0.245, 0.020, major_seg=10, minor_seg=4, center=(-0.24, -0.02, hz), mat_role="mat_steel"))
        static_objs.append(cm.make_cylinder("sp_td_post", 0.075, 0.075, 0.22, segments=6, center=(-0.24, -0.02, 2.68), bevel=0.0, mat_role="mat_steel"))
        static_objs.append(cm.make_uv_sphere("sp_td_orb", 0.07, segments=6, rings=5, center=(-0.24, -0.02, 2.82), mat_role="mat_glow_yellow"))
        static_objs.extend(make_swept_tube_poly("sp_p3_top", [(-0.24, -0.02, 2.22), (-0.20, -0.10, 2.38), (-0.02, -0.40, 2.38), (0.16, -0.46, 2.08)], 0.046, subdivs_per_seg=2, radial_segs=6, mat_role="mat_pipe_cyan", flange_ends=True))

    cab_y = {1: 0.26, 2: 0.28, 3: 0.30}[level]
    cab_h = {1: 0.52, 2: 0.62, 3: 0.72}[level]
    cab_z = 0.52 + 0.5 * cab_h
    static_objs.append(add_box("sp_cab", (0.38, 0.44, cab_h), center=(0.30, cab_y, cab_z), bevel=0.008, mat_role="mat_orange_float"))
    static_objs.append(add_box("sp_cab_cap", (0.42, 0.48, 0.05), center=(0.30, cab_y, 0.54 + cab_h), mat_role="mat_rust_iron"))
    for i in range(4 + level):
        static_objs.append(add_box(f"sp_louv_{i}", (0.26, 0.025, 0.028), center=(0.30, cab_y - 0.225, 0.66 + i * 0.075), mat_role="mat_rust_iron"))
    g_z = cab_z + 0.06
    add_gauge(static_objs, "sp_cg_l", (0.49, cab_y - 0.07, g_z), 0.052, facing="+X", bezel_mat="mat_dark_steel")
    add_gauge(static_objs, "sp_cg_r", (0.49, cab_y + 0.07, g_z), 0.052, facing="+X", bezel_mat="mat_dark_steel")
    for role, dy, lname in (("mat_port_red", -0.08, "lr"), ("mat_glow_cyan", 0.0, "lc"), ("mat_port_yellow", 0.08, "ly")):
        static_objs.append(add_box(f"sp_{lname}", (0.025, 0.042, 0.042), center=(0.50, cab_y + dy, g_z - 0.11), mat_role=role))

    px_gl, py_gl, pz_gl = {1: (-0.12, 0.54, 0.50), 2: (-0.10, 0.56, 0.52), 3: (-0.08, 0.58, 0.54)}[level]
    px, py, pz = gl_to_bl(px_gl, py_gl, pz_gl)
    static_objs.append(add_box("sp_pmp_foot", (0.24, 0.34, 0.10), center=(px, py, pz - 0.20), mat_role="mat_dark_steel"))
    static_objs.append(cm.make_torus("sp_vol_f", 0.175, 0.030, major_seg=12, minor_seg=4, center=(px + 0.04, py, pz), rot_euler=(0.0, math.pi / 2, 0.0), mat_role="mat_dark_steel"))
    static_objs.append(cm.make_torus("sp_vol_b", 0.175, 0.030, major_seg=12, minor_seg=4, center=(px - 0.11, py, pz), rot_euler=(0.0, math.pi / 2, 0.0), mat_role="mat_dark_steel"))
    static_objs.append(cm.make_cylinder("sp_pmp_cap", 0.17, 0.17, 0.04, segments=10, center=(px + 0.15, py, pz), rot_euler=(0.0, math.pi / 2, 0.0), bevel=0.0, mat_role="mat_brass"))

    imp_objs: list[bpy.types.Object] = [
        cm.make_cylinder("sp_imp_plate", 0.14, 0.14, 0.025, segments=10, center=(px - 0.05, py, pz), rot_euler=(0.0, math.pi / 2, 0.0), bevel=0.0, mat_role="mat_dark_steel"),
        cm.make_cylinder("sp_imp_hub", 0.05, 0.05, 0.11, segments=8, center=(px + 0.02, py, pz), rot_euler=(0.0, math.pi / 2, 0.0), bevel=0.0, mat_role="mat_brass"),
    ]
    for i in range(6):
        a = (i / 6) * math.tau
        imp_objs.append(add_box(f"sp_imp_b_{i}", (0.09, 0.042, 0.07), center=(px, py + math.cos(a) * 0.085, pz + math.sin(a) * 0.085), rot_euler=(-a, 0.0, 0.0), mat_role="mat_brass"))
    anim_parts.append(
        ce.AnimatedPartSpec(
            name="spinner",
            objects=imp_objs,
            pivot_bl=(px, py, pz),
            mount_rot_euler_gl=(math.pi / 2, 0.0, 0.0),
            mj_joint={"type": "hinge", "axis": (1, 0, 0), "range": (-math.pi, math.pi), "damping": 0.25, "armature": 0.01, "mass_kg": 3.0},
        )
    )

    vx_bl, vy_bl = (0.52, 0.26) if level == 1 else ((0.54, 0.28) if level == 2 else (0.56, 0.30))
    vz_bl = 0.46 + (level - 1) * 0.02
    static_objs.append(cm.make_cylinder("sp_vlv_b", 0.085, 0.078, 0.18, segments=8, center=(vx_bl, vy_bl, vz_bl), bevel=0.0, mat_role="mat_copper"))
    static_objs.append(cm.make_cylinder("sp_vlv_s", 0.048, 0.048, 0.16, segments=6, center=(vx_bl + 0.11, vy_bl, vz_bl), rot_euler=(0.0, math.pi / 2, 0.0), bevel=0.0, mat_role="mat_brass"))
    add_handwheel(static_objs, "sp_vlv_w", (vx_bl + 0.20, vy_bl, vz_bl), 0.11, axis="X", wheel_mat="mat_copper")

    tk_x = -0.12 if level < 3 else -0.14
    tk_y = 0.62 if level < 3 else 0.64
    static_objs.append(add_box("sp_tk_base", (0.46, 0.46, 0.05), center=(tk_x, tk_y, 0.52), mat_role="mat_dark_steel"))
    static_objs.append(add_box("sp_tk_glass", (0.42, 0.42, 0.42), center=(tk_x, tk_y, 0.74), mat_role="mat_glass_cyan"))
    static_objs.append(add_box("sp_tk_water", (0.35, 0.35, 0.34), center=(tk_x, tk_y, 0.72), mat_role="mat_glow_cyan"))
    for ex in (-0.20, 0.20):
        for ey in (-0.20, 0.20):
            static_objs.append(add_box(f"sp_tk_post_{ex}_{ey}", (0.04, 0.04, 0.44), center=(tk_x + ex, tk_y + ey, 0.74), mat_role="mat_dark_steel"))

    bub_piv = (tk_x, tk_y, 0.74)
    bub_objs = []
    for idx, (dx, dy, dz, rr) in enumerate(((-0.06, -0.07, 0.08, 0.042), (0.05, 0.05, 0.02, 0.032), (-0.02, 0.02, -0.08, 0.036))):
        bub_objs.append(cm.make_uv_sphere(f"sp_bub_{idx}", rr, segments=6, rings=4, center=(bub_piv[0] + dx, bub_piv[1] + dy, bub_piv[2] + dz), mat_role="mat_ceramic_white"))
    anim_parts.append(ce.AnimatedPartSpec(name="pulse", objects=bub_objs, pivot_bl=bub_piv, mj_joint=None))

    lv_half = {1: (0.88, 0.94), 2: (0.92, 0.98), 3: (0.96, 1.02)}[level]
    z_top = {1: 1.92, 2: 2.18, 3: 2.90}[level]
    upper_hulls = [
        ce.UpperHullSpec("sp_skid_col", ((-0.74, -0.78, 0.38), (0.76, 0.88, 1.38))),
        ce.UpperHullSpec("sp_cols_col", ((-0.58, -0.68, 1.32), (0.40, 0.24, z_top))),
    ]

    return ce.AssetDescriptor(
        asset_id=f"sea_purifier_lv{level}",
        asset_key=f"sea_purifier:lv{level}",
        static_objects=static_objs,
        animated_parts=anim_parts,
        base_half_xy_mj=lv_half,
        base_height_z_mj=0.28,
        upper_hulls=upper_hulls,
        total_mass_kg=310.0 + level * 120.0,
    )


# ---------------------------------------------------------------------------
# 6. RESPAWN BEACON (Lv1..3)
# ---------------------------------------------------------------------------

def _add_eel_tank(
    static_objs: list[bpy.types.Object],
    prefix: str,
    x_gl: float,
    z_gl: float,
    r: float,
    h: float,
    bot_z: float,
    is_core: bool,
) -> ce.AnimatedPartSpec | None:
    cx, cy = z_gl, x_gl
    cz = bot_z + 0.5 * h
    static_objs.append(cm.make_cylinder(f"{prefix}_glass", r, r, h, segments=10, center=(cx, cy, cz), bevel=0.0, mat_role="mat_glass_cyan"))
    static_objs.append(cm.make_cylinder(f"{prefix}_cap_t", r * 1.08, r * 0.86, h * 0.15, segments=10, center=(cx, cy, bot_z + h + h * 0.075), bevel=0.0, mat_role="mat_brass"))
    static_objs.append(cm.make_cylinder(f"{prefix}_cap_b", r * 1.08, r * 1.08, h * 0.08, segments=10, center=(cx, cy, bot_z - h * 0.04), bevel=0.0, mat_role="mat_brass"))
    for t in (0.06, 0.94):
        static_objs.append(cm.make_torus(f"{prefix}_hp_{t}", r * 1.04, r * 0.11, major_seg=10, minor_seg=4, center=(cx, cy, bot_z + h * t), mat_role="mat_copper"))

    eel_pts = [
        (cx, cy - r * 0.52, cz - r * 0.22, r * 0.07),
        (cx + r * 0.24, cy - r * 0.18, cz + r * 0.30, r * 0.13),
        (cx - r * 0.18, cy + r * 0.30, cz + r * 0.14, r * 0.14),
        (cx + r * 0.18, cy + r * 0.52, cz - r * 0.30, r * 0.10),
    ]
    static_objs.extend(make_swept_tube_poly(f"{prefix}_eel", eel_pts, subdivs_per_seg=2, radial_segs=6, mat_role="mat_eel_skin"))
    static_objs.append(cm.make_uv_sphere(f"{prefix}_eelh", r * 0.18, segments=6, rings=4, center=(cx, cy - r * 0.52, cz - r * 0.22), mat_role="mat_eel_skin"))

    static_objs.append(cm.make_cylinder(f"{prefix}_vs", r * 0.12, r * 0.12, h * 0.12, segments=6, center=(cx, cy, bot_z + h * 1.22), bevel=0.0, mat_role="mat_brass"))
    add_handwheel(static_objs, f"{prefix}_vw", (cx, cy, bot_z + h * 1.30), r * 0.25, axis="Z", wheel_mat="mat_brass")

    core_obj = cm.make_cylinder(f"{prefix}_core", r * 0.34, r * 0.34, h * 0.78, segments=8, center=(cx, cy, cz), bevel=0.0, mat_role="mat_glow_cyan")
    if is_core:
        return ce.AnimatedPartSpec(name="pulse", objects=[core_obj], pivot_bl=(cx, cy, cz), mj_joint=None)
    static_objs.append(core_obj)
    return None


def build_respawn_beacon(level: int) -> ce.AssetDescriptor:
    assert level in (1, 2, 3)
    static_objs: list[bpy.types.Object] = []
    cm.add_standard_facility_base(static_objs)
    anim_parts: list[ce.AnimatedPartSpec] = []

    deck_z = 0.40
    lamp_z = {1: 1.95, 2: 2.12, 3: 2.26}[level]
    col_x = -0.12
    col_top = lamp_z - 0.46
    col_h = col_top - deck_z

    static_objs.append(cm.make_cylinder("rb_col", 0.15, 0.14, col_h, segments=10, center=(col_x, 0.0, deck_z + 0.5 * col_h), bevel=0.0, mat_role="mat_steel"))
    static_objs.append(cm.make_cylinder("rb_cbase", 0.185, 0.185, 0.08, segments=10, center=(col_x, 0.0, deck_z + 0.04), bevel=0.0, mat_role="mat_brass"))
    static_objs.append(cm.make_cylinder("rb_cmid", 0.165, 0.165, 0.07, segments=10, center=(col_x, 0.0, deck_z + col_h * 0.45), bevel=0.0, mat_role="mat_brass"))
    static_objs.append(cm.make_cylinder("rb_ctop", 0.185, 0.215, 0.22, segments=10, center=(col_x, 0.0, col_top - 0.04), bevel=0.0, mat_role="mat_steel"))
    static_objs.append(cm.make_cylinder("rb_ctrim", 0.23, 0.23, 0.05, segments=10, center=(col_x, 0.0, col_top + 0.08), bevel=0.0, mat_role="mat_brass"))

    static_objs.append(cm.make_cylinder("rb_bneck", 0.08, 0.07, 0.16, segments=8, center=(col_x, 0.0, col_top + 0.08), bevel=0.0, mat_role="mat_brass"))
    static_objs.append(cm.make_cylinder("rb_bcup", 0.12, 0.145, 0.18, segments=8, center=(col_x, 0.0, lamp_z - 0.22), bevel=0.0, mat_role="mat_brass"))
    static_objs.append(cm.make_uv_sphere("rb_beacon", 0.155, segments=8, rings=6, center=(col_x, 0.0, lamp_z), mat_role="mat_glow_yellow"))
    for i in range(4):
        a = (i / 4) * math.tau + 0.4
        static_objs.append(add_box(f"rb_cage_{i}", (0.022, 0.022, 0.30), center=(col_x + math.cos(a) * 0.16, math.sin(a) * 0.16, lamp_z), mat_role="mat_brass"))
    static_objs.append(cm.make_torus("rb_cring_t", 0.16, 0.018, major_seg=8, minor_seg=4, center=(col_x, 0.0, lamp_z + 0.14), mat_role="mat_brass"))
    static_objs.append(cm.make_cone("rb_spire", 0.06, 0.12, segments=6, center=(col_x, 0.0, lamp_z + 0.26), mat_role="mat_brass"))

    for sy in (-0.12, 0.12):
        static_objs.append(add_box(f"rb_ls_{sy}", (0.032, 0.032, col_h * 0.78), center=(col_x - 0.17, sy, deck_z + col_h * 0.40), mat_role="mat_brass"))
    for i in range(4):
        static_objs.append(add_box(f"rb_lr_{i}", (0.026, 0.25, 0.026), center=(col_x - 0.17, 0.0, deck_z + 0.24 + i * 0.24), mat_role="mat_brass"))

    for sy in (-1, 1):
        static_objs.append(cm.make_cylinder(f"rb_vm_{sy}", 0.048, 0.048, 0.24, segments=6, center=(col_x, sy * 0.17, deck_z + 0.16), rot_euler=(math.pi / 2, 0.0, 0.0), bevel=0.0, mat_role="mat_brass"))
        static_objs.append(cm.make_torus(f"rb_vw_{sy}", 0.072, 0.018, major_seg=8, minor_seg=4, center=(col_x, sy * 0.29, deck_z + 0.16), rot_euler=(math.pi / 2, 0.0, 0.0), mat_role="mat_brass"))

    if level == 1:
        p = _add_eel_tank(static_objs, "rb_tf", 0.0, 0.34, 0.21, 0.56, deck_z + 0.12, True)
        if p:
            anim_parts.append(p)
    else:
        fz = 0.36 if level == 2 else 0.38
        p = _add_eel_tank(static_objs, "rb_tf", 0.0, fz, 0.215, 0.56, deck_z + 0.10, True)
        if p:
            anim_parts.append(p)
        sx = 0.38 if level == 2 else 0.40
        sz = -0.30 if level == 2 else -0.32
        r_s = 0.185 if level == 2 else 0.20
        h_s = 0.58 if level == 2 else 0.64
        _add_eel_tank(static_objs, "rb_tl", -sx, sz, r_s, h_s, deck_z + 0.15, False)
        _add_eel_tank(static_objs, "rb_tr", sx, sz, r_s, h_s, deck_z + 0.15, False)

        feed_z = deck_z + 0.62
        for s in (-1, 1):
            static_objs.extend(make_swept_tube_poly(f"rb_feed_{s}", [(col_x, s * 0.12, feed_z + 0.16), (col_x - 0.04, s * 0.24, feed_z + 0.22), (sz, s * sx, feed_z + 0.12), (sz, s * sx, feed_z - 0.02)], 0.026, subdivs_per_seg=2, radial_segs=6, mat_role="mat_brass"))
        add_gauge(static_objs, "rb_gl", (-0.34, -0.56, deck_z + 0.24), 0.072, facing="+X")
        add_gauge(static_objs, "rb_gr", (-0.14, 0.56, deck_z + 0.34), 0.072, facing="+X")

    static_objs.extend(make_swept_tube_poly("rb_cab", [(0.50, -0.42, deck_z + 0.025), (0.54, -0.10, deck_z + 0.025), (0.48, 0.24, deck_z + 0.025), (0.22, 0.44, deck_z + 0.025)], 0.024, subdivs_per_seg=2, radial_segs=6, mat_role="mat_dark_steel"))

    arc_z = deck_z + 0.62 if level == 1 else deck_z + 0.82
    arc_piv = (col_x + 0.10, 0.0, arc_z)
    arc_objs: list[bpy.types.Object] = []
    n_shards = 3 if level == 1 else (5 if level == 2 else 7)
    for i in range(n_shards):
        a = (i / n_shards) * math.tau + 0.4
        rr = 0.13 + (i % 3) * 0.04
        arc_objs.append(
            cm.make_uv_sphere(
                f"rb_arc_{i}",
                0.068,
                segments=5,
                rings=4,
                center=(arc_piv[0] + (i % 2) * 0.04, arc_piv[1] + math.cos(a) * rr, arc_piv[2] + math.sin(a) * rr * 0.7),
                mat_role="mat_glow_cyan",
                smooth=False,
            )
        )
    anim_parts.append(ce.AnimatedPartSpec(name="arc", objects=arc_objs, pivot_bl=arc_piv, mj_joint=None))

    upper_hulls = [
        ce.UpperHullSpec("rb_lower_col", ((-0.65, -0.68, 0.38), (0.64, 0.68, 1.48))),
        ce.UpperHullSpec("rb_mast_col", ((-0.38, -0.30, 1.42), (0.14, 0.30, lamp_z + 0.34))),
    ]

    return ce.AssetDescriptor(
        asset_id=f"respawn_beacon_lv{level}",
        asset_key=f"respawn_beacon:lv{level}",
        static_objects=static_objs,
        animated_parts=anim_parts,
        base_half_xy_mj=(0.84, 0.81),
        base_height_z_mj=0.28,
        upper_hulls=upper_hulls,
        total_mass_kg=250.0 + level * 95.0,
    )


# ---------------------------------------------------------------------------
# 7. GOLDEN TOILET (Lv1..3)
# ---------------------------------------------------------------------------

def build_golden_toilet(level: int) -> ce.AssetDescriptor:
    assert level in (1, 2, 3)
    static_objs: list[bpy.types.Object] = []
    cm.add_standard_facility_base(static_objs)

    tank_w = 0.74 if level == 3 else 0.66
    tank_h = 0.52 if level == 3 else 0.46
    tank_x = -0.40  # z_gl
    tank_base = 1.00
    tank_top = tank_base + tank_h

    # Lathe-turned gold pedestal & flared bowl + rim seat + arched lid
    bowl_prof = [
        (0.01, 0.40),
        (0.35, 0.40),
        (0.33, 0.45),
        (0.23, 0.48),
        (0.18, 0.64),
        (0.19, 0.76),
        (0.28, 0.88),
        (0.30, 0.96),
        (0.27, 1.00),
        (0.01, 1.00),
    ]
    bowl = cm.make_lathe("gt_bowl", bowl_prof, segments=14, center=(0.08, 0.0, 0.0), mat_role="mat_brass")
    bowl.scale = (1.16, 0.94, 1.0)
    static_objs.append(bowl)

    rim = cm.make_torus("gt_rim", 0.29, 0.042, major_seg=14, minor_seg=4, center=(0.11, 0.0, 0.99), mat_role="mat_puffer_gold")
    rim.scale = (1.18, 0.94, 1.0)
    static_objs.append(rim)
    lid = cm.make_uv_sphere("gt_lid", 0.265, segments=12, rings=6, center=(0.11, 0.0, 1.00), scale=(1.18, 0.94, 0.34), mat_role="mat_puffer_belly")
    static_objs.append(lid)

    static_objs.append(add_box("gt_hinge", (0.08, 0.22, 0.05), center=(-0.20, 0.0, 1.00), mat_role="mat_copper"))
    static_objs.append(cm.make_cylinder("gt_hinge_pin", 0.026, 0.026, 0.26, segments=6, center=(-0.20, 0.0, 1.00), rot_euler=(math.pi / 2, 0.0, 0.0), bevel=0.0, mat_role="mat_steel"))
    static_objs.append(add_box("gt_col", (0.16, 0.26, 0.56), center=(-0.30, 0.0, 0.68), bevel=0.006, mat_role="mat_copper"))
    static_objs.append(add_box("gt_shelf", (0.22, 0.36, 0.05), center=(-0.32, 0.0, 0.96), mat_role="mat_copper"))

    static_objs.append(add_box("gt_tank", (0.30, tank_w, tank_h), center=(tank_x, 0.0, tank_base + 0.5 * tank_h), bevel=0.010, mat_role="mat_brass"))
    static_objs.append(add_box("gt_tband_b", (0.33, tank_w + 0.03, 0.055), center=(tank_x, 0.0, tank_base + 0.10), mat_role="mat_copper"))
    static_objs.append(add_box("gt_tband_t", (0.33, tank_w + 0.03, 0.055), center=(tank_x, 0.0, tank_top - 0.10), mat_role="mat_copper"))
    static_objs.append(add_box("gt_crest", (0.022, tank_w * 0.60, tank_h - 0.28), center=(tank_x + 0.155, 0.0, tank_base + 0.5 * tank_h), mat_role="mat_puffer_belly"))
    static_objs.append(add_box("gt_lid_a", (0.36, tank_w + 0.08, 0.06), center=(tank_x, 0.0, tank_top + 0.03), bevel=0.006, mat_role="mat_puffer_gold"))
    static_objs.append(add_box("gt_lid_b", (0.26, tank_w * 0.76, 0.045), center=(tank_x, 0.0, tank_top + 0.08), bevel=0.005, mat_role="mat_brass"))
    static_objs.append(cm.make_cylinder("gt_fin_neck", 0.048, 0.034, 0.06, segments=8, center=(tank_x + 0.04, 0.12, tank_top + 0.13), bevel=0.0, mat_role="mat_copper"))
    static_objs.append(cm.make_uv_sphere("gt_fin_orb", 0.058, segments=8, rings=5, center=(tank_x + 0.04, 0.12, tank_top + 0.19), mat_role="mat_puffer_belly"))

    lev_y = 0.5 * tank_w - 0.08
    static_objs.append(add_box("gt_lev_b", (0.05, 0.07, 0.07), center=(tank_x + 0.17, lev_y, tank_top - 0.16), mat_role="mat_copper"))
    static_objs.append(cm.make_cylinder("gt_lev_arm", 0.018, 0.018, 0.13, segments=6, center=(tank_x + 0.18, lev_y + 0.06, tank_top - 0.16), rot_euler=(math.pi / 2, 0.0, 0.0), bevel=0.0, mat_role="mat_steel"))
    static_objs.append(cm.make_uv_sphere("gt_lev_tip", 0.028, segments=6, rings=4, center=(tank_x + 0.18, lev_y + 0.13, tank_top - 0.16), mat_role="mat_puffer_gold"))
    for i in range(4):
        static_objs.append(cm.make_torus(f"gt_ch_{i}", 0.025, 0.008, major_seg=7, minor_seg=4, center=(tank_x + 0.17, lev_y - 0.02, tank_top - 0.24 - i * 0.055), rot_euler=(math.pi / 2 if i % 2 == 0 else 0.0, 0.0, 0.0), mat_role="mat_steel"))

    if level >= 2:
        py = 0.5 * tank_w + 0.20
        vx = tank_x + 0.06
        static_objs.extend(make_swept_tube_poly("gt_supply", [(tank_x, 0.5 * tank_w + 0.02, 1.26), (tank_x + 0.01, py, 1.22), (vx, py + 0.02, 1.00), (vx, py + 0.02, 0.45)], 0.052, subdivs_per_seg=2, radial_segs=6, mat_role="mat_rust_iron", flange_ends=True))
        static_objs.append(cm.make_uv_sphere("gt_vlv_s", 0.082, segments=6, rings=5, center=(vx, py + 0.02, 0.92), mat_role="mat_rust_iron"))
        add_handwheel(static_objs, "gt_vlv1", (vx + 0.16, py + 0.02, 0.92), 0.15, axis="X", wheel_mat="mat_rust_iron", hub_mat="mat_dark_steel")
        qx, qy = 0.36, 0.50
        static_objs.append(cm.make_uv_sphere("gt_pl_cup", 0.14, segments=8, rings=5, center=(qx, qy, 0.46), scale=(1.0, 1.0, 0.55), mat_role="mat_copper"))
        static_objs.append(cm.make_cylinder("gt_pl_rod", 0.024, 0.024, 0.54, segments=6, center=(qx, qy, 0.80), bevel=0.0, mat_role="mat_wood_trim"))
        static_objs.append(cm.make_uv_sphere("gt_pl_knob", 0.036, segments=6, rings=4, center=(qx, qy, 1.08), mat_role="mat_puffer_gold"))

    if level >= 3:
        bx, by = 0.30, -0.50
        add_barrel(static_objs, "gt_fert", bx, by, 0.40, 0.18, 0.46, "mat_wood_trim", hoop_mat="mat_puffer_gold")
        static_objs.append(cm.make_uv_sphere("gt_compost", 0.15, segments=6, rings=4, center=(bx, by, 0.85), scale=(1.0, 1.0, 0.40), mat_role="mat_soil"))
        static_objs.extend(make_swept_tube_poly("gt_bpipe", [(bx - 0.04, by + 0.15, 0.52), (0.22, -0.28, 0.46), (0.10, -0.18, 0.50)], 0.034, subdivs_per_seg=2, radial_segs=6, mat_role="mat_copper"))
        add_handwheel(static_objs, "gt_vlv2", (tank_x + 0.15, -0.5 * tank_w - 0.10, 1.22), 0.11, axis="X", wheel_mat="mat_rust_iron", hub_mat="mat_dark_steel")
        static_objs.append(cm.make_cylinder("gt_br_cup", 0.065, 0.075, 0.20, segments=8, center=(0.06, 0.64, 0.50), bevel=0.0, mat_role="mat_copper"))
        static_objs.append(cm.make_cylinder("gt_br_rod", 0.016, 0.016, 0.34, segments=6, center=(0.06, 0.64, 0.76), bevel=0.0, mat_role="mat_steel"))
        static_objs.append(cm.make_uv_sphere("gt_br_top", 0.028, segments=6, rings=4, center=(0.06, 0.64, 0.94), mat_role="mat_puffer_gold"))

    upper_hulls = [
        ce.UpperHullSpec("gt_bowl_col", ((-0.26, -0.68, 0.38), (0.52, 0.70, 1.12))),
        ce.UpperHullSpec("gt_tank_col", ((-0.62, -0.66, 0.38), (-0.18, 0.66, tank_top + 0.25))),
    ]

    return ce.AssetDescriptor(
        asset_id=f"golden_toilet_lv{level}",
        asset_key=f"golden_toilet:lv{level}",
        static_objects=static_objs,
        animated_parts=[],
        base_half_xy_mj=(0.84, 0.81),
        base_height_z_mj=0.28,
        upper_hulls=upper_hulls,
        total_mass_kg=190.0 + level * 65.0,
    )


# ---------------------------------------------------------------------------
# Batch Orchestrator
# ---------------------------------------------------------------------------

def collect_batch_a_builders() -> list[tuple[str, callable]]:
    tasks: list[tuple[str, callable]] = []
    for st in range(1, 6):
        tasks.append((f"camp_core_lv{st}", lambda s=st: build_camp_core(s)))
    for lv in (1, 2, 3):
        tasks.append((f"dormitory_lv{lv}", lambda l=lv: build_dormitory(l)))
    for lv in (1, 2, 3):
        tasks.append((f"storage_chest_lv{lv}", lambda l=lv: build_storage_chest(l)))
    for lv in (1, 2, 3):
        tasks.append((f"water_purifier_lv{lv}", lambda l=lv: build_water_purifier(l)))
    for lv in (1, 2, 3):
        tasks.append((f"sea_purifier_lv{lv}", lambda l=lv: build_sea_purifier(l)))
    for lv in (1, 2, 3):
        tasks.append((f"respawn_beacon_lv{lv}", lambda l=lv: build_respawn_beacon(l)))
    for lv in (1, 2, 3):
        tasks.append((f"golden_toilet_lv{lv}", lambda l=lv: build_golden_toilet(l)))
    return tasks


def main() -> int:
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Build Batch A (23 CWW shelter assets).")
    parser.add_argument("--filter", default="", help="Only build asset_ids containing this substring.")
    parser.add_argument("--out_json", default="", help="Optional path to dump build telemetry JSON.")
    args = parser.parse_args(argv)

    mj_root = os.path.join(_REPO_ROOT, "assets", "mujoco")
    glb_root = os.path.join(_REPO_ROOT, "public", "assets", "models")
    scratch_dir = "/tmp/cww_bake_scratch_a"
    os.makedirs(scratch_dir, exist_ok=True)

    tasks = collect_batch_a_builders()
    if args.filter:
        tasks = [(aid, fn) for aid, fn in tasks if args.filter in aid]

    reports: list[dict] = []
    for aid, fn in tasks:
        bmu.clear_scene()
        desc = fn()
        res = ce.export_dual_asset(
            desc,
            mujoco_root=mj_root,
            glb_root=glb_root,
            scratch_dir=scratch_dir,
        )
        reports.append(res)
        print(
            f"[batch_a] {res['asset_id']} ({res['asset_key']}) | tris={res['tris']} | "
            f"glb={res['glb']['glb_bytes'] / 1024:.1f} KB | "
            f"bounds_bl={res['bounds_bl_min']}..{res['bounds_bl_max']} | "
            f"anim={res['glb']['animated_nodes']}"
        )

    if args.out_json:
        with open(args.out_json, "w", encoding="utf-8") as f:
            json.dump(reports, f, indent=2)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
