"""Builds and dual-exports CWW Batch C assets (6 Production/Aquaculture facilities + 4 Defensive Walls = 30 variants).

Run via:
    PYTHONDONTWRITEBYTECODE=1 "$HOME/.local/bin/blender" -b -P scripts/blender/build_batch_c.py -- [--only <substr>]
"""

from __future__ import annotations

import os
import sys

sys.dont_write_bytecode = True

import argparse
import math
from typing import Sequence

import bmesh
import bpy
import mathutils

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

_PLUGIN_SCRIPTS = os.environ.get(
    "BLENDER_CREATION_SCRIPTS",
    "/home/yue/.gemini/config/plugins/robotics/skills/blender-creation/scripts",
)
if _PLUGIN_SCRIPTS not in sys.path:
    sys.path.insert(0, _PLUGIN_SCRIPTS)

import blender_mesh_utils as bmu  # noqa: E402
import common_export as ce  # noqa: E402
import common_materials as cm  # noqa: E402


# ---------------------------------------------------------------------------
# Coordinate & Geometry Helpers (Three.js +Y up/+Z front -> Blender +Z up/+X front)
# ---------------------------------------------------------------------------

_M_BL_TO_GL = mathutils.Matrix((
    (0.0, 1.0, 0.0),
    (0.0, 0.0, 1.0),
    (1.0, 0.0, 0.0),
))
_M_GL_TO_BL = _M_BL_TO_GL.inverted()


def gl_pos(x: float, y: float, z: float) -> tuple[float, float, float]:
    """Converts Three.js `(x, y, z)` to Blender `(x_bl, y_bl, z_bl) = (z, x, y)`."""
    return (float(z), float(x), float(y))


def gl_size(sx: float, sy: float, sz: float) -> tuple[float, float, float]:
    """Converts Three.js box dimensions `(sx, sy, sz)` to Blender `(sz, sx, sy)`."""
    return (float(sz), float(sx), float(sy))


def gl_rot(rx: float = 0.0, ry: float = 0.0, rz: float = 0.0) -> tuple[float, float, float]:
    """Converts Three.js intrinsic Euler `'XYZ'` `(rx, ry, rz)` to Blender Euler XYZ."""
    if rx == 0.0 and ry == 0.0 and rz == 0.0:
        return (0.0, 0.0, 0.0)
    m_gl = (
        mathutils.Matrix.Rotation(rx, 3, "X")
        @ mathutils.Matrix.Rotation(ry, 3, "Y")
        @ mathutils.Matrix.Rotation(rz, 3, "Z")
    )
    m_bl = _M_GL_TO_BL @ m_gl @ _M_BL_TO_GL
    e = m_bl.to_euler("XYZ")
    return (float(e.x), float(e.y), float(e.z))


def add_gl_box(
    col: list[bpy.types.Object],
    name: str,
    sx: float,
    sy: float,
    sz: float,
    x: float,
    y: float,
    z: float,
    *,
    rx: float = 0.0,
    ry: float = 0.0,
    rz: float = 0.0,
    bevel: float = 0.0,
    mat_role: str = "mat_wood_deck",
    smooth: bool = False,
) -> bpy.types.Object:
    obj = cm.make_beveled_box(
        name,
        gl_size(sx, sy, sz),
        center=gl_pos(x, y, z),
        rot_euler=gl_rot(rx, ry, rz),
        bevel=bevel,
        mat_role=mat_role,
        smooth=smooth,
    )
    col.append(obj)
    return obj


def add_gl_cyl(
    col: list[bpy.types.Object],
    name: str,
    rt: float,
    rb: float,
    h: float,
    x: float,
    y: float,
    z: float,
    *,
    rx: float = 0.0,
    ry: float = 0.0,
    rz: float = 0.0,
    seg: int = 8,
    bevel: float = 0.0,
    mat_role: str = "mat_steel",
    smooth: bool = True,
) -> bpy.types.Object:
    obj = cm.make_cylinder(
        name,
        rb,
        rt,
        h,
        segments=seg,
        center=gl_pos(x, y, z),
        rot_euler=gl_rot(rx, ry, rz),
        bevel=bevel,
        mat_role=mat_role,
        smooth=smooth,
    )
    col.append(obj)
    return obj


def add_gl_cone(
    col: list[bpy.types.Object],
    name: str,
    r: float,
    h: float,
    x: float,
    y: float,
    z: float,
    *,
    scale_gl: tuple[float, float, float] = (1.0, 1.0, 1.0),
    rx: float = 0.0,
    ry: float = 0.0,
    rz: float = 0.0,
    seg: int = 4,
    mat_role: str = "mat_steel",
    smooth: bool = True,
) -> bpy.types.Object:
    obj = cm.make_cone(
        name,
        r,
        h,
        segments=seg,
        center=gl_pos(x, y, z),
        rot_euler=gl_rot(rx, ry, rz),
        mat_role=mat_role,
        smooth=smooth,
    )
    if scale_gl != (1.0, 1.0, 1.0):
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        bmesh.ops.scale(bm, vec=(scale_gl[2], scale_gl[0], scale_gl[1]), verts=bm.verts[:])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        bm.to_mesh(obj.data)
        bm.free()
        obj.data.update()
    col.append(obj)
    return obj


def add_gl_sphere(
    col: list[bpy.types.Object],
    name: str,
    r: float,
    x: float,
    y: float,
    z: float,
    *,
    scale_gl: tuple[float, float, float] = (1.0, 1.0, 1.0),
    rx: float = 0.0,
    ry: float = 0.0,
    rz: float = 0.0,
    seg: int = 8,
    rings: int = 5,
    mat_role: str = "mat_steel",
    smooth: bool = True,
) -> bpy.types.Object:
    obj = cm.make_uv_sphere(
        name,
        r,
        segments=seg,
        rings=rings,
        center=gl_pos(x, y, z),
        scale=(scale_gl[2], scale_gl[0], scale_gl[1]),
        rot_euler=gl_rot(rx, ry, rz),
        mat_role=mat_role,
        smooth=smooth,
    )
    col.append(obj)
    return obj


def make_compact_torus(
    name: str,
    major_radius: float,
    minor_radius: float,
    *,
    major_seg: int = 8,
    minor_seg: int = 3,
    arc_rad: float = math.tau,
    center: tuple[float, float, float] = (0.0, 0.0, 0.0),
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
    mat_role: str = "mat_steel",
    smooth: bool = True,
) -> bpy.types.Object:
    """Watertight low-poly torus supporting `minor_seg >= 3` (saves 25-50% tris on rings/chains/ropes)."""
    R = max(1e-4, float(major_radius))
    r = max(1e-4, float(minor_radius))
    n_maj = max(5, int(major_seg))
    n_min = max(3, int(minor_seg))
    closed = abs(arc_rad - math.tau) < 1e-3

    bm = bmesh.new()
    rings: list[list[bmesh.types.BMVert]] = []
    steps = n_maj if closed else (n_maj + 1)
    for i in range(steps):
        theta = (i / n_maj) * arc_rad
        ct, st = math.cos(theta), math.sin(theta)
        ring: list[bmesh.types.BMVert] = []
        for j in range(n_min):
            phi = (j / n_min) * math.tau
            cp, sp = math.cos(phi), math.sin(phi)
            ring.append(bm.verts.new(((R + r * cp) * ct, (R + r * cp) * st, r * sp)))
        rings.append(ring)

    n_rings = len(rings)
    limit = n_rings if closed else (n_rings - 1)
    for i in range(limit):
        r0 = rings[i]
        r1 = rings[(i + 1) % n_rings]
        for j in range(n_min):
            jn = (j + 1) % n_min
            bm.faces.new((r0[j], r1[j], r1[jn], r0[jn]))
    if not closed:
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])

    return cm._finalize_bm_to_object(bm, name, mat_role, location=center, rot_euler=rot_euler, smooth=smooth, crease_deg=45.0)


def add_gl_torus(
    col: list[bpy.types.Object],
    name: str,
    R: float,
    r: float,
    x: float,
    y: float,
    z: float,
    *,
    rx: float = 0.0,
    ry: float = 0.0,
    rz: float = 0.0,
    arc_rad: float = math.tau,
    maj_seg: int = 8,
    min_seg: int = 3,
    mat_role: str = "mat_steel",
    smooth: bool = True,
) -> bpy.types.Object:
    m_base = mathutils.Matrix.Rotation(math.pi / 2.0, 3, "Y")
    m_gl = (
        mathutils.Matrix.Rotation(rx, 3, "X")
        @ mathutils.Matrix.Rotation(ry, 3, "Y")
        @ mathutils.Matrix.Rotation(rz, 3, "Z")
    )
    m_bl = (_M_GL_TO_BL @ m_gl @ _M_BL_TO_GL) @ m_base
    e = m_bl.to_euler("XYZ")
    obj = make_compact_torus(
        name,
        R,
        r,
        major_seg=maj_seg,
        minor_seg=min_seg,
        arc_rad=arc_rad,
        center=gl_pos(x, y, z),
        rot_euler=(float(e.x), float(e.y), float(e.z)),
        mat_role=mat_role,
        smooth=smooth,
    )
    col.append(obj)
    return obj


def add_gl_directed(
    col: list[bpy.types.Object],
    builder_kind: str,
    name: str,
    p_from_gl: tuple[float, float, float],
    p_to_gl: tuple[float, float, float],
    *args,
    **kwargs,
) -> bpy.types.Object:
    a = mathutils.Vector(gl_pos(*p_from_gl))
    b = mathutils.Vector(gl_pos(*p_to_gl))
    if builder_kind == "box":
        mid = 0.5 * (a + b)
        diff = b - a
        length = max(float(diff.length), 1e-4)
        rot = diff.normalized().to_track_quat("Z", "Y").to_euler()
        sx, sy = args[0]
        obj = cm.make_beveled_box(
            name,
            (float(sx), float(sy), length),
            center=(mid.x, mid.y, mid.z),
            rot_euler=(rot.x, rot.y, rot.z),
            **kwargs,
        )
    else:
        obj = cm.make_directed_object(cm.make_cylinder, name, tuple(a), tuple(b), *args, **kwargs)
    col.append(obj)
    return obj


def make_swept_tube_bm(
    name: str,
    points_bl: Sequence[tuple[float, float, float]],
    radius: float,
    *,
    segs: int = 5,
    mat_role: str = "mat_pipe_cyan",
    smooth: bool = True,
) -> bpy.types.Object:
    pts = [mathutils.Vector(p) for p in points_bl]
    bm = bmesh.new()
    n_pts = len(pts)
    n_seg = max(4, int(segs))
    r = max(1e-4, float(radius))

    tangents: list[mathutils.Vector] = []
    for i in range(n_pts):
        t = (pts[1] - pts[0]) if i == 0 else ((pts[-1] - pts[-2]) if i == n_pts - 1 else (pts[i + 1] - pts[i - 1]))
        if t.length < 1e-7:
            t = mathutils.Vector((0.0, 0.0, 1.0))
        tangents.append(t.normalized())

    t0 = tangents[0]
    ref = mathutils.Vector((0.0, 0.0, 1.0)) if abs(t0.z) < 0.9 else mathutils.Vector((1.0, 0.0, 0.0))
    normal = t0.cross(ref).normalized()
    binormal = t0.cross(normal).normalized()

    rings: list[list[bmesh.types.BMVert]] = []
    for i in range(n_pts):
        if i > 0:
            prev_t, cur_t = tangents[i - 1], tangents[i]
            dot = max(-1.0, min(1.0, float(prev_t.dot(cur_t))))
            if dot < 0.9999:
                axis = prev_t.cross(cur_t)
                if axis.length > 1e-7:
                    rot_m = mathutils.Matrix.Rotation(math.acos(dot), 3, axis.normalized())
                    normal = (rot_m @ normal).normalized()
                    binormal = cur_t.cross(normal).normalized()
        ring = []
        p = pts[i]
        for j in range(n_seg):
            a = (j / n_seg) * math.tau
            ring.append(bm.verts.new(p + (math.cos(a) * normal + math.sin(a) * binormal) * r))
        rings.append(ring)

    for i in range(n_pts - 1):
        r0, r1 = rings[i], rings[i + 1]
        for j in range(n_seg):
            jn = (j + 1) % n_seg
            bm.faces.new((r0[j], r0[jn], r1[jn], r1[j]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])
    return cm._finalize_bm_to_object(bm, name, mat_role, smooth=smooth, crease_deg=42.0)


def add_gl_tube(
    col: list[bpy.types.Object],
    name: str,
    points_gl: Sequence[tuple[float, float, float]],
    radius: float,
    *,
    segs: int = 5,
    mat_role: str = "mat_pipe_cyan",
    flange_ends: bool = False,
    flange_mat: str = "mat_brass",
) -> None:
    pts_bl = [gl_pos(*p) for p in points_gl]
    col.append(make_swept_tube_bm(name, pts_bl, radius, segs=segs, mat_role=mat_role))
    if flange_ends and len(pts_bl) >= 2:
        for idx, (a, b) in enumerate(((pts_bl[0], pts_bl[1]), (pts_bl[-1], pts_bl[-2]))):
            va, vb = mathutils.Vector(a), mathutils.Vector(b)
            diff = vb - va
            if diff.length > 1e-6:
                rot = diff.normalized().to_track_quat("Z", "Y").to_euler()
                col.append(
                    cm.make_cylinder(
                        f"{name}_fl_{idx}",
                        radius * 1.40,
                        radius * 1.40,
                        radius * 1.30,
                        segments=8,
                        center=(va.x, va.y, va.z),
                        rot_euler=(rot.x, rot.y, rot.z),
                        bevel=0.0,
                        mat_role=flange_mat,
                    )
                )


def make_leaf_blade(
    name: str,
    base_bl: tuple[float, float, float],
    yaw: float,
    pitch: float,
    length: float,
    width: float,
    *,
    mat_role: str = "mat_foliage",
) -> bpy.types.Object:
    """Compact solid V-folded arched organic leaf blade (12 tris)."""
    bm = bmesh.new()
    L, W = float(length), float(width) * 0.5
    thick = 0.004
    b0 = bm.verts.new((0.0, -W * 0.25, 0.0))
    b1 = bm.verts.new((0.0, W * 0.25, 0.0))
    ml = bm.verts.new((0.48 * L, -W, 0.022 * L))
    mm_t = bm.verts.new((0.48 * L, 0.0, 0.012 * L + thick))
    mm_b = bm.verts.new((0.48 * L, 0.0, 0.012 * L - thick))
    mr = bm.verts.new((0.48 * L, W, 0.022 * L))
    tip = bm.verts.new((L, 0.0, -0.012 * L))

    bm.faces.new((b0, mm_t, ml))
    bm.faces.new((b0, b1, mm_t))
    bm.faces.new((b1, mr, mm_t))
    bm.faces.new((ml, mm_t, tip))
    bm.faces.new((mm_t, mr, tip))

    bm.faces.new((ml, mm_b, b0))
    bm.faces.new((mm_b, b1, b0))
    bm.faces.new((mm_b, mr, b1))
    bm.faces.new((tip, mm_b, ml))
    bm.faces.new((tip, mr, mm_b))

    rot_m = mathutils.Euler((0.0, -pitch, yaw), "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=rot_m, verts=bm.verts[:])
    return cm._finalize_bm_to_object(bm, name, mat_role, location=base_bl, smooth=False)


def make_crystal_prism(
    name: str,
    center_bl: tuple[float, float, float],
    radius: float,
    height: float,
    *,
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
    mat_role: str = "mat_salt",
) -> bpy.types.Object:
    """Compact faceted 5-sided pyramidal salt crystal prism."""
    bm = bmesh.new()
    r, h, n = float(radius), float(height), 5
    bot_v, mid_v = [], []
    for i in range(n):
        a = (i / n) * math.tau
        rv = r * (1.0 if i % 2 == 0 else 0.85)
        bot_v.append(bm.verts.new((rv * math.cos(a), rv * math.sin(a), -0.35 * h)))
        mid_v.append(bm.verts.new((rv * 0.9 * math.cos(a), rv * 0.9 * math.sin(a), 0.35 * h)))
    apex = bm.verts.new((0.0, 0.0, 0.65 * h))
    for i in range(n):
        jn = (i + 1) % n
        bm.faces.new((bot_v[i], bot_v[jn], mid_v[jn], mid_v[i]))
        bm.faces.new((mid_v[i], mid_v[jn], apex))
    bm.faces.new(list(reversed(bot_v)))
    return cm._finalize_bm_to_object(bm, name, mat_role, location=center_bl, rot_euler=rot_euler, smooth=False)


def make_toothed_gear(
    name: str,
    center_bl: tuple[float, float, float],
    radius: float,
    thickness: float,
    teeth: int = 6,
    *,
    rot_euler: tuple[float, float, float] = (0.0, math.pi / 2.0, 0.0),
    mat_role: str = "mat_brass",
) -> bpy.types.Object:
    bm = bmesh.new()
    r_in, r_rim, r_tip = radius * 0.30, radius * 0.84, radius * 1.18
    ht = thickness * 0.5
    n_seg = max(6, int(teeth) * 2)
    top_in, top_out, bot_in, bot_out = [], [], [], []
    for i in range(n_seg):
        a = (i / n_seg) * math.tau
        ro = r_tip if i % 2 == 0 else r_rim
        ca, sa = math.cos(a), math.sin(a)
        top_in.append(bm.verts.new((r_in * ca, r_in * sa, ht)))
        bot_in.append(bm.verts.new((r_in * ca, r_in * sa, -ht)))
        top_out.append(bm.verts.new((ro * ca, ro * sa, ht)))
        bot_out.append(bm.verts.new((ro * ca, ro * sa, -ht)))
    for i in range(n_seg):
        jn = (i + 1) % n_seg
        bm.faces.new((top_in[i], top_out[i], top_out[jn], top_in[jn]))
        bm.faces.new((bot_in[jn], bot_out[jn], bot_out[i], bot_in[i]))
        bm.faces.new((bot_out[i], bot_out[jn], top_out[jn], top_out[i]))
        bm.faces.new((top_in[i], top_in[jn], bot_in[jn], bot_in[i]))
    return cm._finalize_bm_to_object(bm, name, mat_role, location=center_bl, rot_euler=rot_euler, smooth=False)


def add_gl_gauge(
    col: list[bpy.types.Object],
    prefix: str,
    x: float,
    y: float,
    z: float,
    r: float,
    *,
    bezel_mat: str = "mat_brass",
    needle_mat: str = "mat_hull_red",
    with_second_hand: bool = False,
) -> None:
    add_gl_cyl(col, f"{prefix}_case", r, r, 0.055, x, y, z, rx=math.pi / 2.0, seg=10, mat_role=bezel_mat)
    add_gl_cyl(col, f"{prefix}_dial", r * 0.88, r * 0.88, 0.058, x, y, z + 0.008, rx=math.pi / 2.0, seg=10, mat_role="mat_ceramic_white")
    add_gl_torus(col, f"{prefix}_bezel", r, r * 0.14, x, y, z + 0.034, maj_seg=10, min_seg=3, mat_role=bezel_mat)
    for i in range(6):
        a = -1.1 + (i / 5.0) * 2.2
        add_gl_box(col, f"{prefix}_tick_{i}", 0.011, r * 0.17, 0.009, x + math.sin(a) * r * 0.72, y + math.cos(a) * r * 0.72, z + 0.038, rz=-a, mat_role="mat_dark_steel")
    add_gl_box(col, f"{prefix}_needle", 0.015, r * 0.74, 0.012, x + r * 0.17, y + r * 0.23, z + 0.044, rz=-0.52, mat_role=needle_mat)
    if with_second_hand:
        add_gl_box(col, f"{prefix}_needle2", 0.014, r * 0.48, 0.012, x - r * 0.2, y - r * 0.08, z + 0.044, rz=1.1, mat_role="mat_dark_steel")
    add_gl_sphere(col, f"{prefix}_cap", r * 0.12, x, y, z + 0.046, seg=6, rings=4, mat_role="mat_dark_steel")


def add_gl_spike(
    col: list[bpy.types.Object],
    prefix: str,
    base_gl: tuple[float, float, float],
    dir_gl: tuple[float, float, float],
    length: float,
    radius: float,
    wood_mat: str = "mat_wood_trim",
) -> None:
    d = mathutils.Vector(dir_gl).normalized()
    b = mathutils.Vector(base_gl)
    body_len = length * 0.56
    tip_len = length * 0.44
    p_ferr = b + d * body_len
    p_tip = b + d * (body_len + tip_len * 0.5)
    add_gl_directed(col, "cyl", f"{prefix}_shaft", tuple(b), tuple(b + d * body_len), radius, radius * 0.72, segments=5, bevel=0.0, mat_role=wood_mat)
    add_gl_directed(col, "cyl", f"{prefix}_ferr", tuple(p_ferr - d * 0.024), tuple(p_ferr + d * 0.024), radius * 0.84, radius * 0.78, segments=6, bevel=0.0, mat_role="mat_dark_steel")
    d_bl = mathutils.Vector(gl_pos(d.x, d.y, d.z)).normalized()
    rot = d_bl.to_track_quat("Z", "Y").to_euler()
    col.append(cm.make_cone(f"{prefix}_tip", radius * 0.74, tip_len, segments=5, center=gl_pos(*tuple(p_tip)), rot_euler=(rot.x, rot.y, rot.z), mat_role="mat_steel"))


def add_gl_metal_spike(
    col: list[bpy.types.Object],
    prefix: str,
    base_gl: tuple[float, float, float],
    dir_gl: tuple[float, float, float],
    length: float,
    radius: float,
) -> None:
    d = mathutils.Vector(dir_gl).normalized()
    b = mathutils.Vector(base_gl)
    p_mid = b + d * (length * 0.5)
    d_bl = mathutils.Vector(gl_pos(d.x, d.y, d.z)).normalized()
    rot = d_bl.to_track_quat("Z", "Y").to_euler()
    col.append(cm.make_cone(f"{prefix}_cone", radius, length, segments=4, center=gl_pos(p_mid.x, p_mid.y, p_mid.z), rot_euler=(rot.x, rot.y, rot.z), mat_role="mat_steel"))
    add_gl_cyl(col, f"{prefix}_collar", radius * 0.65, radius * 0.78, 0.050, b.x, b.y, b.z, seg=5, mat_role="mat_dark_steel")


def add_gl_chain_hook(
    col: list[bpy.types.Object],
    prefix: str,
    x: float,
    y: float,
    z: float,
    links: int,
    scale: float = 1.0,
) -> None:
    add_gl_torus(col, f"{prefix}_clev", 0.048 * scale, 0.017 * scale, x, y + 0.036 * scale, z, ry=math.pi / 2, maj_seg=6, min_seg=3, mat_role="mat_steel")
    for i in range(links):
        ly = y - i * 0.115 * scale
        add_gl_torus(
            col,
            f"{prefix}_lnk_{i}",
            0.058 * scale,
            0.019 * scale,
            x,
            ly,
            z,
            rx=0.0 if i % 2 == 0 else math.pi / 2,
            rz=0.15 if i % 2 == 0 else -0.15,
            maj_seg=6,
            min_seg=3,
            mat_role="mat_dark_steel",
        )
    hook_y = y - links * 0.115 * scale - 0.04
    add_gl_cyl(col, f"{prefix}_shank", 0.026 * scale, 0.026 * scale, 0.15 * scale, x, hook_y, z, seg=5, mat_role="mat_dark_steel")
    for i in range(3):
        a = (i / 3.0) * math.tau + 0.4
        dv = mathutils.Vector((math.cos(a) * 0.85, -0.5, math.sin(a) * 0.85)).normalized()
        p0 = mathutils.Vector((x + math.cos(a) * 0.1 * scale, hook_y - 0.08 * scale, z + math.sin(a) * 0.1 * scale))
        d_bl = mathutils.Vector(gl_pos(dv.x, dv.y, dv.z)).normalized()
        rot = d_bl.to_track_quat("Z", "Y").to_euler()
        col.append(cm.make_cone(f"{prefix}_fluke_{i}", 0.044 * scale, 0.24 * scale, segments=4, center=gl_pos(p0.x, p0.y, p0.z), rot_euler=(rot.x, rot.y, rot.z), mat_role="mat_steel"))
    add_gl_sphere(col, f"{prefix}_hub", 0.048 * scale, x, hook_y + 0.075 * scale, z, seg=6, rings=4, mat_role="mat_rust_iron")


# ---------------------------------------------------------------------------
# 1. FISHING NET (`fishing_net_lv1..3`)
# ---------------------------------------------------------------------------

def build_fishing_net(level: int) -> ce.AssetDescriptor:
    aid = f"fishing_net_lv{level}"
    static_objs: list[bpy.types.Object] = []
    cm.add_standard_facility_base(static_objs, prefix=aid)

    deck_top = 0.46
    rope_y = 1.495
    rope_z = -0.09
    net_top = 1.44
    net_bot = 0.50
    net_half = 0.52

    add_gl_box(static_objs, f"{aid}_subdeck", 1.36, 0.06, 1.26, 0, 0.43, 0, bevel=0.008, mat_role="mat_wood_deck")
    add_gl_box(static_objs, f"{aid}_trim_f", 1.38, 0.035, 0.05, 0, 0.445, 0.625, mat_role="mat_wood_trim")
    add_gl_box(static_objs, f"{aid}_trim_b", 1.38, 0.035, 0.05, 0, 0.445, -0.625, mat_role="mat_wood_trim")
    add_gl_box(static_objs, f"{aid}_trim_r", 0.05, 0.035, 1.20, 0.665, 0.445, 0, mat_role="mat_wood_trim")
    add_gl_box(static_objs, f"{aid}_trim_l", 0.05, 0.035, 1.20, -0.665, 0.445, 0, mat_role="mat_wood_trim")

    # Asymmetric timber A-posts
    left_h, right_h = 0.85, 1.175
    add_gl_box(static_objs, f"{aid}_post_l", 0.15, left_h, 0.15, -0.58, deck_top + left_h * 0.5, -0.2, bevel=0.009, mat_role="mat_wood_light")
    add_gl_box(static_objs, f"{aid}_cap_l", 0.19, 0.05, 0.19, -0.58, deck_top + left_h + 0.025, -0.2, bevel=0.005, mat_role="mat_wood_trim")
    add_gl_box(static_objs, f"{aid}_post_r", 0.15, right_h, 0.15, 0.58, deck_top + right_h * 0.5, -0.2, bevel=0.009, mat_role="mat_wood_light")
    add_gl_box(static_objs, f"{aid}_cap_r", 0.19, 0.05, 0.19, 0.58, deck_top + right_h + 0.025, -0.2, bevel=0.005, mat_role="mat_wood_trim")

    for side, px, ph in (("l", -0.58, left_h), ("r", 0.58, right_h)):
        add_gl_directed(static_objs, "box", f"{aid}_astrut_{side}", (px, deck_top + 0.04, -0.46), (px, deck_top + ph * 0.78, -0.20), (0.09, 0.09), bevel=0.004, mat_role="mat_wood_trim")
        add_gl_box(static_objs, f"{aid}_shoe_{side}", 0.21, 0.05, 0.21, px, deck_top + 0.025, -0.2, mat_role="mat_dark_steel")

    add_gl_cyl(static_objs, f"{aid}_peg_l", 0.050, 0.055, 0.20, -0.66, 1.10, -0.20, rz=math.pi / 2, seg=7, mat_role="mat_wood_trim")
    add_gl_torus(static_objs, f"{aid}_lash_l", 0.066, 0.020, -0.71, 1.10, -0.20, ry=math.pi / 2, maj_seg=7, min_seg=3, mat_role="mat_rope_tan")
    add_gl_box(static_objs, f"{aid}_bracket_r", 0.21, 0.05, 0.20, 0.58, 1.345, -0.13, mat_role="mat_dark_steel")

    # Crossbeam + top rope + lashings
    add_gl_box(static_objs, f"{aid}_beam", 1.46, 0.13, 0.14, 0.03, 1.37, -0.09, bevel=0.009, mat_role="mat_wood_light")
    add_gl_cyl(static_objs, f"{aid}_toprope", 0.025, 0.025, 1.40, 0.02, rope_y, rope_z, rz=math.pi / 2, seg=6, mat_role="mat_rope_tan")
    for lx in (-0.58, 0.58):
        add_gl_torus(static_objs, f"{aid}_blash_{lx:.2f}", 0.090, 0.019, lx, 1.37, -0.09, ry=math.pi / 2, maj_seg=7, min_seg=3, mat_role="mat_rope_tan")

    # Orange plastic floats (compact 8-seg body + red band cylinders)
    float_count = 5 if level == 1 else (6 if level == 2 else 7)
    for i in range(float_count):
        fx = -0.48 + i * 0.19
        add_gl_cyl(static_objs, f"{aid}_flt_{i}", 0.052, 0.052, 0.125, fx, rope_y, rope_z, rz=math.pi / 2, seg=8, mat_role="mat_orange_float")
        add_gl_cyl(static_objs, f"{aid}_fltc_{i}", 0.058, 0.058, 0.034, fx, rope_y, rope_z, rz=math.pi / 2, seg=8, mat_role="mat_hull_red")

    # Curved 3D catenary blue rope net (5x5 strands + knot beads)
    def net_z_at(x: float, y: float) -> float:
        depth = math.sin((math.pi * (net_top - y)) / (net_top - net_bot))
        spread = math.cos((math.pi * x) / (2.0 * net_half))
        return rope_z + 0.11 * spread * depth

    cols, rows = 5, 5
    for i in range(cols):
        x = -net_half + (i * net_half * 2.0) / (cols - 1)
        edge = i in (0, cols - 1)
        pts = [(x, net_top - ((net_top - net_bot) * s) / 3.0, net_z_at(x, net_top - ((net_top - net_bot) * s) / 3.0)) for s in range(4)]
        add_gl_tube(static_objs, f"{aid}_nc_{i}", pts, 0.016 if edge else 0.011, segs=4, mat_role="mat_steel_blue" if edge else "mat_barrel_blue")
    for j in range(rows):
        y = net_top - ((net_top - net_bot) * j) / (rows - 1)
        edge = j in (0, rows - 1)
        pts = [(-net_half + (net_half * 2.0 * s) / 4.0, y, net_z_at(-net_half + (net_half * 2.0 * s) / 4.0, y)) for s in range(5)]
        add_gl_tube(static_objs, f"{aid}_nr_{j}", pts, 0.016 if edge else 0.011, segs=4, mat_role="mat_steel_blue" if edge else "mat_barrel_blue")

    for i in range(0, cols, 2):
        x = -net_half + (i * net_half * 2.0) / (cols - 1)
        for j in (0, 2, 4):
            y = net_top - ((net_top - net_bot) * j) / (rows - 1)
            add_gl_sphere(static_objs, f"{aid}_nk_{i}_{j}", 0.020, x, y, net_z_at(x, y), seg=5, rings=4, mat_role="mat_rope_tan")

    # Brass hooks + sculpted silver hanging fish
    fish_spots = [(-0.21, -0.01), (0.15, 0.01), (0.37, -0.02)] if level >= 3 else [(-0.19, -0.01), (0.16, 0.01)]
    for idx, (fx, fz) in enumerate(fish_spots):
        hy = 1.44
        add_gl_tube(
            static_objs,
            f"{aid}_hook_{idx}",
            [(fx, hy + 0.02, fz), (fx, hy - 0.08, fz), (fx + 0.03, hy - 0.13, fz), (fx + 0.055, hy - 0.09, fz)],
            0.013,
            segs=4,
            mat_role="mat_brass",
        )
        add_gl_sphere(static_objs, f"{aid}_fishb_{idx}", 0.115, fx + 0.015, hy - 0.25, fz, scale_gl=(0.66, 1.42, 0.88), seg=8, rings=6, mat_role="mat_fish_silver")
        add_gl_cone(static_objs, f"{aid}_fisht_{idx}", 0.085, 0.16, fx + 0.015, hy - 0.44, fz, scale_gl=(1.0, 1.0, 0.28), seg=4, mat_role="mat_fish_silver")
        add_gl_cone(static_objs, f"{aid}_fishd_{idx}", 0.045, 0.10, fx + 0.015, hy - 0.22, fz + 0.080, scale_gl=(1.0, 1.0, 0.30), rx=math.pi / 2, seg=4, mat_role="mat_steel")
        add_gl_sphere(static_objs, f"{aid}_fishbel_{idx}", 0.052, fx + 0.005, hy - 0.31, fz + 0.042, scale_gl=(0.55, 0.95, 0.5), seg=6, rings=4, mat_role="mat_ceramic_white")
        add_gl_sphere(static_objs, f"{aid}_fisheye_{idx}", 0.020, fx + 0.050, hy - 0.18, fz + 0.058, seg=5, rings=4, mat_role="mat_dark_steel")

    # Coopered wood-stave barrel w/ iron hoops & bail
    bx, bz = 0.46, 0.24
    barrel_prof = [(0.0, 0.0), (0.122, 0.0), (0.140, 0.12), (0.132, 0.24), (0.142, 0.255), (0.115, 0.255), (0.110, 0.22), (0.0, 0.22)]
    static_objs.append(cm.make_lathe(f"{aid}_barrel", barrel_prof, segments=9, center=gl_pos(bx, deck_top, bz), mat_role="mat_wood_trim"))
    add_gl_torus(static_objs, f"{aid}_bhoop1", 0.136, 0.013, bx, deck_top + 0.08, bz, rx=math.pi / 2, maj_seg=9, min_seg=3, mat_role="mat_steel")
    add_gl_torus(static_objs, f"{aid}_bhoop2", 0.136, 0.013, bx, deck_top + 0.19, bz, rx=math.pi / 2, maj_seg=9, min_seg=3, mat_role="mat_steel")
    add_gl_torus(static_objs, f"{aid}_bbail", 0.142, 0.012, bx, deck_top + 0.25, bz, arc_rad=math.pi, maj_seg=7, min_seg=3, mat_role="mat_steel")

    def add_coil(tag: str, cx: float, cz: float, r0: float, turns: int) -> None:
        for i in range(turns):
            add_gl_torus(static_objs, f"{aid}_{tag}_{i}", r0 + i * 0.038, 0.026, cx, deck_top + 0.03 + i * 0.004, cz, rx=math.pi / 2, maj_seg=8, min_seg=3, mat_role="mat_rope_tan")

    add_coil("c1", -0.30, 0.16, 0.10, 2)
    if level >= 2:
        add_coil("c2", 0.06, 0.44, 0.075, 2)
        add_gl_box(static_objs, f"{aid}_shelf", 0.26, 0.04, 0.24, 0.58, 0.98, -0.06, mat_role="mat_wood_trim")
        add_gl_cyl(static_objs, f"{aid}_spflt", 0.05, 0.05, 0.13, 0.58, 1.04, -0.06, rz=math.pi / 2, seg=8, mat_role="mat_orange_float")
        add_gl_box(static_objs, f"{aid}_tag", 0.15, 0.09, 0.022, 0.36, 1.32, rope_z, mat_role="mat_wood_trim")

    if level >= 3:
        add_coil("c3", -0.58, 0.28, 0.065, 2)
        add_gl_cyl(static_objs, f"{aid}_winch", 0.085, 0.085, 0.13, 0.58, 1.13, -0.04, rx=math.pi / 2, seg=9, mat_role="mat_rust_iron")
        static_objs.append(make_toothed_gear(f"{aid}_wgear", gl_pos(0.58, 1.13, -0.10), 0.09, 0.025, teeth=6, rot_euler=(0.0, math.pi / 2, 0.0), mat_role="mat_brass"))
        add_gl_box(static_objs, f"{aid}_wcrank", 0.03, 0.10, 0.03, 0.58, 1.13, 0.05, rx=math.pi / 2, mat_role="mat_steel")
        add_gl_cyl(static_objs, f"{aid}_lancap", 0.05, 0.055, 0.07, 0.58, 1.72, -0.20, seg=7, mat_role="mat_dark_steel")
        add_gl_sphere(static_objs, f"{aid}_langlow", 0.046, 0.58, 1.68, -0.20, seg=7, rings=5, mat_role="mat_glow_yellow")
        add_gl_torus(static_objs, f"{aid}_lanrim", 0.050, 0.012, 0.58, 1.63, -0.20, rx=math.pi / 2, maj_seg=7, min_seg=3, mat_role="mat_dark_steel")

    return ce.AssetDescriptor(
        asset_id=aid,
        asset_key=f"fishing_net:lv{level}",
        static_objects=static_objs,
        base_half_xy_mj=(0.84, 0.82 if level == 3 else 0.81),
        base_height_z_mj=0.28,
        total_mass_kg=110.0 + 18.0 * level,
    )


# ---------------------------------------------------------------------------
# 2. CROP PLANTER (`crop_planter_lv1..3`)
# ---------------------------------------------------------------------------

def build_crop_planter(level: int) -> ce.AssetDescriptor:
    aid = f"crop_planter_lv{level}"
    static_objs: list[bpy.types.Object] = []
    cm.add_standard_facility_base(static_objs, prefix=aid)

    deck_top = 0.49
    box_bot = 0.64
    rail_top = 1.015
    soil_top = 0.97

    add_gl_box(static_objs, f"{aid}_sub", 1.30, 0.09, 1.30, 0.0, 0.445, 0.0, bevel=0.008, mat_role="mat_wood_deck")
    for s in (-1, 1):
        add_gl_box(static_objs, f"{aid}_tr_{s}", 0.05, 0.04, 1.20, s * 0.625, 0.47, 0, mat_role="mat_wood_trim")
        add_gl_box(static_objs, f"{aid}_tz_{s}", 1.32, 0.04, 0.05, 0, 0.47, s * 0.625, mat_role="mat_wood_trim")

    for sx in (-1, 1):
        for sz in (-1, 1):
            px, pz = sx * 0.53, sz * 0.53
            add_gl_box(static_objs, f"{aid}_leg_{sx}_{sz}", 0.12, 0.155, 0.12, px, deck_top + 0.0775, pz, mat_role="mat_wood_light")
            add_gl_box(static_objs, f"{aid}_foot_{sx}_{sz}", 0.16, 0.035, 0.16, px, deck_top + 0.0175, pz, mat_role="mat_wood_trim")
            add_gl_box(static_objs, f"{aid}_cpost_{sx}_{sz}", 0.13, rail_top + 0.045 - box_bot, 0.13, px, 0.5 * (box_bot + rail_top + 0.045), pz, bevel=0.007, mat_role="mat_wood_light")
            add_gl_box(static_objs, f"{aid}_pcap_{sx}_{sz}", 0.17, 0.04, 0.17, px, rail_top + 0.065, pz, mat_role="mat_wood_trim")
            add_gl_torus(static_objs, f"{aid}_rl_{sx}_{sz}", 0.080, 0.019, px, 0.87, pz, rx=math.pi / 2, maj_seg=7, min_seg=3, mat_role="mat_rope_tan")

    for sz in (-1, 1):
        add_gl_box(static_objs, f"{aid}_pllo_{sz}", 1.06, 0.15, 0.055, 0, 0.77, sz * 0.56, mat_role="mat_wood_light")
        add_gl_box(static_objs, f"{aid}_plhi_{sz}", 1.22, 0.13, 0.095, 0, 0.95, sz * 0.585, bevel=0.007, mat_role="mat_wood_light")
        add_gl_box(static_objs, f"{aid}_botb_{sz}", 0.96, 0.055, 0.055, 0, 0.565, sz * 0.53, mat_role="mat_wood_trim")
    for sx in (-1, 1):
        add_gl_box(static_objs, f"{aid}_pslo_{sx}", 0.055, 0.15, 1.06, sx * 0.56, 0.77, 0, mat_role="mat_wood_light")
        add_gl_box(static_objs, f"{aid}_pshi_{sx}", 0.095, 0.13, 1.22, sx * 0.585, 0.95, 0, bevel=0.007, mat_role="mat_wood_light")
        add_gl_box(static_objs, f"{aid}_bots_{sx}", 0.055, 0.055, 0.96, sx * 0.53, 0.565, 0, mat_role="mat_wood_trim")
        add_gl_box(static_objs, f"{aid}_hinge_{sx}", 0.085, 0.13, 0.018, sx * 0.28, 0.95, 0.645, mat_role="mat_steel")

    # Dark soil bed + sculpted soil clumps
    add_gl_box(static_objs, f"{aid}_soil", 1.06, 0.16, 1.06, 0, 0.89, 0, mat_role="mat_soil")
    for i in range(6):
        a = i * 1.75
        r = 0.14 + (i % 3) * 0.13
        add_gl_sphere(static_objs, f"{aid}_clump_{i}", 0.052 + (i % 2) * 0.014, math.cos(a) * r, soil_top, math.sin(a) * r, scale_gl=(1.2, 0.45, 1.1), seg=5, rings=4, mat_role="mat_soil", smooth=False)

    # Gooseneck teal irrigation pipe
    add_gl_box(static_objs, f"{aid}_riser", 0.075, 0.30, 0.075, 0.32, 1.17, -0.52, mat_role="mat_wood_trim")
    add_gl_box(static_objs, f"{aid}_rbase", 0.10, 0.04, 0.10, 0.32, 1.035, -0.52, mat_role="mat_dark_steel")
    add_gl_tube(
        static_objs,
        f"{aid}_goose",
        [(0.32, 1.28, -0.52), (0.32, 1.44, -0.50), (0.32, 1.44, -0.38), (0.32, 1.22, -0.30), (0.32, 1.03, -0.30)],
        0.032,
        segs=6,
        mat_role="mat_pipe_cyan",
        flange_ends=True,
        flange_mat="mat_steel",
    )
    add_gl_cyl(static_objs, f"{aid}_nozz", 0.028, 0.028, 0.10, 0.32, 0.96, -0.30, seg=6, mat_role="mat_pipe_cyan")
    add_gl_sphere(static_objs, f"{aid}_drop", 0.018, 0.32, 0.985, -0.30, seg=5, rings=4, mat_role="mat_glow_cyan")

    # Signboard
    add_gl_cyl(static_objs, f"{aid}_spost", 0.026, 0.031, 0.28, -0.30, 1.09, 0.62, seg=5, mat_role="mat_wood_trim")
    add_gl_box(static_objs, f"{aid}_sb1", 0.22, 0.045, 0.022, -0.30, 1.11, 0.638, mat_role="mat_wood_trim")
    add_gl_box(static_objs, f"{aid}_sb2", 0.22, 0.045, 0.022, -0.30, 1.16, 0.638, mat_role="mat_canvas")
    add_gl_box(static_objs, f"{aid}_sb3", 0.22, 0.045, 0.022, -0.30, 1.21, 0.638, mat_role="mat_wood_trim")

    if level >= 2:
        add_gl_cyl(static_objs, f"{aid}_canb", 0.085, 0.095, 0.15, -0.50, deck_top + 0.075, 0.40, seg=8, mat_role="mat_copper")
        add_gl_cyl(static_objs, f"{aid}_canl", 0.090, 0.090, 0.02, -0.50, deck_top + 0.16, 0.40, seg=8, mat_role="mat_copper")
        add_gl_cyl(static_objs, f"{aid}_cansp", 0.020, 0.024, 0.20, -0.39, deck_top + 0.13, 0.40, rz=-0.95, seg=5, mat_role="mat_copper")
        add_gl_cone(static_objs, f"{aid}_canrose", 0.038, 0.035, -0.30, deck_top + 0.185, 0.40, rz=0.62, seg=6, mat_role="mat_brass")
        add_gl_torus(static_objs, f"{aid}_canh", 0.058, 0.013, -0.50, deck_top + 0.15, 0.40, arc_rad=math.pi, maj_seg=7, min_seg=3, mat_role="mat_copper")
        add_gl_box(static_objs, f"{aid}_post2", 0.06, 0.24, 0.06, -0.34, 1.17, -0.52, mat_role="mat_wood_trim")
        add_gl_cyl(static_objs, f"{aid}_pipe2", 0.036, 0.036, 0.34, -0.34, 1.20, -0.44, seg=6, mat_role="mat_pipe_cyan")
        add_gl_box(static_objs, f"{aid}_spplank1", 0.42, 0.035, 0.22, 0.18, deck_top + 0.018, 0.48, mat_role="mat_wood_deck")
        add_gl_box(static_objs, f"{aid}_spplank2", 0.42, 0.035, 0.22, 0.19, deck_top + 0.052, 0.47, ry=0.05, mat_role="mat_wood_trim")

    if level >= 3:
        add_gl_torus(static_objs, f"{aid}_valvw", 0.050, 0.011, 0.32, 1.47, -0.43, rx=math.pi / 2, maj_seg=8, min_seg=3, mat_role="mat_brass")
        add_gl_cyl(static_objs, f"{aid}_lanc", 0.050, 0.055, 0.05, 0.53, 1.16, 0.53, seg=7, mat_role="mat_dark_steel")
        add_gl_sphere(static_objs, f"{aid}_lang", 0.042, 0.53, 1.11, 0.53, seg=7, rings=5, mat_role="mat_glow_yellow")
        add_gl_box(static_objs, f"{aid}_ntray", 0.30, 0.10, 0.22, 0.42, deck_top + 0.05, -0.18, mat_role="mat_wood_trim")
        add_gl_box(static_objs, f"{aid}_nsoil", 0.26, 0.03, 0.18, 0.42, deck_top + 0.105, -0.18, mat_role="mat_soil")
        for i in range(3):
            sx = 0.34 + i * 0.08
            static_objs.append(make_leaf_blade(f"{aid}_nleaf_{i}", gl_pos(sx, deck_top + 0.14, -0.18), i * 1.1, 0.45, 0.09, 0.045, mat_role="mat_foliage"))

    # Animated `sway` group: 6/9/12 layered organic leaf-blade seedlings (+ red fruit at Lv3)
    sway_objs: list[bpy.types.Object] = []
    cols = 4 if level >= 3 else 3
    rows = 2 if level == 1 else 3
    leaf_count = 4 if level < 3 else 5
    for ix in range(cols):
        for iz in range(rows):
            x = (-0.42 + ix * 0.28) if cols == 4 else (-0.34 + ix * 0.34)
            z = (-0.26 + iz * 0.52) if rows == 2 else (-0.30 + iz * 0.30)
            stem_h = 0.18 + (0.04 if level >= 2 else 0.0)
            add_gl_cyl(sway_objs, f"{aid}_stem_{ix}_{iz}", 0.012, 0.020, stem_h, x, soil_top + stem_h * 0.5, z, seg=5, mat_role="mat_foliage")
            for k in range(leaf_count):
                ang = (k / leaf_count) * math.tau + ix * 0.8 + iz * 0.5
                lh = soil_top + 0.11 + (k % 3) * 0.028
                sway_objs.append(
                    make_leaf_blade(
                        f"{aid}_leaf_{ix}_{iz}_{k}",
                        gl_pos(x, lh, z),
                        ang,
                        0.32 + (k % 2) * 0.18,
                        0.12 + (0.025 if level >= 2 else 0.0),
                        0.056,
                        mat_role="mat_foliage",
                    )
                )
            if level >= 3 and (ix + iz) % 2 == 0:
                add_gl_sphere(sway_objs, f"{aid}_fruit_{ix}_{iz}", 0.038, x + 0.032, soil_top + 0.22, z + 0.024, seg=6, rings=4, mat_role="mat_hull_red")

    sway_part = ce.AnimatedPartSpec(
        name="sway",
        objects=sway_objs,
        pivot_bl=gl_pos(0.0, soil_top, 0.0),
        mj_joint={"type": "hinge", "axis": (1.0, 0.0, 0.0), "range": (-0.10, 0.10), "damping": 0.60, "armature": 0.02, "mass_kg": 1.2},
    )
    return ce.AssetDescriptor(
        asset_id=aid,
        asset_key=f"crop_planter:lv{level}",
        static_objects=static_objs,
        animated_parts=[sway_part],
        base_half_xy_mj=(0.84, 0.81),
        base_height_z_mj=0.28,
        total_mass_kg=105.0 + 15.0 * level,
    )


# ---------------------------------------------------------------------------
# 3. SALT RACK (`salt_rack_lv1..3`)
# ---------------------------------------------------------------------------

def build_salt_rack(level: int) -> ce.AssetDescriptor:
    aid = f"salt_rack_lv{level}"
    static_objs: list[bpy.types.Object] = []
    cm.add_standard_facility_base(static_objs, prefix=aid)

    top_y = 1.50 if level == 1 else (1.72 if level == 2 else 1.94)
    foot_y, foot_z, head_z = 0.40, 0.46, 0.05
    leg_len = math.hypot(top_y - foot_y, foot_z - head_z)
    lean = math.atan2(foot_z - head_z, top_y - foot_y)
    cross_y = foot_y + (top_y - foot_y) * 0.46
    cross_z = foot_z - (foot_z - head_z) * 0.46
    brace_y = foot_y + (top_y - foot_y) * 0.80
    brace_z = foot_z - (foot_z - head_z) * 0.80
    bowl_r = 0.29 if level == 3 else 0.27

    for sx in (-1, 1):
        x = sx * 0.66
        add_gl_box(static_objs, f"{aid}_legf_{sx}", 0.10, leg_len, 0.10, x, 0.5 * (foot_y + top_y), 0.5 * (foot_z + head_z), rx=-lean, bevel=0.006, mat_role="mat_wood_trim")
        add_gl_box(static_objs, f"{aid}_legb_{sx}", 0.10, leg_len, 0.10, x, 0.5 * (foot_y + top_y), -0.5 * (foot_z + head_z), rx=lean, bevel=0.006, mat_role="mat_wood_trim")
        add_gl_box(static_objs, f"{aid}_cross_{sx}", 0.09, 0.09, cross_z * 2.0 + 0.14, x, cross_y, 0.0, mat_role="mat_wood_trim")
        add_gl_directed(static_objs, "box", f"{aid}_brace_{sx}", (x, cross_y, -cross_z), (x, brace_y, brace_z), (0.06, 0.06), mat_role="mat_wood_trim")
        for sz in (-1, 1):
            add_gl_box(static_objs, f"{aid}_guss_{sx}_{sz}", 0.03, 0.18, 0.18, x + sx * 0.064, cross_y, sz * cross_z, mat_role="mat_steel")
            add_gl_box(static_objs, f"{aid}_fpad_{sx}_{sz}", 0.16, 0.06, 0.18, x, foot_y + 0.03, sz * foot_z, mat_role="mat_wood_deck")
        add_gl_torus(static_objs, f"{aid}_apexlash_{sx}", 0.115, 0.024, x, top_y + 0.02, 0.0, ry=math.pi / 2, maj_seg=8, min_seg=3, mat_role="mat_rope_tan")

    add_gl_box(static_objs, f"{aid}_ridge", 1.50, 0.14, 0.14, 0.0, top_y + 0.07, 0.0, bevel=0.008, mat_role="mat_wood_trim")
    for sx in (-1, 1):
        add_gl_box(static_objs, f"{aid}_rcap_{sx}", 0.08, 0.19, 0.19, sx * 0.71, top_y + 0.07, 0.0, mat_role="mat_wood_deck")

    pan_xs = [0.0] if level == 1 else [-0.30, 0.30]
    for i, px in enumerate(pan_xs):
        rim_y = top_y - 0.16
        profile = [(0.0, -0.15), (bowl_r * 0.72, -0.145), (bowl_r * 0.96, -0.04), (bowl_r * 1.02, 0.005), (bowl_r * 0.92, 0.015), (bowl_r * 0.86, -0.04), (bowl_r * 0.66, -0.115), (0.0, -0.12)]
        static_objs.append(cm.make_lathe(f"{aid}_pan_{i}", profile, segments=10, center=gl_pos(px, rim_y, 0.0), mat_role="mat_rust_iron"))
        add_gl_torus(static_objs, f"{aid}_panrim_{i}", bowl_r, 0.022, px, rim_y, 0.0, rx=math.pi / 2, maj_seg=10, min_seg=3, mat_role="mat_dark_steel")
        add_gl_torus(static_objs, f"{aid}_panlash_{i}", 0.060, 0.018, px, top_y + 0.07, 0.0, ry=math.pi / 2, maj_seg=7, min_seg=3, mat_role="mat_rope_tan")
        for sz in (-1, 1):
            add_gl_directed(static_objs, "cyl", f"{aid}_shack_{i}_{sz}", (px, top_y, sz * 0.05), (px, rim_y, sz * (bowl_r - 0.03)), 0.013, 0.013, segments=5, bevel=0.0, mat_role="mat_steel")

        if level == 1:
            add_gl_cyl(static_objs, f"{aid}_brine", bowl_r * 0.88, bowl_r * 0.88, 0.02, px, rim_y - 0.02, 0.0, seg=10, mat_role="mat_pipe_cyan")
            static_objs.append(make_crystal_prism(f"{aid}_pcrys_0", gl_pos(px + 0.03, rim_y + 0.02, 0.01), 0.065, 0.12, rot_euler=(0.15, -0.2, 0.3), mat_role="mat_salt"))
            static_objs.append(make_crystal_prism(f"{aid}_pcrys_1", gl_pos(px - 0.08, rim_y + 0.01, 0.05), 0.045, 0.09, rot_euler=(-0.2, 0.3, -0.4), mat_role="mat_ceramic_white"))
        else:
            heap = 0.65 if level == 3 else 0.52
            add_gl_sphere(static_objs, f"{aid}_psalt_{i}", bowl_r * 0.84, px, rim_y - 0.04, 0.0, scale_gl=(1.0, heap, 1.0), seg=8, rings=5, mat_role="mat_salt", smooth=False)
            static_objs.append(make_crystal_prism(f"{aid}_pcrys_top_{i}", gl_pos(px, rim_y + 0.12, 0.0), bowl_r * 0.32, 0.16, mat_role="mat_salt"))
            for c in range(3):
                a = c * 2.1 + i
                static_objs.append(make_crystal_prism(f"{aid}_pcrys_{i}_{c}", gl_pos(px + math.cos(a) * bowl_r * 0.45, rim_y + 0.05 + (c % 2) * 0.03, math.sin(a) * bowl_r * 0.45), 0.042, 0.10, rot_euler=(0.25 * math.cos(a), 0.25 * math.sin(a), a), mat_role="mat_salt" if c % 2 == 0 else "mat_ceramic_white"))

    if level >= 2:
        for z in (-0.21, 0.0, 0.21):
            add_gl_box(static_objs, f"{aid}_shpl_{z:.2f}", 1.26, 0.05, 0.19, 0.0, cross_y + 0.07, z, mat_role="mat_wood_deck")
        add_gl_box(static_objs, f"{aid}_shf", 1.30, 0.04, 0.05, 0.0, cross_y + 0.05, 0.32, mat_role="mat_wood_trim")
        add_gl_box(static_objs, f"{aid}_shb", 1.30, 0.04, 0.05, 0.0, cross_y + 0.05, -0.32, mat_role="mat_wood_trim")
        add_gl_torus(static_objs, f"{aid}_rcoil1", 0.095, 0.026, -0.50, 0.42, 0.50, rx=math.pi / 2, maj_seg=8, min_seg=3, mat_role="mat_rope_tan")
        head, grip = (0.36, 0.50, 0.66), (0.54, 1.36, 0.42)
        add_gl_directed(static_objs, "cyl", f"{aid}_rhandle", head, grip, 0.022, 0.022, segments=5, bevel=0.0, mat_role="mat_wood_trim")
        add_gl_box(static_objs, f"{aid}_rhead", 0.36, 0.06, 0.06, head[0], head[1], head[2], ry=0.4, mat_role="mat_wood_trim")
        for t in range(-2, 3):
            add_gl_box(static_objs, f"{aid}_rtine_{t}", 0.022, 0.11, 0.022, head[0] + math.cos(0.4) * t * 0.07, head[1] - 0.08, head[2] - math.sin(0.4) * t * 0.07, mat_role="mat_wood_trim")

    heap_r = 0.19 if level == 1 else (0.26 if level == 2 else 0.31)
    heap_x = 0.14 if level == 1 else 0.18
    add_gl_sphere(static_objs, f"{aid}_dheap", heap_r, heap_x, 0.40 + heap_r * 0.10, 0.32, scale_gl=(1.1, 0.58, 0.9), seg=8, rings=5, mat_role="mat_salt", smooth=False)
    static_objs.append(make_crystal_prism(f"{aid}_dcrys_top", gl_pos(heap_x + 0.02, 0.44 + heap_r * 0.40, 0.31), heap_r * 0.34, heap_r * 0.55, mat_role="mat_salt"))
    n_crys = 3 + level * 2
    for i in range(n_crys):
        a = (i / n_crys) * math.tau + level * 0.6
        r = heap_r * (0.95 + (i % 3) * 0.12)
        static_objs.append(make_crystal_prism(f"{aid}_dcrys_{i}", gl_pos(heap_x + math.cos(a) * r, 0.42, 0.32 + math.sin(a) * r * 0.8), 0.036 + (i % 3) * 0.010, 0.08 + (i % 2) * 0.03, rot_euler=(0.3 * math.cos(a), 0.3 * math.sin(a), a), mat_role="mat_salt" if i % 2 == 0 else "mat_ceramic_white"))

    if level >= 3:
        px = 0.30
        add_gl_cyl(static_objs, f"{aid}_bbar", 0.17, 0.17, 0.52, px, 0.66, -0.52, seg=10, mat_role="mat_barrel_blue")
        add_gl_torus(static_objs, f"{aid}_bbh1", 0.175, 0.018, px, 0.52, -0.52, rx=math.pi / 2, maj_seg=10, min_seg=3, mat_role="mat_copper")
        add_gl_torus(static_objs, f"{aid}_bbh2", 0.175, 0.018, px, 0.82, -0.52, rx=math.pi / 2, maj_seg=10, min_seg=3, mat_role="mat_copper")
        add_gl_cyl(static_objs, f"{aid}_bblid", 0.15, 0.15, 0.03, px, 0.93, -0.52, seg=9, mat_role="mat_dark_steel")
        add_gl_tube(static_objs, f"{aid}_feedpipe", [(px, 0.93, -0.52), (px, top_y + 0.20, -0.52), (px, top_y + 0.20, 0.09), (px, top_y + 0.11, 0.09)], 0.030, segs=6, mat_role="mat_steel", flange_ends=True, flange_mat="mat_copper")
        add_gl_torus(static_objs, f"{aid}_fvalve", 0.052, 0.014, px, top_y + 0.20, -0.20, maj_seg=8, min_seg=3, mat_role="mat_copper")
        add_gl_cyl(static_objs, f"{aid}_drip", 0.016, 0.016, 0.24, px, top_y - 0.01, 0.09, seg=5, mat_role="mat_glass_cyan")
        add_gl_cyl(static_objs, f"{aid}_cbuck", 0.12, 0.10, 0.20, -0.46, 0.50, 0.52, seg=9, mat_role="mat_copper")
        add_gl_cyl(static_objs, f"{aid}_cbucks", 0.108, 0.108, 0.03, -0.46, 0.605, 0.52, seg=9, mat_role="mat_salt")
        add_gl_torus(static_objs, f"{aid}_cbuckr", 0.115, 0.014, -0.46, 0.62, 0.52, rx=math.pi / 2, maj_seg=9, min_seg=3, mat_role="mat_steel")
        add_gl_cyl(static_objs, f"{aid}_signp", 0.025, 0.03, 0.50, -0.52, 0.65, -0.52, seg=5, mat_role="mat_wood_trim")
        add_gl_box(static_objs, f"{aid}_signb", 0.30, 0.17, 0.03, -0.52, 0.92, -0.52, mat_role="mat_ceramic_white")
        add_gl_box(static_objs, f"{aid}_signr", 0.20, 0.03, 0.036, -0.52, 0.95, -0.52, mat_role="mat_hull_red")

    return ce.AssetDescriptor(
        asset_id=aid,
        asset_key=f"salt_rack:lv{level}",
        static_objects=static_objs,
        base_half_xy_mj=(0.84, 0.81),
        base_height_z_mj=0.28,
        total_mass_kg=120.0 + 20.0 * level,
    )


# ---------------------------------------------------------------------------
# 4. GEAR BENCH (`gear_bench_lv1..3`)
# ---------------------------------------------------------------------------

def _build_puffer_parts(
    col: list[bpy.types.Object],
    prefix: str,
    x: float,
    y: float,
    z: float,
    r: float,
    spikes: int,
    *,
    body_mat: str,
    spike_mat: str,
    fin_mat: str,
    has_white_eyes: bool = True,
    has_nozzle: bool = False,
    has_bands: bool = False,
) -> None:
    add_gl_sphere(col, f"{prefix}_body", r, x, y, z, scale_gl=(1.06, 0.94, 1.0), seg=10, rings=7, mat_role=body_mat)
    add_gl_sphere(col, f"{prefix}_belly", r * 0.88, x - 0.02, y - r * 0.28, z + 0.04, scale_gl=(1.0, 0.72, 0.88), seg=8, rings=5, mat_role="mat_puffer_belly")
    for i in range(spikes):
        a = (i / spikes) * math.tau * 2.7
        t = (i % 9) / 8.0
        elev = -1.0 + t * 2.6
        dv = (math.cos(a) * math.cos(elev), math.sin(elev), math.sin(a) * math.cos(elev))
        base = (x + dv[0] * r * 0.90, y + dv[1] * r * 0.84, z + dv[2] * r * 0.90)
        d_bl = mathutils.Vector(gl_pos(*dv)).normalized()
        rot = d_bl.to_track_quat("Z", "Y").to_euler()
        col.append(cm.make_cone(f"{prefix}_spk_{i}", 0.046, 0.175, segments=4, center=gl_pos(base[0] + dv[0] * 0.065, base[1] + dv[1] * 0.065, base[2] + dv[2] * 0.065), rot_euler=(rot.x, rot.y, rot.z), mat_role=spike_mat))
    add_gl_cone(col, f"{prefix}_dfin", r * 0.24, r * 0.55, x + 0.02, y + r * 0.92, z - 0.03, ry=0.4, rz=-0.65, seg=4, mat_role=fin_mat)
    add_gl_cone(col, f"{prefix}_pfin", r * 0.20, r * 0.48, x - r * 0.75, y - r * 0.22, z + r * 0.48, rx=-0.6, ry=0.2, rz=2.2, seg=4, mat_role=fin_mat)

    if has_white_eyes:
        for idx, (ex, ey, ez) in enumerate(((-r * 0.42, r * 0.36, r * 0.82), (r * 0.36, r * 0.36, r * 0.82))):
            add_gl_sphere(col, f"{prefix}_eye_{idx}", r * 0.16, x + ex, y + ey, z + ez, seg=7, rings=5, mat_role="mat_ceramic_white")
            add_gl_sphere(col, f"{prefix}_pup_{idx}", r * 0.08, x + ex, y + ey - 0.01, z + ez + r * 0.12, seg=5, rings=4, mat_role="mat_dark_steel")
        add_gl_torus(col, f"{prefix}_mouth", r * 0.23, 0.025, x, y - r * 0.46, z + r * 0.78, maj_seg=8, min_seg=3, mat_role="mat_dark_steel")
    else:
        add_gl_sphere(col, f"{prefix}_eye_f", r * 0.23, x + r * 0.28, y + r * 0.30, z + r * 0.86, seg=7, rings=5, mat_role="mat_barrel_yellow")
        add_gl_sphere(col, f"{prefix}_pup_f", r * 0.11, x + r * 0.34, y + r * 0.30, z + r * 0.98, seg=5, rings=4, mat_role="mat_dark_steel")
        add_gl_box(col, f"{prefix}_mouth_b", r * 0.48, r * 0.15, r * 0.13, x, y - r * 0.34, z + r * 0.94, mat_role="mat_dark_steel")

    if has_nozzle:
        add_gl_cyl(col, f"{prefix}_noz", r * 0.20, r * 0.24, r * 0.34, x - r * 0.92, y + r * 0.12, z, rz=math.pi / 2, seg=7, mat_role=fin_mat)
        add_gl_torus(col, f"{prefix}_nozfl", r * 0.22, 0.020, x - r * 1.02, y + r * 0.12, z, ry=math.pi / 2, maj_seg=8, min_seg=3, mat_role="mat_brass")
        add_gl_sphere(col, f"{prefix}_nozc", r * 0.14, x - r * 1.10, y + r * 0.12, z, seg=6, rings=4, mat_role="mat_ceramic_white")
    if has_bands:
        add_gl_torus(col, f"{prefix}_band1", r * 1.03, 0.025, x, y, z, maj_seg=10, min_seg=3, mat_role="mat_brass")
        add_gl_torus(col, f"{prefix}_band2", r * 1.03, 0.025, x, y, z, rx=math.pi / 2, maj_seg=10, min_seg=3, mat_role="mat_brass")


def build_gear_bench(level: int) -> ce.AssetDescriptor:
    aid = f"gear_bench_lv{level}"
    static_objs: list[bpy.types.Object] = []
    cm.add_standard_facility_base(static_objs, prefix=aid)

    deck_y = 0.34
    bench_top = 0.84 if level == 1 else (0.88 if level == 2 else 0.92)
    leg_h = bench_top - 0.08 - deck_y
    frame_top = 0.0 if level == 1 else (1.72 if level == 2 else 1.86)
    puffer_r = 0.24 if level == 1 else (0.30 if level == 2 else 0.36)
    puffer_x = 0.04 if level == 1 else 0.02
    puffer_y = bench_top + puffer_r * 1.04
    gauge_x, gauge_y, gauge_z = 0.42, 1.50, -0.06

    add_gl_box(static_objs, f"{aid}_btop", 1.16, 0.08, 0.56, 0.0, bench_top - 0.04, 0.0, bevel=0.008, mat_role="mat_wood_deck")
    add_gl_box(static_objs, f"{aid}_btrim", 1.18, 0.035, 0.58, 0.0, bench_top - 0.085, 0.0, mat_role="mat_wood_trim")
    add_gl_box(static_objs, f"{aid}_apronf", 1.10, 0.10, 0.06, 0.0, bench_top - 0.15, 0.26, mat_role="mat_wood_trim")
    add_gl_box(static_objs, f"{aid}_apronb", 1.10, 0.10, 0.06, 0.0, bench_top - 0.15, -0.26, mat_role="mat_wood_trim")
    for sx in (-1, 1):
        for sz in (-1, 1):
            add_gl_box(static_objs, f"{aid}_bleg_{sx}_{sz}", 0.11, leg_h, 0.11, sx * 0.50, deck_y + leg_h * 0.5, sz * 0.22, bevel=0.005, mat_role="mat_wood_trim")
            add_gl_box(static_objs, f"{aid}_bshoe_{sx}_{sz}", 0.13, 0.04, 0.13, sx * 0.50, deck_y + 0.02, sz * 0.22, mat_role="mat_dark_steel")
    add_gl_box(static_objs, f"{aid}_lshelf", 1.02, 0.06, 0.44, 0.0, 0.50, 0.0, mat_role="mat_wood_deck")

    # Forged horned anvil
    add_gl_box(static_objs, f"{aid}_anv_base", 0.22, 0.05, 0.15, -0.44, bench_top + 0.025, 0.0, mat_role="mat_dark_steel")
    add_gl_box(static_objs, f"{aid}_anv_waist", 0.15, 0.09, 0.10, -0.44, bench_top + 0.095, 0.0, mat_role="mat_dark_steel")
    add_gl_box(static_objs, f"{aid}_anv_face", 0.25, 0.045, 0.125, -0.44, bench_top + 0.16, 0.0, bevel=0.005, mat_role="mat_steel")
    add_gl_cone(static_objs, f"{aid}_anv_horn", 0.054, 0.17, -0.61, bench_top + 0.16, 0.0, rz=math.pi / 2, seg=6, mat_role="mat_steel")
    add_gl_box(static_objs, f"{aid}_anv_heel", 0.09, 0.05, 0.08, -0.30, bench_top + 0.16, 0.0, mat_role="mat_dark_steel")

    # Articulated bench vice
    add_gl_box(static_objs, f"{aid}_vbase", 0.17, 0.05, 0.13, 0.36, bench_top + 0.025, 0.20, mat_role="mat_dark_steel")
    add_gl_box(static_objs, f"{aid}_vbody", 0.14, 0.13, 0.11, 0.36, bench_top + 0.105, 0.20, bevel=0.005, mat_role="mat_dark_steel")
    add_gl_box(static_objs, f"{aid}_vjaw", 0.14, 0.05, 0.045, 0.36, bench_top + 0.17, 0.13, mat_role="mat_steel")
    add_gl_cyl(static_objs, f"{aid}_vscrew", 0.020, 0.020, 0.18, 0.36, bench_top + 0.11, 0.28, rx=math.pi / 2, seg=6, mat_role="mat_steel")
    add_gl_cyl(static_objs, f"{aid}_vhand", 0.015, 0.015, 0.16, 0.36, bench_top + 0.11, 0.38, seg=6, mat_role="mat_steel")
    add_gl_sphere(static_objs, f"{aid}_vknob1", 0.022, 0.36, bench_top + 0.19, 0.38, seg=5, rings=4, mat_role="mat_brass")
    add_gl_sphere(static_objs, f"{aid}_vknob2", 0.022, 0.36, bench_top + 0.03, 0.38, seg=5, rings=4, mat_role="mat_brass")

    # Hand tools & copper coil
    add_gl_box(static_objs, f"{aid}_file", 0.26, 0.032, 0.048, -0.16, bench_top + 0.02, -0.12, ry=0.5, mat_role="mat_steel")
    add_gl_box(static_objs, f"{aid}_fhand", 0.05, 0.045, 0.11, -0.03, bench_top + 0.025, -0.19, ry=0.5, mat_role="mat_wood_trim")
    add_gl_box(static_objs, f"{aid}_hamh", 0.03, 0.03, 0.16, -0.24, bench_top + 0.02, -0.02, ry=0.5, mat_role="mat_wood_trim")
    add_gl_box(static_objs, f"{aid}_hamhead", 0.09, 0.04, 0.04, -0.30, bench_top + 0.02, 0.03, ry=0.5, mat_role="mat_steel")
    for i in range(2):
        add_gl_torus(static_objs, f"{aid}_ccoil_{i}", 0.088 - i * 0.015, 0.015, 0.30, bench_top + 0.02 + i * 0.026, -0.16, rx=math.pi / 2, maj_seg=8, min_seg=3, mat_role="mat_copper")

    # Pressure gauge + hose
    add_gl_cyl(static_objs, f"{aid}_gstem", 0.028, 0.034, bench_top - 0.38, gauge_x, 0.42 + (bench_top - 0.38) * 0.5, gauge_z, seg=7, mat_role="mat_brass")
    add_gl_gauge(static_objs, f"{aid}_gauge", gauge_x, gauge_y, gauge_z, 0.072, bezel_mat="mat_brass")
    add_gl_box(static_objs, f"{aid}_gblk", 0.07, 0.07, 0.05, gauge_x, gauge_y - 0.11, gauge_z, mat_role="mat_brass")
    add_gl_tube(static_objs, f"{aid}_hose", [(gauge_x, gauge_y - 0.14, gauge_z), (gauge_x + 0.12, gauge_y - 0.26, gauge_z + 0.02), (gauge_x + 0.15, gauge_y - 0.52, gauge_z + 0.08), (gauge_x + 0.08, bench_top + 0.06, gauge_z + 0.14), (gauge_x - 0.04, bench_top + 0.03, gauge_z + 0.18)], 0.022, segs=6, mat_role="mat_pipe_cyan", flange_ends=True, flange_mat="mat_brass")
    add_gl_cyl(static_objs, f"{aid}_hvalve", 0.05, 0.05, 0.09, gauge_x - 0.04, bench_top + 0.05, gauge_z + 0.18, seg=7, mat_role="mat_brass")

    # Cradle + `pulse` puffer bladder
    add_gl_cyl(static_objs, f"{aid}_cradle", puffer_r * 0.86, puffer_r * 0.96, 0.07, puffer_x, bench_top + 0.035, 0.0, seg=9, mat_role="mat_steel")
    add_gl_torus(static_objs, f"{aid}_cradrim", puffer_r * 0.90, 0.020, puffer_x, bench_top + 0.07, 0.0, rx=math.pi / 2, maj_seg=9, min_seg=3, mat_role="mat_dark_steel")

    pulse_objs: list[bpy.types.Object] = []
    _build_puffer_parts(pulse_objs, f"{aid}_pup", puffer_x, puffer_y, 0.0, puffer_r, 9 if level == 1 else (12 if level == 2 else 14), body_mat="mat_puffer_teal", spike_mat="mat_barrel_yellow", fin_mat="mat_pipe_cyan", has_white_eyes=False, has_nozzle=True, has_bands=(level >= 3))
    pulse_part = ce.AnimatedPartSpec(name="pulse", objects=pulse_objs, pivot_bl=gl_pos(puffer_x, puffer_y, 0.0), mj_joint=None)

    if level == 1:
        add_gl_cyl(static_objs, f"{aid}_buck", 0.11, 0.09, 0.16, 0.38, deck_y + 0.08, 0.18, seg=8, mat_role="mat_steel")
        add_gl_box(static_objs, f"{aid}_ucrate", 0.26, 0.24, 0.26, -0.34, 0.46, 0.0, mat_role="mat_wood_deck")
        add_gl_box(static_objs, f"{aid}_ucratel", 0.28, 0.05, 0.28, -0.34, 0.60, 0.0, mat_role="mat_wood_trim")

    def add_wrench(tag: str, wx: float, wy: float, wz: float, wlen: float) -> None:
        add_gl_box(static_objs, f"{aid}_{tag}_s", 0.042, wlen, 0.028, wx, wy - wlen * 0.5, wz, mat_role="mat_steel")
        add_gl_torus(static_objs, f"{aid}_{tag}_r", 0.050, 0.016, wx, wy, wz, maj_seg=7, min_seg=3, mat_role="mat_steel")
        add_gl_box(static_objs, f"{aid}_{tag}_j1", 0.042, 0.045, 0.028, wx - 0.036, wy - wlen, wz, mat_role="mat_steel")
        add_gl_box(static_objs, f"{aid}_{tag}_j2", 0.042, 0.045, 0.028, wx + 0.036, wy - wlen, wz, mat_role="mat_steel")

    if level >= 2:
        post_h = frame_top - deck_y
        for px in (-0.52, 0.06):
            add_gl_box(static_objs, f"{aid}_rpost_{px:.2f}", 0.10, post_h, 0.10, px, deck_y + post_h * 0.5, -0.26, mat_role="mat_wood_trim")
        add_gl_box(static_objs, f"{aid}_rbar", 0.72, 0.10, 0.12, -0.23, frame_top, -0.26, mat_role="mat_wood_trim")
        add_wrench("wr1", -0.45, frame_top - 0.10, -0.18, 0.34)
        add_wrench("wr2", -0.33, frame_top - 0.10, -0.18, 0.29)
        add_wrench("wr3", -0.21, frame_top - 0.10, -0.18, 0.37)
        add_gl_box(static_objs, f"{aid}_pl1", 0.028, 0.19, 0.020, -0.135, frame_top - 0.20, -0.19, rz=0.16, mat_role="mat_hull_red")
        add_gl_box(static_objs, f"{aid}_pl2", 0.028, 0.19, 0.020, -0.065, frame_top - 0.20, -0.19, rz=-0.16, mat_role="mat_hull_red")
        add_gl_box(static_objs, f"{aid}_plj", 0.09, 0.05, 0.03, -0.10, frame_top - 0.11, -0.19, mat_role="mat_steel")
        static_objs.append(make_toothed_gear(f"{aid}_gr1", gl_pos(-0.50, frame_top + 0.17, -0.26), 0.075, 0.028, teeth=6, rot_euler=(0.0, math.pi / 2, 0.0), mat_role="mat_brass"))
        static_objs.append(make_toothed_gear(f"{aid}_gr2", gl_pos(-0.36, frame_top + 0.13, -0.26), 0.055, 0.024, teeth=6, rot_euler=(0.0, math.pi / 2, 0.0), mat_role="mat_brass"))
        static_objs.append(make_toothed_gear(f"{aid}_gr3", gl_pos(-0.21, frame_top + 0.19, -0.26), 0.062, 0.026, teeth=6, rot_euler=(0.0, math.pi / 2, 0.0), mat_role="mat_brass"))
        static_objs.append(make_toothed_gear(f"{aid}_bg1", gl_pos(-0.20, bench_top + 0.03, 0.14), 0.050, 0.024, teeth=6, rot_euler=(0.0, 0.0, 0.0), mat_role="mat_brass"))
        add_gl_cyl(static_objs, f"{aid}_o2b", 0.09, 0.09, 0.34, 0.34, 0.67, -0.02, seg=9, mat_role="mat_barrel_yellow")
        add_gl_cyl(static_objs, f"{aid}_o2v", 0.035, 0.035, 0.07, 0.34, 0.87, -0.02, seg=7, mat_role="mat_brass")

    if level >= 3:
        add_gl_box(static_objs, f"{aid}_ushelf", 0.80, 0.05, 0.30, -0.23, frame_top + 0.28, -0.22, mat_role="mat_wood_deck")
        for px in (-0.52, 0.06):
            add_gl_box(static_objs, f"{aid}_upst_{px:.2f}", 0.05, 0.24, 0.05, px, frame_top + 0.16, -0.22, mat_role="mat_wood_trim")
        add_gl_box(static_objs, f"{aid}_sbox", 0.14, 0.12, 0.14, -0.42, frame_top + 0.37, -0.22, mat_role="mat_steel")
        static_objs.append(make_toothed_gear(f"{aid}_ugr1", gl_pos(-0.24, frame_top + 0.37, -0.22), 0.068, 0.025, teeth=6, rot_euler=(0.0, math.pi / 2, 0.0), mat_role="mat_brass"))
        add_gl_cyl(static_objs, f"{aid}_bcyl", 0.058, 0.058, 0.14, -0.02, frame_top + 0.37, -0.22, seg=7, mat_role="mat_brass")
        add_gl_box(static_objs, f"{aid}_tbox", 0.26, 0.14, 0.18, -0.30, bench_top + 0.07, -0.14, bevel=0.005, mat_role="mat_hull_red")
        add_gl_box(static_objs, f"{aid}_tboxl", 0.28, 0.03, 0.20, -0.30, bench_top + 0.155, -0.14, mat_role="mat_dark_steel")
        add_gl_cyl(static_objs, f"{aid}_bbar", 0.11, 0.12, 0.28, 0.36, 0.48, 0.0, seg=9, mat_role="mat_barrel_blue")

    return ce.AssetDescriptor(
        asset_id=aid,
        asset_key=f"gear_bench:lv{level}",
        static_objects=static_objs,
        animated_parts=[pulse_part],
        base_half_xy_mj=(0.84, 0.81),
        base_height_z_mj=0.28,
        total_mass_kg=135.0 + 20.0 * level,
    )


# ---------------------------------------------------------------------------
# 5. PUFFER OXYGEN (`puffer_oxygen_lv1..3`)
# ---------------------------------------------------------------------------

def build_puffer_oxygen(level: int) -> ce.AssetDescriptor:
    aid = f"puffer_oxygen_lv{level}"
    static_objs: list[bpy.types.Object] = []
    cm.add_standard_facility_base(static_objs, prefix=aid)

    pillar_h = 0.34 if level == 1 else (0.40 if level == 2 else 0.44)
    arch_y = 0.86 if level == 1 else (0.90 if level == 2 else 0.94)
    bed_d = 1.02 if level == 1 else (1.06 if level == 2 else 1.08)

    add_gl_box(static_objs, f"{aid}_sbed", 1.12, 0.07, bed_d, 0.0, 0.42, -0.01, bevel=0.006, mat_role="mat_dark_steel")
    for az in (0.46, -0.48):
        add_gl_box(static_objs, f"{aid}_cross_{az:.2f}", 1.04, 0.08, 0.10, 0.0, 0.47, az, mat_role="mat_dark_steel")
        for sx in (-1, 1):
            add_gl_box(static_objs, f"{aid}_pil_{az:.2f}_{sx}", 0.09, pillar_h, 0.09, sx * 0.50, 0.48 + pillar_h * 0.5, az, mat_role="mat_dark_steel")
            add_gl_box(static_objs, f"{aid}_pad_{az:.2f}_{sx}", 0.16, 0.05, 0.16, sx * 0.50, 0.50, az, mat_role="mat_rust_iron")
            add_gl_sphere(static_objs, f"{aid}_jnt_{az:.2f}_{sx}", 0.050, sx * 0.50, arch_y, az, seg=6, rings=4, mat_role="mat_steel")
        add_gl_torus(static_objs, f"{aid}_arch_{az:.2f}", 0.50, 0.048, 0.0, arch_y, az, arc_rad=math.pi, maj_seg=12, min_seg=4, mat_role="mat_steel_blue")
    add_gl_box(static_objs, f"{aid}_crown", 0.14, 0.08, 1.00, 0.0, arch_y + 0.50, -0.01, mat_role="mat_dark_steel")

    y_rear = 0.84 if level == 1 else (0.86 if level == 2 else 0.88)
    r_rear = 0.29 if level == 1 else 0.30
    _build_puffer_parts(static_objs, f"{aid}_prear", 0.24, y_rear, -0.26, r_rear, 10 + level * 2, body_mat="mat_puffer_gold", spike_mat="mat_orange_float", fin_mat="mat_orange_float", has_white_eyes=False)

    y_front = 0.88 if level == 1 else (0.90 if level == 2 else 0.92)
    r_front = 0.29 if level == 1 else (0.30 if level == 2 else 0.31)
    pulse_objs: list[bpy.types.Object] = []
    _build_puffer_parts(pulse_objs, f"{aid}_pfront", -0.20, y_front, 0.16, r_front, 12 + level * 2, body_mat="mat_puffer_gold", spike_mat="mat_orange_float", fin_mat="mat_orange_float", has_white_eyes=True)
    pulse_part = ce.AnimatedPartSpec(name="pulse", objects=pulse_objs, pivot_bl=gl_pos(-0.20, y_front, 0.16), mj_joint=None)

    # Finned rust compressor
    comp_z = 0.62 if level == 1 else (0.64 if level == 2 else 0.66)
    add_gl_box(static_objs, f"{aid}_cbase", 0.28, 0.09, 0.28, -0.58, 0.50, comp_z, mat_role="mat_dark_steel")
    add_gl_cyl(static_objs, f"{aid}_cbod", 0.105, 0.105, 0.23, -0.58, 0.62, comp_z, rx=math.pi / 2, seg=9, mat_role="mat_rust_iron")
    add_gl_cyl(static_objs, f"{aid}_ccap1", 0.115, 0.115, 0.05, -0.58, 0.62, comp_z - 0.11, rx=math.pi / 2, seg=9, mat_role="mat_dark_steel")
    add_gl_cyl(static_objs, f"{aid}_ccap2", 0.115, 0.115, 0.05, -0.58, 0.62, comp_z + 0.11, rx=math.pi / 2, seg=9, mat_role="mat_dark_steel")
    for i in range(5):
        add_gl_box(static_objs, f"{aid}_cfin_{i}", 0.19, 0.17, 0.016, -0.58, 0.62, comp_z - 0.05 + i * 0.025, mat_role="mat_dark_steel")
    add_gl_box(static_objs, f"{aid}_chead", 0.10, 0.09, 0.11, -0.47, 0.74, comp_z - 0.02, mat_role="mat_rust_dark")
    add_gl_cyl(static_objs, f"{aid}_cval", 0.038, 0.038, 0.08, -0.58, 0.76, comp_z, seg=7, mat_role="mat_dark_steel")

    # Oversized dial gauge
    add_gl_box(static_objs, f"{aid}_gpost", 0.09, 0.34, 0.09, 0.50, 0.65, 0.58, mat_role="mat_steel_blue")
    add_gl_gauge(static_objs, f"{aid}_gauge", 0.50, 0.96 + (level - 1) * 0.02, 0.60, 0.165, bezel_mat="mat_brass", needle_mat="mat_dark_steel", with_second_hand=True)

    # Yellow O2 cylinder
    o2_z = 0.0 if level == 1 else -0.04
    o2_h = 0.50 if level == 1 else (0.54 if level == 2 else 0.58)
    add_gl_cyl(static_objs, f"{aid}_o2bod", 0.125, 0.125, o2_h, 0.62, 0.45 + o2_h * 0.5, o2_z, seg=10, mat_role="mat_barrel_yellow")
    add_gl_sphere(static_objs, f"{aid}_o2dom", 0.125, 0.62, 0.45 + o2_h, o2_z, scale_gl=(1.0, 0.6, 1.0), seg=9, rings=5, mat_role="mat_barrel_yellow")
    add_gl_cyl(static_objs, f"{aid}_o2val", 0.058, 0.058, 0.12, 0.62, 0.55 + o2_h, o2_z, seg=7, mat_role="mat_brass")
    add_gl_torus(static_objs, f"{aid}_o2b1", 0.127, 0.017, 0.62, 0.56, o2_z, rx=math.pi / 2, maj_seg=10, min_seg=3, mat_role="mat_dark_steel")
    add_gl_torus(static_objs, f"{aid}_o2b2", 0.127, 0.017, 0.62, 0.35 + o2_h, o2_z, rx=math.pi / 2, maj_seg=10, min_seg=3, mat_role="mat_dark_steel")

    # Flanged cyan piping + brass exhaust nozzle (routed clear of puffer front eyes)
    add_gl_tube(static_objs, f"{aid}_p1", [(-0.58, 0.80, comp_z), (-0.64, 1.04, 0.42), (-0.54, 1.06, 0.22), (-0.42, 0.96, 0.14)], 0.032, segs=6, mat_role="mat_pipe_cyan", flange_ends=True, flange_mat="mat_brass")
    add_gl_tube(static_objs, f"{aid}_p2", [(0.62, 0.48, o2_z), (0.56, 0.44, -0.16), (0.42, 0.46, -0.28), (0.30, 0.50, -0.34)], 0.032, segs=6, mat_role="mat_pipe_cyan", flange_ends=True, flange_mat="mat_steel")
    add_gl_tube(static_objs, f"{aid}_p3", [(0.34, 0.90, 0.30), (0.36, 0.64, 0.28), (0.30, 0.50, 0.24)], 0.025, segs=5, mat_role="mat_pipe_cyan")
    noz_y = 1.19 + (level - 1) * 0.04
    add_gl_cyl(static_objs, f"{aid}_nozp", 0.035, 0.035, 0.28, 0.34, noz_y - 0.14, 0.30, seg=7, mat_role="mat_brass")
    add_gl_cyl(static_objs, f"{aid}_nozh", 0.055, 0.045, 0.08, 0.34, noz_y, 0.30, seg=7, mat_role="mat_brass")

    if level >= 2:
        add_gl_cyl(static_objs, f"{aid}_o2s", 0.082, 0.082, 0.36, 0.26, 0.62, 0.54, seg=8, mat_role="mat_barrel_yellow")
        add_gl_sphere(static_objs, f"{aid}_o2sd", 0.082, 0.26, 0.80, 0.54, scale_gl=(1.0, 0.6, 1.0), seg=8, rings=5, mat_role="mat_barrel_yellow")
        add_gl_cyl(static_objs, f"{aid}_o2sv", 0.04, 0.04, 0.09, 0.26, 0.86, 0.54, seg=6, mat_role="mat_brass")
        dx, dy, dz, dr, dh = (-0.16, 1.68, 0.46, 0.16, 0.34) if level == 2 else (-0.20, 1.78, -0.06, 0.22, 0.40)
        add_gl_cyl(static_objs, f"{aid}_odome_b", dr, dr, dh, dx, dy, dz, seg=10, mat_role="mat_barrel_yellow")
        add_gl_sphere(static_objs, f"{aid}_odome_t", dr, dx, dy + dh * 0.5, dz, scale_gl=(1.0, 0.55, 1.0), seg=9, rings=5, mat_role="mat_barrel_yellow")
        add_gl_torus(static_objs, f"{aid}_odome_r1", dr + 0.005, 0.020, dx, dy - dh * 0.28, dz, rx=math.pi / 2, maj_seg=10, min_seg=3, mat_role="mat_dark_steel")
        add_gl_torus(static_objs, f"{aid}_odome_r2", dr + 0.005, 0.020, dx, dy + dh * 0.28, dz, rx=math.pi / 2, maj_seg=10, min_seg=3, mat_role="mat_dark_steel")
        add_gl_cyl(static_objs, f"{aid}_odome_v", 0.055, 0.055, 0.14, dx, dy + dh * 0.5 + dr * 0.55, dz, seg=7, mat_role="mat_brass")

    if level >= 3:
        for az in (0.46, -0.48):
            add_gl_torus(static_objs, f"{aid}_uarch_{az:.2f}", 0.42, 0.038, 0.0, 1.52, az, arc_rad=math.pi, maj_seg=10, min_seg=3, mat_role="mat_steel_blue")
        add_gl_cyl(static_objs, f"{aid}_exhst", 0.055, 0.055, 0.56, 0.32, 1.90, -0.20, seg=7, mat_role="mat_dark_steel")
        add_gl_sphere(static_objs, f"{aid}_beacon", 0.072, 0.32, 2.24, -0.20, seg=7, rings=5, mat_role="mat_glow_yellow")
        add_gl_cyl(static_objs, f"{aid}_ltank", 0.15, 0.15, 0.52, -0.58, 0.76, -0.26, seg=10, mat_role="mat_barrel_yellow")
        add_gl_sphere(static_objs, f"{aid}_ltankd", 0.15, -0.58, 1.02, -0.26, scale_gl=(1.0, 0.55, 1.0), seg=9, rings=5, mat_role="mat_barrel_yellow")
        add_gl_cyl(static_objs, f"{aid}_ltankv", 0.048, 0.048, 0.14, -0.58, 1.15, -0.26, seg=7, mat_role="mat_brass")

    return ce.AssetDescriptor(
        asset_id=aid,
        asset_key=f"puffer_oxygen:lv{level}",
        static_objects=static_objs,
        animated_parts=[pulse_part],
        base_half_xy_mj=(0.84, 0.81),
        base_height_z_mj=0.28,
        total_mass_kg=145.0 + 25.0 * level,
    )


# ---------------------------------------------------------------------------
# 6. FISH FARM (`fish_farm_lv1..3` — NO baked `swim` fish in GLB!)
# ---------------------------------------------------------------------------

def build_fish_farm(level: int) -> ce.AssetDescriptor:
    aid = f"fish_farm_lv{level}"
    static_objs: list[bpy.types.Object] = []
    cm.add_standard_facility_base(static_objs, prefix=aid)

    deck_top, post_top, water_top = 0.46, 1.355, 1.02

    add_gl_box(static_objs, f"{aid}_floor", 1.30, 0.06, 1.30, 0.0, 0.43, 0.0, bevel=0.008, mat_role="mat_wood_deck")
    for s in (-1, 1):
        add_gl_box(static_objs, f"{aid}_ftz_{s}", 1.32, 0.035, 0.05, 0.0, 0.445, s * 0.625, mat_role="mat_wood_trim")
        add_gl_box(static_objs, f"{aid}_ftx_{s}", 0.05, 0.035, 1.20, s * 0.625, 0.445, 0.0, mat_role="mat_wood_trim")

    for sx in (-1, 1):
        for sz in (-1, 1):
            px, pz = sx * 0.575, sz * 0.575
            add_gl_box(static_objs, f"{aid}_post_{sx}_{sz}", 0.14, post_top - deck_top, 0.14, px, 0.5 * (post_top + deck_top), pz, bevel=0.008, mat_role="mat_wood_deck")
            add_gl_box(static_objs, f"{aid}_pcap_{sx}_{sz}", 0.17, 0.04, 0.17, px, post_top + 0.02, pz, mat_role="mat_wood_trim")
            add_gl_box(static_objs, f"{aid}_pshoe_{sx}_{sz}", 0.19, 0.045, 0.19, px, deck_top + 0.022, pz, mat_role="mat_dark_steel")
            add_gl_sphere(static_objs, f"{aid}_buoy_{sx}_{sz}", 0.12, px, 1.49, pz, scale_gl=(0.82, 1.22, 0.82), seg=8, rings=6, mat_role="mat_orange_float")
            add_gl_torus(static_objs, f"{aid}_bcol_{sx}_{sz}", 0.112, 0.015, px, 1.37, pz, rx=math.pi / 2, maj_seg=8, min_seg=3, mat_role="mat_hull_red")
            add_gl_torus(static_objs, f"{aid}_blash_{sx}_{sz}", 0.088, 0.019, px, 1.30, pz, rx=math.pi / 2, maj_seg=7, min_seg=3, mat_role="mat_rope_tan")

    for sz in (-1, 1):
        add_gl_box(static_objs, f"{aid}_railu_z_{sz}", 1.30, 0.11, 0.11, 0.0, 1.20, sz * 0.575, bevel=0.006, mat_role="mat_wood_deck")
        add_gl_box(static_objs, f"{aid}_raill_z_{sz}", 1.16, 0.08, 0.08, 0.0, 0.70, sz * 0.575, mat_role="mat_wood_trim")
    for sx in (-1, 1):
        add_gl_box(static_objs, f"{aid}_railu_x_{sx}", 0.11, 0.11, 1.08, sx * 0.575, 1.20, 0.0, bevel=0.006, mat_role="mat_wood_deck")
        add_gl_box(static_objs, f"{aid}_raill_x_{sx}", 0.08, 0.08, 1.16, sx * 0.575, 0.70, 0.0, mat_role="mat_wood_trim")

    # Welded wire-mesh fencing (4-sided rectangular bar grid: 12 tris per bar)
    panel_bot, panel_top = 0.74, 1.145
    panel_h = panel_top - panel_bot
    panel_y = 0.5 * (panel_top + panel_bot)
    for i in range(5):
        t = -0.40 + i * 0.20
        for side, (px, pz) in (("zn", (t, -0.575)), ("zp", (t, 0.575)), ("xn", (-0.575, t)), ("xp", (0.575, t))):
            add_gl_box(static_objs, f"{aid}_wm_v_{side}_{i}", 0.016, panel_h, 0.016, px, panel_y, pz, mat_role="mat_steel")
    for j in range(2):
        y = panel_bot + 0.13 + j * 0.15
        add_gl_box(static_objs, f"{aid}_wm_hz1_{j}", 1.04, 0.016, 0.016, 0.0, y, -0.575, mat_role="mat_steel")
        add_gl_box(static_objs, f"{aid}_wm_hz2_{j}", 1.04, 0.016, 0.016, 0.0, y, 0.575, mat_role="mat_steel")
        add_gl_box(static_objs, f"{aid}_wm_hx1_{j}", 0.016, 0.016, 1.04, -0.575, y, 0.0, mat_role="mat_steel")
        add_gl_box(static_objs, f"{aid}_wm_hx2_{j}", 0.016, 0.016, 1.04, 0.575, y, 0.0, mat_role="mat_steel")

    # Translucent cyan water + surface ripple rings (NO baked swimming fish!)
    add_gl_box(static_objs, f"{aid}_water", 1.10, water_top - deck_top, 1.10, 0.0, 0.5 * (water_top + deck_top), 0.0, mat_role="mat_glass_cyan")
    add_gl_torus(static_objs, f"{aid}_rip1", 0.14, 0.012, -0.22, water_top + 0.012, -0.14, rx=math.pi / 2, maj_seg=10, min_seg=3, mat_role="mat_water")
    add_gl_torus(static_objs, f"{aid}_rip2", 0.11, 0.010, 0.24, water_top + 0.012, 0.20, rx=math.pi / 2, maj_seg=8, min_seg=3, mat_role="mat_water")
    add_gl_torus(static_objs, f"{aid}_rip3", 0.08, 0.009, 0.02, water_top + 0.012, -0.30, rx=math.pi / 2, maj_seg=8, min_seg=3, mat_role="mat_water")

    # Hanging metal bucket
    add_gl_cyl(static_objs, f"{aid}_buck", 0.095, 0.082, 0.15, 0.36, 1.02, 0.63, seg=8, mat_role="mat_steel")
    add_gl_torus(static_objs, f"{aid}_buckr", 0.098, 0.013, 0.36, 1.095, 0.63, rx=math.pi / 2, maj_seg=8, min_seg=3, mat_role="mat_dark_steel")
    add_gl_torus(static_objs, f"{aid}_buckh", 0.10, 0.013, 0.36, 1.10, 0.63, ry=math.pi / 2, arc_rad=math.pi, maj_seg=7, min_seg=3, mat_role="mat_steel")
    add_gl_box(static_objs, f"{aid}_buckb", 0.05, 0.06, 0.02, 0.36, 1.20, 0.64, mat_role="mat_rust_iron")

    if level >= 2:
        add_gl_cyl(static_objs, f"{aid}_aerbase", 0.03, 0.03, 0.45, 0.62, 0.68, -0.62, seg=7, mat_role="mat_copper")
        add_gl_tube(static_objs, f"{aid}_aerpipe", [(0.62, 0.88, -0.62), (0.62, 1.28, -0.60), (0.50, 1.36, -0.45), (0.36, 1.24, -0.34), (0.36, 1.02, -0.30)], 0.030, segs=6, mat_role="mat_copper", flange_ends=True, flange_mat="mat_brass")
        add_gl_cyl(static_objs, f"{aid}_aerdiff", 0.048, 0.045, 0.05, 0.36, 0.97, -0.30, seg=7, mat_role="mat_steel")
        add_gl_sphere(static_objs, f"{aid}_bub1", 0.020, 0.36, 1.04, -0.30, seg=5, rings=4, mat_role="mat_glow_cyan")
        add_gl_sphere(static_objs, f"{aid}_bub2", 0.015, 0.33, 1.12, -0.28, seg=5, rings=4, mat_role="mat_glow_cyan")

    if level >= 3:
        add_gl_cyl(static_objs, f"{aid}_pulley", 0.060, 0.060, 0.05, -0.575, 1.30, -0.575, rz=math.pi / 2, seg=8, mat_role="mat_rust_iron")
        add_gl_torus(static_objs, f"{aid}_pulg", 0.062, 0.012, -0.575, 1.30, -0.575, ry=math.pi / 2, maj_seg=8, min_seg=3, mat_role="mat_dark_steel")
        add_gl_box(static_objs, f"{aid}_pulb", 0.03, 0.09, 0.03, -0.575, 1.34, -0.62, rx=0.7, mat_role="mat_steel")
        add_gl_cyl(static_objs, f"{aid}_lanc", 0.045, 0.050, 0.06, 0.575, 1.14, 0.62, seg=7, mat_role="mat_dark_steel")
        add_gl_sphere(static_objs, f"{aid}_lang", 0.040, 0.575, 1.10, 0.62, seg=7, rings=5, mat_role="mat_glow_yellow")
        add_gl_torus(static_objs, f"{aid}_netr", 0.11, 0.012, -0.18, 1.15, 0.63, rx=math.pi / 2, maj_seg=8, min_seg=3, mat_role="mat_rope_tan")
        add_gl_sphere(static_objs, f"{aid}_netf", 0.065, -0.18, 0.84, 0.63, scale_gl=(1.0, 0.85, 0.9), seg=7, rings=5, mat_role="mat_wood_trim")

    return ce.AssetDescriptor(
        asset_id=aid,
        asset_key=f"fish_farm:lv{level}",
        static_objects=static_objs,
        base_half_xy_mj=(0.84, 0.81),
        base_height_z_mj=0.28,
        total_mass_kg=125.0 + 20.0 * level,
    )


# ---------------------------------------------------------------------------
# 7. SCRAP SEAWALL (`scrap_seawall_lv1..3`) — `deck_full`, front +Z (+X_bl)
# ---------------------------------------------------------------------------

def build_scrap_seawall(level: int) -> ce.AssetDescriptor:
    aid = f"scrap_seawall_lv{level}"
    static_objs: list[bpy.types.Object] = []

    for i in range(6):
        z = -1.0 + i * 0.4
        add_gl_box(static_objs, f"{aid}_deck_{i}", 2.40, 0.12, 0.34, 0.0, 0.14, z, rz=0.004 if i % 2 == 0 else -0.005, bevel=0.006, mat_role="mat_wood_deck")
    for z in (-0.94, 0.0, 0.94):
        add_gl_box(static_objs, f"{aid}_run_{z:.2f}", 2.44, 0.13, 0.16, 0.0, 0.04, z, mat_role="mat_wood_trim")
    for x in (-1.14, 1.14):
        add_gl_box(static_objs, f"{aid}_rail_{x:.2f}", 0.07, 0.17, 2.28, x, 0.20, 0.0, mat_role="mat_dark_steel")
        add_gl_box(static_objs, f"{aid}_railcap_{x:.2f}", 0.07, 0.05, 2.32, x, 0.29, 0.0, mat_role="mat_steel")
    for sx in (-1, 1):
        for sz in (-1, 1):
            add_gl_box(static_objs, f"{aid}_cbkt_{sx}_{sz}", 0.16, 0.20, 0.16, sx * 1.16, 0.16, sz * 1.16, mat_role="mat_dark_steel")

    # Lashed driftwood logs (single beveled lathe log with bark taper ends!)
    logs = [
        (0.50, -0.50, 0.04, 0.15),
        (0.54, 0.16, -0.03, 0.14),
        (0.52, 0.78, 0.02, 0.13),
        (0.82, -0.30, -0.05, 0.15),
        (0.86, 0.48, 0.04, 0.14),
        (1.12, -0.02, 0.03, 0.13),
        (1.16, 0.62, -0.04, 0.12),
        (1.34, 0.24, -0.02, 0.12),
        (1.44, -0.36, 0.03, 0.11),
    ]
    for i, (y, z, tilt, r) in enumerate(logs):
        mat = "mat_wood_light" if i % 2 == 0 else "mat_wood_deck"
        log_prof = [(0.0, -1.19), (r * 0.85, -1.19), (r, -1.14), (r * 1.04, 0.0), (r * 0.98, 1.14), (r * 0.82, 1.19), (0.0, 1.19)]
        static_objs.append(cm.make_lathe(f"{aid}_log_{i}", log_prof, segments=7, center=gl_pos(0.0, y, z), rot_euler=gl_rot(0.0, 0.0, math.pi / 2 + tilt), mat_role=mat))
        if i % 2 == 0 or z > 0.3:
            for lx in (-0.70, 0.70):
                add_gl_torus(static_objs, f"{aid}_lrb_{i}_{lx:.2f}", r + 0.026, 0.024, lx, y, z, ry=math.pi / 2, maj_seg=7, min_seg=3, mat_role="mat_rope_tan")

    posts = [(-1.0, -0.16, 0.14, 0.11), (1.0, -0.16, -0.12, 0.11), (-0.86, 0.62, 0.20, 0.095), (0.86, 0.62, -0.17, 0.095)]
    for i, (x, z, rz, r) in enumerate(posts):
        add_gl_cyl(static_objs, f"{aid}_lpost_{i}", r, r * 1.12, 1.45, x, 0.88, z, rx=0.06, rz=rz, seg=6, mat_role="mat_wood_plank_dark")
        add_gl_cone(static_objs, f"{aid}_lptip_{i}", r * 0.82, 0.30, x, 1.74, z, rx=0.06, rz=rz, seg=5, mat_role="mat_wood_trim")
        add_gl_torus(static_objs, f"{aid}_lplash_{i}", r + 0.032, 0.026, x, 1.12, z, rx=math.pi / 2, rz=rz, maj_seg=7, min_seg=3, mat_role="mat_rope_tan")

    add_gl_cyl(static_objs, f"{aid}_fbrace", 0.10, 0.10, 2.60, 0.0, 1.00, 0.42, rz=math.pi / 2 + 0.62, seg=6, mat_role="mat_wood_trim")

    # Seaward & crown sharpened stakes w/ steel ferrules
    front_stakes = [
        (-0.85, 1.12, 0.70, -0.15, 0.18, 0.86),
        (-0.32, 1.30, 0.72, -0.05, 0.30, 0.96),
        (0.30, 1.26, 0.70, 0.05, 0.20, 0.90),
        (0.86, 1.08, 0.68, 0.16, 0.12, 0.82),
        (-0.55, 0.78, 0.94, -0.10, 0.02, 0.76),
        (0.55, 0.80, 0.96, 0.12, 0.02, 0.74),
    ]
    for i, (x, y, z, dx, dy, ln) in enumerate(front_stakes):
        add_gl_spike(static_objs, f"{aid}_fspk_{i}", (x, y, z), (dx, dy, 1.0), ln, 0.085, "mat_wood_light")
    for s in (-1, 1):
        add_gl_spike(static_objs, f"{aid}_sspk1_{s}", (0.96 * s, 1.0, -0.1), (s, 0.12, 0.25), 0.46, 0.065, "mat_wood_trim")
        add_gl_spike(static_objs, f"{aid}_sspk2_{s}", (0.96 * s, 0.74, 0.45), (s, 0.05, 0.50), 0.44, 0.060, "mat_wood_trim")
    for i, (x, y, z, dx, ln) in enumerate([(-0.86, 1.40, 0.50, -0.25, 0.78), (-0.30, 1.56, 0.35, -0.05, 0.90), (0.28, 1.50, 0.40, 0.10, 0.84), (0.86, 1.42, 0.50, 0.30, 0.76)]):
        add_gl_spike(static_objs, f"{aid}_cspk_{i}", (x, y, z), (dx, 1.0, 0.45), ln, 0.080, "mat_wood_light")

    # Molded rubber tires (clean 12x5 torus + steel hub + lashing straps around tire)
    for idx, (tx, tz, tilt) in enumerate(((-0.56, 0.98, 0.06), (0.60, 0.94, -0.05))):
        add_gl_torus(static_objs, f"{aid}_tire_{idx}", 0.37, 0.15, tx, 0.62, tz, rz=tilt, maj_seg=12, min_seg=5, mat_role="mat_rubber_tire")
        add_gl_torus(static_objs, f"{aid}_tbead_{idx}", 0.22, 0.032, tx, 0.62, tz, rz=tilt, maj_seg=10, min_seg=3, mat_role="mat_dark_steel")
        add_gl_cyl(static_objs, f"{aid}_thub_{idx}", 0.14, 0.14, 0.07, tx, 0.62, tz - 0.01, rx=math.pi / 2, seg=8, mat_role="mat_dark_steel")
        add_gl_torus(static_objs, f"{aid}_tlash_{idx}", 0.17, 0.025, tx, 0.92, tz - 0.04, ry=math.pi / 2, maj_seg=8, min_seg=3, mat_role="mat_rope_tan")

    if level >= 2:
        add_gl_box(static_objs, f"{aid}_l2plate", 2.30, 0.34, 0.09, 0.0, 0.42, 1.12, bevel=0.006, mat_role="mat_rust_iron")
        add_gl_box(static_objs, f"{aid}_l2strap", 2.32, 0.06, 0.11, 0.0, 0.60, 1.12, mat_role="mat_dark_steel")
        for bx in (-0.90, -0.30, 0.30, 0.90):
            add_gl_cyl(static_objs, f"{aid}_l2b_{bx:.1f}", 0.028, 0.028, 0.03, bx, 0.42, 1.17, rx=math.pi / 2, seg=5, mat_role="mat_brass", smooth=False)
        add_gl_torus(static_objs, f"{aid}_ctire", 0.34, 0.14, 0.02, 0.56, 1.08, rz=0.10, maj_seg=10, min_seg=5, mat_role="mat_rubber_tire")
        add_gl_cyl(static_objs, f"{aid}_chub", 0.15, 0.15, 0.04, 0.02, 0.56, 1.08, rx=math.pi / 2, seg=8, mat_role="mat_dark_steel")
        for sx in (-1, 1):
            add_gl_spike(static_objs, f"{aid}_l2spk_{sx}", (sx * 0.45, 1.40, 0.55), (sx * 0.18, 0.50, 1.0), 0.78, 0.075, "mat_wood_trim")

    if level >= 3:
        add_gl_box(static_objs, f"{aid}_l3hbar", 2.34, 0.16, 0.12, 0.0, 1.36, 1.02, bevel=0.005, mat_role="mat_dark_steel")
        for sx in (-1, 1):
            add_gl_box(static_objs, f"{aid}_l3dbar_{sx}", 0.12, 0.85, 0.12, sx * 1.05, 1.00, 1.02, rz=-sx * 0.20, mat_role="mat_steel")
        add_gl_box(static_objs, f"{aid}_haz", 0.80, 0.24, 0.06, -0.30, 1.52, 1.06, rx=0.05, mat_role="mat_hazard")
        for i, mx in enumerate((-0.80, -0.40, 0.0, 0.40, 0.80)):
            add_gl_metal_spike(static_objs, f"{aid}_l3mspk_{i}", (mx, 1.48, 0.72), (mx * 0.25, 0.35, 1.0), 0.52, 0.08)
        add_gl_sphere(static_objs, f"{aid}_lamp", 0.07, 0.92, 1.60, 1.08, seg=7, rings=5, mat_role="mat_glow_yellow")

    upper_hulls = [
        ce.UpperHullSpec(f"{aid}_inner_deck_col", ((-1.26, -1.24, -0.05), (0.06, 1.24, 0.26)), max_verts=64),
        ce.UpperHullSpec(f"{aid}_log_wall_col", ((-0.68, -1.45, 0.20), (1.35, 1.45, 1.55)), max_verts=64),
        ce.UpperHullSpec(f"{aid}_stakes_front_col", ((0.65, -1.45, 0.45), (1.85, 1.45, 1.85)), max_verts=64),
        ce.UpperHullSpec(f"{aid}_crown_col", ((-0.45, -1.28, 1.35), (1.35, 1.28, 2.38)), max_verts=64),
    ]
    return ce.AssetDescriptor(
        asset_id=aid,
        asset_key=f"scrap_seawall:lv{level}",
        static_objects=static_objs,
        base_half_xy_mj=(0.63, 1.16),
        base_offset_xy_mj=(0.66, 0.0),
        base_height_z_mj=0.26,
        upper_hulls=upper_hulls,
        total_mass_kg=240.0 + 45.0 * level,
    )


# ---------------------------------------------------------------------------
# 8. BARREL WALL (`barrel_wall_lv1..3`) — `deck_half`, front +Z (+X_bl), skid y=0.00
# ---------------------------------------------------------------------------

def _add_wall_barrel(
    col: list[bpy.types.Object],
    prefix: str,
    x: float,
    z: float,
    base_y: float,
    height: float,
    radius: float,
    mat_role: str,
    tilt: float = 0.0,
) -> None:
    add_gl_cyl(col, f"{prefix}_body", radius, radius, height, x, base_y + height * 0.5, z, rz=tilt, seg=10, mat_role=mat_role)
    for idx, f in enumerate((0.18, 0.50, 0.82)):
        add_gl_torus(col, f"{prefix}_rib_{idx}", radius + 0.002, 0.022, x, base_y + height * f, z, rx=math.pi / 2, rz=tilt, maj_seg=10, min_seg=3, mat_role="mat_steel")
    add_gl_cyl(col, f"{prefix}_lid", radius * 0.95, radius * 0.95, 0.04, x, base_y + height + 0.01, z, seg=10, mat_role="mat_dark_steel")
    add_gl_cyl(col, f"{prefix}_bung", 0.04, 0.04, 0.035, x + radius * 0.35, base_y + height + 0.03, z + radius * 0.2, seg=6, mat_role="mat_brass")
    add_gl_torus(col, f"{prefix}_lash", radius + 0.014, 0.028, x, base_y + height * 0.62, z, rx=math.pi / 2, rz=tilt, maj_seg=10, min_seg=3, mat_role="mat_rope_tan")


def build_barrel_wall(level: int) -> ce.AssetDescriptor:
    aid = f"barrel_wall_lv{level}"
    static_objs: list[bpy.types.Object] = []

    add_gl_box(static_objs, f"{aid}_skid", 2.34, 0.09, 1.22, 0.0, 0.045, 0.63, bevel=0.006, mat_role="mat_dark_steel")
    for i in range(3):
        add_gl_box(static_objs, f"{aid}_plk_{i}", 2.30, 0.10, 0.34, 0.0, 0.13, 0.22 + i * 0.40, mat_role="mat_wood_deck")
    add_gl_box(static_objs, f"{aid}_frim", 2.36, 0.12, 0.10, 0.0, 0.19, 1.22, mat_role="mat_steel")
    add_gl_box(static_objs, f"{aid}_brim", 2.36, 0.10, 0.10, 0.0, 0.19, 0.06, mat_role="mat_dark_steel")

    for sx in (-1, 1):
        px = sx * 1.08
        add_gl_box(static_objs, f"{aid}_upst_{sx}", 0.13, 1.98, 0.15, px, 1.06, 0.98, bevel=0.006, mat_role="mat_dark_steel")
        add_gl_box(static_objs, f"{aid}_usp_{sx}", 0.055, 1.94, 0.055, px, 1.06, 1.06, mat_role="mat_steel")
        add_gl_box(static_objs, f"{aid}_ubase_{sx}", 0.20, 0.10, 0.50, px * 0.97, 0.23, 0.50, mat_role="mat_dark_steel")
        add_gl_box(static_objs, f"{aid}_ubrc_{sx}", 0.06, 0.62, 0.06, px, 0.60, 0.62, rx=0.50, mat_role="mat_dark_steel")

    static_objs.append(
        cm.make_corrugated_sheet(f"{aid}_corrsheet", 2.12, 1.74, 0.055, waves=8, wave_amp=0.030, center=gl_pos(0.0, 1.06, 1.015), rot_euler=(0.0, 0.0, math.pi / 2.0), mat_role="mat_rust_iron")
    )
    add_gl_box(static_objs, f"{aid}_topcap", 2.16, 0.08, 0.11, 0.0, 1.96, 1.00, mat_role="mat_dark_steel")

    patches = [
        (-0.58, 1.30, 0.72, 0.52, 0.03, "mat_rust_dark"),
        (0.38, 1.02, 0.64, 0.44, -0.04, "mat_steel"),
        (0.06, 1.62, 0.50, 0.30, 0.02, "mat_dark_steel"),
        (0.78, 1.40, 0.34, 0.40, 0.05, "mat_rust_iron"),
    ]
    for i, (px, py, pw, ph, prz, pmat) in enumerate(patches):
        add_gl_box(static_objs, f"{aid}_patch_{i}", pw, ph, 0.05, px, py, 1.075, rz=prz, mat_role=pmat)
        for sx in (-1, 1):
            for sy in (-1, 1):
                add_gl_cyl(static_objs, f"{aid}_pr_{i}_{sx}_{sy}", 0.022, 0.022, 0.02, px + sx * pw * 0.4, py + sy * ph * 0.34, 1.105, rx=math.pi / 2, seg=5, mat_role="mat_brass", smooth=False)

    add_gl_box(static_objs, f"{aid}_haz", 2.14, 0.22, 0.05, 0.0, 1.82, 1.06, mat_role="mat_hazard")
    add_gl_box(static_objs, f"{aid}_jbox", 0.24, 0.30, 0.14, 0.86, 0.50, 1.12, mat_role="mat_dark_steel")
    add_gl_box(static_objs, f"{aid}_jport", 0.12, 0.09, 0.035, 0.86, 0.52, 1.20, mat_role="mat_port_yellow")
    add_gl_cyl(static_objs, f"{aid}_jcond1", 0.02, 0.02, 0.34, 0.78, 0.35, 1.18, rx=0.35, rz=0.3, seg=5, mat_role="mat_dark_steel")

    for sx in (-1, 1):
        add_gl_box(static_objs, f"{aid}_wpost_{sx}", 0.05, 0.60, 0.05, sx * 1.03, 2.20, 0.98, mat_role="mat_dark_steel")
        add_gl_box(static_objs, f"{aid}_warm_{sx}", 0.05, 0.06, 0.34, sx * 1.03, 2.50, 0.98, mat_role="mat_dark_steel")
    add_gl_cyl(static_objs, f"{aid}_wire1", 0.012, 0.012, 2.08, 0.0, 2.34, 0.98, rz=math.pi / 2, seg=4, mat_role="mat_dark_steel")
    add_gl_cyl(static_objs, f"{aid}_wire2", 0.012, 0.012, 2.00, 0.0, 2.46, 0.98, rz=math.pi / 2, seg=4, mat_role="mat_dark_steel")
    for i in range(5):
        wx = -0.92 + i * 0.46
        add_gl_torus(static_objs, f"{aid}_wcoil_{i}", 0.13, 0.011, wx, 2.46, 0.98, ry=math.pi / 2, rz=i * 0.5, maj_seg=8, min_seg=3, mat_role="mat_dark_steel")
    for i, sx in enumerate((-0.72, -0.24, 0.24, 0.72)):
        add_gl_metal_spike(static_objs, f"{aid}_tspk_{i}", (sx, 2.56, 0.92), (sx * 0.2, 1.0, 0.18), 0.30, 0.075)

    _add_wall_barrel(static_objs, f"{aid}_bbl1", -0.62, 1.24, 0.18, 0.88, 0.32, "mat_barrel_blue", 0.03)
    _add_wall_barrel(static_objs, f"{aid}_bbl2", 0.28, 1.28, 0.18, 0.84, 0.31, "mat_steel_blue", -0.04)

    if level >= 2:
        _add_wall_barrel(static_objs, f"{aid}_bbr3", 0.96, 1.00, 0.18, 0.70, 0.26, "mat_rust_iron", 0.05)
        add_gl_box(static_objs, f"{aid}_l2ap", 1.10, 0.40, 0.06, 0.52, 0.72, 1.06, mat_role="mat_rust_iron")
        add_gl_box(static_objs, f"{aid}_l2st", 1.14, 0.07, 0.08, 0.52, 0.94, 1.06, mat_role="mat_dark_steel")
        add_gl_cyl(static_objs, f"{aid}_l2wire", 0.011, 0.011, 2.0, 0.0, 2.12, 0.86, rz=math.pi / 2, seg=4, mat_role="mat_dark_steel")
        add_gl_cyl(static_objs, f"{aid}_lampb", 0.055, 0.055, 0.16, -0.96, 1.54, 1.10, seg=7, mat_role="mat_dark_steel")
        add_gl_sphere(static_objs, f"{aid}_lampg", 0.07, -0.96, 1.62, 1.12, seg=7, rings=5, mat_role="mat_glow_yellow")

    if level >= 3:
        for sx in (-0.98, 0.98):
            add_gl_cyl(static_objs, f"{aid}_ins_{sx:.2f}", 0.05, 0.06, 0.20, sx, 2.42, 0.98, seg=7, mat_role="mat_ceramic_white")
            add_gl_torus(static_objs, f"{aid}_inss1_{sx:.2f}", 0.060, 0.014, sx, 2.38, 0.98, rx=math.pi / 2, maj_seg=8, min_seg=3, mat_role="mat_ceramic_white")
            add_gl_torus(static_objs, f"{aid}_inss2_{sx:.2f}", 0.056, 0.014, sx, 2.46, 0.98, rx=math.pi / 2, maj_seg=8, min_seg=3, mat_role="mat_ceramic_white")
        add_gl_cyl(static_objs, f"{aid}_egrid", 0.018, 0.018, 1.96, 0.0, 2.46, 0.95, rz=math.pi / 2, seg=5, mat_role="mat_glow_cyan")
        for i in range(7):
            add_gl_sphere(static_objs, f"{aid}_egnode_{i}", 0.032, -0.84 + i * 0.28, 2.46, 0.95, seg=6, rings=4, mat_role="mat_glow_cyan")
        add_gl_box(static_objs, f"{aid}_l3haz", 0.90, 0.26, 0.05, -0.60, 0.62, 1.09, mat_role="mat_hazard")
        for i, sx in enumerate((-0.50, 0.0, 0.50)):
            add_gl_metal_spike(static_objs, f"{aid}_l3spk_{i}", (sx, 2.30, 1.05), (sx * 0.6, 0.35, 1.0), 0.50, 0.09)

    upper_hulls = [
        ce.UpperHullSpec(f"{aid}_upper_0_col", ((-0.05, -1.25, 0.17), (1.70, 1.25, 1.15)), max_verts=64),
        ce.UpperHullSpec(f"{aid}_upper_1_col", ((-0.05, -1.25, 1.10), (1.70, 1.25, 2.10)), max_verts=64),
        ce.UpperHullSpec(f"{aid}_upper_2_col", ((-0.05, -1.25, 2.05), (1.70, 1.25, 3.00)), max_verts=64),
    ]
    return ce.AssetDescriptor(
        asset_id=aid,
        asset_key=f"barrel_wall:lv{level}",
        static_objects=static_objs,
        base_half_xy_mj=(0.63, 1.16),
        base_offset_xy_mj=(0.66, 0.0),
        base_height_z_mj=0.20,
        upper_hulls=upper_hulls,
        total_mass_kg=310.0 + 55.0 * level,
    )


# ---------------------------------------------------------------------------
# 9. SPIKE FORTRESS (`spike_fortress_lv1..3`) — `deck_half`, front +Z (+X_bl), pontoon y_min=-0.13
# ---------------------------------------------------------------------------

def build_spike_fortress(level: int) -> ce.AssetDescriptor:
    aid = f"spike_fortress_lv{level}"
    static_objs: list[bpy.types.Object] = []

    for z in (0.34, 1.02):
        add_gl_cyl(static_objs, f"{aid}_pont_{z:.2f}", 0.33, 0.33, 2.16, 0.0, 0.20, z, rz=math.pi / 2, seg=10, mat_role="mat_barrel_blue")
        for sx in (-1, 1):
            add_gl_torus(static_objs, f"{aid}_pstrap_{z:.2f}_{sx}", 0.348, 0.032, sx * 0.98, 0.20, z, ry=math.pi / 2, maj_seg=10, min_seg=3, mat_role="mat_dark_steel")
            add_gl_box(static_objs, f"{aid}_pbuck_{z:.2f}_{sx}", 0.08, 0.10, 0.08, sx * 0.98, 0.52, z, mat_role="mat_steel")
            add_gl_sphere(static_objs, f"{aid}_pcap_{z:.2f}_{sx}", 0.33, sx * 1.10, 0.20, z, scale_gl=(0.45, 1.0, 1.0), seg=8, rings=5, mat_role="mat_barrel_blue")
    for lx in (-1.0, -0.34, 0.34, 1.0):
        add_gl_box(static_objs, f"{aid}_pl1_{lx:.2f}", 0.06, 0.46, 0.06, lx, 0.40, 0.34, rx=0.35, mat_role="mat_rope_tan")
        add_gl_box(static_objs, f"{aid}_pl2_{lx:.2f}", 0.06, 0.46, 0.06, lx, 0.40, 1.02, rx=0.35, mat_role="mat_rope_tan")

    add_gl_box(static_objs, f"{aid}_pdeck", 2.28, 0.14, 1.20, 0.0, 0.56, 0.66, bevel=0.007, mat_role="mat_dark_steel")
    for i in range(3):
        add_gl_box(static_objs, f"{aid}_tread_{i}", 2.20, 0.05, 0.34, 0.0, 0.65, 0.28 + i * 0.36, mat_role="mat_steel")
    for sx in (-1, 1):
        add_gl_box(static_objs, f"{aid}_curb_{sx}", 0.07, 0.30, 1.16, sx * 1.12, 0.64, 0.66, mat_role="mat_dark_steel")

    add_gl_box(static_objs, f"{aid}_arm1", 2.24, 0.92, 0.16, 0.0, 1.12, 1.00, bevel=0.008, mat_role="mat_rust_iron")
    add_gl_box(static_objs, f"{aid}_belt", 2.26, 0.10, 0.22, 0.0, 1.60, 1.00, bevel=0.005, mat_role="mat_dark_steel")
    add_gl_box(static_objs, f"{aid}_arm2", 2.14, 0.82, 0.15, 0.0, 1.96, 0.93, rx=-0.06, bevel=0.008, mat_role="mat_rust_iron")
    add_gl_box(static_objs, f"{aid}_crownb", 2.18, 0.09, 0.22, 0.0, 2.39, 0.90, mat_role="mat_steel")
    for sx in (-1, 1):
        add_gl_box(static_objs, f"{aid}_pil_{sx}", 0.14, 1.92, 0.18, sx * 1.10, 1.42, 0.97, bevel=0.006, mat_role="mat_dark_steel")
        for ry in (0.75, 1.45, 2.15):
            add_gl_cyl(static_objs, f"{aid}_riv_{sx}_{ry:.2f}", 0.028, 0.028, 0.03, sx * 1.10, ry, 1.07, rx=math.pi / 2, seg=5, mat_role="mat_steel", smooth=False)
    for rx in (-0.85, -0.25, 0.35, 0.85):
        for ry in (0.74, 2.36):
            add_gl_cyl(static_objs, f"{aid}_briv_{rx:.2f}_{ry:.2f}", 0.025, 0.025, 0.028, rx, ry, 1.10, rx=math.pi / 2, seg=5, mat_role="mat_brass", smooth=False)

    add_gl_box(static_objs, f"{aid}_gframe", 0.66, 0.54, 0.06, -0.52, 1.36, 1.09, mat_role="mat_dark_steel")
    for i in range(5):
        add_gl_box(static_objs, f"{aid}_glouv_{i}", 0.60, 0.035, 0.035, -0.52, 1.16 + i * 0.10, 1.13, mat_role="mat_steel")
    for sx in (-0.82, -0.22):
        add_gl_box(static_objs, f"{aid}_gside_{sx:.2f}", 0.035, 0.54, 0.035, sx, 1.36, 1.13, mat_role="mat_steel")

    for px in (0.42, 0.62):
        add_gl_cyl(static_objs, f"{aid}_ipipe_{px:.2f}", 0.060, 0.060, 1.30, px, 1.32, 1.07, seg=7, mat_role="mat_steel")
        add_gl_cyl(static_objs, f"{aid}_ic1_{px:.2f}", 0.075, 0.075, 0.07, px, 0.74, 1.07, seg=7, mat_role="mat_dark_steel")
        add_gl_cyl(static_objs, f"{aid}_ic2_{px:.2f}", 0.075, 0.075, 0.07, px, 1.20, 1.07, seg=7, mat_role="mat_dark_steel")
        add_gl_torus(static_objs, f"{aid}_iflg_{px:.2f}", 0.072, 0.015, px, 1.66, 1.07, rx=math.pi / 2, maj_seg=7, min_seg=3, mat_role="mat_brass")
    add_gl_cyl(static_objs, f"{aid}_ihdr", 0.05, 0.05, 0.34, 0.52, 1.94, 1.07, rz=math.pi / 2, seg=7, mat_role="mat_steel")
    add_gl_cyl(static_objs, f"{aid}_exhst", 0.13, 0.16, 0.46, 0.82, 2.55, 0.90, seg=8, mat_role="mat_dark_steel")
    add_gl_torus(static_objs, f"{aid}_exfl", 0.148, 0.020, 0.82, 2.42, 0.90, rx=math.pi / 2, maj_seg=8, min_seg=3, mat_role="mat_brass")
    add_gl_cyl(static_objs, f"{aid}_excap", 0.17, 0.17, 0.06, 0.82, 2.80, 0.90, seg=8, mat_role="mat_steel")
    add_gl_box(static_objs, f"{aid}_cbox", 0.28, 0.30, 0.16, -0.98, 0.78, 1.06, mat_role="mat_dark_steel")
    add_gl_box(static_objs, f"{aid}_cport", 0.14, 0.12, 0.05, -0.98, 0.82, 1.15, mat_role="mat_port_red")
    add_gl_box(static_objs, f"{aid}_haz", 0.90, 0.24, 0.05, -0.58, 0.72, 1.10, mat_role="mat_hazard")

    spike_rows = [(0.94, 1.10, 0.50, 0.10), (1.40, 1.10, 0.54, 0.10), (1.86, 1.00, 0.50, 0.09), (2.30, 0.97, 0.44, 0.08)]
    for row, (sy, sz, slen, sr) in enumerate(spike_rows):
        for i in range(5):
            sx = -0.90 + i * 0.45 + (0.0 if row % 2 == 0 else 0.12)
            add_gl_metal_spike(static_objs, f"{aid}_sp_{row}_{i}", (sx, sy, sz), (sx * 0.18, 0.12, 1.0), slen, sr)
    for i, cx in enumerate((-0.80, -0.27, 0.27, 0.80)):
        add_gl_metal_spike(static_objs, f"{aid}_tc_{i}", (cx, 2.42, 0.90), (cx * 0.3, 1.0, 0.20), 0.46, 0.10)
    for s in (-1, 1):
        for j, (sy, sz) in enumerate(((1.15, 0.72), (1.60, 0.88))):
            add_gl_metal_spike(static_objs, f"{aid}_fl_{s}_{j}", (1.12 * s, sy, sz), (s, 0.05, 0.40), 0.40, 0.08)

    if level >= 2:
        add_gl_box(static_objs, f"{aid}_l2arm", 1.90, 0.50, 0.08, 0.0, 0.62, 1.08, bevel=0.006, mat_role="mat_steel")
        add_gl_box(static_objs, f"{aid}_l2haz", 0.70, 0.34, 0.06, 0.55, 2.16, 1.09, mat_role="mat_hazard")
        for i, sx in enumerate((-0.68, -0.22, 0.22, 0.68)):
            add_gl_metal_spike(static_objs, f"{aid}_l2sp_{i}", (sx, 1.12, 1.20), (sx * 0.3, -0.05, 1.0), 0.40, 0.07)
        add_gl_box(static_objs, f"{aid}_l2cw", 0.50, 0.16, 0.34, -0.50, 0.78, 0.32, mat_role="mat_dark_steel")

    if level >= 3:
        add_gl_box(static_objs, f"{aid}_l3bast", 2.00, 0.58, 0.10, 0.0, 2.02, 1.10, bevel=0.007, mat_role="mat_rust_dark")
        for rx in (-0.86, -0.42, 0.02, 0.46, 0.90):
            add_gl_cyl(static_objs, f"{aid}_l3b1_{rx:.2f}", 0.032, 0.032, 0.03, rx, 1.78, 1.16, rx=math.pi / 2, seg=5, mat_role="mat_steel", smooth=False)
            add_gl_cyl(static_objs, f"{aid}_l3b2_{rx:.2f}", 0.032, 0.032, 0.03, rx, 2.26, 1.16, rx=math.pi / 2, seg=5, mat_role="mat_steel", smooth=False)
        add_gl_box(static_objs, f"{aid}_l3lb", 0.16, 0.16, 0.16, 0.96, 2.46, 1.02, mat_role="mat_dark_steel")
        add_gl_sphere(static_objs, f"{aid}_l3lg", 0.072, 0.96, 2.56, 1.02, seg=7, rings=5, mat_role="mat_port_red")
        for s in (-1, 1):
            add_gl_metal_spike(static_objs, f"{aid}_l3csp_{s}", (0.90 * s, 2.52, 0.92), (s * 0.5, 1.0, 0.10), 0.54, 0.105)
        for i, sx in enumerate((-0.90, -0.45, 0.0, 0.45, 0.90)):
            add_gl_metal_spike(static_objs, f"{aid}_l3fsp_{i}", (sx, 0.94, 1.24), (sx * 0.2, -0.10, 1.0), 0.36, 0.07)

    upper_hulls = [
        ce.UpperHullSpec(f"{aid}_pont_back_col", ((-0.05, -1.25, -0.15), (0.76, 1.25, 0.72)), max_verts=48),
        ce.UpperHullSpec(f"{aid}_pont_front_col", ((0.68, -1.25, -0.15), (1.42, 1.25, 0.72)), max_verts=48),
        ce.UpperHullSpec(f"{aid}_wall_body_col", ((0.76, -1.24, 0.66), (1.22, 1.24, 2.90)), max_verts=64),
        ce.UpperHullSpec(f"{aid}_spikes_front_col", ((1.05, -1.24, 0.78), (1.70, 1.24, 2.60)), max_verts=64),
        ce.UpperHullSpec(f"{aid}_spikes_flank_n_col", ((0.55, -1.62, 0.95), (1.35, -1.08, 1.85)), max_verts=48),
        ce.UpperHullSpec(f"{aid}_spikes_flank_p_col", ((0.55, 1.08, 0.95), (1.35, 1.62, 1.85)), max_verts=48),
    ]
    return ce.AssetDescriptor(
        asset_id=aid,
        asset_key=f"spike_fortress:lv{level}",
        static_objects=static_objs,
        base_half_xy_mj=(0.63, 1.16),
        base_offset_xy_mj=(0.66, 0.0),
        base_height_z_mj=0.22,
        upper_hulls=upper_hulls,
        total_mass_kg=380.0 + 70.0 * level,
    )


# ---------------------------------------------------------------------------
# 10. WATER BOOM (`water_boom_lv1..3`) — `water_cell`, waterline y=0.00
# ---------------------------------------------------------------------------

def build_water_boom(level: int) -> ce.AssetDescriptor:
    aid = f"water_boom_lv{level}"
    static_objs: list[bpy.types.Object] = []

    # Floats w/ chamfered endcaps built via single lathe per float
    h_float_prof = [(0.0, -0.38), (0.115, -0.38), (0.19, -0.30), (0.19, 0.30), (0.115, 0.38), (0.0, 0.38)]
    s_float_prof = [(0.0, -0.32), (0.105, -0.32), (0.17, -0.25), (0.17, 0.25), (0.105, 0.32), (0.0, 0.32)]
    for z in (-0.72, 0.72):
        static_objs.append(cm.make_lathe(f"{aid}_fl_o_{z:.2f}", h_float_prof, segments=9, center=gl_pos(-0.70, 0.02, z), rot_euler=gl_rot(0.0, 0.0, math.pi / 2), mat_role="mat_orange_float"))
        static_objs.append(cm.make_lathe(f"{aid}_fl_y_{z:.2f}", h_float_prof, segments=9, center=gl_pos(0.70, 0.02, z), rot_euler=gl_rot(0.0, 0.0, math.pi / 2), mat_role="mat_barrel_yellow"))
    for x in (-0.72, 0.72):
        static_objs.append(cm.make_lathe(f"{aid}_fl_s_{x:.2f}", s_float_prof, segments=9, center=gl_pos(x, -0.01, 0.0), rot_euler=gl_rot(math.pi / 2, 0.0, 0.0), mat_role="mat_orange_float"))

    for z in (-0.78, 0.78):
        add_gl_cyl(static_objs, f"{aid}_flogz_{z:.2f}", 0.13, 0.14, 2.30, 0.0, 0.14, z, rz=math.pi / 2, seg=7, mat_role="mat_wood_trim")
        for lx in (-0.88, 0.88):
            add_gl_torus(static_objs, f"{aid}_frb_{z:.2f}_{lx:.2f}", 0.165, 0.026, lx, 0.14, z, ry=math.pi / 2, maj_seg=7, min_seg=3, mat_role="mat_rope_tan")
    for x in (-0.78, 0.78):
        add_gl_cyl(static_objs, f"{aid}_flogx_{x:.2f}", 0.12, 0.13, 2.16, x, 0.20, 0.0, rx=math.pi / 2, seg=7, mat_role="mat_wood_trim")

    cross_logs = [(0.34, 0.55, 2.86, 0.14, "mat_wood_light"), (0.46, -0.50, 2.80, 0.13, "mat_wood_deck"), (0.60, 0.28, 2.50, 0.115, "mat_wood_deck"), (0.72, -0.78, 2.30, 0.10, "mat_wood_plank_dark")]
    for i, (y, ang, ln, r, mat) in enumerate(cross_logs):
        dv = mathutils.Vector((math.cos(ang), 0.0, -math.sin(ang)))
        p_neg = mathutils.Vector((0.0, y, 0.0)) - dv * (ln * 0.5)
        p_pos = mathutils.Vector((0.0, y, 0.0)) + dv * (ln * 0.5)
        add_gl_directed(static_objs, "cyl", f"{aid}_xlog_{i}", tuple(p_neg), tuple(p_pos), r, r * 1.05, segments=7, bevel=0.0, mat_role=mat)
        for s in (-1, 1):
            end = mathutils.Vector((0.0, y, 0.0)) + dv * (s * (ln * 0.5 - 0.03))
            add_gl_spike(static_objs, f"{aid}_xspk_{i}_{s}", (end.x, end.y, end.z), (dv.x * s, 0.0, dv.z * s), 0.40, r * 0.85, "mat_wood_trim")
    add_gl_torus(static_objs, f"{aid}_clash1", 0.58, 0.028, 0.0, 0.46, 0.0, rx=math.pi / 2, maj_seg=10, min_seg=3, mat_role="mat_rope_tan")

    # Tangled barbed wire hoops
    for i, (y, ang, r, tube, tilt) in enumerate(((0.24, 0.55, 0.62, 0.011, 0.5), (0.42, -0.50, 0.52, 0.010, -0.6), (0.60, 0.25, 0.42, 0.010, 0.45))):
        add_gl_torus(static_objs, f"{aid}_bw_{i}", r, tube, 0.0, y, 0.0, rx=math.pi / 2 + tilt, ry=ang, arc_rad=math.pi * 1.7, maj_seg=10, min_seg=3, mat_role="mat_dark_steel")
        for b in range(3):
            ba = (b / 3.0) * math.tau + ang
            add_gl_torus(static_objs, f"{aid}_bwb_{i}_{b}", 0.040, 0.009, math.cos(ba) * r, y + math.sin(ba) * r * 0.3, math.sin(ba) * r * 0.78, rx=b * 0.8, ry=ang, maj_seg=5, min_seg=3, mat_role="mat_dark_steel")

    # Sculpted hanging chains & 3-prong grappling hooks
    add_gl_chain_hook(static_objs, f"{aid}_ch0", -0.98, 0.42, 0.90, 4, 1.20)
    add_gl_chain_hook(static_objs, f"{aid}_ch1", 0.98, 0.40, -0.86, 3, 1.10)
    add_gl_chain_hook(static_objs, f"{aid}_ch2", 0.92, 0.38, 0.86, 3, 1.00)
    if level >= 2:
        add_gl_chain_hook(static_objs, f"{aid}_ch3", -0.90, 0.36, -0.88, 3, 1.05)
        add_gl_chain_hook(static_objs, f"{aid}_ch4", 0.20, 0.34, 0.98, 2, 0.95)

    for i, (bx, bz, bmat) in enumerate(((-0.95, 0.55, "mat_orange_float"), (0.95, 0.50, "mat_barrel_yellow"), (0.60, -0.90, "mat_orange_float"))):
        add_gl_cyl(static_objs, f"{aid}_dbuoy_{i}", 0.16, 0.16, 0.36, bx, 0.28, bz, seg=8, mat_role=bmat)
        add_gl_torus(static_objs, f"{aid}_dbr_{i}", 0.16, 0.022, bx, 0.28, bz, rx=math.pi / 2, maj_seg=8, min_seg=3, mat_role="mat_rope_tan")
        add_gl_sphere(static_objs, f"{aid}_dbc_{i}", 0.12, bx, 0.47, bz, seg=7, rings=5, mat_role=bmat)

    if level >= 2:
        dv2 = mathutils.Vector((math.cos(-0.90), 0.0, -math.sin(-0.90)))
        c2 = mathutils.Vector((0.0, 0.86, 0.10))
        add_gl_directed(static_objs, "cyl", f"{aid}_l2log", tuple(c2 - dv2 * 1.25), tuple(c2 + dv2 * 1.25), 0.11, 0.12, segments=7, bevel=0.0, mat_role="mat_wood_light")
        add_gl_torus(static_objs, f"{aid}_l2bw", 0.50, 0.014, 0.0, 0.80, 0.0, rx=math.pi / 2 + 0.4, ry=-0.5, maj_seg=10, min_seg=3, mat_role="mat_dark_steel")
        add_gl_box(static_objs, f"{aid}_l2rpl", 0.55, 0.06, 0.50, 0.30, 0.24, -0.40, ry=0.40, mat_role="mat_rust_iron")

    if level >= 3:
        dv3 = mathutils.Vector((math.cos(1.25), 0.0, -math.sin(1.25)))
        c3 = mathutils.Vector((0.0, 0.98, -0.10))
        add_gl_directed(static_objs, "cyl", f"{aid}_l3log", tuple(c3 - dv3 * 1.10), tuple(c3 + dv3 * 1.10), 0.09, 0.10, segments=6, bevel=0.0, mat_role="mat_wood_trim")
        for i in range(5):
            a = (i / 5.0) * math.tau + 0.3
            add_gl_metal_spike(static_objs, f"{aid}_l3bsp_{i}", (math.cos(a) * 0.45, 0.55, math.sin(a) * 0.45), (math.cos(a) * 0.6, 0.75, math.sin(a) * 0.6), 0.55, 0.08)
        add_gl_chain_hook(static_objs, f"{aid}_ch5", -0.30, 0.60, 0.95, 4, 1.05)
        add_gl_box(static_objs, f"{aid}_haz", 0.40, 0.30, 0.06, -0.35, 0.34, 0.62, rx=0.30, ry=0.20, mat_role="mat_hazard")

    return ce.AssetDescriptor(
        asset_id=aid,
        asset_key=f"water_boom:lv{level}",
        static_objects=static_objs,
        base_half_xy_mj=(1.15, 1.15),
        base_offset_xy_mj=(0.0, 0.0),
        base_height_z_mj=0.30,
        total_mass_kg=190.0 + 35.0 * level,
    )


# ---------------------------------------------------------------------------
# Registry & Batch Runner
# ---------------------------------------------------------------------------

BUILDERS: list[tuple[str, callable, int]] = []
for _lv in (1, 2, 3):
    BUILDERS.extend([
        (f"fishing_net_lv{_lv}", build_fishing_net, _lv),
        (f"crop_planter_lv{_lv}", build_crop_planter, _lv),
        (f"salt_rack_lv{_lv}", build_salt_rack, _lv),
        (f"gear_bench_lv{_lv}", build_gear_bench, _lv),
        (f"puffer_oxygen_lv{_lv}", build_puffer_oxygen, _lv),
        (f"fish_farm_lv{_lv}", build_fish_farm, _lv),
        (f"scrap_seawall_lv{_lv}", build_scrap_seawall, _lv),
        (f"barrel_wall_lv{_lv}", build_barrel_wall, _lv),
        (f"spike_fortress_lv{_lv}", build_spike_fortress, _lv),
        (f"water_boom_lv{_lv}", build_water_boom, _lv),
    ])


def main() -> int:
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", default="", help="Substring filter on asset_id")
    args = parser.parse_args(argv)

    repo_root = os.path.abspath(os.path.join(_THIS_DIR, "..", ".."))
    mujoco_root = os.path.join(repo_root, "assets", "mujoco")
    glb_root = os.path.join(repo_root, "public", "assets", "models")

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"

    built = []
    for asset_id, fn, lv in BUILDERS:
        if args.only and args.only not in asset_id:
            continue
        bmu.clear_scene()
        desc = fn(lv)
        res = ce.export_dual_asset(desc, mujoco_root=mujoco_root, glb_root=glb_root)
        built.append(res)
        print(
            f"[batch_c] {res['asset_id']:22s} | tris={res['tris']:5d} "
            f"| glb={res['glb']['glb_bytes'] / 1024:6.1f} KB "
            f"| nodes={res['glb']['animated_nodes']} "
            f"| colliders={res['mujoco']['n_colliders']}"
        )

    print(f"[batch_c] Completed {len(built)} asset(s).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
