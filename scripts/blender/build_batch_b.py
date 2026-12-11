"""Blender Batch B builder: Power, Radar, Sound & Defense Buildings (21 variants).

Builds and dual-exports (MuJoCo MJCF + Three.js GLB):
  - eel_generator_lv1..3      (eel_generator:lv1..3)
  - pedal_generator_lv1..3    (pedal_generator:lv1..3)
  - pedal_generator_lv1..3_worker (pedal_generator:lv1..3:worker)
  - lightning_rod_lv1..3      (lightning_rod:lv1..3)
  - wok_radar_lv1..3          (wok_radar:lv1..3)
  - megaphone_lv1..3          (megaphone:lv1..3)
  - defense_turret_lv1..3     (defense_turret:lv1..3)

Run headless:
  PYTHONDONTWRITEBYTECODE=1 "$HOME/.local/bin/blender" -b -P scripts/blender/build_batch_b.py
"""

from __future__ import annotations

import os
import sys

sys.dont_write_bytecode = True

import argparse
import json
import math
from typing import Any, Sequence

import bmesh
import bpy
import mathutils

_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

_DEFAULT_PLUGIN_SCRIPTS = "/home/yue/.gemini/config/plugins/robotics/skills/blender-creation/scripts"
_PLUGIN_SCRIPTS = os.environ.get("BLENDER_CREATION_SCRIPTS", _DEFAULT_PLUGIN_SCRIPTS)
if _PLUGIN_SCRIPTS not in sys.path:
    sys.path.insert(0, _PLUGIN_SCRIPTS)

import blender_mesh_utils as bmu  # noqa: E402
import common_export as ce  # noqa: E402
import common_materials as cm  # noqa: E402


# ---------------------------------------------------------------------------
# Coordinate Frame Conversions: Three.js (+Y up, +Z front, +X right)
# <-> Blender/MuJoCo (+Z up, +X front, +Y viewer-right)
# Proper rotation (x_gl, y_gl, z_gl) = (y_bl, z_bl, x_bl)
# ---------------------------------------------------------------------------

_P_BL_TO_GL = mathutils.Matrix(((0.0, 1.0, 0.0), (0.0, 0.0, 1.0), (1.0, 0.0, 0.0)))
_P_GL_TO_BL = _P_BL_TO_GL.transposed()


def gl_pos(x_gl: float, y_gl: float, z_gl: float) -> tuple[float, float, float]:
    return (float(z_gl), float(x_gl), float(y_gl))


def gl_size(w_x: float, h_y: float, d_z: float) -> tuple[float, float, float]:
    return (float(d_z), float(w_x), float(h_y))


def gl_euler(rx_gl: float, ry_gl: float, rz_gl: float, order: str = "XYZ") -> tuple[float, float, float]:
    m_gl = mathutils.Euler((float(rx_gl), float(ry_gl), float(rz_gl)), order).to_matrix()
    m_bl = _P_GL_TO_BL @ m_gl @ _P_BL_TO_GL
    e = m_bl.to_euler("XYZ")
    return (float(e.x), float(e.y), float(e.z))


def _clear_scene_and_orphans() -> None:
    bmu.clear_scene()
    for datablock in (bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.curves):
        for item in list(datablock):
            if item.users == 0:
                datablock.remove(item)


# ---------------------------------------------------------------------------
# Reusable Low-Poly Precision Primitives (in Blender Frame)
# ---------------------------------------------------------------------------

def make_octa(
    name: str,
    radius: float,
    *,
    center: tuple[float, float, float] = (0.0, 0.0, 0.0),
    scale: tuple[float, float, float] = (1.0, 1.0, 1.0),
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
    mat_role: str = "mat_glow_cyan",
) -> bpy.types.Object:
    bm = bmesh.new()
    r = float(radius)
    top = bm.verts.new((0.0, 0.0, r))
    bot = bm.verts.new((0.0, 0.0, -r))
    ring = [
        bm.verts.new((r, 0.0, 0.0)),
        bm.verts.new((0.0, r, 0.0)),
        bm.verts.new((-r, 0.0, 0.0)),
        bm.verts.new((0.0, -r, 0.0)),
    ]
    for i in range(4):
        inext = (i + 1) % 4
        bm.faces.new((ring[i], ring[inext], top))
        bm.faces.new((ring[inext], ring[i], bot))
    if scale != (1.0, 1.0, 1.0):
        bmesh.ops.scale(bm, vec=scale, verts=bm.verts[:])
    return cm._finalize_bm_to_object(bm, name, mat_role, location=center, rot_euler=rot_euler, smooth=False)


def make_dodeca_rock(
    name: str,
    radius: float,
    *,
    center: tuple[float, float, float] = (0.0, 0.0, 0.0),
    scale: tuple[float, float, float] = (1.0, 1.0, 1.0),
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
    mat_role: str = "mat_stone",
) -> bpy.types.Object:
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=1, radius=max(1e-4, float(radius)))
    if scale != (1.0, 1.0, 1.0):
        bmesh.ops.scale(bm, vec=scale, verts=bm.verts[:])
    return cm._finalize_bm_to_object(bm, name, mat_role, location=center, rot_euler=rot_euler, smooth=False)


def _catmull_rom_sample(pts: Sequence[tuple[float, float, float, float]], subdivisions: int) -> list[tuple[mathutils.Vector, float]]:
    n = len(pts)
    if n < 2:
        return [(mathutils.Vector(pts[0][:3]), float(pts[0][3]))]
    ext = [pts[0], *pts, pts[-1]]
    out: list[tuple[mathutils.Vector, float]] = []
    segs = n - 1
    steps_per = max(2, int(round(subdivisions / segs)))
    for i in range(segs):
        p0, p1, p2, p3 = ext[i], ext[i + 1], ext[i + 2], ext[i + 3]
        v0 = mathutils.Vector(p0[:3])
        v1 = mathutils.Vector(p1[:3])
        v2 = mathutils.Vector(p2[:3])
        v3 = mathutils.Vector(p3[:3])
        r1, r2 = float(p1[3]), float(p2[3])
        k_end = steps_per + 1 if i == segs - 1 else steps_per
        for j in range(k_end):
            t = j / steps_per
            t2 = t * t
            t3 = t2 * t
            pos = 0.5 * (
                (2.0 * v1)
                + (-v0 + v2) * t
                + (2.0 * v0 - 5.0 * v1 + 4.0 * v2 - v3) * t2
                + (-v0 + 3.0 * v1 - 3.0 * v2 + v3) * t3
            )
            rad = r1 + (r2 - r1) * t
            out.append((pos, max(1e-4, rad)))
    return out


def make_bmesh_tube(
    name: str,
    points_xyzr_bl: Sequence[tuple[float, float, float, float]],
    *,
    path_steps: int = 10,
    radial_seg: int = 6,
    mat_role: str = "mat_eel_skin",
    smooth: bool = True,
) -> bpy.types.Object:
    """Compact watertight swept tube along Catmull-Rom spline with per-point radius."""
    samples = _catmull_rom_sample(points_xyzr_bl, path_steps)
    n_path = len(samples)
    n_rad = max(5, int(radial_seg))
    bm = bmesh.new()

    rings: list[list[bmesh.types.BMVert]] = []
    prev_nrm: mathutils.Vector | None = None
    for idx, (pos, rad) in enumerate(samples):
        if idx == 0:
            tangent = (samples[1][0] - pos).normalized()
        elif idx == n_path - 1:
            tangent = (pos - samples[-2][0]).normalized()
        else:
            tangent = (samples[idx + 1][0] - samples[idx - 1][0]).normalized()
        if tangent.length < 1e-6:
            tangent = mathutils.Vector((0.0, 0.0, 1.0))

        if prev_nrm is None:
            ref = mathutils.Vector((0.0, 0.0, 1.0)) if abs(tangent.z) < 0.9 else mathutils.Vector((1.0, 0.0, 0.0))
            nrm = tangent.cross(ref).normalized()
        else:
            # Parallel transport frame so tube never twists
            nrm = (prev_nrm - tangent * prev_nrm.dot(tangent))
            if nrm.length < 1e-6:
                ref = mathutils.Vector((0.0, 0.0, 1.0)) if abs(tangent.z) < 0.9 else mathutils.Vector((1.0, 0.0, 0.0))
                nrm = tangent.cross(ref)
            nrm.normalize()
        prev_nrm = nrm
        binrm = tangent.cross(nrm).normalized()

        ring: list[bmesh.types.BMVert] = []
        for j in range(n_rad):
            a = (j / n_rad) * math.tau
            offset = (nrm * math.cos(a) + binrm * math.sin(a)) * rad
            ring.append(bm.verts.new(pos + offset))
        rings.append(ring)

    for i in range(n_path - 1):
        r0, r1 = rings[i], rings[i + 1]
        for j in range(n_rad):
            jn = (j + 1) % n_rad
            bm.faces.new((r0[j], r1[j], r1[jn], r0[jn]))

    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])
    return cm._finalize_bm_to_object(bm, name, mat_role, smooth=smooth, crease_deg=42.0)


def make_tapered_tube(
    name: str,
    points_xyzr_bl: Sequence[tuple[float, float, float, float]],
    *,
    bevel_res: int = 1,
    mat_role: str = "mat_eel_skin",
) -> bpy.types.Object:
    n_rad = 5 if bevel_res <= 1 else 6
    n_steps = min(9, max(6, len(points_xyzr_bl)))
    return make_bmesh_tube(name, points_xyzr_bl, path_steps=n_steps, radial_seg=n_rad, mat_role=mat_role, smooth=True)


def make_ribbed_insulator(
    name: str,
    center_bl: tuple[float, float, float],
    *,
    outer_r: float = 0.082,
    core_r: float = 0.045,
    skirts: int = 3,
    height: float = 0.22,
    segments: int = 8,
    mat_role: str = "mat_ceramic_white",
) -> bpy.types.Object:
    """Compact lathe-turned ribbed porcelain insulator stack centered at `center_bl`."""
    n_sk = max(2, int(skirts))
    half_h = 0.5 * float(height)
    prof: list[tuple[float, float]] = [(0.0, -half_h), (core_r, -half_h)]
    step = float(height) / n_sk
    for i in range(n_sk):
        z0 = -half_h + i * step
        prof.append((outer_r, z0 + step * 0.35))
        prof.append((core_r, z0 + step * 0.85))
    prof.append((0.0, half_h))
    return cm.make_lathe(name, prof, segments=segments, center=center_bl, mat_role=mat_role, smooth=True)


def make_gauge_gl(
    collector: list[bpy.types.Object],
    prefix: str,
    x_gl: float,
    y_gl: float,
    z_gl: float,
    r: float,
    *,
    facing_dir_gl: tuple[float, float, float] = (0.0, 0.0, 1.0),
) -> None:
    """Builds a brass-bezeled dial gauge with white face, red needle & pin facing `facing_dir_gl`."""
    d_gl = mathutils.Vector(facing_dir_gl).normalized()
    d_bl = mathutils.Vector(gl_pos(d_gl.x, d_gl.y, d_gl.z)).normalized()
    q_bl = d_bl.to_track_quat("Z", "Y")
    rot_bl = tuple(q_bl.to_euler("XYZ"))
    c_bl = mathutils.Vector(gl_pos(x_gl, y_gl, z_gl))

    def _at(dz_local: float) -> tuple[float, float, float]:
        p = c_bl + d_bl * dz_local
        return (float(p.x), float(p.y), float(p.z))

    collector.append(
        cm.make_cylinder(
            f"{prefix}_dial",
            r,
            r,
            0.044,
            segments=10,
            center=_at(0.0),
            rot_euler=rot_bl,
            bevel=0.0,
            mat_role="mat_ceramic_white",
        )
    )
    collector.append(
        cm.make_torus(
            f"{prefix}_bezel",
            r,
            max(0.012, r * 0.19),
            major_seg=10,
            minor_seg=3,
            center=_at(0.022),
            rot_euler=rot_bl,
            mat_role="mat_brass",
        )
    )
    up_perp = (q_bl @ mathutils.Vector((0.0, 1.0, 0.0))).normalized()
    side_perp = (q_bl @ mathutils.Vector((1.0, 0.0, 0.0))).normalized()
    n_pos = c_bl + d_bl * 0.028 + up_perp * (r * 0.22) + side_perp * (r * 0.14)
    n_rot = (q_bl @ mathutils.Euler((0.0, 0.0, -0.55), "XYZ").to_quaternion()).to_euler("XYZ")
    collector.append(
        cm.make_beveled_box(
            f"{prefix}_needle",
            (max(0.008, r * 0.12), r * 0.72, 0.010),
            center=(float(n_pos.x), float(n_pos.y), float(n_pos.z)),
            rot_euler=(float(n_rot.x), float(n_rot.y), float(n_rot.z)),
            bevel=0.0,
            mat_role="mat_hull_red",
        )
    )
    collector.append(
        cm.make_cylinder(
            f"{prefix}_pin",
            max(0.012, r * 0.14),
            max(0.012, r * 0.14),
            0.016,
            segments=5,
            center=_at(0.030),
            rot_euler=rot_bl,
            bevel=0.0,
            mat_role="mat_dark_steel",
            smooth=False,
        )
    )


def make_bolt_cluster_circle(
    collector: list[bpy.types.Object],
    prefix: str,
    center_bl: tuple[float, float, float],
    ring_r: float,
    count: int,
    *,
    bolt_r: float = 0.020,
    bolt_h: float = 0.020,
    axis: str = "Z",
    mat_role: str = "mat_dark_steel",
) -> None:
    collector.append(
        cm.make_bolt_ring(
            prefix,
            center_bl,
            ring_r,
            count,
            bolt_r=bolt_r,
            bolt_h=bolt_h,
            axis=axis,
            mat_role=mat_role,
        )
    )


def make_rod_gl(
    collector: list[bpy.types.Object],
    name: str,
    a_gl: tuple[float, float, float],
    b_gl: tuple[float, float, float],
    radius: float,
    *,
    segments: int = 6,
    bevel: float = 0.0,
    mat_role: str = "mat_steel",
) -> bpy.types.Object:
    obj = cm.make_directed_object(
        cm.make_cylinder,
        name,
        gl_pos(*a_gl),
        gl_pos(*b_gl),
        radius,
        radius,
        segments=segments,
        bevel=bevel,
        mat_role=mat_role,
    )
    collector.append(obj)
    return obj


def make_beam_gl(
    collector: list[bpy.types.Object],
    name: str,
    a_gl: tuple[float, float, float],
    b_gl: tuple[float, float, float],
    w: float,
    d: float,
    *,
    bevel: float = 0.006,
    mat_role: str = "mat_rust_iron",
) -> bpy.types.Object:
    pa = mathutils.Vector(gl_pos(*a_gl))
    pb = mathutils.Vector(gl_pos(*b_gl))
    mid = 0.5 * (pa + pb)
    diff = pb - pa
    length = max(float(diff.length), 1e-4)
    rot = diff.normalized().to_track_quat("Z", "Y").to_euler()
    obj = cm.make_beveled_box(
        name,
        (d, w, length),
        center=(float(mid.x), float(mid.y), float(mid.z)),
        rot_euler=(float(rot.x), float(rot.y), float(rot.z)),
        bevel=bevel,
        mat_role=mat_role,
    )
    collector.append(obj)
    return obj


def make_pipe_gl(
    collector: list[bpy.types.Object],
    name: str,
    pts_gl: Sequence[tuple[float, float, float]],
    radius: float,
    *,
    bevel_res: int = 1,
    mat_role: str = "mat_pipe_cyan",
    flange_ends: bool = False,
    flange_mat: str = "mat_brass",
) -> None:
    pts_xyzr_bl = [(*gl_pos(p[0], p[1], p[2]), float(radius)) for p in pts_gl]
    n_rad = 5 if bevel_res <= 1 else 6
    n_steps = min(8, max(5, len(pts_gl) + 1))
    collector.append(make_bmesh_tube(name, pts_xyzr_bl, path_steps=n_steps, radial_seg=n_rad, mat_role=mat_role, smooth=True))
    if flange_ends and len(pts_gl) >= 2:
        pts_bl = [p[:3] for p in pts_xyzr_bl]
        for idx, (a, b) in enumerate(((pts_bl[0], pts_bl[1]), (pts_bl[-1], pts_bl[-2]))):
            va = mathutils.Vector(a)
            vb = mathutils.Vector(b)
            diff = vb - va
            if diff.length > 1e-6:
                rot = diff.normalized().to_track_quat("Z", "Y").to_euler()
                collector.append(
                    cm.make_cylinder(
                        f"{name}_flange_{idx}",
                        radius * 1.38,
                        radius * 1.38,
                        radius * 1.3,
                        segments=6,
                        center=(va.x, va.y, va.z),
                        rot_euler=(rot.x, rot.y, rot.z),
                        bevel=0.0,
                        mat_role=flange_mat,
                    )
                )


# ---------------------------------------------------------------------------
# 1. EEL GENERATOR (Lv1..3)
# ---------------------------------------------------------------------------

def build_eel_generator(level: int) -> ce.AssetDescriptor:
    static: list[bpy.types.Object] = []
    cm.add_standard_facility_base(static, prefix="eg_base")

    skid_w = {1: 1.30, 2: 1.36, 3: 1.42}[level]
    skid_d = {1: 1.04, 2: 1.08, 3: 1.12}[level]
    tank_x = -0.26 if level == 1 else -0.28
    tank_z = -0.04
    tank_r = {1: 0.33, 2: 0.34, 3: 0.36}[level]
    tank_h = {1: 0.88, 2: 1.06, 3: 1.28}[level]
    tank_cy = {1: 1.18, 2: 1.32, 3: 1.44}[level]

    # Slate skid + dark steel cap rim
    static.append(cm.make_beveled_box("eg_skid", gl_size(skid_w, 0.10, skid_d), center=gl_pos(0, 0.42, -0.02), bevel=0.006, mat_role="mat_dark_steel"))
    static.append(cm.make_beveled_box("eg_skid_top", gl_size(skid_w + 0.04, 0.045, skid_d + 0.04), center=gl_pos(0, 0.49, -0.02), bevel=0.0, mat_role="mat_steel_blue"))

    # Glass tank pedestal + brass collar + glass cylinder + thin glowing cyan electrode core (keeps eels visible!)
    static.append(cm.make_cylinder("eg_tank_ped", tank_r + 0.06, tank_r + 0.06, 0.07, segments=10, center=gl_pos(tank_x, 0.55, tank_z), bevel=0.0, mat_role="mat_dark_steel"))
    static.append(cm.make_cylinder("eg_tank_collar_b", tank_r - 0.01, tank_r + 0.02, 0.20, segments=10, center=gl_pos(tank_x, 0.67, tank_z), bevel=0.0, mat_role="mat_brass"))
    static.append(cm.make_cylinder("eg_tank_glass", tank_r, tank_r, tank_h, segments=12, center=gl_pos(tank_x, tank_cy, tank_z), bevel=0.0, mat_role="mat_glass_cyan"))
    static.append(cm.make_cylinder("eg_tank_core", 0.048, 0.048, tank_h * 0.88, segments=6, center=gl_pos(tank_x, tank_cy - 0.01, tank_z), bevel=0.0, mat_role="mat_glow_cyan"))

    # Copper coil rings + terminal lugs
    coil_ys = {1: [0.88, 1.18, 1.48], 2: [0.92, 1.30, 1.72], 3: [0.92, 1.28, 1.64, 2.00]}[level]
    for idx, cy in enumerate(coil_ys):
        static.append(cm.make_torus(f"eg_coil_{idx}", tank_r + 0.018, 0.026, major_seg=9, minor_seg=4, center=gl_pos(tank_x, cy, tank_z), mat_role="mat_copper"))
        static.append(cm.make_beveled_box(f"eg_lug_{idx}", gl_size(0.07, 0.08, 0.06), center=gl_pos(tank_x + tank_r + 0.01, cy, tank_z), bevel=0.0, mat_role="mat_copper"))

    # Brass top cap + dome + bolt ring + stack
    top_y = tank_cy + tank_h * 0.5 + 0.06
    static.append(cm.make_cylinder("eg_cap", tank_r + 0.05, tank_r + 0.05, 0.12, segments=10, center=gl_pos(tank_x, top_y, tank_z), bevel=0.0, mat_role="mat_brass"))
    static.append(cm.make_cylinder("eg_dome", tank_r + 0.05, tank_r - 0.05, 0.11, segments=10, center=gl_pos(tank_x, top_y + 0.11, tank_z), bevel=0.0, mat_role="mat_brass"))
    make_bolt_cluster_circle(static, "eg_cap_bolts", gl_pos(tank_x, top_y + 0.065, tank_z), tank_r + 0.02, 4, bolt_r=0.018, bolt_h=0.018, mat_role="mat_dark_steel")

    if level < 3:
        stack_h = 0.22 if level == 1 else 0.34
        stack_y = top_y + 0.16 + stack_h * 0.5
        static.append(cm.make_cylinder("eg_stack", 0.095, 0.095, stack_h, segments=8, center=gl_pos(tank_x, stack_y, tank_z), bevel=0.0, mat_role="mat_brass"))
        static.append(cm.make_torus("eg_stack_ring", 0.11, 0.020, major_seg=10, minor_seg=4, center=gl_pos(tank_x, stack_y + stack_h * 0.5, tank_z), mat_role="mat_copper"))
    else:
        static.append(cm.make_cylinder("eg_collector", 0.22, 0.22, 0.24, segments=10, center=gl_pos(tank_x, 2.48, tank_z), bevel=0.0, mat_role="mat_brass"))
        static.append(cm.make_torus("eg_collector_ring", 0.235, 0.024, major_seg=10, minor_seg=4, center=gl_pos(tank_x, 2.38, tank_z), mat_role="mat_copper"))
        static.append(cm.make_torus("eg_collector_glow", 0.29, 0.028, major_seg=10, minor_seg=4, center=gl_pos(tank_x, 2.42, tank_z), mat_role="mat_glow_cyan"))
        static.append(cm.make_cylinder("eg_spire", 0.048, 0.048, 0.44, segments=6, center=gl_pos(tank_x, 2.80, tank_z), bevel=0.0, mat_role="mat_steel"))
        static.append(cm.make_uv_sphere("eg_spire_orb", 0.085, segments=8, rings=5, center=gl_pos(tank_x, 3.06, tank_z), mat_role="mat_glow_yellow"))

    # Top curved copper return pipes
    pipe_y0 = top_y - 0.08
    make_pipe_gl(static, "eg_pipe_a", [
        (tank_x - 0.22, pipe_y0, tank_z - 0.10),
        (tank_x - 0.30, pipe_y0 + 0.30, tank_z - 0.06),
        (tank_x - 0.16, pipe_y0 + 0.46, tank_z - 0.02),
        (tank_x + 0.04, pipe_y0 + 0.38, tank_z),
        (tank_x + 0.08, pipe_y0 + 0.10, tank_z),
    ], 0.040, bevel_res=2, mat_role="mat_copper", flange_ends=True, flange_mat="mat_brass")
    make_pipe_gl(static, "eg_pipe_b", [
        (tank_x + 0.22, pipe_y0, tank_z + 0.10),
        (tank_x + 0.30, pipe_y0 + 0.32, tank_z + 0.12),
        (tank_x + 0.14, pipe_y0 + 0.48, tank_z + 0.06),
        (tank_x - 0.08, pipe_y0 + 0.40, tank_z + 0.04),
        (tank_x - 0.12, pipe_y0 + 0.10, tank_z + 0.04),
    ], 0.040, bevel_res=2, mat_role="mat_copper", flange_ends=True, flange_mat="mat_brass")

    # Left & front brass pressure gauges
    gx_l = -0.66 if level == 1 else (-0.70 if level == 2 else -0.72)
    gy_l = {1: 1.02, 2: 1.08, 3: 1.14}[level]
    static.append(cm.make_cylinder("eg_gpost_l", 0.030, 0.030, gy_l - 0.54, segments=8, center=gl_pos(gx_l, 0.54 + (gy_l - 0.54) * 0.5, 0.10), bevel=0.0, mat_role="mat_brass"))
    make_gauge_gl(static, "eg_gauge_l", gx_l, gy_l, 0.10, 0.10)

    gx_f = {1: 0.20, 2: 0.24, 3: 0.28}[level]
    gy_f = {1: 1.18, 2: 1.30, 3: 1.42}[level]
    gz_f = 0.30 if level == 1 else (0.32 if level == 2 else 0.34)
    static.append(cm.make_cylinder("eg_gpost_f", 0.028, 0.028, gy_f - 0.66, segments=8, center=gl_pos(gx_f, 0.66 + (gy_f - 0.66) * 0.5, gz_f), bevel=0.0, mat_role="mat_brass"))
    static.append(cm.make_uv_sphere("eg_gbulb", 0.068, segments=6, rings=5, center=gl_pos(gx_f, 0.66, gz_f), mat_role="mat_glass_cyan"))
    static.append(cm.make_uv_sphere("eg_gbulb_core", 0.042, segments=6, rings=4, center=gl_pos(gx_f, 0.66, gz_f), mat_role="mat_glow_cyan"))
    make_gauge_gl(static, "eg_gauge_f", gx_f, gy_f, gz_f, 0.09)

    # Finned brass dynamo stator on right (+X_gl = +Y_bl)
    dyn_x = 0.55
    dyn_y = 0.80 if level == 1 else (0.82 if level == 2 else 0.84)
    static.append(cm.make_beveled_box("eg_dyn_base", gl_size(0.62, 0.07, 0.46), center=gl_pos(0.52, 0.56, 0.02), bevel=0.0, mat_role="mat_dark_steel"))
    static.append(cm.make_cylinder("eg_dyn_body", 0.20, 0.20, 0.42, segments=10, center=gl_pos(dyn_x, dyn_y, 0.0), rot_euler=gl_euler(math.pi / 2, 0, 0), bevel=0.0, mat_role="mat_brass"))
    for wi, wz in enumerate((-0.14, 0.0, 0.14)):
        static.append(cm.make_torus(f"eg_dyn_rib_{wi}", 0.205, 0.024, major_seg=9, minor_seg=4, center=gl_pos(dyn_x, dyn_y, wz), rot_euler=(0.0, math.pi / 2.0, 0.0), mat_role="mat_copper"))
    static.append(cm.make_cylinder("eg_dyn_cap_f", 0.21, 0.21, 0.05, segments=10, center=gl_pos(dyn_x, dyn_y, 0.23), rot_euler=gl_euler(math.pi / 2, 0, 0), bevel=0.0, mat_role="mat_brass"))
    static.append(cm.make_cylinder("eg_dyn_cap_b", 0.21, 0.21, 0.05, segments=10, center=gl_pos(dyn_x, dyn_y, -0.23), rot_euler=gl_euler(math.pi / 2, 0, 0), bevel=0.0, mat_role="mat_brass"))
    static.append(cm.make_cylinder("eg_dyn_shaft", 0.048, 0.048, 0.22, segments=6, center=gl_pos(dyn_x, dyn_y, 0.35), rot_euler=gl_euler(math.pi / 2, 0, 0), bevel=0.0, mat_role="mat_steel"))
    static.append(cm.make_cylinder("eg_dyn_coupler", 0.115, 0.115, 0.22, segments=8, center=gl_pos(0.36, dyn_y, 0.45), rot_euler=gl_euler(math.pi / 2, 0, 0), bevel=0.0, mat_role="mat_brass"))
    static.append(cm.make_beveled_box("eg_dyn_ped", gl_size(0.18, 0.24, 0.10), center=gl_pos(0.36, dyn_y - 0.12, 0.45), bevel=0.0, mat_role="mat_dark_steel"))
    static.append(cm.make_beveled_box("eg_dyn_box", gl_size(0.22, 0.12, 0.28), center=gl_pos(0.50, dyn_y + 0.22, -0.06), bevel=0.0, mat_role="mat_steel"))
    if level >= 2:
        n_fins = 5 if level == 2 else 7
        for fi in range(n_fins):
            static.append(cm.make_beveled_box(f"eg_fin_{fi}", gl_size(0.025, 0.28, 0.30), center=gl_pos(0.70 + fi * 0.032, dyn_y, -0.24), bevel=0.0, mat_role="mat_dark_steel"))
    if level >= 3:
        static.append(cm.make_uv_sphere("eg_dyn_ind", 0.046, segments=6, rings=4, center=gl_pos(0.50, dyn_y + 0.32, -0.06), mat_role="mat_glow_cyan"))

    # Braided hazard power cable + terminal lug
    make_pipe_gl(static, "eg_hazard_cable", [
        (-0.58, 0.60, 0.16),
        (-0.52, 0.53, 0.45),
        (-0.18, 0.52, 0.58),
        (0.24, 0.52, 0.52),
        (0.46, 0.64, 0.30),
        (0.50, dyn_y + 0.12, 0.04),
    ], 0.032, bevel_res=1, mat_role="mat_hazard", flange_ends=True, flange_mat="mat_dark_steel")

    # Auxiliary junction box
    static.append(cm.make_beveled_box("eg_aux_box", gl_size(0.16, 0.13, 0.15), center=gl_pos(-0.52, 0.61, -0.34), bevel=0.0, mat_role="mat_brass"))
    static.append(cm.make_cylinder("eg_aux_lens", 0.048, 0.048, 0.03, segments=8, center=gl_pos(-0.52, 0.61, -0.26), rot_euler=gl_euler(math.pi / 2, 0, 0), bevel=0.0, mat_role="mat_glow_cyan"))

    # Animated 1: Organic tapered eels (`pulse`)
    pulse_piv_bl = gl_pos(tank_x, tank_cy, tank_z)
    pulse_objs: list[bpy.types.Object] = []
    pts_a = []
    for i in range(9):
        t = i / 8.0
        ang = -0.6 + t * 4.0
        rad = 0.21 - t * 0.02
        r_body = 0.022 + 0.036 * math.sin(t * math.pi * 0.85)
        pts_a.append((pulse_piv_bl[0] + math.sin(ang) * rad, pulse_piv_bl[1] + math.cos(ang) * rad, pulse_piv_bl[2] - 0.28 + t * 0.52, r_body))
    pts_b = []
    for i in range(8):
        t = i / 7.0
        ang = 2.8 + t * 3.5
        rad = 0.18
        r_body = 0.018 + 0.028 * math.sin(t * math.pi * 0.85)
        pts_b.append((pulse_piv_bl[0] + math.sin(ang) * rad, pulse_piv_bl[1] + math.cos(ang) * rad, pulse_piv_bl[2] - 0.26 + t * 0.34, r_body))
    pulse_objs.append(make_tapered_tube("eg_eel_a", pts_a, bevel_res=1, mat_role="mat_eel_skin"))
    pulse_objs.append(make_tapered_tube("eg_eel_b", pts_b, bevel_res=1, mat_role="mat_eel_skin"))
    for idx_e, pts_e in enumerate((pts_a, pts_b)):
        hx, hy, hz, hr = pts_e[-1]
        pulse_objs.append(cm.make_uv_sphere(f"eg_eel_head_{idx_e}", hr * 1.45, segments=6, rings=5, center=(hx, hy, hz), scale=(1.1, 1.3, 0.9), mat_role="mat_eel_skin"))
        pulse_objs.append(cm.make_uv_sphere(f"eg_eel_eye1_{idx_e}", hr * 0.45, segments=5, rings=4, center=(hx + hr * 0.7, hy + hr * 0.7, hz + hr * 0.4), mat_role="mat_glow_yellow"))
        pulse_objs.append(cm.make_uv_sphere(f"eg_eel_eye2_{idx_e}", hr * 0.45, segments=5, rings=4, center=(hx - hr * 0.7, hy + hr * 0.7, hz + hr * 0.4), mat_role="mat_glow_yellow"))
        pulse_objs.append(cm.make_cone(f"eg_eel_fin_{idx_e}", hr * 0.9, hr * 2.2, segments=4, center=(hx, hy - hr * 1.2, hz + hr * 0.6), rot_euler=(0.0, 0.0, 0.5), mat_role="mat_puffer_belly"))

    # Animated 2: Electric sparks (`arc` around top/tank, rotates around local +Y_gl = +Z_bl)
    arc_y_gl = tank_cy if level < 3 else 2.68
    arc_piv_bl = gl_pos(tank_x, arc_y_gl, tank_z)
    arc_objs: list[bpy.types.Object] = []
    spark_offsets = [
        (0.16, 0.18, 0.34, 0.070),
        (0.20, -0.36, -0.08, 0.064),
        (-0.30, 0.06, 0.30, 0.060),
        (0.32, -0.12, 0.22, 0.054),
        (-0.20, 0.30, -0.20, 0.050),
    ]
    for si, (dx, dy, dz, sr) in enumerate(spark_offsets):
        arc_objs.append(
            make_octa(
                f"eg_spark_{si}",
                sr,
                center=(arc_piv_bl[0] + dx, arc_piv_bl[1] + dy, arc_piv_bl[2] + dz),
                scale=(0.75, 0.75, 1.5),
                mat_role="mat_glow_yellow" if si % 2 == 0 else "mat_glow_cyan",
            )
        )

    hx_mj, hy_mj = {1: (0.90, 0.90), 2: (0.94, 0.94), 3: (0.98, 0.98)}[level]
    top_z_bl = 2.15 if level == 1 else (2.48 if level == 2 else 3.14)
    upper_hulls = [
        ce.UpperHullSpec("eg_tank_col", ((-0.62, -0.78, 0.39), (0.58, 0.24, top_z_bl))),
        ce.UpperHullSpec("eg_dynamo_col", ((-0.52, 0.14, 0.39), (0.64, 0.84, 1.48))),
    ]

    return ce.AssetDescriptor(
        asset_id=f"eel_generator_lv{level}",
        asset_key=f"eel_generator:lv{level}",
        static_objects=static,
        animated_parts=[
            ce.AnimatedPartSpec("pulse", pulse_objs, pivot_bl=pulse_piv_bl, mj_joint=None),
            ce.AnimatedPartSpec(
                "arc",
                arc_objs,
                pivot_bl=arc_piv_bl,
                mj_joint={"type": "hinge", "axis": (0.0, 0.0, 1.0), "range": (-math.pi, math.pi), "damping": 0.2, "armature": 0.01, "mass_kg": 0.4},
            ),
        ],
        base_half_xy_mj=(hx_mj, hy_mj),
        upper_hulls=upper_hulls,
        total_mass_kg=160.0 + level * 25.0,
    )


# ---------------------------------------------------------------------------
# 2. PEDAL GENERATOR (Lv1..3 idle & worker)
# ---------------------------------------------------------------------------

def build_pedal_generator(level: int, worker: bool) -> ce.AssetDescriptor:
    static: list[bpy.types.Object] = []
    cm.add_standard_facility_base(static, prefix="pg_base")

    bz = -0.02
    rear_x, rear_y, rear_r = -0.38, 0.765, 0.37
    front_x, front_y, front_r = 0.40, 0.665, 0.27
    chain_z = 0.19
    drum_x, drum_y = 0.06, 0.86

    def _build_wheel(prefix: str, wx: float, wy: float, r: float, tube: float, spokes: int) -> tuple[list[bpy.types.Object], tuple[float, float, float]]:
        piv_bl = gl_pos(wx, wy, bz)
        objs: list[bpy.types.Object] = []
        # Wheel lies in Three.js XY plane -> Blender YZ plane, axle along Z_gl = X_bl.
        # Torus defaults to XY_bl -> rotate around Y_bl by pi/2 so it lies in YZ_bl!
        rot_yz = (0.0, math.pi / 2.0, 0.0)
        objs.append(cm.make_torus(f"{prefix}_tire", r - tube, tube, major_seg=10, minor_seg=4, center=piv_bl, rot_euler=rot_yz, mat_role="mat_rubber_tire"))
        objs.append(cm.make_torus(f"{prefix}_rim", r - tube * 2.1, 0.015, major_seg=9, minor_seg=4, center=piv_bl, rot_euler=rot_yz, mat_role="mat_rust_dark"))
        inner = r - tube * 2.1 - 0.018
        for i in range(spokes):
            a = (i / spokes) * math.tau
            skew = 0.08 if i % 2 == 0 else -0.08
            ang = a + skew
            sx = math.cos(ang) * inner * 0.5
            sy = math.sin(ang) * inner * 0.5
            p_bl = gl_pos(wx + sx, wy + sy, bz)
            objs.append(cm.make_beveled_box(f"{prefix}_sp_{i}", gl_size(0.012, inner, 0.012), center=p_bl, rot_euler=gl_euler(0, 0, ang), bevel=0.0, mat_role="mat_rust_dark"))
        hub = r * 0.16
        objs.append(cm.make_cylinder(f"{prefix}_hub", hub, hub, 0.11, segments=6, center=piv_bl, rot_euler=rot_yz, bevel=0.0, mat_role="mat_steel"))
        objs.append(cm.make_cylinder(f"{prefix}_axle", hub * 0.5, hub * 0.5, 0.21, segments=5, center=piv_bl, rot_euler=rot_yz, bevel=0.0, mat_role="mat_dark_steel"))
        return objs, piv_bl

    rear_objs, rear_piv = _build_wheel("pg_w_r", rear_x, rear_y, rear_r, 0.044, 8)
    front_objs, front_piv = _build_wheel("pg_w_f", front_x, front_y, front_r, 0.036, 6)

    # Rust bicycle frame
    make_rod_gl(static, "pg_seat_tube", (-0.38, 0.80, bz), (-0.30, 1.13, bz), 0.028, segments=8, mat_role="mat_rust_iron")
    make_rod_gl(static, "pg_top_tube", (-0.30, 1.06, bz), (0.245, 1.10, bz), 0.025, segments=8, mat_role="mat_rust_iron")
    make_rod_gl(static, "pg_head_tube", (0.23, 1.00, bz), (0.27, 1.16, bz), 0.036, segments=8, mat_role="mat_rust_iron")
    for s in (-1, 1):
        make_rod_gl(static, f"pg_down_{s}", (-0.37, 0.80, bz + s * 0.018), (0.24, 1.02, bz + s * 0.04), 0.024, segments=6, mat_role="mat_rust_iron")
        make_rod_gl(static, f"pg_stay_{s}", (-0.35, 1.03, bz + s * 0.028), (rear_x, rear_y, bz + s * 0.06), 0.018, segments=6, mat_role="mat_rust_iron")
        make_rod_gl(static, f"pg_fork_{s}", (0.265, 1.04, bz + s * 0.03), (front_x, front_y, bz + s * 0.075), 0.020, segments=6, mat_role="mat_rust_iron")
        static.append(cm.make_cylinder(f"pg_dropout_{s}", 0.058, 0.058, 0.024, segments=8, center=gl_pos(rear_x, rear_y, bz + s * 0.06), rot_euler=gl_euler(math.pi / 2, 0, 0), bevel=0.0, mat_role="mat_steel"))
    # Saddle + collar + drop handlebars
    make_rod_gl(static, "pg_seatpost", (-0.30, 1.13, bz), (-0.295, 1.165, bz), 0.022, segments=6, mat_role="mat_steel")
    static.append(cm.make_uv_sphere("pg_saddle", 0.14, segments=10, rings=6, center=gl_pos(-0.30, 1.19, bz), scale=gl_size(1.45, 0.45, 0.85), mat_role="mat_wood_trim"))
    static.append(cm.make_cone("pg_saddle_nose", 0.08, 0.12, segments=7, center=gl_pos(-0.42, 1.187, bz), rot_euler=gl_euler(0, 0, math.pi / 2), mat_role="mat_wood_trim"))
    static.append(cm.make_torus("pg_seat_collar", 0.032, 0.010, major_seg=10, minor_seg=4, center=gl_pos(-0.30, 1.167, bz), mat_role="mat_brass"))

    make_rod_gl(static, "pg_stem", (0.27, 1.16, bz), (0.28, 1.26, bz), 0.024, segments=6, mat_role="mat_steel")
    make_pipe_gl(static, "pg_hbar", [
        (0.19, 1.22, -0.215), (0.24, 1.27, -0.155), (0.275, 1.285, -0.06),
        (0.28, 1.28, 0.0), (0.275, 1.285, 0.06), (0.24, 1.27, 0.155), (0.19, 1.22, 0.215),
    ], 0.021, bevel_res=2, mat_role="mat_steel")
    for s in (-1, 1):
        make_rod_gl(static, f"pg_grip_{s}", (0.185, 1.215, s * 0.22), (0.235, 1.268, s * 0.163), 0.032, segments=8, mat_role="mat_wood_trim")

    # Sprocket, cranks, pedals, chain, aluminum drum dynamo
    static.append(cm.make_cylinder("pg_sprocket", 0.115, 0.115, 0.024, segments=10, center=gl_pos(rear_x, rear_y, chain_z), rot_euler=gl_euler(math.pi / 2, 0, 0), bevel=0.0, mat_role="mat_dark_steel"))
    static.append(cm.make_cylinder("pg_crank_axle", 0.032, 0.032, 0.25, segments=6, center=gl_pos(rear_x, rear_y, 0.085), rot_euler=gl_euler(math.pi / 2, 0, 0), bevel=0.0, mat_role="mat_steel"))
    for idx_c, (ang, cz) in enumerate(((210 * math.pi / 180, 0.235), (30 * math.pi / 180, 0.145))):
        px = rear_x + math.cos(ang) * 0.155
        py = rear_y + math.sin(ang) * 0.155
        make_rod_gl(static, f"pg_crank_{idx_c}", (rear_x, rear_y, cz), (px, py, cz), 0.018, segments=5, mat_role="mat_steel")
        static.append(cm.make_beveled_box(f"pg_pedal_{idx_c}", gl_size(0.13, 0.032, 0.08), center=gl_pos(px, py, cz + (0.04 if cz > 0.2 else -0.04)), bevel=0.0, mat_role="mat_dark_steel"))

    static.append(cm.make_cylinder("pg_drum", 0.125, 0.125, 0.095, segments=12, center=gl_pos(drum_x, drum_y, 0.13), rot_euler=gl_euler(math.pi / 2, 0, 0), bevel=0.0, mat_role="mat_steel"))
    static.append(cm.make_cylinder("pg_drum_rim", 0.140, 0.140, 0.022, segments=12, center=gl_pos(drum_x, drum_y, 0.09), rot_euler=gl_euler(math.pi / 2, 0, 0), bevel=0.0, mat_role="mat_rust_iron"))
    static.append(cm.make_cylinder("pg_drum_pulley", 0.075, 0.075, 0.03, segments=10, center=gl_pos(drum_x, drum_y, chain_z), rot_euler=gl_euler(math.pi / 2, 0, 0), bevel=0.0, mat_role="mat_dark_steel"))
    static.append(cm.make_beveled_box("pg_drum_mount", gl_size(0.22, 0.03, 0.16), center=gl_pos(drum_x, 0.70, 0.10), bevel=0.0, mat_role="mat_rust_iron"))
    make_rod_gl(static, "pg_drum_brace", (0.0, 0.86, bz + 0.04), (drum_x, 0.86, 0.09), 0.018, segments=5, mat_role="mat_rust_iron")
    make_rod_gl(static, "pg_chain_top", (-0.394, 0.879, chain_z), (0.051, 0.934, chain_z), 0.011, segments=5, mat_role="mat_dark_steel")
    make_rod_gl(static, "pg_chain_bot", (-0.346, 0.655, chain_z), (0.082, 0.788, chain_z), 0.011, segments=5, mat_role="mat_dark_steel")

    # Distribution box + yellow bulb + voltmeter + cables
    box_cx, box_cz = 0.30, 0.30
    static.append(cm.make_beveled_box("pg_dbox", gl_size(0.32, 0.30, 0.26), center=gl_pos(box_cx, 0.545, box_cz), bevel=0.006, mat_role="mat_steel_blue"))
    static.append(cm.make_beveled_box("pg_dbox_lid", gl_size(0.34, 0.035, 0.28), center=gl_pos(box_cx, 0.712, box_cz), bevel=0.0, mat_role="mat_steel"))
    static.append(cm.make_cylinder("pg_bulb_sock", 0.050, 0.056, 0.085, segments=8, center=gl_pos(0.32, 0.765, 0.26), bevel=0.0, mat_role="mat_brass"))
    static.append(cm.make_uv_sphere("pg_bulb", 0.072, segments=8, rings=5, center=gl_pos(0.32, 0.86, 0.26), scale=gl_size(1.0, 1.25, 1.0), mat_role="mat_glow_yellow"))
    make_gauge_gl(static, "pg_volt", 0.20, 0.63, 0.44, 0.052)
    for tz in (0.24, 0.36):
        static.append(cm.make_cylinder(f"pg_post_{tz}", 0.024, 0.026, 0.07, segments=6, center=gl_pos(0.115, 0.50, tz), rot_euler=gl_euler(0, 0, math.pi / 2), bevel=0.0, mat_role="mat_copper"))

    make_pipe_gl(static, "pg_cable_a", [(0.06, 0.86, 0.24), (0.02, 0.70, 0.24), (-0.02, 0.55, 0.26), (0.10, 0.50, 0.24)], 0.018, bevel_res=1, mat_role="mat_dark_steel")
    make_pipe_gl(static, "pg_cable_b", [(0.06, 0.855, 0.235), (0.13, 0.70, 0.31), (0.08, 0.52, 0.39), (0.10, 0.50, 0.36)], 0.018, bevel_res=1, mat_role="mat_dark_steel")
    make_pipe_gl(static, "pg_cable_c", [(0.16, 0.46, 0.42), (0.04, 0.42, 0.44), (-0.10, 0.42, 0.36), (0.06, 0.45, 0.29)], 0.017, bevel_res=1, mat_role="mat_dark_steel")
    make_pipe_gl(static, "pg_copper_link", [(0.19, 0.73, 0.26), (0.15, 0.80, 0.22), (0.10, 0.85, 0.20)], 0.013, bevel_res=1, mat_role="mat_copper")

    # Spare deck gear + wrench
    static.append(cm.make_cylinder("pg_spare_gear", 0.085, 0.085, 0.022, segments=10, center=gl_pos(-0.34, 0.408, 0.18), bevel=0.0, mat_role="mat_steel"))
    static.append(cm.make_beveled_box("pg_wrench", gl_size(0.048, 0.018, 0.18), center=gl_pos(-0.20, 0.405, 0.37), rot_euler=gl_euler(0, 0.4, 0), bevel=0.0, mat_role="mat_steel"))

    if level >= 2:
        # Heatsink + flywheel
        static.append(cm.make_beveled_box("pg_hs_core", gl_size(0.26, 0.18, 0.12), center=gl_pos(0.0, 0.60, -0.24), bevel=0.0, mat_role="mat_rust_iron"))
        for fi, fx in enumerate((-0.09, -0.03, 0.03, 0.09)):
            static.append(cm.make_beveled_box(f"pg_hs_fin_{fi}", gl_size(0.022, 0.22, 0.15), center=gl_pos(fx, 0.62, -0.24), bevel=0.0, mat_role="mat_dark_steel"))
        static.append(cm.make_torus("pg_flywheel", 0.155, 0.019, major_seg=12, minor_seg=4, center=gl_pos(drum_x, drum_y, 0.225), rot_euler=(0.0, math.pi / 2.0, 0.0), mat_role="mat_dark_steel"))
        static.append(cm.make_cylinder("pg_fly_hub", 0.042, 0.042, 0.045, segments=6, center=gl_pos(drum_x, drum_y, 0.225), rot_euler=gl_euler(math.pi / 2, 0, 0), bevel=0.0, mat_role="mat_steel"))

    if level >= 3:
        # Red beacon chimney + hazard toolbox + status bar
        static.append(cm.make_cylinder("pg_chimney", 0.040, 0.048, 0.44, segments=8, center=gl_pos(0.44, 0.94, 0.26), bevel=0.0, mat_role="mat_steel"))
        static.append(cm.make_torus("pg_chim_ring", 0.050, 0.011, major_seg=8, minor_seg=4, center=gl_pos(0.44, 1.10, 0.26), mat_role="mat_copper"))
        static.append(cm.make_uv_sphere("pg_beacon_red", 0.062, segments=7, rings=5, center=gl_pos(0.44, 1.24, 0.26), mat_role="mat_port_red"))
        static.append(cm.make_beveled_box("pg_tbox", gl_size(0.22, 0.21, 0.20), center=gl_pos(-0.30, 0.50, -0.28), bevel=0.0, mat_role="mat_rust_iron"))
        static.append(cm.make_beveled_box("pg_tbox_lid", gl_size(0.24, 0.035, 0.22), center=gl_pos(-0.30, 0.62, -0.28), bevel=0.0, mat_role="mat_hazard"))
        static.append(cm.make_beveled_box("pg_haz_bumper", gl_size(0.20, 0.06, 0.03), center=gl_pos(0.04, 0.69, 0.185), bevel=0.0, mat_role="mat_hazard"))
        static.append(cm.make_beveled_box("pg_disp_cyan", gl_size(0.14, 0.05, 0.012), center=gl_pos(0.34, 0.46, 0.434), bevel=0.0, mat_role="mat_glow_cyan"))

    anim_parts: list[ce.AnimatedPartSpec] = [
        ce.AnimatedPartSpec(
            "pedalWheel",
            rear_objs,
            pivot_bl=rear_piv,
            mj_joint={"type": "hinge", "axis": (1.0, 0.0, 0.0), "range": (-math.pi, math.pi), "damping": 0.15, "armature": 0.02, "mass_kg": 6.0},
        ),
        ce.AnimatedPartSpec(
            "pedalWheelR",
            front_objs,
            pivot_bl=front_piv,
            mj_joint={"type": "hinge", "axis": (1.0, 0.0, 0.0), "range": (-math.pi, math.pi), "damping": 0.15, "armature": 0.015, "mass_kg": 4.0},
        ),
    ]

    if worker:
        rider_objs: list[bpy.types.Object] = []
        # IMPORTANT: `shelterRenderer.ts` sets `rider.position.y = Math.sin(...)*0.015`, so rider pivot MUST be (0, 0, 0)!
        rider_objs.append(cm.make_uv_sphere("pg_r_pelvis", 0.16, segments=6, rings=4, center=gl_pos(-0.29, 1.24, 0.04), scale=gl_size(1.05, 0.8, 0.95), mat_role="mat_dark_steel"))
        rider_objs.append(cm.make_uv_sphere("pg_r_torso", 0.19, segments=7, rings=4, center=gl_pos(-0.12, 1.46, 0.02), scale=gl_size(0.82, 1.2, 0.78), rot_euler=gl_euler(0, 0, -0.4), mat_role="mat_pirate_cloth"))
        rider_objs.append(cm.make_uv_sphere("pg_r_head", 0.132, segments=6, rings=4, center=gl_pos(0.02, 1.73, 0.0), mat_role="mat_skin"))
        rider_objs.append(cm.make_beveled_box("pg_r_bandana", gl_size(0.25, 0.088, 0.24), center=gl_pos(0.015, 1.824, 0.0), rot_euler=gl_euler(0, 0, -0.4), bevel=0.0, mat_role="mat_hull_red"))
        rider_objs.append(cm.make_cone("pg_r_nose", 0.032, 0.06, segments=5, center=gl_pos(0.15, 1.72, 0.0), rot_euler=gl_euler(0, 0, -1.35), mat_role="mat_skin"))
        for s in (-1, 1):
            rider_objs.append(cm.make_uv_sphere(f"pg_r_eye_{s}", 0.020, segments=5, rings=4, center=gl_pos(0.135, 1.75, s * 0.055), mat_role="mat_dark_steel"))
            sh_p = (-0.05, 1.54, s * 0.13)
            hd_p = (0.21, 1.245, s * 0.19)
            make_rod_gl(rider_objs, f"pg_r_arm_{s}", sh_p, hd_p, 0.040, segments=5, mat_role="mat_pirate_cloth")
            rider_objs.append(cm.make_uv_sphere(f"pg_r_hand_{s}", 0.048, segments=5, rings=4, center=gl_pos(*hd_p), mat_role="mat_skin"))
        for li, (hip, knee, foot) in enumerate((
            ((-0.30, 1.24, 0.10), (-0.42, 0.95, 0.20), (-0.514, 0.712, 0.27)),
            ((-0.29, 1.24, -0.02), (-0.27, 1.05, 0.05), (-0.246, 0.867, 0.145)),
        )):
            make_rod_gl(rider_objs, f"pg_r_thigh_{li}", hip, knee, 0.050, segments=5, mat_role="mat_dark_steel")
            make_rod_gl(rider_objs, f"pg_r_shin_{li}", knee, foot, 0.042, segments=5, mat_role="mat_dark_steel")
            rider_objs.append(cm.make_beveled_box(f"pg_r_boot_{li}", gl_size(0.15, 0.06, 0.085), center=gl_pos(foot[0] - 0.02, foot[1], foot[2]), bevel=0.0, mat_role="mat_rubber_tire"))
        anim_parts.append(ce.AnimatedPartSpec("rider", rider_objs, pivot_bl=(0.0, 0.0, 0.0), mj_joint=None))

    hx_mj, hy_mj = {1: (0.92, 0.90), 2: (0.94, 0.92), 3: (0.96, 0.95)}[level]
    upper_hulls = [
        ce.UpperHullSpec("pg_frame_col", ((-0.35, -0.58, 0.39), (0.35, 0.54, 1.38))),
        ce.UpperHullSpec("pg_dbox_col", ((0.06, 0.06, 0.39), (0.50, 0.56, 1.32))),
    ]
    if level >= 2:
        upper_hulls.append(ce.UpperHullSpec("pg_rear_aux_col", ((-0.46, -0.48, 0.39), (-0.06, 0.22, 0.82))))
    if worker:
        upper_hulls.append(ce.UpperHullSpec("pg_rider_col", ((-0.24, -0.42, 1.18), (0.32, 0.26, 1.92))))

    suffix = "_worker" if worker else ""
    key_suffix = ":worker" if worker else ""
    return ce.AssetDescriptor(
        asset_id=f"pedal_generator_lv{level}{suffix}",
        asset_key=f"pedal_generator:lv{level}{key_suffix}",
        static_objects=static,
        animated_parts=anim_parts,
        base_half_xy_mj=(hx_mj, hy_mj),
        upper_hulls=upper_hulls,
        total_mass_kg=130.0 + level * 15.0 + (65.0 if worker else 0.0),
    )


# ---------------------------------------------------------------------------
# 3. LIGHTNING ROD (Lv1..3)
# ---------------------------------------------------------------------------

def build_lightning_rod(level: int) -> ce.AssetDescriptor:
    static: list[bpy.types.Object] = []
    cm.add_standard_facility_base(static, prefix="lr_base")

    y0, y1 = 0.40, 2.26
    w0, w1 = 0.36, 0.12
    half_at = lambda y: w0 + ((w1 - w0) * (y - y0)) / (y1 - y0)

    # 4 tapered copper legs + bolted steel gusset footplates
    for sx in (-1, 1):
        for sz in (-1, 1):
            make_rod_gl(static, f"lr_leg_{sx}_{sz}", (sx * w0, y0, sz * w0), (sx * w1, y1, sz * w1), 0.036, segments=6, mat_role="mat_copper")
            static.append(cm.make_beveled_box(f"lr_foot_{sx}_{sz}", gl_size(0.18, 0.045, 0.18), center=gl_pos(sx * w0, 0.415, sz * w0), bevel=0.0, mat_role="mat_steel"))
            static.append(cm.make_cylinder(f"lr_fbolt_{sx}_{sz}", 0.022, 0.020, 0.024, segments=5, center=gl_pos(sx * w0 + 0.04, 0.44, sz * w0), bevel=0.0, mat_role="mat_dark_steel", smooth=False))

    # Horizontal square rings + X-bracing
    ring_ys = [0.58, 0.98, 1.38, 1.78, 2.08] if level >= 2 else [0.58, 0.98, 1.38, 1.78]
    for ri, ry in enumerate(ring_ys):
        w = half_at(ry)
        make_rod_gl(static, f"lr_r_n_{ri}", (-w, ry, -w), (w, ry, -w), 0.024, segments=5, mat_role="mat_rust_iron")
        make_rod_gl(static, f"lr_r_s_{ri}", (-w, ry, w), (w, ry, w), 0.024, segments=5, mat_role="mat_rust_iron")
        make_rod_gl(static, f"lr_r_w_{ri}", (-w, ry, -w), (-w, ry, w), 0.024, segments=5, mat_role="mat_rust_iron")
        make_rod_gl(static, f"lr_r_e_{ri}", (w, ry, -w), (w, ry, w), 0.024, segments=5, mat_role="mat_rust_iron")

    for i in range(len(ring_ys) - 1):
        ya, yb = ring_ys[i], ring_ys[i + 1]
        wa, wb = half_at(ya), half_at(yb)
        flip = 1 if i % 2 == 0 else -1
        make_rod_gl(static, f"lr_x1_{i}", (-flip * wa, ya, -wa), (flip * wb, yb, -wb), 0.017, segments=5, mat_role="mat_rust_iron")
        make_rod_gl(static, f"lr_x2_{i}", (-flip * wa, ya, wa), (flip * wb, yb, wb), 0.017, segments=5, mat_role="mat_rust_iron")
        make_rod_gl(static, f"lr_x3_{i}", (-wa, ya, -flip * wa), (-wb, yb, flip * wb), 0.017, segments=5, mat_role="mat_rust_iron")
        make_rod_gl(static, f"lr_x4_{i}", (wa, ya, -flip * wa), (wb, yb, flip * wb), 0.017, segments=5, mat_role="mat_rust_iron")

    # Central copper spire + cone tip + lathe-turned ribbed ceramic insulators
    make_rod_gl(static, "lr_center_rod", (0, 0.40, 0), (0, 2.34, 0), 0.034, segments=6, mat_role="mat_copper")
    static.append(cm.make_cone("lr_tip_cone", 0.050, 0.18, segments=6, center=gl_pos(0, 2.42, 0), mat_role="mat_copper"))
    static.append(make_ribbed_insulator("lr_ins_center", gl_pos(0, 0.92, 0), outer_r=0.088, core_r=0.048, skirts=3, height=0.22, segments=8))
    static.append(cm.make_cylinder("lr_ins_collar", 0.052, 0.052, 0.08, segments=6, center=gl_pos(0, 0.78, 0), bevel=0.0, mat_role="mat_dark_steel"))

    ins_levels = [1.16, 1.62] if level >= 2 else [1.32]
    for il_i, iy in enumerate(ins_levels):
        w = half_at(iy)
        for sx in (-1, 1):
            for sz in (-1, 1):
                static.append(make_ribbed_insulator(f"lr_ins_{il_i}_{sx}_{sz}", gl_pos(sx * w, iy, sz * w), outer_r=0.072, core_r=0.038, skirts=2, height=0.18, segments=7))
                static.append(cm.make_cylinder(f"lr_ins_b_{il_i}_{sx}_{sz}", 0.042, 0.042, 0.07, segments=5, center=gl_pos(sx * w, iy - 0.12, sz * w), bevel=0.0, mat_role="mat_dark_steel"))

    # Top cross & triangle loop antennas
    ay = 2.56
    static.append(cm.make_cylinder("lr_ant_hub", 0.050, 0.050, 0.12, segments=8, center=gl_pos(0, 2.44, 0), bevel=0.0, mat_role="mat_dark_steel"))
    make_rod_gl(static, "lr_ant_x", (-0.40, ay, 0), (0.40, ay, 0), 0.022, segments=6, mat_role="mat_steel")
    make_rod_gl(static, "lr_ant_z", (0, ay, -0.34), (0, ay, 0.34), 0.022, segments=6, mat_role="mat_steel")
    for dx in (-0.26, -0.13, 0.13, 0.26):
        make_rod_gl(static, f"lr_ant_dx_{dx}", (dx, ay, -0.085), (dx, ay, 0.085), 0.014, segments=5, mat_role="mat_steel")
    for dz in (-0.22, -0.11, 0.11, 0.22):
        make_rod_gl(static, f"lr_ant_dz_{dz}", (-0.085, ay, dz), (0.085, ay, dz), 0.014, segments=5, mat_role="mat_steel")
    tri = [(0.36, ay - 0.03, 0), (0.55, ay + 0.15, 0), (0.36, ay + 0.33, 0)]
    for i in range(3):
        make_rod_gl(static, f"lr_tri_{i}", tri[i], tri[(i + 1) % 3], 0.017, segments=6, mat_role="mat_steel")

    if level >= 2:
        static.append(cm.make_beveled_box("lr_gbus", gl_size(0.10, 0.03, 0.16), center=gl_pos(0.34, 0.42, -0.36), bevel=0.003, mat_role="mat_copper"))
        make_rod_gl(static, "lr_grod_a", (0.34, 0.42, -0.36), (0.18, 0.66, -0.26), 0.019, segments=6, mat_role="mat_copper")
        make_rod_gl(static, "lr_grod_b", (0.34, 0.42, -0.36), (0.34, 0.62, -0.50), 0.022, segments=6, mat_role="mat_rust_iron")
        ay2 = 2.22
        make_rod_gl(static, "lr_ant2_x", (-0.20, ay2, 0), (0.20, ay2, 0), 0.013, segments=5, mat_role="mat_steel")
        make_rod_gl(static, "lr_ant2_z", (0, ay2, -0.18), (0, ay2, 0.18), 0.013, segments=5, mat_role="mat_steel")

    if level >= 3:
        # Trident crown
        static.append(cm.make_torus("lr_crown_ring", 0.12, 0.024, major_seg=10, minor_seg=4, center=gl_pos(0, 2.58, 0), mat_role="mat_copper"))
        for i in range(3):
            a = (i / 3.0) * math.tau
            make_rod_gl(static, f"lr_prong_{i}", (math.cos(a) * 0.11, 2.58, math.sin(a) * 0.11), (math.cos(a) * 0.16, 2.82, math.sin(a) * 0.16), 0.014, segments=5, mat_role="mat_copper")
            static.append(cm.make_uv_sphere(f"lr_prong_ball_{i}", 0.026, segments=6, rings=4, center=gl_pos(math.cos(a) * 0.16, 2.84, math.sin(a) * 0.16), mat_role="mat_brass"))

    # Hazard lightning warning sign on front-left post
    static.append(cm.make_cylinder("lr_sign_post", 0.032, 0.038, 0.44, segments=6, center=gl_pos(-0.50, 0.60, 0.40), bevel=0.0, mat_role="mat_wood_trim"))
    sign_rot = gl_euler(0, 0.46, 0)
    sign_m = mathutils.Euler(sign_rot, "XYZ").to_matrix()
    sign_c = mathutils.Vector(gl_pos(-0.50, 0.98, 0.40))
    static.append(cm.make_beveled_box("lr_sign_plate", gl_size(0.35, 0.40, 0.035), center=tuple(sign_c), rot_euler=sign_rot, bevel=0.004, mat_role="mat_hazard"))
    bolt_p = sign_c + sign_m @ mathutils.Vector((0.024, 0.0, 0.02))
    static.append(cm.make_beveled_box("lr_sign_bolt1", gl_size(0.015, 0.10, 0.045), center=tuple(bolt_p), rot_euler=sign_rot, bevel=0.0, mat_role="mat_dark_steel"))
    bar_p = sign_c + sign_m @ mathutils.Vector((0.024, 0.0, -0.13))
    static.append(cm.make_beveled_box("lr_sign_bar", gl_size(0.015, 0.26, 0.065), center=tuple(bar_p), rot_euler=sign_rot, bevel=0.0, mat_role="mat_dark_steel"))

    # Coiled copper/dark ground straps
    make_pipe_gl(static, "lr_gnd_a", [(0.16, 1.50, 0.16), (0.26, 1.00, 0.24), (0.32, 0.50, 0.30), (0.46, 0.43, 0.38), (0.58, 0.46, 0.26)], 0.020, bevel_res=1, mat_role="mat_copper")
    make_pipe_gl(static, "lr_gnd_b", [(0.58, 0.46, 0.26), (0.46, 0.43, 0.12), (0.28, 0.43, 0.10), (0.34, 0.44, 0.30)], 0.020, bevel_res=1, mat_role="mat_dark_steel")
    if level >= 3:
        make_pipe_gl(static, "lr_gnd_c", [(0.60, 0.48, 0.36), (0.50, 0.42, 0.52), (0.32, 0.43, 0.50), (0.28, 0.45, 0.34)], 0.020, bevel_res=1, mat_role="mat_copper")

    # Top electric `arc` sparks
    arc_piv_bl = gl_pos(0.0, 2.46 if level < 3 else 2.66, 0.0)
    arc_objs: list[bpy.types.Object] = []
    for i in range(5):
        a = (i / 5.0) * math.tau
        arc_objs.append(
            make_octa(
                f"lr_spark_{i}",
                0.060,
                center=(arc_piv_bl[0] + math.sin(a) * 0.11, arc_piv_bl[1] + math.cos(a) * 0.11, arc_piv_bl[2] + math.sin(a * 2) * 0.05),
                scale=(0.6, 0.6, 1.8),
                mat_role="mat_glow_cyan",
            )
        )

    hx_mj, hy_mj = {1: (0.78, 0.78), 2: (0.80, 0.80), 3: (0.84, 0.84)}[level]
    upper_hulls = [
        ce.UpperHullSpec("lr_tower_lo", ((-0.46, -0.46, 0.39), (0.46, 0.46, 1.35))),
        ce.UpperHullSpec("lr_tower_mid", ((-0.34, -0.34, 1.33), (0.34, 0.34, 2.38))),
        ce.UpperHullSpec("lr_ant_col", ((-0.42, -0.46, 2.36), (0.42, 0.62, 2.95))),
        ce.UpperHullSpec("lr_sign_col", ((0.18, -0.72, 0.39), (0.60, -0.28, 1.25))),
    ]
    if level == 1:
        # Cover front ports that protrude past 0.78 m on Lv1 base
        upper_hulls.append(ce.UpperHullSpec("lr_ports_col", ((0.68, -0.55, 0.33), (0.86, 0.55, 0.50))))

    return ce.AssetDescriptor(
        asset_id=f"lightning_rod_lv{level}",
        asset_key=f"lightning_rod:lv{level}",
        static_objects=static,
        animated_parts=[
            ce.AnimatedPartSpec(
                "arc",
                arc_objs,
                pivot_bl=arc_piv_bl,
                mj_joint={"type": "hinge", "axis": (0.0, 0.0, 1.0), "range": (-math.pi, math.pi), "damping": 0.2, "armature": 0.01, "mass_kg": 0.4},
            ),
        ],
        base_half_xy_mj=(hx_mj, hy_mj),
        upper_hulls=upper_hulls,
        total_mass_kg=115.0 + level * 15.0,
    )


# ---------------------------------------------------------------------------
# 4. WOK RADAR (Lv1..3)
# ---------------------------------------------------------------------------

def build_wok_radar(level: int) -> ce.AssetDescriptor:
    static: list[bpy.types.Object] = []
    cm.add_standard_facility_base(static, prefix="wr_base")

    pole_x, pole_z = 0.26, 0.0
    # Segmented ribbed green bamboo mast + node rings + rope lashings
    static.append(cm.make_cylinder("wr_bam_0", 0.115, 0.105, 0.52, segments=10, center=gl_pos(pole_x, 0.66, pole_z), bevel=0.0, mat_role="mat_bamboo"))
    static.append(cm.make_cylinder("wr_bam_1", 0.105, 0.095, 0.50, segments=10, center=gl_pos(pole_x, 1.15, pole_z), bevel=0.0, mat_role="mat_bamboo"))
    static.append(cm.make_cylinder("wr_bam_2", 0.095, 0.085, 0.44, segments=10, center=gl_pos(pole_x, 1.60, pole_z), bevel=0.0, mat_role="mat_bamboo"))
    for ni, ny in enumerate((0.92, 1.38, 1.80)):
        static.append(cm.make_torus(f"wr_node_{ni}", 0.110, 0.019, major_seg=8, minor_seg=4, center=gl_pos(pole_x, ny, pole_z), mat_role="mat_wood_trim"))
    for li in range(2):
        static.append(cm.make_torus(f"wr_lash_{li}", 0.114, 0.024, major_seg=8, minor_seg=4, center=gl_pos(pole_x, 1.04 + li * 0.08, pole_z), mat_role="mat_rope_tan"))
    static.append(cm.make_cylinder("wr_mast_collar", 0.092, 0.085, 0.12, segments=8, center=gl_pos(pole_x, 1.85, pole_z), bevel=0.0, mat_role="mat_steel"))
    static.append(cm.make_beveled_box("wr_mast_cap", gl_size(0.18, 0.06, 0.18), center=gl_pos(pole_x, 1.79, pole_z), bevel=0.0, mat_role="mat_dark_steel"))

    # Animated `radar`: wok dish + rim + rust patina + copper feed tripod + beacon tip
    radar_piv_bl = gl_pos(pole_x, 1.90, pole_z)
    tilt_m_gl = mathutils.Euler((0.62, 0.0, 0.30), "XYZ").to_matrix()
    tilt_m_bl = _P_GL_TO_BL @ tilt_m_gl @ _P_BL_TO_GL
    tilt_rot_bl = tuple(tilt_m_bl.to_euler("XYZ"))
    tilt_origin_bl = mathutils.Vector(radar_piv_bl) + mathutils.Vector((0.0, 0.0, 0.16))

    def _in_tilt(px: float, py: float, pz: float) -> tuple[float, float, float]:
        v = tilt_origin_bl + tilt_m_bl @ mathutils.Vector(gl_pos(px, py, pz))
        return (float(v.x), float(v.y), float(v.z))

    s = 0.62
    wok_prof = [
        (0.0, 0.0),
        (0.28 * s, 0.05 * s),
        (0.56 * s, 0.17 * s),
        (0.76 * s, 0.36 * s),
        (0.81 * s, 0.41 * s),
        (0.76 * s, 0.44 * s),
        (0.71 * s, 0.39 * s),
        (0.51 * s, 0.21 * s),
        (0.24 * s, 0.09 * s),
        (0.0, 0.055 * s),
    ]
    radar_objs: list[bpy.types.Object] = []
    radar_objs.append(cm.make_lathe("wr_wok_dish", wok_prof, segments=14, center=tuple(tilt_origin_bl), rot_euler=tilt_rot_bl, mat_role="mat_steel"))
    radar_objs.append(cm.make_torus("wr_wok_rim", 0.505, 0.040, major_seg=14, minor_seg=4, center=_in_tilt(0, 0.26, 0), rot_euler=tilt_rot_bl, mat_role="mat_rust_iron"))
    radar_objs.append(cm.make_torus("wr_wok_lip", 0.490, 0.018, major_seg=14, minor_seg=4, center=_in_tilt(0, 0.238, 0), rot_euler=tilt_rot_bl, mat_role="mat_dark_steel"))
    for pi, (px, py, pz, pr) in enumerate(((0.28, 0.15, -0.15, 0.09), (-0.23, 0.20, 0.14, 0.075))):
        radar_objs.append(cm.make_cylinder(f"wr_patina_{pi}", pr, pr * 0.85, 0.014, segments=6, center=_in_tilt(px, py, pz), rot_euler=tilt_rot_bl, bevel=0.0, mat_role="mat_rust_dark"))

    for i in range(3):
        a = (i / 3.0) * math.tau + 0.6
        p_a = _in_tilt(math.cos(a) * 0.46, 0.22, math.sin(a) * 0.46)
        p_b = _in_tilt(0.0, 0.46, 0.0)
        radar_objs.append(cm.make_directed_object(cm.make_cylinder, f"wr_tripod_{i}", p_a, p_b, 0.022, 0.022, segments=5, bevel=0.0, mat_role="mat_copper"))

    radar_objs.append(cm.make_cylinder("wr_feed_body", 0.11, 0.085, 0.20, segments=8, center=_in_tilt(0, 0.52, 0), rot_euler=tilt_rot_bl, bevel=0.0, mat_role="mat_steel"))
    radar_objs.append(cm.make_cylinder("wr_feed_cap", 0.135, 0.135, 0.05, segments=8, center=_in_tilt(0, 0.63, 0), rot_euler=tilt_rot_bl, bevel=0.0, mat_role="mat_steel"))
    radar_objs.append(cm.make_uv_sphere("wr_feed_tip", 0.065, segments=7, rings=5, center=_in_tilt(0, 0.68, 0), mat_role="mat_glow_cyan"))

    # Wood radio coil box
    cx, cz, base_y, box_h = -0.28, 0.20, 0.40, 0.56
    for sx in (-1, 1):
        for sz in (-1, 1):
            static.append(cm.make_beveled_box(f"wr_rpost_{sx}_{sz}", gl_size(0.07, box_h, 0.07), center=gl_pos(cx + sx * 0.24, base_y + box_h * 0.5, cz + sz * 0.21), bevel=0.0, mat_role="mat_wood_trim"))
    static.append(cm.make_beveled_box("wr_rbox_top", gl_size(0.56, 0.05, 0.50), center=gl_pos(cx, base_y + box_h + 0.02, cz), bevel=0.004, mat_role="mat_wood_deck"))
    static.append(cm.make_beveled_box("wr_rbox_bot", gl_size(0.56, 0.04, 0.50), center=gl_pos(cx, base_y + 0.02, cz), bevel=0.0, mat_role="mat_wood_trim"))
    for i in range(3):
        py = base_y + 0.12 + i * 0.16
        static.append(cm.make_beveled_box(f"wr_rslat_b_{i}", gl_size(0.48, 0.10, 0.03), center=gl_pos(cx, py, cz - 0.21), bevel=0.0, mat_role="mat_wood_deck"))
        static.append(cm.make_beveled_box(f"wr_rslat_l_{i}", gl_size(0.03, 0.10, 0.38), center=gl_pos(cx - 0.24, py, cz), bevel=0.0, mat_role="mat_wood_deck"))
        static.append(cm.make_beveled_box(f"wr_rslat_f_{i}", gl_size(0.48, 0.10, 0.03), center=gl_pos(cx, py, cz + 0.21), bevel=0.0, mat_role="mat_wood_deck"))

    # Top spiral copper/brass coil + ceramic feedthroughs
    for i in range(3):
        static.append(cm.make_torus(f"wr_top_coil_{i}", 0.20 - i * 0.055, 0.024, major_seg=9, minor_seg=4, center=gl_pos(cx - 0.02, base_y + box_h + 0.07, cz + 0.02), mat_role="mat_copper" if i % 2 == 0 else "mat_brass"))
    static.append(cm.make_cylinder("wr_bush_a", 0.045, 0.050, 0.04, segments=6, center=gl_pos(cx - 0.25, base_y + box_h + 0.04, cz - 0.14), bevel=0.0, mat_role="mat_ceramic_white"))
    static.append(cm.make_cylinder("wr_bush_b", 0.045, 0.050, 0.04, segments=6, center=gl_pos(cx + 0.22, base_y + box_h + 0.04, cz - 0.02), bevel=0.0, mat_role="mat_ceramic_white"))
    make_gauge_gl(static, "wr_dial", cx - 0.02, base_y + 0.30, cz + 0.225, 0.105, facing_dir_gl=(0.22, 0.14, 0.96))
    for i in range(2):
        static.append(cm.make_torus(f"wr_vcoil_{i}", 0.070 - i * 0.015, 0.016, major_seg=8, minor_seg=4, center=gl_pos(cx + 0.16, base_y + 0.16 + i * 0.09, cz), mat_role="mat_copper"))

    # Brass deck compass
    static.append(cm.make_cylinder("wr_comp_base", 0.165, 0.160, 0.065, segments=10, center=gl_pos(0.02, 0.43, 0.56), bevel=0.0, mat_role="mat_brass"))
    static.append(cm.make_torus("wr_comp_rim", 0.162, 0.024, major_seg=10, minor_seg=4, center=gl_pos(0.02, 0.465, 0.56), mat_role="mat_brass"))
    static.append(cm.make_cylinder("wr_comp_face", 0.138, 0.138, 0.020, segments=10, center=gl_pos(0.02, 0.468, 0.56), bevel=0.0, mat_role="mat_ceramic_white"))
    static.append(cm.make_beveled_box("wr_comp_n_r", gl_size(0.016, 0.014, 0.115), center=gl_pos(0.02, 0.486, 0.59), rot_euler=gl_euler(0, 0.5, 0), bevel=0.0, mat_role="mat_hull_red"))
    static.append(cm.make_beveled_box("wr_comp_n_g", gl_size(0.014, 0.014, 0.090), center=gl_pos(0.02, 0.486, 0.53), rot_euler=gl_euler(0, -0.9, 0), bevel=0.0, mat_role="mat_foliage"))

    # Secondary steel antenna mast + cables
    ax, az = 0.66, -0.30
    static.append(cm.make_cylinder("wr_ant_base", 0.028, 0.026, 0.16, segments=8, center=gl_pos(ax, 0.47, az), bevel=0.0, mat_role="mat_dark_steel"))
    static.append(cm.make_cylinder("wr_ant_pole", 0.022, 0.018, 0.78, segments=8, center=gl_pos(ax, 0.94, az), bevel=0.0, mat_role="mat_steel"))
    for bi, (by, bw) in enumerate(((1.16, 0.24), (1.02, 0.17), (0.90, 0.12))):
        static.append(cm.make_beveled_box(f"wr_ant_bar_{bi}", gl_size(bw, 0.022, 0.022), center=gl_pos(ax, by, az), bevel=0.0, mat_role="mat_steel"))
    static.append(cm.make_uv_sphere("wr_ant_top", 0.028, segments=6, rings=5, center=gl_pos(ax, 1.34, az), mat_role="mat_steel"))

    make_pipe_gl(static, "wr_cab_a", [(cx + 0.20, base_y + 0.12, cz - 0.02), (0.04, 0.44, 0.16), (0.36, 0.43, 0.04), (ax - 0.02, 0.46, az + 0.02)], 0.024, bevel_res=1, mat_role="mat_dark_steel")
    make_pipe_gl(static, "wr_cab_b", [(ax - 0.02, 0.46, az + 0.02), (ax - 0.03, 0.85, az), (ax - 0.02, 1.28, az)], 0.022, bevel_res=1, mat_role="mat_dark_steel")

    if level >= 2:
        static.append(cm.make_beveled_box("wr_side_arm", gl_size(0.22, 0.05, 0.05), center=gl_pos(pole_x - 0.20, 1.34, pole_z + 0.04), bevel=0.0, mat_role="mat_steel"))
        m_gl = mathutils.Euler((0.50, 0.0, -0.30), "XYZ").to_matrix()
        m_bl = _P_GL_TO_BL @ m_gl @ _P_BL_TO_GL
        m_rot_bl = tuple(m_bl.to_euler("XYZ"))
        m_orig_bl = mathutils.Vector(gl_pos(pole_x - 0.34, 1.44, pole_z + 0.04))
        ms = 0.26
        mini_prof = [(0.0, 0.0), (0.28 * ms, 0.05 * ms), (0.56 * ms, 0.17 * ms), (0.81 * ms, 0.41 * ms), (0.76 * ms, 0.44 * ms), (0.24 * ms, 0.09 * ms), (0.0, 0.055 * ms)]
        static.append(cm.make_lathe("wr_mini_dish", mini_prof, segments=10, center=tuple(m_orig_bl), rot_euler=m_rot_bl, mat_role="mat_steel"))
        rim_p = m_orig_bl + m_bl @ mathutils.Vector(gl_pos(0, 0.108, 0))
        static.append(cm.make_torus("wr_mini_rim", 0.212, 0.020, major_seg=10, minor_seg=4, center=tuple(rim_p), rot_euler=m_rot_bl, mat_role="mat_rust_iron"))
        feed_p = m_orig_bl + m_bl @ mathutils.Vector(gl_pos(0, 0.22, 0))
        static.append(cm.make_uv_sphere("wr_mini_tip", 0.030, segments=6, rings=4, center=tuple(feed_p), mat_role="mat_steel"))
        static.append(cm.make_uv_sphere("wr_box_lamp", 0.040, segments=6, rings=4, center=gl_pos(cx + 0.20, base_y + box_h + 0.09, cz + 0.16), mat_role="mat_glow_yellow"))

    if level >= 3:
        static.append(cm.make_cylinder("wr_ant_ext", 0.018, 0.014, 0.34, segments=6, center=gl_pos(ax - 0.12, 1.50, az - 0.06), bevel=0.0, mat_role="mat_steel"))
        static.append(cm.make_uv_sphere("wr_ant_beacon", 0.036, segments=6, rings=4, center=gl_pos(ax - 0.12, 1.68, az - 0.06), mat_role="mat_glow_cyan"))
        static.append(cm.make_uv_sphere("wr_pole_beacon", 0.052, segments=7, rings=5, center=gl_pos(pole_x, 2.02, pole_z), mat_role="mat_glow_cyan"))
        make_pipe_gl(static, "wr_cu_strap", [(pole_x - 0.08, 0.62, pole_z + 0.08), (pole_x - 0.16, 0.45, pole_z + 0.16), (pole_x - 0.02, 0.42, pole_z + 0.24)], 0.018, bevel_res=1, mat_role="mat_copper")
        static.append(cm.make_beveled_box("wr_haz_pad", gl_size(0.16, 0.03, 0.16), center=gl_pos(cx, base_y + 0.02, cz + 0.34), bevel=0.0, mat_role="mat_hazard"))

    hx_mj, hy_mj = {1: (0.84, 0.84), 2: (0.86, 0.86), 3: (0.90, 0.90)}[level]
    upper_hulls = [
        ce.UpperHullSpec("wr_pole_col", ((-0.16, 0.10, 0.39), (0.16, 0.42, 2.12 if level >= 3 else 1.92))),
        ce.UpperHullSpec("wr_rbox_col", ((-0.08, -0.58, 0.39), (0.48, 0.04, 1.18))),
        ce.UpperHullSpec("wr_comp_col", ((0.36, -0.18, 0.39), (0.76, 0.22, 0.54))),
        ce.UpperHullSpec("wr_ant_col", ((-0.42, 0.52, 0.39), (-0.14, 0.80, 1.76))),
    ]
    if level >= 2:
        upper_hulls.append(ce.UpperHullSpec("wr_mini_col", ((-0.26, -0.34, 1.24), (0.28, 0.20, 1.82))))

    return ce.AssetDescriptor(
        asset_id=f"wok_radar_lv{level}",
        asset_key=f"wok_radar:lv{level}",
        static_objects=static,
        animated_parts=[
            ce.AnimatedPartSpec(
                "radar",
                radar_objs,
                pivot_bl=radar_piv_bl,
                mj_joint={"type": "hinge", "axis": (0.0, 0.0, 1.0), "range": (-math.pi, math.pi), "damping": 0.25, "armature": 0.02, "mass_kg": 8.0},
            ),
        ],
        base_half_xy_mj=(hx_mj, hy_mj),
        upper_hulls=upper_hulls,
        total_mass_kg=120.0 + level * 15.0,
    )


# ---------------------------------------------------------------------------
# 5. MEGAPHONE (Lv1..3)
# ---------------------------------------------------------------------------

def build_megaphone(level: int) -> ce.AssetDescriptor:
    static: list[bpy.types.Object] = []
    cm.add_standard_facility_base(static, prefix="mg_base")

    mouth_r = {1: 0.30, 2: 0.34, 3: 0.38}[level]
    horn_len = {1: 0.46, 2: 0.52, 3: 0.58}[level]
    throat_r = 0.135
    pole_x, pole_z, pole_top = -0.46, -0.20, 1.52

    # Timber mast + bolted steel base flange + rope lashings + top bracket
    static.append(cm.make_cylinder("mg_pole_flange", 0.165, 0.145, 0.06, segments=10, center=gl_pos(pole_x, 0.43, pole_z), bevel=0.0, mat_role="mat_steel"))
    make_bolt_cluster_circle(static, "mg_pole_bolts", gl_pos(pole_x, 0.465, pole_z), 0.12, 4, bolt_r=0.020, bolt_h=0.018, mat_role="mat_dark_steel")
    static.append(cm.make_cylinder("mg_pole", 0.074, 0.058, pole_top - 0.46, segments=8, center=gl_pos(pole_x, (pole_top + 0.46) * 0.5, pole_z), bevel=0.0, mat_role="mat_wood_trim"))
    static.append(cm.make_torus("mg_band_lo", 0.075, 0.016, major_seg=10, minor_seg=4, center=gl_pos(pole_x, 0.60, pole_z), mat_role="mat_steel"))
    static.append(cm.make_torus("mg_band_hi", 0.065, 0.016, major_seg=10, minor_seg=4, center=gl_pos(pole_x, 1.34, pole_z), mat_role="mat_steel"))
    for li in range(3):
        static.append(cm.make_torus(f"mg_lash_{li}", 0.063, 0.015, major_seg=10, minor_seg=4, center=gl_pos(pole_x, 1.40 + li * 0.035, pole_z), mat_role="mat_rope_tan"))
    static.append(cm.make_beveled_box("mg_pole_cap", gl_size(0.13, 0.12, 0.13), center=gl_pos(pole_x, pole_top, pole_z), bevel=0.0, mat_role="mat_steel"))

    # Smooth lathe-flared horn + phase plug + rust clamp bands + rear driver
    horn_dir_gl = mathutils.Vector((0.80, 0.32, 0.50)).normalized()
    horn_dir_bl = mathutils.Vector(gl_pos(horn_dir_gl.x, horn_dir_gl.y, horn_dir_gl.z)).normalized()
    horn_q_bl = horn_dir_bl.to_track_quat("Z", "Y")
    horn_rot_bl = tuple(horn_q_bl.to_euler("XYZ"))
    horn_c_bl = mathutils.Vector(gl_pos(pole_x + 0.30, 1.74, pole_z + 0.12))

    def _along_horn(d: float) -> tuple[float, float, float]:
        p = horn_c_bl + horn_dir_bl * d
        return (float(p.x), float(p.y), float(p.z))

    hh = 0.5 * horn_len
    horn_prof = [
        (0.0, -hh),
        (throat_r, -hh),
        (throat_r + (mouth_r - throat_r) * 0.28, -hh * 0.4),
        (throat_r + (mouth_r - throat_r) * 0.62, hh * 0.25),
        (mouth_r * 0.94, hh * 0.85),
        (mouth_r, hh),
        (mouth_r * 0.92, hh),
        (throat_r * 0.72, -hh * 0.5),
        (0.0, -hh * 0.6),
    ]
    static.append(cm.make_lathe("mg_horn_bell", horn_prof, segments=14, center=tuple(horn_c_bl), rot_euler=horn_rot_bl, mat_role="mat_steel"))
    static.append(cm.make_torus("mg_horn_lip", mouth_r, 0.032, major_seg=14, minor_seg=4, center=_along_horn(hh), rot_euler=horn_rot_bl, mat_role="mat_steel"))
    static.append(cm.make_cylinder("mg_phase_plug", 0.088, 0.045, 0.13, segments=8, center=_along_horn(hh * 0.55), rot_euler=horn_rot_bl, bevel=0.0, mat_role="mat_steel"))
    static.append(cm.make_uv_sphere("mg_plug_tip", 0.046, segments=6, rings=4, center=_along_horn(hh * 0.55 + 0.065), mat_role="mat_steel"))
    for bi, t in enumerate((0.30, 0.62)):
        rb = throat_r + t * (mouth_r - throat_r)
        static.append(cm.make_torus(f"mg_hband_{bi}", rb + 0.008, 0.018, major_seg=12, minor_seg=4, center=_along_horn(-hh + t * horn_len), rot_euler=horn_rot_bl, mat_role="mat_rust_iron"))
    static.append(cm.make_cylinder("mg_driver", 0.165, 0.155, 0.14, segments=10, center=_along_horn(-hh - 0.07), rot_euler=horn_rot_bl, bevel=0.0, mat_role="mat_steel"))
    static.append(cm.make_cylinder("mg_driver_rim", 0.175, 0.175, 0.03, segments=10, center=_along_horn(-hh - 0.145), rot_euler=horn_rot_bl, bevel=0.0, mat_role="mat_rust_iron"))
    static.append(cm.make_uv_sphere("mg_driver_cap", 0.115, segments=8, rings=5, center=_along_horn(-hh - 0.16), mat_role="mat_dark_steel"))

    if level >= 3:
        rb0 = throat_r + 0.66 * (mouth_r - throat_r) + 0.008
        rb1 = throat_r + 0.84 * (mouth_r - throat_r) + 0.008
        static.append(cm.make_cylinder("mg_horn_haz", rb0, rb1, horn_len * 0.18, segments=14, center=_along_horn(-hh + 0.75 * horn_len), rot_euler=horn_rot_bl, bevel=0.0, mat_role="mat_hazard"))

    if level >= 2:
        arcs = 3 if level == 3 else 2
        span = math.pi * 0.62
        arc_q = horn_q_bl @ mathutils.Euler((0.0, 0.0, -span * 0.5), "XYZ").to_quaternion()
        arc_rot = tuple(arc_q.to_euler("XYZ"))
        for i in range(arcs):
            r = mouth_r + 0.08 + i * 0.10
            static.append(cm.make_torus(f"mg_wave_{i}", r, 0.026, major_seg=10, minor_seg=4, arc_rad=span, center=_along_horn(hh + 0.11 + i * 0.09), rot_euler=arc_rot, mat_role="mat_pink_wave"))

    # Struts from pole to horn pivot
    piv_gl = (pole_x + 0.30 - horn_dir_gl.x * horn_len * 0.35, 1.74 - horn_dir_gl.y * horn_len * 0.35, pole_z + 0.12 - horn_dir_gl.z * horn_len * 0.35)
    make_rod_gl(static, "mg_brace_hi", (pole_x, pole_top, pole_z), piv_gl, 0.032, segments=6, mat_role="mat_steel")
    make_rod_gl(static, "mg_brace_lo", (pole_x, pole_top - 0.32, pole_z), piv_gl, 0.024, segments=6, mat_role="mat_steel")
    make_pipe_gl(static, "mg_cable_a", [
        (pole_x + 0.30 - horn_dir_gl.x * (hh + 0.18), 1.74 - horn_dir_gl.y * (hh + 0.18), pole_z + 0.12 - horn_dir_gl.z * (hh + 0.18)),
        (pole_x + 0.10, 1.30, pole_z - 0.04),
        (-0.22, 0.50, -0.40),
        (0.04, 0.45, -0.42),
    ], 0.020, bevel_res=1, mat_role="mat_dark_steel")

    # Retro CRT TV
    tv_w = {1: 0.62, 2: 0.72, 3: 0.78}[level]
    tv_h = {1: 0.50, 2: 0.58, 3: 0.62}[level]
    tv_x, tv_z = 0.24, -0.14
    tv_y = 0.44 + tv_h * 0.5
    static.append(cm.make_beveled_box("mg_tv_body", gl_size(tv_w, tv_h, 0.42), center=gl_pos(tv_x, tv_y, tv_z), bevel=0.012, mat_role="mat_canvas"))
    static.append(cm.make_beveled_box("mg_tv_crt", gl_size(tv_w * 0.72, tv_h * 0.72, 0.16), center=gl_pos(tv_x, tv_y + 0.01, tv_z - 0.27), bevel=0.008, mat_role="mat_wood_light"))
    static.append(cm.make_beveled_box("mg_tv_bezel", gl_size(tv_w * 0.66, tv_h * 0.78, 0.03), center=gl_pos(tv_x - tv_w * 0.13, tv_y + 0.01, tv_z + 0.215), bevel=0.0, mat_role="mat_dark_steel"))
    static.append(cm.make_beveled_box("mg_tv_screen", gl_size(tv_w * 0.58, tv_h * 0.68, 0.02), center=gl_pos(tv_x - tv_w * 0.13, tv_y + 0.01, tv_z + 0.232), bevel=0.0, mat_role="mat_steel_blue"))
    static.append(cm.make_beveled_box("mg_tv_glint", gl_size(0.045, tv_h * 0.40, 0.010), center=gl_pos(tv_x - tv_w * 0.24, tv_y + 0.04, tv_z + 0.244), rot_euler=gl_euler(0, 0, 0.5), bevel=0.0, mat_role="mat_pipe_cyan"))
    kx = tv_x + tv_w * 0.34
    for di, ky in enumerate((0.16, 0.04)):
        static.append(cm.make_cylinder(f"mg_dial_{di}", 0.048, 0.044, 0.04, segments=8, center=gl_pos(kx, tv_y + ky, tv_z + 0.225), rot_euler=gl_euler(math.pi / 2, 0, 0), bevel=0.0, mat_role="mat_steel"))
    for gi, gy in enumerate((-0.06, -0.10, -0.14)):
        static.append(cm.make_beveled_box(f"mg_grille_{gi}", gl_size(0.11, 0.016, 0.012), center=gl_pos(kx, tv_y + gy, tv_z + 0.215), bevel=0.0, mat_role="mat_dark_steel"))
    static.append(cm.make_uv_sphere("mg_tv_led", 0.022, segments=6, rings=4, center=gl_pos(kx, tv_y - tv_h * 0.40, tv_z + 0.22), mat_role="mat_port_red"))
    for fx in (-1, 1):
        static.append(cm.make_beveled_box(f"mg_tv_foot_{fx}", gl_size(0.10, 0.05, 0.34), center=gl_pos(tv_x + fx * tv_w * 0.32, 0.42, tv_z), bevel=0.0, mat_role="mat_dark_steel"))

    if level >= 2:
        # Rabbit-ear antenna
        base_ant = (tv_x, tv_y + tv_h * 0.5 + 0.02, tv_z - 0.04)
        static.append(cm.make_cylinder("mg_ant_base", 0.075, 0.095, 0.05, segments=8, center=gl_pos(*base_ant), bevel=0.0, mat_role="mat_steel"))
        for side in (-1, 1):
            p1 = (base_ant[0] + side * 0.17, base_ant[1] + 0.26, base_ant[2])
            p2 = (p1[0] + side * 0.10, p1[1] + 0.15, p1[2] + 0.04)
            make_rod_gl(static, f"mg_ear_{side}_a", base_ant, p1, 0.012, segments=5, mat_role="mat_steel")
            make_rod_gl(static, f"mg_ear_{side}_b", p1, p2, 0.011, segments=5, mat_role="mat_steel")
            static.append(cm.make_uv_sphere(f"mg_ear_tip_{side}", 0.022, segments=5, rings=4, center=gl_pos(*p2), mat_role="mat_steel"))

        # Cassette deck
        cx_d, cz_d = 0.36, 0.44
        static.append(cm.make_beveled_box("mg_cass_body", gl_size(0.46, 0.15, 0.26), center=gl_pos(cx_d, 0.475, cz_d), bevel=0.005, mat_role="mat_canvas"))
        static.append(cm.make_beveled_box("mg_cass_top", gl_size(0.48, 0.03, 0.28), center=gl_pos(cx_d, 0.555, cz_d), bevel=0.0, mat_role="mat_steel"))
        static.append(cm.make_beveled_box("mg_cass_win", gl_size(0.28, 0.08, 0.02), center=gl_pos(cx_d - 0.02, 0.475, cz_d + 0.135), bevel=0.0, mat_role="mat_dark_steel"))
        for ri, rx in enumerate((-0.12, 0.06)):
            static.append(cm.make_cylinder(f"mg_spool_{ri}", 0.056, 0.056, 0.02, segments=8, center=gl_pos(cx_d + rx, 0.575, cz_d), bevel=0.0, mat_role="mat_steel"))
            static.append(cm.make_cylinder(f"mg_spool_c_{ri}", 0.024, 0.024, 0.03, segments=6, center=gl_pos(cx_d + rx, 0.58, cz_d), bevel=0.0, mat_role="mat_dark_steel"))
        for b in range(3):
            static.append(cm.make_beveled_box(f"mg_cbtn_{b}", gl_size(0.048, 0.028, 0.038), center=gl_pos(cx_d + 0.12 + b * 0.055, 0.575, cz_d + 0.07), bevel=0.0, mat_role="mat_port_red" if b == 0 else "mat_steel"))
        make_pipe_gl(static, "mg_cable_b", [(cx_d - 0.20, 0.47, cz_d - 0.10), (0.10, 0.44, 0.22), (tv_x - 0.12, 0.45, tv_z + 0.22)], 0.018, bevel_res=1, mat_role="mat_dark_steel")

    if level >= 3:
        # Pole tweeter horn
        tw_p = (pole_x + 0.02, 1.02, pole_z + 0.16)
        tw_dir = mathutils.Vector((0.75, 0.10, 0.65)).normalized()
        tw_dir_bl = mathutils.Vector(gl_pos(tw_dir.x, tw_dir.y, tw_dir.z)).normalized()
        tw_rot = tuple(tw_dir_bl.to_track_quat("Z", "Y").to_euler("XYZ"))
        static.append(cm.make_beveled_box("mg_tw_mount", gl_size(0.10, 0.09, 0.20), center=gl_pos(pole_x, 1.02, pole_z + 0.08), bevel=0.0, mat_role="mat_steel"))
        static.append(cm.make_cylinder("mg_tw_horn", 0.06, 0.135, 0.24, segments=10, center=gl_pos(*tw_p), rot_euler=tw_rot, bevel=0.0, mat_role="mat_steel"))
        rim_tw = mathutils.Vector(gl_pos(*tw_p)) + tw_dir_bl * 0.12
        static.append(cm.make_torus("mg_tw_rim", 0.135, 0.018, major_seg=10, minor_seg=4, center=tuple(rim_tw), rot_euler=tw_rot, mat_role="mat_steel"))

    upper_hulls = [
        ce.UpperHullSpec("mg_pole_col", ((-0.36, -0.60, 0.39), (0.22, -0.22, 1.66))),
        ce.UpperHullSpec("mg_horn_col", ((-0.46, -0.58, 1.40), (0.78, 0.62, 2.55))),
        ce.UpperHullSpec("mg_tv_col", ((-0.54, -0.22, 0.39), (0.22, 0.68, 1.15 if level == 1 else 1.56))),
    ]
    if level >= 2:
        upper_hulls.append(ce.UpperHullSpec("mg_cass_col", ((0.20, 0.08, 0.39), (0.64, 0.68, 0.68))))

    return ce.AssetDescriptor(
        asset_id=f"megaphone_lv{level}",
        asset_key=f"megaphone:lv{level}",
        static_objects=static,
        animated_parts=[],
        base_half_xy_mj=(0.84, 0.81),
        upper_hulls=upper_hulls,
        total_mass_kg=125.0 + level * 15.0,
    )


# ---------------------------------------------------------------------------
# 6. DEFENSE TURRET (Lv1 Catapult, Lv2 Rainbow Blower, Lv3 Eel Tesla)
# ---------------------------------------------------------------------------

def build_defense_turret(level: int) -> ce.AssetDescriptor:
    static: list[bpy.types.Object] = []
    cm.add_standard_facility_base(static, prefix="dt_base")

    if level == 1:
        # ================= Lv1 Junk Catapult =================
        foot_l = (-0.54, 0.40, 0.24)
        piv_l = (-0.28, 1.42, 0.02)
        foot_r = (0.50, 0.40, 0.22)
        piv_r = (0.30, 1.40, 0.02)
        make_beam_gl(static, "dt1_leg_l", foot_l, piv_l, 0.16, 0.18, mat_role="mat_rust_iron")
        make_beam_gl(static, "dt1_leg_r", foot_r, piv_r, 0.16, 0.18, mat_role="mat_rust_iron")
        make_beam_gl(static, "dt1_post_b", (0.0, 0.40, -0.26), (0.0, 1.40, -0.22), 0.15, 0.15, mat_role="mat_rust_dark")
        make_beam_gl(static, "dt1_crossbar", piv_l, piv_r, 0.14, 0.18, mat_role="mat_rust_iron")
        make_rod_gl(static, "dt1_brace_a", (0.0, 1.36, -0.22), (0.26, 0.52, 0.06), 0.022, segments=6, mat_role="mat_rust_dark")
        make_rod_gl(static, "dt1_brace_b", (foot_l[0], 0.52, foot_l[2]), (0.0, 1.10, -0.24), 0.020, segments=6, mat_role="mat_rust_dark")

        # Pivot blocks & forged hinge clevis + torsion rope bundle at crossbar center
        static.append(cm.make_beveled_box("dt1_pivblk_l", gl_size(0.24, 0.24, 0.24), center=gl_pos(-0.29, 1.45, 0.02), bevel=0.006, mat_role="mat_rust_iron"))
        static.append(cm.make_beveled_box("dt1_pivblk_r", gl_size(0.24, 0.24, 0.24), center=gl_pos(0.30, 1.44, 0.02), bevel=0.006, mat_role="mat_rust_iron"))
        static.append(cm.make_cylinder("dt1_axle_rod", 0.052, 0.052, 0.72, segments=8, center=gl_pos(0.0, 1.46, 0.02), rot_euler=gl_euler(0, 0, math.pi / 2), bevel=0.0, mat_role="mat_steel"))
        for ri in range(3):
            static.append(cm.make_torus(f"dt1_torsion_{ri}", 0.092, 0.022, major_seg=10, minor_seg=4, center=gl_pos(-0.10 + ri * 0.10, 1.46, 0.02), rot_euler=(math.pi / 2.0, 0.0, 0.0), mat_role="mat_rope_tan"))
        for fi, f in enumerate((foot_l, foot_r, (0.0, 0.40, -0.26))):
            static.append(cm.make_beveled_box(f"dt1_footp_{fi}", gl_size(0.26, 0.05, 0.24), center=gl_pos(f[0], 0.42, f[2]), bevel=0.0, mat_role="mat_dark_steel"))

        # Winch drum + spoked wheel + crank
        static.append(cm.make_beveled_box("dt1_winch_ped", gl_size(0.16, 0.28, 0.28), center=gl_pos(0.46, 0.44, 0.12), bevel=0.0, mat_role="mat_dark_steel"))
        static.append(cm.make_cylinder("dt1_winch_drum", 0.14, 0.14, 0.28, segments=10, center=gl_pos(0.52, 0.68, 0.12), rot_euler=gl_euler(0, 0, math.pi / 2), bevel=0.0, mat_role="mat_rust_iron"))
        for wi in range(3):
            static.append(cm.make_torus(f"dt1_wrope_{wi}", 0.148, 0.022, major_seg=10, minor_seg=4, center=gl_pos(0.44 + wi * 0.07, 0.68, 0.12), rot_euler=(math.pi / 2.0, 0.0, 0.0), mat_role="mat_rope_tan"))
        static.append(cm.make_torus("dt1_wwheel", 0.19, 0.032, major_seg=12, minor_seg=4, center=gl_pos(0.68, 0.68, 0.12), rot_euler=(math.pi / 2.0, 0.0, 0.0), mat_role="mat_rust_iron"))
        for si in range(6):
            a = (si / 6.0) * math.tau
            static.append(cm.make_beveled_box(f"dt1_wsp_{si}", gl_size(0.022, 0.32, 0.036), center=gl_pos(0.68, 0.68, 0.12), rot_euler=gl_euler(a, 0, 0), bevel=0.0, mat_role="mat_rust_iron"))
        static.append(cm.make_cylinder("dt1_crank_handle", 0.032, 0.032, 0.18, segments=6, center=gl_pos(0.74, 0.68, 0.23), rot_euler=gl_euler(math.pi / 2, 0, 0), bevel=0.0, mat_role="mat_wood_trim"))
        make_pipe_gl(static, "dt1_rope_run", [(0.36, 1.40, 0.06), (0.48, 1.16, 0.10), (0.56, 0.90, 0.12), (0.54, 0.72, 0.14)], 0.022, bevel_res=1, mat_role="mat_rope_tan")

        # Stone ammo pile + deck scrap
        for si, (rx, ry, rz, rr) in enumerate((
            (0.10, 0.46, 0.50, 0.105),
            (0.24, 0.44, 0.57, 0.085),
            (-0.02, 0.44, 0.58, 0.090),
            (0.16, 0.46, 0.67, 0.075),
        )):
            static.append(make_dodeca_rock(f"dt1_ammo_{si}", rr, center=gl_pos(rx, ry, rz), scale=gl_size(1.1, 0.85, 1.0), rot_euler=gl_euler(0, si * 0.7, 0)))
        static.append(cm.make_cylinder("dt1_scrap_can", 0.075, 0.080, 0.12, segments=8, center=gl_pos(-0.42, 0.46, 0.50), bevel=0.0, mat_role="mat_rust_iron"))
        for ci in range(2):
            static.append(cm.make_torus(f"dt1_coil_{ci}", 0.088 - ci * 0.015, 0.016, major_seg=10, minor_seg=4, center=gl_pos(-0.50, 0.42 + ci * 0.032, -0.46), mat_role="mat_rope_tan"))

        # Animated `throwArm`: pivot centered at axle (x_gl=0.0, y_gl=1.46, z_gl=0.02)
        arm_piv_gl = (0.0, 1.46, 0.02)
        arm_piv_bl = gl_pos(*arm_piv_gl)
        L = 0.66
        w = 0.24
        cup_r = 0.175
        cup_h = 0.19
        cup_z_gl = cup_h * 0.28

        arm_objs: list[bpy.types.Object] = []
        arm_objs.append(cm.make_beveled_box("dt1_arm_cw", gl_size(w * 0.82, 0.16, w * 0.82), center=gl_pos(arm_piv_gl[0], arm_piv_gl[1] - 0.07, arm_piv_gl[2]), bevel=0.0, mat_role="mat_dark_steel"))
        arm_objs.append(cm.make_beveled_box("dt1_arm_floor", gl_size(w, L * 0.92, 0.08), center=gl_pos(arm_piv_gl[0], arm_piv_gl[1] + L * 0.46, arm_piv_gl[2] - 0.09), bevel=0.0, mat_role="mat_wood_deck"))
        arm_objs.append(cm.make_beveled_box("dt1_arm_side_l", gl_size(0.065, L * 0.92, 0.21), center=gl_pos(arm_piv_gl[0] - w * 0.5 + 0.032, arm_piv_gl[1] + L * 0.46, arm_piv_gl[2] + 0.03), bevel=0.0, mat_role="mat_wood_deck"))
        arm_objs.append(cm.make_beveled_box("dt1_arm_side_r", gl_size(0.065, L * 0.92, 0.21), center=gl_pos(arm_piv_gl[0] + w * 0.5 - 0.032, arm_piv_gl[1] + L * 0.46, arm_piv_gl[2] + 0.03), bevel=0.0, mat_role="mat_wood_deck"))
        for si, sy in enumerate((L * 0.30, L * 0.68)):
            arm_objs.append(cm.make_beveled_box(f"dt1_arm_strap_{si}", gl_size(w + 0.04, 0.06, 0.25), center=gl_pos(arm_piv_gl[0], arm_piv_gl[1] + sy, arm_piv_gl[2] + 0.01), bevel=0.0, mat_role="mat_rust_iron"))

        cup_lathe_prof = [
            (0.0, -cup_h * 0.5),
            (cup_r * 0.76, -cup_h * 0.5),
            (cup_r, cup_h * 0.5),
            (cup_r * 0.86, cup_h * 0.5),
            (cup_r * 0.65, -cup_h * 0.35),
            (0.0, -cup_h * 0.35),
        ]
        arm_objs.append(cm.make_lathe("dt1_cup", cup_lathe_prof, segments=10, center=gl_pos(arm_piv_gl[0], arm_piv_gl[1] + L, arm_piv_gl[2] + cup_z_gl), rot_euler=(0.0, math.pi / 2.0, 0.0), mat_role="mat_rust_iron"))
        arm_objs.append(cm.make_torus("dt1_cup_rim", cup_r * 0.92, 0.026, major_seg=10, minor_seg=4, center=gl_pos(arm_piv_gl[0], arm_piv_gl[1] + L, arm_piv_gl[2] + cup_z_gl + cup_h * 0.48), rot_euler=(0.0, math.pi / 2.0, 0.0), mat_role="mat_dark_steel"))

        # Child `throwStone` sitting inside the spoon cup
        stone_piv_gl = (arm_piv_gl[0], arm_piv_gl[1] + L, arm_piv_gl[2] + cup_z_gl + cup_h * 0.34)
        stone_piv_bl = gl_pos(*stone_piv_gl)
        stone_obj = make_dodeca_rock("dt1_throw_stone", cup_r * 0.76, center=stone_piv_bl, mat_role="mat_stone")

        return ce.AssetDescriptor(
            asset_id="defense_turret_lv1",
            asset_key="defense_turret:lv1",
            static_objects=static,
            animated_parts=[
                ce.AnimatedPartSpec(
                    "throwArm",
                    arm_objs,
                    pivot_bl=arm_piv_bl,
                    init_rot_euler_gl=(-1.8, 0.0, 0.0),
                    extras={"cocked": -1.8, "release": 1.0},
                    mj_joint={"type": "hinge", "axis": (0.0, 1.0, 0.0), "range": (-1.8, 1.0), "damping": 0.45, "armature": 0.03, "mass_kg": 8.0},
                ),
                ce.AnimatedPartSpec(
                    "throwStone",
                    [stone_obj],
                    pivot_bl=stone_piv_bl,
                    parent_name="throwArm",
                    mj_joint=None,
                ),
            ],
            base_half_xy_mj=(0.86, 0.92),
            upper_hulls=[
                ce.UpperHullSpec("dt1_aframe_col", ((-0.42, -0.72, 0.39), (0.42, 0.68, 1.62))),
                ce.UpperHullSpec("dt1_winch_col", ((-0.12, 0.34, 0.39), (0.44, 0.88, 0.96))),
                ce.UpperHullSpec("dt1_ammo_col", ((0.28, -0.22, 0.39), (0.76, 0.40, 0.68))),
            ],
            total_mass_kg=150.0,
        )

    if level == 2:
        # ================= Lv2 Rainbow Blower Cannon =================
        static.append(cm.make_beveled_box("dt2_ped_lo", gl_size(0.90, 0.24, 0.76), center=gl_pos(0.0, 0.52, -0.04), bevel=0.008, mat_role="mat_dark_steel"))
        static.append(cm.make_beveled_box("dt2_ped_hi", gl_size(0.80, 0.20, 0.68), center=gl_pos(0.0, 0.70, -0.04), bevel=0.008, mat_role="mat_steel_blue"))
        static.append(cm.make_beveled_box("dt2_wedge", gl_size(0.74, 0.32, 0.05), center=gl_pos(0.0, 0.56, 0.33), rot_euler=gl_euler(-0.42, 0, 0), bevel=0.005, mat_role="mat_steel"))
        static.append(cm.make_beveled_box("dt2_turntable", gl_size(0.66, 0.06, 0.56), center=gl_pos(0.0, 0.82, -0.04), bevel=0.005, mat_role="mat_dark_steel"))

        # Angled barrel assembly (ry_gl = -0.34 -> rz_bl = -0.34)
        horn_piv_gl = mathutils.Vector((0.02, 1.28, 0.02))
        horn_yaw_gl = -0.34
        horn_q_gl = mathutils.Euler((0.0, horn_yaw_gl, 0.0), "XYZ").to_quaternion()
        horn_m_bl = _P_GL_TO_BL @ horn_q_gl.to_matrix() @ _P_BL_TO_GL
        # Barrel axis in Three.js is local +Z_gl -> in Blender local +X_bl!
        # `make_cylinder` / `make_torus` / `make_lathe` align along local +Z_bl -> rotate around Y_bl by +pi/2 first!
        barrel_rot_bl = tuple((horn_m_bl @ mathutils.Matrix.Rotation(math.pi / 2.0, 3, "Y")).to_euler("XYZ"))

        def _on_horn(local_z_gl: float, lx: float = 0.0, ly: float = 0.0) -> tuple[float, float, float]:
            p_gl = horn_piv_gl + horn_q_gl @ mathutils.Vector((lx, ly, local_z_gl))
            return gl_pos(p_gl.x, p_gl.y, p_gl.z)

        static.append(cm.make_cylinder("dt2_breech", 0.33, 0.33, 0.26, segments=12, center=_on_horn(-0.34), rot_euler=barrel_rot_bl, bevel=0.0, mat_role="mat_steel"))
        static.append(cm.make_cylinder("dt2_breech_tail", 0.29, 0.34, 0.12, segments=12, center=_on_horn(-0.50), rot_euler=barrel_rot_bl, bevel=0.0, mat_role="mat_dark_steel"))
        static.append(cm.make_torus("dt2_flange_f", 0.34, 0.028, major_seg=12, minor_seg=4, center=_on_horn(-0.22), rot_euler=barrel_rot_bl, mat_role="mat_dark_steel"))
        static.append(cm.make_torus("dt2_flange_b", 0.34, 0.028, major_seg=12, minor_seg=4, center=_on_horn(-0.47), rot_euler=barrel_rot_bl, mat_role="mat_dark_steel"))

        for ri in range(6):
            static.append(cm.make_cylinder(f"dt2_rb_{ri}", 0.325, 0.325, 0.108, segments=12, center=_on_horn(-0.235 + ri * 0.108), rot_euler=barrel_rot_bl, bevel=0.0, mat_role=f"mat_rainbow_{ri}"))

        # Flared red bell-mouth
        bell_prof = [(0.26, -0.06), (0.33, -0.06), (0.34, 0.0), (0.41, 0.09), (0.36, 0.10), (0.29, 0.01), (0.26, -0.03)]
        static.append(cm.make_lathe("dt2_bell_mouth", bell_prof, segments=14, center=_on_horn(0.38), rot_euler=barrel_rot_bl, mat_role="mat_hull_red"))

        # Animated `turbine` inside bell mouth (rotates around local +Z_gl)
        turb_piv_gl = horn_piv_gl + horn_q_gl @ mathutils.Vector((0.0, 0.0, 0.28))
        turb_piv_bl = gl_pos(turb_piv_gl.x, turb_piv_gl.y, turb_piv_gl.z)
        turb_objs: list[bpy.types.Object] = []
        turb_objs.append(cm.make_cylinder("dt2_turb_hub", 0.090, 0.090, 0.18, segments=8, center=turb_piv_bl, rot_euler=barrel_rot_bl, bevel=0.0, mat_role="mat_steel"))
        nose_p = horn_piv_gl + horn_q_gl @ mathutils.Vector((0.0, 0.0, 0.37))
        turb_objs.append(cm.make_uv_sphere("dt2_turb_nose", 0.085, segments=8, rings=5, center=gl_pos(nose_p.x, nose_p.y, nose_p.z), mat_role="mat_brass"))
        for bi in range(5):
            a = (bi / 5.0) * math.tau
            b_local_gl = mathutils.Vector((math.cos(a) * 0.17, math.sin(a) * 0.17, 0.0))
            b_world_gl = turb_piv_gl + horn_q_gl @ b_local_gl
            blade_q_gl = horn_q_gl @ mathutils.Euler((0.35, 0.0, a + 0.45), "XYZ").to_quaternion()
            blade_rot_bl = tuple((_P_GL_TO_BL @ blade_q_gl.to_matrix() @ _P_BL_TO_GL).to_euler("XYZ"))
            turb_objs.append(cm.make_beveled_box(f"dt2_blade_{bi}", gl_size(0.26, 0.030, 0.13), center=gl_pos(b_world_gl.x, b_world_gl.y, b_world_gl.z), rot_euler=blade_rot_bl, bevel=0.0, mat_role="mat_steel"))

        # Wind gauge + anemometer (`spinner`)
        make_gauge_gl(static, "dt2_wind_gauge", 0.44, 1.58, -0.08, 0.13, facing_dir_gl=(0.68, 0.20, 0.70))
        static.append(cm.make_cylinder("dt2_sp_mast", 0.030, 0.030, 0.98, segments=6, center=gl_pos(0.13, 2.08, -0.30), bevel=0.0, mat_role="mat_steel"))
        static.append(cm.make_cylinder("dt2_sp_base", 0.068, 0.064, 0.10, segments=8, center=gl_pos(0.13, 1.62, -0.30), bevel=0.0, mat_role="mat_brass"))

        sp_piv_bl = gl_pos(0.13, 2.64, -0.30)
        sp_objs: list[bpy.types.Object] = []
        sp_objs.append(cm.make_uv_sphere("dt2_sp_hub", 0.052, segments=6, rings=5, center=sp_piv_bl, mat_role="mat_steel"))
        for i in range(3):
            a = (i / 3.0) * math.tau
            arm_p = gl_pos(0.13 + math.cos(a) * 0.11, 2.64, -0.30 + math.sin(a) * 0.11)
            sp_objs.append(cm.make_beveled_box(f"dt2_sp_arm_{i}", gl_size(0.028, 0.028, 0.22), center=arm_p, rot_euler=gl_euler(0, -a + math.pi / 2, 0), bevel=0.0, mat_role="mat_steel"))
            cup_p = gl_pos(0.13 + math.cos(a) * 0.23, 2.64, -0.30 + math.sin(a) * 0.23)
            sp_objs.append(cm.make_cone(f"dt2_sp_cup_{i}", 0.12, 0.18, segments=6, center=cup_p, rot_euler=gl_euler(0, 0, a + math.pi / 2), mat_role="mat_steel"))

        # Cyan pipes + brass valve + control box + black hoses + compressed air tank
        make_pipe_gl(static, "dt2_pipe_a", [(0.13, 1.56, -0.30), (0.24, 1.72, -0.26), (0.42, 1.66, -0.10), (0.47, 1.28, 0.02), (0.45, 0.98, 0.06)], 0.048, bevel_res=1, mat_role="mat_pipe_cyan", flange_ends=True, flange_mat="mat_brass")
        make_pipe_gl(static, "dt2_pipe_b", [(0.32, 1.32, -0.36), (0.56, 1.36, -0.36), (0.64, 1.14, -0.32), (0.54, 0.99, -0.28), (0.40, 1.04, -0.26)], 0.046, bevel_res=1, mat_role="mat_pipe_cyan")
        static.append(cm.make_cylinder("dt2_valve_stem", 0.052, 0.052, 0.20, segments=6, center=gl_pos(0.45, 0.82, 0.06), bevel=0.0, mat_role="mat_brass"))
        static.append(cm.make_torus("dt2_valve_wheel", 0.075, 0.018, major_seg=10, minor_seg=4, center=gl_pos(0.45, 0.99, 0.06), mat_role="mat_hull_red"))

        static.append(cm.make_beveled_box("dt2_cbox", gl_size(0.30, 0.44, 0.24), center=gl_pos(0.64, 0.68, -0.02), bevel=0.006, mat_role="mat_dark_steel"))
        static.append(cm.make_beveled_box("dt2_cbox_plate", gl_size(0.21, 0.16, 0.02), center=gl_pos(0.64, 0.77, 0.105), bevel=0.0, mat_role="mat_brass"))
        static.append(cm.make_cylinder("dt2_cbox_pb", 0.036, 0.036, 0.03, segments=6, center=gl_pos(0.59, 0.78, 0.12), rot_euler=gl_euler(math.pi / 2, 0, 0), bevel=0.0, mat_role="mat_port_blue"))
        static.append(cm.make_cylinder("dt2_cbox_py", 0.036, 0.036, 0.03, segments=6, center=gl_pos(0.69, 0.78, 0.12), rot_euler=gl_euler(math.pi / 2, 0, 0), bevel=0.0, mat_role="mat_port_yellow"))

        make_pipe_gl(static, "dt2_hose_a", [(0.40, 0.72, 0.10), (0.24, 0.45, 0.20), (0.06, 0.42, 0.36), (0.18, 0.44, 0.52), (0.44, 0.50, 0.44)], 0.028, bevel_res=1, mat_role="mat_rubber_tire")
        static.append(cm.make_beveled_box("dt2_air_pad", gl_size(0.34, 0.05, 0.34), center=gl_pos(-0.62, 0.375, -0.10), bevel=0.0, mat_role="mat_dark_steel"))
        static.append(cm.make_cylinder("dt2_air_tank", 0.15, 0.15, 0.46, segments=12, center=gl_pos(-0.62, 0.63, -0.10), bevel=0.0, mat_role="mat_steel"))
        static.append(cm.make_uv_sphere("dt2_air_dome", 0.15, segments=10, rings=5, center=gl_pos(-0.62, 0.86, -0.10), mat_role="mat_steel"))
        static.append(cm.make_torus("dt2_air_band", 0.155, 0.024, major_seg=10, minor_seg=4, center=gl_pos(-0.62, 0.64, -0.10), mat_role="mat_rainbow_2"))
        make_pipe_gl(static, "dt2_pipe_c", [(-0.62, 1.02, -0.10), (-0.52, 1.16, -0.06), (-0.40, 1.06, 0.0), (-0.34, 0.94, 0.02)], 0.034, bevel_res=1, mat_role="mat_pipe_cyan")

        # MuJoCo turbine hinge axis in Blender space = local +Z_gl rotated by ry_gl=-0.34
        turb_axis_gl = horn_q_gl @ mathutils.Vector((0.0, 0.0, 1.0))
        turb_axis_bl = gl_pos(turb_axis_gl.x, turb_axis_gl.y, turb_axis_gl.z)

        return ce.AssetDescriptor(
            asset_id="defense_turret_lv2",
            asset_key="defense_turret:lv2",
            static_objects=static,
            animated_parts=[
                ce.AnimatedPartSpec(
                    "turbine",
                    turb_objs,
                    pivot_bl=turb_piv_bl,
                    mount_rot_euler_gl=(0.0, horn_yaw_gl, 0.0),
                    mj_joint={"type": "hinge", "axis": turb_axis_bl, "range": (-math.pi, math.pi), "damping": 0.15, "armature": 0.01, "mass_kg": 4.0},
                ),
                ce.AnimatedPartSpec(
                    "spinner",
                    sp_objs,
                    pivot_bl=sp_piv_bl,
                    mj_joint={"type": "hinge", "axis": (0.0, 0.0, 1.0), "range": (-math.pi, math.pi), "damping": 0.10, "armature": 0.008, "mass_kg": 1.2},
                ),
            ],
            base_half_xy_mj=(0.85, 0.98),
            upper_hulls=[
                ce.UpperHullSpec("dt2_ped_col", ((-0.52, -0.48, 0.39), (0.58, 0.80, 1.05))),
                ce.UpperHullSpec("dt2_horn_col", ((-0.62, -0.45, 0.92), (0.64, 0.60, 1.82))),
                ce.UpperHullSpec("dt2_air_col", ((-0.32, -0.82, 0.39), (0.12, -0.42, 1.22))),
                ce.UpperHullSpec("dt2_mast_col", ((-0.46, -0.06, 1.48), (-0.14, 0.30, 2.66))),
            ],
            total_mass_kg=185.0,
        )

    # ================= Lv3 Eel Tesla Tower =================
    tilt_rad = 0.25
    slope_h = 0.66
    static.append(cm.make_beveled_box("dt3_haz_f", gl_size(0.84, slope_h, 0.05), center=gl_pos(0, 0.72, 0.38), rot_euler=gl_euler(-tilt_rad, 0, 0), bevel=0.005, mat_role="mat_hazard"))
    static.append(cm.make_beveled_box("dt3_haz_b", gl_size(0.84, slope_h, 0.05), center=gl_pos(0, 0.72, -0.38), rot_euler=gl_euler(tilt_rad, 0, 0), bevel=0.005, mat_role="mat_hazard"))
    static.append(cm.make_beveled_box("dt3_haz_r", gl_size(0.05, slope_h, 0.70), center=gl_pos(0.38, 0.72, 0), rot_euler=gl_euler(0, 0, tilt_rad), bevel=0.005, mat_role="mat_hazard"))
    static.append(cm.make_beveled_box("dt3_haz_l", gl_size(0.05, slope_h, 0.70), center=gl_pos(-0.38, 0.72, 0), rot_euler=gl_euler(0, 0, -tilt_rad), bevel=0.005, mat_role="mat_hazard"))
    static.append(cm.make_beveled_box("dt3_top_deck", gl_size(0.68, 0.08, 0.68), center=gl_pos(0, 1.06, 0), bevel=0.006, mat_role="mat_steel"))
    static.append(cm.make_beveled_box("dt3_bot_deck", gl_size(0.90, 0.06, 0.90), center=gl_pos(0, 0.42, 0), bevel=0.006, mat_role="mat_dark_steel"))
    for sx in (-1, 1):
        for sz in (-1, 1):
            static.append(cm.make_beveled_box(f"dt3_rib_{sx}_{sz}", gl_size(0.06, 0.56, 0.22), center=gl_pos(sx * 0.44, 0.72, sz * 0.38), rot_euler=gl_euler(0, 0, sx * -0.22), bevel=0.0, mat_role="mat_barrel_yellow"))

    # Lower copper transformer coils
    static.append(cm.make_cylinder("dt3_core_lo", 0.21, 0.23, 0.24, segments=8, center=gl_pos(0, 1.20, 0), bevel=0.0, mat_role="mat_dark_steel"))
    for ci, cy in enumerate((1.20, 1.32, 1.44)):
        static.append(cm.make_torus(f"dt3_lcoil_{ci}", 0.30, 0.052, major_seg=10, minor_seg=4, center=gl_pos(0, cy, 0), mat_role="mat_copper"))

    # Glass eel chamber
    static.append(cm.make_cylinder("dt3_cap_b", 0.30, 0.30, 0.07, segments=10, center=gl_pos(0, 1.50, 0), bevel=0.0, mat_role="mat_brass"))
    static.append(cm.make_cylinder("dt3_glass", 0.27, 0.27, 0.56, segments=12, center=gl_pos(0, 1.78, 0), bevel=0.0, mat_role="mat_glass_cyan"))
    static.append(cm.make_cylinder("dt3_cap_t", 0.30, 0.30, 0.07, segments=10, center=gl_pos(0, 2.06, 0), bevel=0.0, mat_role="mat_brass"))
    static.append(cm.make_torus("dt3_g_ring_b", 0.31, 0.026, major_seg=10, minor_seg=4, center=gl_pos(0, 1.50, 0), mat_role="mat_copper"))
    static.append(cm.make_torus("dt3_g_ring_t", 0.31, 0.026, major_seg=10, minor_seg=4, center=gl_pos(0, 2.06, 0), mat_role="mat_copper"))

    # Upper copper transformer coils + brass torus electrode + spire
    for ci, cy in enumerate((2.22, 2.38, 2.54)):
        static.append(cm.make_torus(f"dt3_ucoil_{ci}", 0.30, 0.052, major_seg=10, minor_seg=4, center=gl_pos(0, cy, 0), mat_role="mat_copper"))
    static.append(cm.make_cylinder("dt3_core_hi", 0.14, 0.14, 0.20, segments=8, center=gl_pos(0, 2.66, 0), bevel=0.0, mat_role="mat_dark_steel"))
    static.append(cm.make_torus("dt3_torus_elec", 0.36, 0.082, major_seg=12, minor_seg=4, center=gl_pos(0, 2.76, 0), mat_role="mat_brass"))
    for i in range(4):
        a = (i / 4.0) * math.tau + math.pi / 4.0
        static.append(cm.make_beveled_box(f"dt3_ebr_{i}", gl_size(0.05, 0.03, 0.28), center=gl_pos(math.cos(a) * 0.16, 2.68, math.sin(a) * 0.16), rot_euler=gl_euler(0, -a, 0), bevel=0.0, mat_role="mat_dark_steel"))
    static.append(cm.make_cylinder("dt3_spire", 0.088, 0.072, 0.20, segments=8, center=gl_pos(0, 2.86, 0), bevel=0.0, mat_role="mat_steel"))
    static.append(cm.make_uv_sphere("dt3_spire_ball", 0.070, segments=7, rings=5, center=gl_pos(0, 2.98, 0), mat_role="mat_steel"))

    # Twin ceramic insulator columns + ground copper strap
    for sx in (-1, 1):
        rx = sx * 0.43
        static.append(cm.make_cylinder(f"dt3_irod_{sx}", 0.024, 0.024, 1.10, segments=6, center=gl_pos(rx, 1.70, 0), bevel=0.0, mat_role="mat_copper"))
        static.append(cm.make_cylinder(f"dt3_ipost_{sx}", 0.068, 0.058, 0.10, segments=6, center=gl_pos(rx, 1.16, 0), bevel=0.0, mat_role="mat_dark_steel"))
        for iy in (1.52, 2.02):
            static.append(make_ribbed_insulator(f"dt3_ins_{sx}_{iy}", gl_pos(rx, iy, 0), outer_r=0.082, core_r=0.044, skirts=3, height=0.20, segments=8))
        make_rod_gl(static, f"dt3_feed_lo_{sx}", (rx, 1.52, 0), (sx * 0.30, 1.38, 0), 0.022, segments=5, mat_role="mat_copper")
        make_rod_gl(static, f"dt3_feed_hi_{sx}", (rx, 2.02, 0), (sx * 0.30, 2.16, 0), 0.022, segments=5, mat_role="mat_copper")

    make_pipe_gl(static, "dt3_ground", [(0.28, 1.10, 0.28), (0.40, 0.72, 0.40), (0.52, 0.46, 0.46)], 0.024, bevel_res=1, mat_role="mat_copper")
    static.append(cm.make_beveled_box("dt3_gnd_lug", gl_size(0.14, 0.03, 0.12), center=gl_pos(0.56, 0.42, 0.50), bevel=0.0, mat_role="mat_brass"))

    # Animated 1: `pulse` coiled glowing eel inside glass chamber
    pulse_piv_bl = gl_pos(0.0, 1.78, 0.0)
    eel_pts = []
    for i in range(9):
        t = i / 8.0
        ang = t * math.tau * 1.2 - 0.6
        rad = 0.165 - t * 0.04
        r_b = 0.024 + 0.042 * math.sin(t * math.pi * 0.85)
        eel_pts.append((pulse_piv_bl[0] + math.sin(ang) * rad, pulse_piv_bl[1] + math.cos(ang) * rad, pulse_piv_bl[2] - 0.19 + t * 0.38, r_b))
    pulse_objs = [
        make_tapered_tube("dt3_eel", eel_pts, bevel_res=1, mat_role="mat_eel_skin"),
        cm.make_uv_sphere("dt3_eel_head", 0.072, segments=6, rings=5, center=eel_pts[-1][:3], scale=(1.1, 1.3, 0.9), mat_role="mat_eel_skin"),
        cm.make_uv_sphere("dt3_eel_eye1", 0.020, segments=5, rings=4, center=(eel_pts[-1][0] + 0.03, eel_pts[-1][1] + 0.04, eel_pts[-1][2] + 0.02), mat_role="mat_glow_yellow"),
        cm.make_uv_sphere("dt3_eel_eye2", 0.020, segments=5, rings=4, center=(eel_pts[-1][0] - 0.03, eel_pts[-1][1] + 0.04, eel_pts[-1][2] + 0.02), mat_role="mat_glow_yellow"),
    ]

    # Animated 2: `arc` top sparks around torus electrode (rotates around local +Y_gl = +Z_bl)
    arc_piv_bl = gl_pos(0.0, 2.76, 0.0)
    arc_objs: list[bpy.types.Object] = []
    for i in range(6):
        a = (i / 6.0) * math.tau
        arc_objs.append(
            make_octa(
                f"dt3_spark_c_{i}",
                0.070,
                center=(arc_piv_bl[0] + math.sin(a) * 0.40, arc_piv_bl[1] + math.cos(a) * 0.40, arc_piv_bl[2] + math.sin(a * 3) * 0.06),
                scale=(0.7, 0.7, 1.5),
                mat_role="mat_glow_cyan",
            )
        )
    for i in range(3):
        a = (i / 3.0) * math.tau
        arc_objs.append(
            make_octa(
                f"dt3_spark_y_{i}",
                0.048,
                center=(arc_piv_bl[0] + math.sin(a) * 0.20, arc_piv_bl[1] + math.cos(a) * 0.20, arc_piv_bl[2] + 0.24 + i * 0.03),
                mat_role="mat_glow_yellow",
            )
        )

    return ce.AssetDescriptor(
        asset_id="defense_turret_lv3",
        asset_key="defense_turret:lv3",
        static_objects=static,
        animated_parts=[
            ce.AnimatedPartSpec("pulse", pulse_objs, pivot_bl=pulse_piv_bl, mj_joint=None),
            ce.AnimatedPartSpec(
                "arc",
                arc_objs,
                pivot_bl=arc_piv_bl,
                mj_joint={"type": "hinge", "axis": (0.0, 0.0, 1.0), "range": (-math.pi, math.pi), "damping": 0.2, "armature": 0.01, "mass_kg": 0.6},
            ),
        ],
        base_half_xy_mj=(0.96, 1.00),
        upper_hulls=[
            ce.UpperHullSpec("dt3_frustum_col", ((-0.56, -0.58, 0.39), (0.60, 0.58, 1.12))),
            ce.UpperHullSpec("dt3_tower_col", ((-0.42, -0.56, 1.08), (0.42, 0.56, 2.66))),
            ce.UpperHullSpec("dt3_torus_col", ((-0.48, -0.48, 2.62), (0.48, 0.48, 3.08))),
        ],
        total_mass_kg=220.0,
    )


# ---------------------------------------------------------------------------
# Batch Orchestrator
# ---------------------------------------------------------------------------

def build_all_batch_b(
    *,
    only_filter: str = "",
    scratch_dir: str = "/tmp/cww_batch_b_scratch",
    bake_samples: int = 6,
) -> list[dict[str, Any]]:
    builders: list[tuple[str, Any]] = []
    for lv in (1, 2, 3):
        builders.append((f"eel_generator_lv{lv}", lambda lv=lv: build_eel_generator(lv)))
    for lv in (1, 2, 3):
        builders.append((f"pedal_generator_lv{lv}", lambda lv=lv: build_pedal_generator(lv, False)))
        builders.append((f"pedal_generator_lv{lv}_worker", lambda lv=lv: build_pedal_generator(lv, True)))
    for lv in (1, 2, 3):
        builders.append((f"lightning_rod_lv{lv}", lambda lv=lv: build_lightning_rod(lv)))
    for lv in (1, 2, 3):
        builders.append((f"wok_radar_lv{lv}", lambda lv=lv: build_wok_radar(lv)))
    for lv in (1, 2, 3):
        builders.append((f"megaphone_lv{lv}", lambda lv=lv: build_megaphone(lv)))
    for lv in (1, 2, 3):
        builders.append((f"defense_turret_lv{lv}", lambda lv=lv: build_defense_turret(lv)))

    if only_filter:
        builders = [(aid, fn) for aid, fn in builders if only_filter in aid]

    results: list[dict[str, Any]] = []
    for aid, fn in builders:
        _clear_scene_and_orphans()
        desc: ce.AssetDescriptor = fn()
        desc.bake_samples = int(bake_samples)
        info = ce.export_dual_asset(desc, scratch_dir=scratch_dir)
        results.append(info)
        print(
            f"[batch_b] {info['asset_id']} ({info['asset_key']}) | "
            f"tris={info['tris']} | glb={info['glb']['glb_bytes'] / 1024:.1f} KB | "
            f"nodes={info['glb']['animated_nodes']}",
            flush=True,
        )
    return results


def main() -> int:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Build Batch B CWW assets (21 variants).")
    parser.add_argument("--filter", default="")
    parser.add_argument("--samples", type=int, default=6)
    parser.add_argument("--scratch_dir", default="/tmp/cww_batch_b_scratch")
    parser.add_argument("--out_json", default="/tmp/cww_batch_b_summary.json")
    args = parser.parse_args(argv)

    results = build_all_batch_b(
        only_filter=args.filter,
        scratch_dir=args.scratch_dir,
        bake_samples=args.samples,
    )
    if args.out_json:
        with open(args.out_json, "w", encoding="utf-8") as f:
            json.dump(results, f, indent=2)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
