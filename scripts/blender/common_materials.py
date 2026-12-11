"""Shared CWW comic PBR material presets, Cycles texture baker, and bmesh geometry helpers.

Runs inside headless Blender (`PYTHONDONTWRITEBYTECODE=1 blender -b -P ...`).
Authoring coordinate convention (canonical MuJoCo frame):
  +Z = Up, +X = Front, +Y = Viewer-Right (when looking at +X Front), -Y = Viewer-Left.
  Right-handed conversion to Three.js glTF (+Y up, +Z front, +X right):
    (x_gl, y_gl, z_gl) = (y_bl, z_bl, x_bl)   [det = +1 proper rotation]
"""

from __future__ import annotations

import os
import sys

sys.dont_write_bytecode = True

import math
from typing import Any, Sequence

try:
    import bmesh
    import bpy
    import mathutils
except ImportError:  # Standalone Python outside Blender (e.g. uv run --with Pillow)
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


# ---------------------------------------------------------------------------
# CWW Comic Palette & PBR Presets (docs/ART_DIRECTION.md + SPEC.md §3.2)
# ---------------------------------------------------------------------------

CWW_MATERIAL_PRESETS: dict[str, dict[str, Any]] = {
    # Timber / wood / bamboo / rope / canvas
    "mat_wood_deck": {
        "srgb": (217, 145, 76),
        "srgb2": (196, 122, 56),
        "roughness": 0.72,
        "metallic": 0.0,
        "bump_mm": 0.35,
        "bump_scale": 32.0,
        "kind": "wood",
    },
    "mat_wood_trim": {
        "srgb": (155, 90, 37),
        "srgb2": (122, 68, 26),
        "roughness": 0.78,
        "metallic": 0.0,
        "bump_mm": 0.40,
        "bump_scale": 36.0,
        "kind": "wood",
    },
    "mat_wood_plank_dark": {
        "srgb": (125, 74, 34),
        "srgb2": (94, 52, 22),
        "roughness": 0.80,
        "metallic": 0.0,
        "bump_mm": 0.40,
        "bump_scale": 38.0,
        "kind": "wood",
    },
    "mat_wood_light": {
        "srgb": (205, 148, 90),
        "srgb2": (176, 120, 68),
        "roughness": 0.74,
        "metallic": 0.0,
        "bump_mm": 0.35,
        "bump_scale": 30.0,
        "kind": "wood",
    },
    "mat_bamboo": {
        "srgb": (82, 152, 86),
        "srgb2": (58, 118, 62),
        "roughness": 0.56,
        "metallic": 0.0,
        "bump_mm": 0.20,
        "bump_scale": 45.0,
        "kind": "wood",
    },
    "mat_rope_tan": {
        "srgb": (214, 176, 122),
        "srgb2": (178, 138, 88),
        "roughness": 0.86,
        "metallic": 0.0,
        "bump_mm": 0.55,
        "bump_scale": 80.0,
        "kind": "rope",
    },
    "mat_canvas": {
        "srgb": (245, 235, 214),
        "srgb2": (218, 204, 178),
        "roughness": 0.84,
        "metallic": 0.0,
        "bump_mm": 0.25,
        "bump_scale": 90.0,
        "kind": "fabric",
    },
    # Metals & Rust
    "mat_rust_iron": {
        "srgb": (180, 92, 42),
        "srgb2": (118, 132, 148),
        "roughness": 0.66,
        "metallic": 0.45,
        "bump_mm": 0.45,
        "bump_scale": 48.0,
        "kind": "rust",
    },
    "mat_rust_dark": {
        "srgb": (124, 68, 32),
        "srgb2": (86, 48, 26),
        "roughness": 0.74,
        "metallic": 0.35,
        "bump_mm": 0.50,
        "bump_scale": 52.0,
        "kind": "rust",
    },
    "mat_steel": {
        "srgb": (148, 168, 190),
        "srgb2": (124, 144, 166),
        "roughness": 0.36,
        "metallic": 0.85,
        "bump_mm": 0.16,
        "bump_scale": 65.0,
        "kind": "metal",
    },
    "mat_dark_steel": {
        "srgb": (62, 76, 92),
        "srgb2": (44, 55, 68),
        "roughness": 0.46,
        "metallic": 0.80,
        "bump_mm": 0.20,
        "bump_scale": 60.0,
        "kind": "metal",
    },
    "mat_steel_blue": {
        "srgb": (74, 118, 156),
        "srgb2": (52, 88, 120),
        "roughness": 0.44,
        "metallic": 0.65,
        "bump_mm": 0.20,
        "bump_scale": 55.0,
        "kind": "metal",
    },
    "mat_copper": {
        "srgb": (222, 108, 42),
        "srgb2": (186, 82, 28),
        "roughness": 0.30,
        "metallic": 0.92,
        "bump_mm": 0.14,
        "bump_scale": 70.0,
        "kind": "metal",
    },
    "mat_brass": {
        "srgb": (244, 192, 42),
        "srgb2": (208, 148, 22),
        "roughness": 0.26,
        "metallic": 0.92,
        "bump_mm": 0.12,
        "bump_scale": 70.0,
        "kind": "metal",
    },
    "mat_roof_blue": {
        "srgb": (38, 122, 168),
        "srgb2": (24, 88, 126),
        "roughness": 0.50,
        "metallic": 0.35,
        "bump_mm": 0.22,
        "bump_scale": 45.0,
        "kind": "rust",
    },
    "mat_roof_hi": {
        "srgb": (62, 168, 214),
        "srgb2": (42, 134, 178),
        "roughness": 0.44,
        "metallic": 0.35,
        "bump_mm": 0.18,
        "bump_scale": 45.0,
        "kind": "metal",
    },
    # Hazard, plastics, paints
    "mat_hazard": {
        "srgb": (250, 204, 21),
        "srgb2": (27, 36, 44),
        "roughness": 0.52,
        "metallic": 0.10,
        "bump_mm": 0.22,
        "bump_scale": 40.0,
        "kind": "hazard",
    },
    "mat_barrel_blue": {
        "srgb": (37, 150, 255),
        "srgb2": (26, 118, 210),
        "roughness": 0.40,
        "metallic": 0.0,
        "bump_mm": 0.14,
        "bump_scale": 75.0,
        "kind": "plastic",
    },
    "mat_barrel_yellow": {
        "srgb": (251, 191, 36),
        "srgb2": (222, 158, 22),
        "roughness": 0.38,
        "metallic": 0.0,
        "bump_mm": 0.14,
        "bump_scale": 75.0,
        "kind": "plastic",
    },
    "mat_orange_float": {
        "srgb": (249, 115, 22),
        "srgb2": (212, 86, 14),
        "roughness": 0.40,
        "metallic": 0.0,
        "bump_mm": 0.14,
        "bump_scale": 75.0,
        "kind": "plastic",
    },
    "mat_hull_red": {
        "srgb": (224, 72, 60),
        "srgb2": (180, 48, 38),
        "roughness": 0.42,
        "metallic": 0.05,
        "bump_mm": 0.16,
        "bump_scale": 70.0,
        "kind": "plastic",
    },
    "mat_ceramic_white": {
        "srgb": (248, 242, 222),
        "srgb2": (228, 220, 198),
        "roughness": 0.22,
        "metallic": 0.0,
        "bump_mm": 0.06,
        "bump_scale": 90.0,
        "kind": "plastic",
    },
    "mat_rubber_tire": {
        "srgb": (45, 51, 59),
        "srgb2": (30, 35, 42),
        "roughness": 0.88,
        "metallic": 0.0,
        "bump_mm": 0.35,
        "bump_scale": 85.0,
        "kind": "plastic",
    },
    "mat_pipe_cyan": {
        "srgb": (22, 182, 216),
        "srgb2": (14, 134, 168),
        "roughness": 0.36,
        "metallic": 0.15,
        "bump_mm": 0.12,
        "bump_scale": 65.0,
        "kind": "plastic",
    },
    "mat_solar_blue": {
        "srgb": (28, 78, 212),
        "srgb2": (190, 210, 235),
        "roughness": 0.18,
        "metallic": 0.25,
        "bump_mm": 0.08,
        "bump_scale": 50.0,
        "kind": "solar",
    },
    "mat_pink_wave": {
        "srgb": (244, 114, 182),
        "srgb2": (219, 76, 150),
        "roughness": 0.35,
        "metallic": 0.0,
        "bump_mm": 0.08,
        "bump_scale": 70.0,
        "kind": "plastic",
    },
    "mat_rainbow_0": {"srgb": (168, 85, 247), "srgb2": (140, 62, 216), "roughness": 0.38, "metallic": 0.1, "bump_mm": 0.10, "bump_scale": 65.0, "kind": "plastic"},
    "mat_rainbow_1": {"srgb": (59, 130, 246), "srgb2": (38, 102, 216), "roughness": 0.38, "metallic": 0.1, "bump_mm": 0.10, "bump_scale": 65.0, "kind": "plastic"},
    "mat_rainbow_2": {"srgb": (34, 197, 94), "srgb2": (22, 162, 72), "roughness": 0.38, "metallic": 0.1, "bump_mm": 0.10, "bump_scale": 65.0, "kind": "plastic"},
    "mat_rainbow_3": {"srgb": (250, 204, 21), "srgb2": (218, 172, 12), "roughness": 0.38, "metallic": 0.1, "bump_mm": 0.10, "bump_scale": 65.0, "kind": "plastic"},
    "mat_rainbow_4": {"srgb": (249, 115, 22), "srgb2": (216, 90, 12), "roughness": 0.38, "metallic": 0.1, "bump_mm": 0.10, "bump_scale": 65.0, "kind": "plastic"},
    "mat_rainbow_5": {"srgb": (239, 68, 68), "srgb2": (204, 44, 44), "roughness": 0.38, "metallic": 0.1, "bump_mm": 0.10, "bump_scale": 65.0, "kind": "plastic"},
    # Organic / foliage / terrain / water / rider
    "mat_foliage": {
        "srgb": (63, 174, 114),
        "srgb2": (42, 138, 84),
        "roughness": 0.65,
        "metallic": 0.0,
        "bump_mm": 0.25,
        "bump_scale": 70.0,
        "kind": "plastic",
    },
    "mat_soil": {
        "srgb": (78, 54, 36),
        "srgb2": (56, 36, 22),
        "roughness": 0.92,
        "metallic": 0.0,
        "bump_mm": 0.60,
        "bump_scale": 90.0,
        "kind": "plastic",
    },
    "mat_salt": {
        "srgb": (241, 245, 249),
        "srgb2": (214, 228, 240),
        "roughness": 0.26,
        "metallic": 0.0,
        "bump_mm": 0.30,
        "bump_scale": 95.0,
        "kind": "plastic",
    },
    "mat_stone": {
        "srgb": (146, 156, 162),
        "srgb2": (108, 118, 124),
        "roughness": 0.85,
        "metallic": 0.0,
        "bump_mm": 0.45,
        "bump_scale": 65.0,
        "kind": "plastic",
    },
    "mat_puffer_teal": {
        "srgb": (47, 168, 154),
        "srgb2": (28, 124, 114),
        "roughness": 0.45,
        "metallic": 0.0,
        "bump_mm": 0.20,
        "bump_scale": 75.0,
        "kind": "plastic",
    },
    "mat_puffer_gold": {
        "srgb": (246, 196, 69),
        "srgb2": (218, 156, 38),
        "roughness": 0.45,
        "metallic": 0.0,
        "bump_mm": 0.20,
        "bump_scale": 75.0,
        "kind": "plastic",
    },
    "mat_puffer_belly": {
        "srgb": (255, 240, 184),
        "srgb2": (235, 214, 148),
        "roughness": 0.52,
        "metallic": 0.0,
        "bump_mm": 0.15,
        "bump_scale": 75.0,
        "kind": "plastic",
    },
    "mat_eel_skin": {
        "srgb": (24, 156, 188),
        "srgb2": (16, 108, 138),
        "roughness": 0.28,
        "metallic": 0.05,
        "bump_mm": 0.14,
        "bump_scale": 80.0,
        "kind": "plastic",
    },
    "mat_fish_silver": {
        "srgb": (184, 204, 216),
        "srgb2": (136, 164, 184),
        "roughness": 0.28,
        "metallic": 0.20,
        "bump_mm": 0.12,
        "bump_scale": 85.0,
        "kind": "metal",
    },
    "mat_water": {
        "srgb": (43, 168, 207),
        "srgb2": (108, 214, 240),
        "roughness": 0.14,
        "metallic": 0.0,
        "bump_mm": 0.18,
        "bump_scale": 40.0,
        "kind": "plastic",
    },
    "mat_pirate_cloth": {
        "srgb": (220, 38, 38),
        "srgb2": (245, 245, 245),
        "roughness": 0.80,
        "metallic": 0.0,
        "bump_mm": 0.20,
        "bump_scale": 75.0,
        "kind": "stripes_z",
    },
    "mat_skin": {
        "srgb": (241, 194, 125),
        "srgb2": (220, 168, 102),
        "roughness": 0.65,
        "metallic": 0.0,
        "bump_mm": 0.08,
        "bump_scale": 80.0,
        "kind": "plastic",
    },
    # Special runtime roles (preserved unbaked for translucent glass & unlit emissive glow/ports)
    "mat_glass_cyan": {
        "srgb": (56, 189, 248),
        "srgb2": (56, 189, 248),
        "roughness": 0.12,
        "metallic": 0.05,
        "bump_mm": 0.0,
        "bump_scale": 1.0,
        "kind": "glass",
        "alpha": 0.62,
        "special": "glass",
    },
    "mat_glow_cyan": {
        "srgb": (34, 211, 238),
        "srgb2": (34, 211, 238),
        "roughness": 0.20,
        "metallic": 0.0,
        "bump_mm": 0.0,
        "bump_scale": 1.0,
        "kind": "glow",
        "emission": 0.65,
        "no_outline": True,
        "special": "glow",
    },
    "mat_glow_yellow": {
        "srgb": (253, 224, 71),
        "srgb2": (253, 224, 71),
        "roughness": 0.20,
        "metallic": 0.0,
        "bump_mm": 0.0,
        "bump_scale": 1.0,
        "kind": "glow",
        "emission": 0.65,
        "no_outline": True,
        "special": "glow",
    },
    "mat_port_red": {
        "srgb": (239, 68, 68),
        "srgb2": (239, 68, 68),
        "roughness": 0.25,
        "metallic": 0.0,
        "bump_mm": 0.0,
        "bump_scale": 1.0,
        "kind": "glow",
        "emission": 0.35,
        "no_outline": True,
        "special": "glow",
    },
    "mat_port_blue": {
        "srgb": (56, 189, 248),
        "srgb2": (56, 189, 248),
        "roughness": 0.25,
        "metallic": 0.0,
        "bump_mm": 0.0,
        "bump_scale": 1.0,
        "kind": "glow",
        "emission": 0.35,
        "no_outline": True,
        "special": "glow",
    },
    "mat_port_yellow": {
        "srgb": (250, 204, 21),
        "srgb2": (250, 204, 21),
        "roughness": 0.25,
        "metallic": 0.0,
        "bump_mm": 0.0,
        "bump_scale": 1.0,
        "kind": "glow",
        "emission": 0.35,
        "no_outline": True,
        "special": "glow",
    },
}


def _srgb_to_lin(c: float) -> float:
    c = max(0.0, min(1.0, c / 255.0))
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def srgb_tuple_to_lin_rgba(srgb: Sequence[float | int], alpha: float = 1.0) -> tuple[float, float, float, float]:
    return (
        _srgb_to_lin(float(srgb[0])),
        _srgb_to_lin(float(srgb[1])),
        _srgb_to_lin(float(srgb[2])),
        float(alpha),
    )


def is_special_material(mat_role: str) -> bool:
    preset = CWW_MATERIAL_PRESETS.get(mat_role, {})
    return bool(preset.get("special")) or mat_role.startswith(("mat_glass_", "mat_glow_", "mat_port_"))


def _make_rgba_mix(nt: bpy.types.NodeTree):
    """Blender 4.x ShaderNodeMix has duplicate 'A'/'B'/'Result' socket names for
    FLOAT, VECTOR, and RGBA; look up the RGBA sockets explicitly by type."""
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    rgba_ins = [s for s in mix.inputs if s.type == "RGBA"]
    rgba_outs = [s for s in mix.outputs if s.type == "RGBA"]
    a_sock, b_sock = rgba_ins[0], rgba_ins[1]
    out_sock = rgba_outs[0]
    factor_sock = mix.inputs[0]
    return mix, factor_sock, a_sock, b_sock, out_sock


def get_or_create_cww_material(mat_role: str) -> bpy.types.Material:
    """Builds or returns a procedural Cycles Principled BSDF material for `mat_role`."""
    existing = bpy.data.materials.get(mat_role)
    if existing is not None and existing.get("_cww_built"):
        return existing

    preset = CWW_MATERIAL_PRESETS.get(mat_role, CWW_MATERIAL_PRESETS["mat_steel"])
    mat = existing or bpy.data.materials.new(mat_role)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    c1 = srgb_tuple_to_lin_rgba(preset["srgb"], preset.get("alpha", 1.0))
    c2 = srgb_tuple_to_lin_rgba(preset.get("srgb2", preset["srgb"]), preset.get("alpha", 1.0))
    rough = float(preset.get("roughness", 0.5))
    metal = float(preset.get("metallic", 0.0))
    kind = preset.get("kind", "plastic")
    bump_mm = float(preset.get("bump_mm", 0.0))
    bump_scale = float(preset.get("bump_scale", 50.0))

    if kind == "glass":
        bsdf.inputs["Base Color"].default_value = c1
        bsdf.inputs["Roughness"].default_value = rough
        bsdf.inputs["Metallic"].default_value = metal
        bsdf.inputs["Alpha"].default_value = float(preset.get("alpha", 0.62))
        mat.blend_method = "BLEND" if hasattr(mat, "blend_method") else "OPAQUE"
    elif kind == "glow":
        bsdf.inputs["Base Color"].default_value = c1
        bsdf.inputs["Roughness"].default_value = rough
        bsdf.inputs["Metallic"].default_value = 0.0
        if "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = c1
        if "Emission Strength" in bsdf.inputs:
            bsdf.inputs["Emission Strength"].default_value = float(preset.get("emission", 1.8))
    else:
        tex_coord = nt.nodes.new("ShaderNodeTexCoord")
        mapping = nt.nodes.new("ShaderNodeMapping")
        nt.links.new(tex_coord.outputs["Object"], mapping.inputs["Vector"])

        if kind == "wood":
            mapping.inputs["Scale"].default_value = (1.0, 6.0, 6.0)
            noise = nt.nodes.new("ShaderNodeTexNoise")
            noise.inputs["Scale"].default_value = bump_scale
            noise.inputs["Detail"].default_value = 6.0
            noise.inputs["Roughness"].default_value = 0.65
            noise.inputs["Distortion"].default_value = 1.4
            nt.links.new(mapping.outputs["Vector"], noise.inputs["Vector"])

            _, m_fac, m_a, m_b, m_out = _make_rgba_mix(nt)
            m_a.default_value = c1
            m_b.default_value = c2
            nt.links.new(noise.outputs["Fac"], m_fac)
            nt.links.new(m_out, bsdf.inputs["Base Color"])

            rmap = nt.nodes.new("ShaderNodeMapRange")
            rmap.inputs["To Min"].default_value = max(0.25, rough - 0.14)
            rmap.inputs["To Max"].default_value = min(0.95, rough + 0.12)
            nt.links.new(noise.outputs["Fac"], rmap.inputs["Value"])
            nt.links.new(rmap.outputs["Result"], bsdf.inputs["Roughness"])
            bsdf.inputs["Metallic"].default_value = metal
            height_sock = noise.outputs["Fac"]

        elif kind == "rust":
            noise = nt.nodes.new("ShaderNodeTexNoise")
            noise.inputs["Scale"].default_value = bump_scale * 0.45
            noise.inputs["Detail"].default_value = 7.0
            noise.inputs["Roughness"].default_value = 0.72
            nt.links.new(mapping.outputs["Vector"], noise.inputs["Vector"])

            ramp = nt.nodes.new("ShaderNodeValToRGB")
            ramp.color_ramp.elements[0].position = 0.38
            ramp.color_ramp.elements[0].color = c2
            ramp.color_ramp.elements[1].position = 0.64
            ramp.color_ramp.elements[1].color = c1
            nt.links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
            nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])

            # Rust patches are matte; exposed alloy is shinier & more metallic
            rmap = nt.nodes.new("ShaderNodeMapRange")
            rmap.inputs["From Min"].default_value = 0.35
            rmap.inputs["From Max"].default_value = 0.68
            rmap.inputs["To Min"].default_value = max(0.32, rough - 0.28)
            rmap.inputs["To Max"].default_value = min(0.92, rough + 0.20)
            nt.links.new(noise.outputs["Fac"], rmap.inputs["Value"])
            nt.links.new(rmap.outputs["Result"], bsdf.inputs["Roughness"])

            mmap = nt.nodes.new("ShaderNodeMapRange")
            mmap.inputs["From Min"].default_value = 0.35
            mmap.inputs["From Max"].default_value = 0.68
            mmap.inputs["To Min"].default_value = min(0.88, metal + 0.35)
            mmap.inputs["To Max"].default_value = max(0.08, metal - 0.32)
            nt.links.new(noise.outputs["Fac"], mmap.inputs["Value"])
            nt.links.new(mmap.outputs["Result"], bsdf.inputs["Metallic"])
            height_sock = noise.outputs["Fac"]

        elif kind == "hazard":
            # Crisp 45-deg diagonal yellow/black stripes (period ~0.16 m) with weathered scuffs
            sep = nt.nodes.new("ShaderNodeSeparateXYZ")
            nt.links.new(mapping.outputs["Vector"], sep.inputs["Vector"])
            add_xy = nt.nodes.new("ShaderNodeMath")
            add_xy.operation = "ADD"
            nt.links.new(sep.outputs["X"], add_xy.inputs[0])
            nt.links.new(sep.outputs["Y"], add_xy.inputs[1])
            add_xyz = nt.nodes.new("ShaderNodeMath")
            add_xyz.operation = "ADD"
            nt.links.new(add_xy.outputs["Value"], add_xyz.inputs[0])
            nt.links.new(sep.outputs["Z"], add_xyz.inputs[1])

            freq = nt.nodes.new("ShaderNodeMath")
            freq.operation = "MULTIPLY"
            freq.inputs[1].default_value = 6.25  # 1 / 0.16 m stripe period
            nt.links.new(add_xyz.outputs["Value"], freq.inputs[0])

            fract = nt.nodes.new("ShaderNodeMath")
            fract.operation = "FRACT"
            nt.links.new(freq.outputs["Value"], fract.inputs[0])

            band = nt.nodes.new("ShaderNodeMath")
            band.operation = "LESS_THAN"
            band.inputs[1].default_value = 0.52
            nt.links.new(fract.outputs["Value"], band.inputs[0])

            _, sm_fac, sm_a, sm_b, sm_out = _make_rgba_mix(nt)
            sm_a.default_value = c2  # black
            sm_b.default_value = c1  # yellow
            nt.links.new(band.outputs["Value"], sm_fac)

            scuff = nt.nodes.new("ShaderNodeTexNoise")
            scuff.inputs["Scale"].default_value = 28.0
            scuff.inputs["Detail"].default_value = 5.0
            nt.links.new(mapping.outputs["Vector"], scuff.inputs["Vector"])

            _, mx_fac, mx_a, mx_b, mx_out = _make_rgba_mix(nt)
            mx_b.default_value = (0.36, 0.34, 0.30, 1.0)
            s_ramp = nt.nodes.new("ShaderNodeMapRange")
            s_ramp.inputs["From Min"].default_value = 0.68
            s_ramp.inputs["From Max"].default_value = 0.85
            s_ramp.inputs["To Min"].default_value = 0.0
            s_ramp.inputs["To Max"].default_value = 0.35
            nt.links.new(scuff.outputs["Fac"], s_ramp.inputs["Value"])
            nt.links.new(sm_out, mx_a)
            nt.links.new(s_ramp.outputs["Result"], mx_fac)
            nt.links.new(mx_out, bsdf.inputs["Base Color"])

            bsdf.inputs["Roughness"].default_value = rough
            bsdf.inputs["Metallic"].default_value = metal
            height_sock = scuff.outputs["Fac"]

        elif kind == "solar":
            brick = nt.nodes.new("ShaderNodeTexBrick")
            brick.offset = 0.0
            brick.inputs["Color1"].default_value = c1
            brick.inputs["Color2"].default_value = c1
            brick.inputs["Mortar"].default_value = c2
            brick.inputs["Scale"].default_value = 8.0
            brick.inputs["Mortar Size"].default_value = 0.03
            brick.inputs["Row Height"].default_value = 0.25
            brick.inputs["Brick Width"].default_value = 0.50
            nt.links.new(mapping.outputs["Vector"], brick.inputs["Vector"])
            nt.links.new(brick.outputs["Color"], bsdf.inputs["Base Color"])
            bsdf.inputs["Roughness"].default_value = rough
            bsdf.inputs["Metallic"].default_value = metal
            height_sock = brick.outputs["Fac"]

        elif kind == "stripes_z":
            wave = nt.nodes.new("ShaderNodeTexWave")
            wave.wave_type = "BANDS"
            wave.bands_direction = "Z"
            wave.inputs["Scale"].default_value = 6.0
            nt.links.new(mapping.outputs["Vector"], wave.inputs["Vector"])
            ramp = nt.nodes.new("ShaderNodeValToRGB")
            ramp.color_ramp.interpolation = "CONSTANT"
            ramp.color_ramp.elements[0].position = 0.0
            ramp.color_ramp.elements[0].color = c1
            ramp.color_ramp.elements[1].position = 0.5
            ramp.color_ramp.elements[1].color = c2
            nt.links.new(wave.outputs["Fac"], ramp.inputs["Fac"])
            nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
            bsdf.inputs["Roughness"].default_value = rough
            bsdf.inputs["Metallic"].default_value = metal
            height_sock = wave.outputs["Fac"]

        else:
            # metal, plastic, rope, fabric
            noise = nt.nodes.new("ShaderNodeTexNoise")
            noise.inputs["Scale"].default_value = bump_scale
            noise.inputs["Detail"].default_value = 5.0
            noise.inputs["Roughness"].default_value = 0.58
            if kind == "rope":
                mapping.inputs["Scale"].default_value = (4.0, 4.0, 12.0)
            nt.links.new(mapping.outputs["Vector"], noise.inputs["Vector"])

            _, m_fac, m_a, m_b, m_out = _make_rgba_mix(nt)
            m_a.default_value = c1
            m_b.default_value = c2
            f_map = nt.nodes.new("ShaderNodeMapRange")
            f_map.inputs["From Min"].default_value = 0.30
            f_map.inputs["From Max"].default_value = 0.72
            f_map.inputs["To Min"].default_value = 0.0
            f_map.inputs["To Max"].default_value = 0.65
            nt.links.new(noise.outputs["Fac"], f_map.inputs["Value"])
            nt.links.new(f_map.outputs["Result"], m_fac)
            nt.links.new(m_out, bsdf.inputs["Base Color"])

            rmap = nt.nodes.new("ShaderNodeMapRange")
            rmap.inputs["To Min"].default_value = max(0.08, rough - 0.08)
            rmap.inputs["To Max"].default_value = min(0.96, rough + 0.08)
            nt.links.new(noise.outputs["Fac"], rmap.inputs["Value"])
            nt.links.new(rmap.outputs["Result"], bsdf.inputs["Roughness"])
            bsdf.inputs["Metallic"].default_value = metal
            height_sock = noise.outputs["Fac"]

        if bump_mm > 0.0:
            bump = nt.nodes.new("ShaderNodeBump")
            bump.inputs["Strength"].default_value = 0.85
            bump.inputs["Distance"].default_value = max(bump_mm, 0.04) * 0.001
            nt.links.new(height_sock, bump.inputs["Height"])
            nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    mat["_cww_built"] = True
    mat["mat_role"] = mat_role
    return mat


def assign_cww_material(obj: bpy.types.Object, mat_role: str) -> bpy.types.Material:
    mat = get_or_create_cww_material(mat_role)
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    preset = CWW_MATERIAL_PRESETS.get(mat_role, CWW_MATERIAL_PRESETS["mat_steel"])
    obj.color = srgb_tuple_to_lin_rgba(preset["srgb"], preset.get("alpha", 1.0))
    obj["mat_role"] = mat_role
    if preset.get("no_outline"):
        obj["noOutline"] = 1
    return mat


# ---------------------------------------------------------------------------
# Clean bmesh / Blender Primitive & Architectural Builders
# ---------------------------------------------------------------------------

def _finalize_bm_to_object(
    bm: bmesh.types.BMesh,
    name: str,
    mat_role: str,
    *,
    location: tuple[float, float, float] = (0.0, 0.0, 0.0),
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
    scale: tuple[float, float, float] = (1.0, 1.0, 1.0),
    smooth: bool = False,
    crease_deg: float = 35.0,
) -> bpy.types.Object:
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.normal_update()
    if smooth:
        thresh = math.radians(crease_deg)
        for face in bm.faces:
            face.smooth = True
        for edge in bm.edges:
            if len(edge.link_faces) == 2 and edge.calc_face_angle(0.0) > thresh:
                edge.smooth = False
    else:
        for face in bm.faces:
            face.smooth = False

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = location
    obj.rotation_euler = rot_euler
    obj.scale = scale
    assign_cww_material(obj, mat_role)
    return obj


def _apply_bevel_bm(bm: bmesh.types.BMesh, width: float, segments: int = 1) -> None:
    if width <= 1e-5 or not bm.edges:
        return
    edges = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > math.radians(28.0)]
    if not edges:
        return
    bmesh.ops.bevel(
        bm,
        geom=edges,
        offset=float(width),
        offset_type="OFFSET",
        segments=max(1, int(segments)),
        profile=0.5,
        affect="EDGES",
        clamp_overlap=True,
    )


def make_beveled_box(
    name: str,
    size_xyz: tuple[float, float, float],
    *,
    center: tuple[float, float, float] = (0.0, 0.0, 0.0),
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
    bevel: float = 0.010,
    bevel_segments: int = 1,
    mat_role: str = "mat_wood_deck",
    smooth: bool = False,
) -> bpy.types.Object:
    sx, sy, sz = (float(size_xyz[0]), float(size_xyz[1]), float(size_xyz[2]))
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=(sx, sy, sz), verts=bm.verts[:])
    eff_bevel = min(float(bevel), 0.28 * min(sx, sy, sz))
    _apply_bevel_bm(bm, eff_bevel, bevel_segments)
    return _finalize_bm_to_object(
        bm,
        name,
        mat_role,
        location=center,
        rot_euler=rot_euler,
        smooth=smooth,
    )


def make_cylinder(
    name: str,
    radius_bottom: float,
    radius_top: float,
    height: float,
    *,
    segments: int = 14,
    center: tuple[float, float, float] = (0.0, 0.0, 0.0),
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
    bevel: float = 0.006,
    mat_role: str = "mat_steel",
    smooth: bool = True,
) -> bpy.types.Object:
    rb = max(1e-4, float(radius_bottom))
    rt = max(1e-4, float(radius_top))
    h = max(1e-4, float(height))
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=max(5, int(segments)),
        radius1=rb,
        radius2=rt,
        depth=h,
    )
    eff_bevel = min(float(bevel), 0.25 * min(rb, rt, h))
    _apply_bevel_bm(bm, eff_bevel, 1)
    return _finalize_bm_to_object(
        bm,
        name,
        mat_role,
        location=center,
        rot_euler=rot_euler,
        smooth=smooth,
        crease_deg=35.0,
    )


def make_cone(
    name: str,
    radius: float,
    height: float,
    *,
    segments: int = 12,
    center: tuple[float, float, float] = (0.0, 0.0, 0.0),
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
    mat_role: str = "mat_steel",
    smooth: bool = True,
) -> bpy.types.Object:
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=True,
        segments=max(4, int(segments)),
        radius1=max(1e-4, float(radius)),
        radius2=0.0,
        depth=max(1e-4, float(height)),
    )
    return _finalize_bm_to_object(
        bm,
        name,
        mat_role,
        location=center,
        rot_euler=rot_euler,
        smooth=smooth,
        crease_deg=35.0,
    )


def make_uv_sphere(
    name: str,
    radius: float,
    *,
    segments: int = 14,
    rings: int = 9,
    center: tuple[float, float, float] = (0.0, 0.0, 0.0),
    scale: tuple[float, float, float] = (1.0, 1.0, 1.0),
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
    mat_role: str = "mat_steel",
    smooth: bool = True,
) -> bpy.types.Object:
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(
        bm,
        u_segments=max(6, int(segments)),
        v_segments=max(4, int(rings)),
        radius=max(1e-4, float(radius)),
    )
    if scale != (1.0, 1.0, 1.0):
        bmesh.ops.scale(bm, vec=scale, verts=bm.verts[:])
    return _finalize_bm_to_object(
        bm,
        name,
        mat_role,
        location=center,
        rot_euler=rot_euler,
        smooth=smooth,
        crease_deg=45.0,
    )


def make_torus(
    name: str,
    major_radius: float,
    minor_radius: float,
    *,
    major_seg: int = 16,
    minor_seg: int = 7,
    arc_rad: float = math.tau,
    center: tuple[float, float, float] = (0.0, 0.0, 0.0),
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
    mat_role: str = "mat_steel",
    smooth: bool = True,
) -> bpy.types.Object:
    """Builds a watertight torus (or capped arc torus) in the local XY plane around Z."""
    R = max(1e-4, float(major_radius))
    r = max(1e-4, float(minor_radius))
    n_maj = max(6, int(major_seg))
    n_min = max(4, int(minor_seg))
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
            x = (R + r * cp) * ct
            y = (R + r * cp) * st
            z = r * sp
            ring.append(bm.verts.new((x, y, z)))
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

    return _finalize_bm_to_object(
        bm,
        name,
        mat_role,
        location=center,
        rot_euler=rot_euler,
        smooth=smooth,
        crease_deg=45.0,
    )


def make_lathe(
    name: str,
    profile_rz: Sequence[tuple[float, float]],
    *,
    segments: int = 20,
    center: tuple[float, float, float] = (0.0, 0.0, 0.0),
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
    mat_role: str = "mat_rust_iron",
    smooth: bool = True,
) -> bpy.types.Object:
    """Revolves a `(radius, z)` profile around local +Z into a closed watertight solid."""
    n_seg = max(6, int(segments))
    bm = bmesh.new()
    pts = [(float(r), float(z)) for r, z in profile_rz]
    if len(pts) < 2:
        raise ValueError("make_lathe requires at least 2 (r, z) profile points")

    rings: list[list[bmesh.types.BMVert] | bmesh.types.BMVert] = []
    for r, z in pts:
        if r <= 1e-5:
            rings.append(bm.verts.new((0.0, 0.0, z)))
        else:
            ring = []
            for j in range(n_seg):
                a = (j / n_seg) * math.tau
                ring.append(bm.verts.new((r * math.cos(a), r * math.sin(a), z)))
            rings.append(ring)

    for i in range(len(rings) - 1):
        a, b = rings[i], rings[i + 1]
        if isinstance(a, bmesh.types.BMVert) and isinstance(b, list):
            for j in range(n_seg):
                jn = (j + 1) % n_seg
                bm.faces.new((a, b[j], b[jn]))
        elif isinstance(a, list) and isinstance(b, bmesh.types.BMVert):
            for j in range(n_seg):
                jn = (j + 1) % n_seg
                bm.faces.new((a[j], b, a[jn]))
        elif isinstance(a, list) and isinstance(b, list):
            for j in range(n_seg):
                jn = (j + 1) % n_seg
                bm.faces.new((a[j], b[j], b[jn], a[jn]))

    # Cap open top/bottom if profile starts/ends at r > 0
    if isinstance(rings[0], list):
        bm.faces.new(list(reversed(rings[0])))
    if isinstance(rings[-1], list):
        bm.faces.new(rings[-1])

    return _finalize_bm_to_object(
        bm,
        name,
        mat_role,
        location=center,
        rot_euler=rot_euler,
        smooth=smooth,
        crease_deg=35.0,
    )


def make_corrugated_sheet(
    name: str,
    width_x: float,
    height_z: float,
    thickness: float = 0.035,
    *,
    waves: int = 8,
    wave_amp: float = 0.025,
    center: tuple[float, float, float] = (0.0, 0.0, 0.0),
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
    mat_role: str = "mat_roof_blue",
) -> bpy.types.Object:
    """Builds a watertight solid corrugated metal sheet spanning X/Z with Y corrugations."""
    n_cols = max(8, int(waves) * 4)
    hx = 0.5 * float(width_x)
    hz = 0.5 * float(height_z)
    ht = 0.5 * float(thickness)
    bm = bmesh.new()

    front_top: list[bmesh.types.BMVert] = []
    front_bot: list[bmesh.types.BMVert] = []
    back_top: list[bmesh.types.BMVert] = []
    back_bot: list[bmesh.types.BMVert] = []

    for i in range(n_cols + 1):
        t = i / n_cols
        x = -hx + t * float(width_x)
        y = float(wave_amp) * math.sin(t * float(waves) * math.tau)
        front_top.append(bm.verts.new((x, y + ht, hz)))
        front_bot.append(bm.verts.new((x, y + ht, -hz)))
        back_top.append(bm.verts.new((x, y - ht, hz)))
        back_bot.append(bm.verts.new((x, y - ht, -hz)))

    for i in range(n_cols):
        bm.faces.new((front_bot[i], front_bot[i + 1], front_top[i + 1], front_top[i]))
        bm.faces.new((back_top[i], back_top[i + 1], back_bot[i + 1], back_bot[i]))
        bm.faces.new((front_top[i], front_top[i + 1], back_top[i + 1], back_top[i]))
        bm.faces.new((back_bot[i], back_bot[i + 1], front_bot[i + 1], front_bot[i]))

    bm.faces.new((back_bot[0], back_top[0], front_top[0], front_bot[0]))
    bm.faces.new((front_bot[-1], front_top[-1], back_top[-1], back_bot[-1]))

    return _finalize_bm_to_object(
        bm,
        name,
        mat_role,
        location=center,
        rot_euler=rot_euler,
        smooth=True,
        crease_deg=38.0,
    )


def make_pipe(
    name: str,
    points_xyz: Sequence[tuple[float, float, float]],
    radius: float,
    *,
    bevel_res: int = 5,
    mat_role: str = "mat_pipe_cyan",
    flange_ends: bool = False,
    flange_mat: str = "mat_brass",
) -> list[bpy.types.Object]:
    """Sweeps a smooth 3D tube via `bmu.swept_tube`, optionally adding end union collars."""
    pts = [(float(p[0]), float(p[1]), float(p[2]), float(radius)) for p in points_xyz]
    tube = bmu.swept_tube(name, pts, bevel_resolution=bevel_res)
    bm = bmesh.new()
    bm.from_mesh(tube.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.to_mesh(tube.data)
    bm.free()
    assign_cww_material(tube, mat_role)
    created = [tube]

    if flange_ends and len(points_xyz) >= 2:
        for idx, (a, b) in enumerate(((points_xyz[0], points_xyz[1]), (points_xyz[-1], points_xyz[-2]))):
            va = mathutils.Vector(a)
            vb = mathutils.Vector(b)
            tangent = (vb - va)
            if tangent.length > 1e-6:
                rot = tangent.normalized().to_track_quat("Z", "Y").to_euler()
                collar = make_cylinder(
                    f"{name}_flange_{idx}",
                    radius * 1.38,
                    radius * 1.38,
                    radius * 1.3,
                    segments=12,
                    center=(va.x, va.y, va.z),
                    rot_euler=(rot.x, rot.y, rot.z),
                    bevel=0.003,
                    mat_role=flange_mat,
                )
                created.append(collar)
    return created


def make_directed_object(
    builder_fn,
    name: str,
    start_xyz: tuple[float, float, float],
    end_xyz: tuple[float, float, float],
    *args,
    **kwargs,
) -> bpy.types.Object:
    """Creates an elongated object aligned from `start_xyz` to `end_xyz` along local +Z."""
    a = mathutils.Vector(start_xyz)
    b = mathutils.Vector(end_xyz)
    mid = 0.5 * (a + b)
    diff = b - a
    length = max(float(diff.length), 1e-4)
    rot = diff.normalized().to_track_quat("Z", "Y").to_euler()
    return builder_fn(
        name,
        *args,
        height=length,
        center=(mid.x, mid.y, mid.z),
        rot_euler=(rot.x, rot.y, rot.z),
        **kwargs,
    )


def make_plank_deck(
    name_prefix: str,
    width_x: float,
    depth_y: float,
    thickness_z: float,
    *,
    plank_count: int = 5,
    center: tuple[float, float, float] = (0.0, 0.0, 0.0),
    bevel: float = 0.008,
    gap: float = 0.014,
    mat_role: str = "mat_wood_deck",
) -> list[bpy.types.Object]:
    """Creates individual beveled planks with crisp gaps along Y."""
    objs: list[bpy.types.Object] = []
    n = max(1, int(plank_count))
    pw = (float(depth_y) - (n - 1) * float(gap)) / n
    for i in range(n):
        y = center[1] - 0.5 * depth_y + 0.5 * pw + i * (pw + gap)
        jitter = 0.003 if i % 2 == 0 else -0.003
        objs.append(
            make_beveled_box(
                f"{name_prefix}_plank_{i}",
                (width_x, pw, thickness_z),
                center=(center[0], y, center[2] + jitter * 0.5),
                bevel=bevel,
                mat_role=mat_role,
            )
        )
    return objs


def make_bolt_ring(
    name: str,
    center: tuple[float, float, float],
    ring_radius: float,
    count: int,
    *,
    bolt_r: float = 0.020,
    bolt_h: float = 0.018,
    axis: str = "Z",
    mat_role: str = "mat_dark_steel",
) -> bpy.types.Object:
    """Creates a ring of hex bolt heads merged into a single clean mesh."""
    bm = bmesh.new()
    cx, cy, cz = center
    for i in range(max(3, int(count))):
        a = (i / count) * math.tau
        if axis == "Z":
            bx, by, bz = cx + math.cos(a) * ring_radius, cy + math.sin(a) * ring_radius, cz
            rot = mathutils.Matrix.Identity(4)
        elif axis == "X":
            bx, by, bz = cx, cy + math.cos(a) * ring_radius, cz + math.sin(a) * ring_radius
            rot = mathutils.Matrix.Rotation(math.pi / 2, 4, "Y")
        else:
            bx, by, bz = cx + math.cos(a) * ring_radius, cy, cz + math.sin(a) * ring_radius
            rot = mathutils.Matrix.Rotation(math.pi / 2, 4, "X")
        sub = bmesh.new()
        bmesh.ops.create_cone(sub, cap_ends=True, cap_tris=False, segments=6, radius1=bolt_r, radius2=bolt_r * 0.9, depth=bolt_h)
        bmesh.ops.transform(sub, matrix=mathutils.Matrix.Translation((bx, by, bz)) @ rot, verts=sub.verts[:])
        tmp_mesh = bpy.data.meshes.new("_tmp_bolt")
        sub.to_mesh(tmp_mesh)
        sub.free()
        bm.from_mesh(tmp_mesh)
        bpy.data.meshes.remove(tmp_mesh)

    return _finalize_bm_to_object(bm, name, mat_role, smooth=False)


def add_standard_facility_base(
    collector: list[bpy.types.Object],
    *,
    prefix: str = "base",
) -> list[bpy.types.Object]:
    """Adds the detailed 1x1 facility pallet + steel rim + mounting plate + 3 wiring ports.

    Authored in Blender canonical coordinates (+Z up, +X front, +Y viewer-right) matching
    `addBase()` in `buildingModels.ts` (steel rim bottom at z=0.12, deck top z=0.34,
    mounting plate top z=0.395, front ports at x=+0.78).
    """
    objs: list[bpy.types.Object] = []
    # Beveled plank deck (5 planks spanning 1.48 x 1.48)
    objs.extend(
        make_plank_deck(
            f"{prefix}_deck",
            1.48,
            1.48,
            0.18,
            plank_count=5,
            center=(0.0, 0.0, 0.25),
            bevel=0.010,
            gap=0.016,
            mat_role="mat_wood_deck",
        )
    )
    # Dark steel perimeter rim (z from 0.12 to 0.18)
    for idx, (cx, cy, sx, sy) in enumerate((
        (0.72, 0.0, 0.10, 1.52),
        (-0.72, 0.0, 0.10, 1.52),
        (0.0, 0.72, 1.52, 0.10),
        (0.0, -0.72, 1.52, 0.10),
    )):
        objs.append(
            make_beveled_box(
                f"{prefix}_rim_{idx}",
                (sx, sy, 0.06),
                center=(cx, cy, 0.15),
                bevel=0.006,
                mat_role="mat_dark_steel",
            )
        )
    # Corner steel brackets + hex anchor bolts
    for sx in (-1, 1):
        for sy in (-1, 1):
            tag = f"{'p' if sx > 0 else 'n'}{'p' if sy > 0 else 'n'}"
            objs.append(
                make_beveled_box(
                    f"{prefix}_bracket_{tag}",
                    (0.22, 0.22, 0.042),
                    center=(sx * 0.66, sy * 0.66, 0.352),
                    bevel=0.005,
                    mat_role="mat_steel",
                )
            )
            objs.append(
                make_cylinder(
                    f"{prefix}_corner_bolt_{tag}",
                    0.052,
                    0.046,
                    0.058,
                    segments=6,
                    center=(sx * 0.66, sy * 0.66, 0.386),
                    bevel=0.0,
                    mat_role="mat_dark_steel",
                    smooth=False,
                )
            )
    # Rusty mounting plate (z = 0.345..0.395) with corner rivets
    objs.append(
        make_beveled_box(
            f"{prefix}_mount_plate",
            (0.92, 0.92, 0.05),
            center=(0.0, 0.0, 0.37),
            bevel=0.007,
            mat_role="mat_rust_iron",
        )
    )
    for sx in (-1, 1):
        for sy in (-1, 1):
            objs.append(
                make_cylinder(
                    f"{prefix}_plate_rivet_{sx}_{sy}",
                    0.028,
                    0.024,
                    0.024,
                    segments=6,
                    center=(sx * 0.40, sy * 0.40, 0.40),
                    bevel=0.0,
                    mat_role="mat_steel",
                    smooth=False,
                )
            )
    # 3 colored wiring ports on +X front face (Blender +Y = Three.js +X)
    for y_pos, role, pname in (
        (-0.42, "mat_port_red", "port_red"),
        (0.0, "mat_port_blue", "port_blue"),
        (0.42, "mat_port_yellow", "port_yellow"),
    ):
        objs.append(
            make_beveled_box(
                f"{prefix}_{pname}_housing",
                (0.11, 0.19, 0.16),
                center=(0.75, y_pos, 0.40),
                bevel=0.008,
                mat_role="mat_dark_steel",
            )
        )
        objs.append(
            make_beveled_box(
                f"{prefix}_{pname}",
                (0.10, 0.14, 0.12),
                center=(0.79, y_pos, 0.40),
                bevel=0.006,
                mat_role=role,
            )
        )

    collector.extend(objs)
    return objs


def join_objects(name: str, objs: Sequence[bpy.types.Object], *, mat_role: str | None = None) -> bpy.types.Object | None:
    """Joins `objs` into a single mesh object preserving multi-material slots (or assigning `mat_role`)."""
    valid = [o for o in objs if o is not None and o.type == "MESH" and len(o.data.polygons) > 0]
    if not valid:
        return None
    if bpy.context.active_object and bpy.context.active_object.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    for o in bpy.data.objects:
        o.select_set(False)
    for o in valid:
        o.hide_viewport = False
        o.select_set(True)
    bpy.context.view_layer.objects.active = valid[0]
    if len(valid) > 1:
        bpy.ops.object.join()
    merged = bpy.context.view_layer.objects.active
    merged.name = name
    merged.data.name = name
    if mat_role is not None:
        assign_cww_material(merged, mat_role)
    merged.data.update()
    return merged


# ---------------------------------------------------------------------------
# UV Packing + Cycles 4-Channel PBR Bake + 8-bit Quantized Web/MuJoCo PNGs
# ---------------------------------------------------------------------------

def _save_image_optimized(
    img: bpy.types.Image,
    dst_path: str,
    *,
    file_format: str = "PNG",
    color_mode: str = "RGB",
    compression: int = 100,
    quality: int = 88,
) -> None:
    """Writes `img` via `save_render` under `Raw`/`None` view transform with exact format/compression."""
    scene = bpy.context.scene
    imset = scene.render.image_settings
    prev_fmt = imset.file_format
    prev_mode = imset.color_mode
    prev_depth = imset.color_depth
    prev_comp = imset.compression
    prev_qual = imset.quality
    prev_vt = scene.view_settings.view_transform
    prev_look = scene.view_settings.look
    try:
        scene.view_settings.view_transform = "Raw"
        scene.view_settings.look = "None"
        imset.file_format = file_format
        imset.color_mode = color_mode
        imset.color_depth = "8"
        if file_format == "PNG":
            imset.compression = int(compression)
        elif file_format == "JPEG":
            imset.quality = int(quality)
        img.save_render(os.path.abspath(dst_path), scene=scene)
    finally:
        scene.view_settings.view_transform = prev_vt
        scene.view_settings.look = prev_look
        imset.file_format = prev_fmt
        imset.color_mode = prev_mode
        imset.color_depth = prev_depth
        imset.compression = prev_comp
        imset.quality = prev_qual


def _infer_pbr_role(png_path: str, role: str | None = None) -> str:
    if role:
        return role.lower()
    lower = os.path.basename(png_path).lower()
    if lower.endswith("_basecolor.png"):
        return "basecolor"
    if lower.endswith("_roughness.png"):
        return "roughness"
    if lower.endswith("_metallic.png"):
        return "metallic"
    if lower.endswith("_normal.png"):
        return "normal"
    return "other"


def _recompress_png(png_path: str, *, color_mode: str = "RGB", role: str | None = None) -> None:
    """Recompresses a baked PBR PNG using Pillow quantization when available, with Blender fallback."""
    effective_role = _infer_pbr_role(png_path, role)
    try:
        from PIL import Image
    except ImportError:
        Image = None  # type: ignore[assignment]

    if Image is not None:
        abs_path = os.path.abspath(png_path)
        if effective_role == "basecolor":
            with Image.open(abs_path) as src:
                rgb = src.convert("RGB")
            quantized = rgb.quantize(
                colors=256,
                method=Image.Quantize.MEDIANCUT,
                dither=Image.Dither.NONE,
            )
            quantized.save(abs_path, optimize=True)
            return
        if effective_role in ("roughness", "metallic"):
            with Image.open(abs_path) as src:
                gray = src.convert("L")
            quantized_l = gray.point(lambda v: (v // 4) * 4)
            quantized_l.save(abs_path, optimize=True)
            return
        with Image.open(abs_path) as src:
            out_img = src.convert("L") if color_mode == "BW" else src.convert("RGB")
        out_img.save(abs_path, optimize=True)
        return

    if bpy is None:
        raise RuntimeError("Neither Pillow (PIL) nor Blender (bpy) is available to recompress PNGs")

    img = bpy.data.images.load(os.path.abspath(png_path), check_existing=False)
    try:
        _save_image_optimized(
            img,
            png_path,
            file_format="PNG",
            color_mode=color_mode,
            compression=100,
        )
    finally:
        bpy.data.images.remove(img)


def _downscale_and_save_image(src_png: str, dst_path: str, target_res: int, *, jpeg_quality: int = 88) -> None:
    """Resizes `src_png` using Blender's Image API and writes JPEG (`.jpg`/`.jpeg`) or 8-bit PNG."""
    img = bpy.data.images.load(src_png, check_existing=False)
    try:
        if img.size[0] != target_res or img.size[1] != target_res:
            img.scale(int(target_res), int(target_res))
        ext = os.path.splitext(dst_path)[1].lower()
        if ext in (".jpg", ".jpeg"):
            _save_image_optimized(
                img,
                dst_path,
                file_format="JPEG",
                color_mode="RGB",
                quality=jpeg_quality,
            )
        else:
            _save_image_optimized(
                img,
                dst_path,
                file_format="PNG",
                color_mode="RGB",
                compression=100,
            )
    finally:
        bpy.data.images.remove(img)


def pack_and_bake_cww_pbr(
    asset_id: str,
    opaque_vis_objs: Sequence[bpy.types.Object],
    all_vis_objs: Sequence[bpy.types.Object],
    mj_textures_dir: str,
    web_basecolor_path: str,
    *,
    mj_res: int = 512,
    web_res: int = 256,
    samples: int = 8,
) -> dict[str, str]:
    """Unwraps `all_vis_objs` into 1 shared [0,1]^2 UV atlas and bakes 4 PBR maps for `opaque_vis_objs`.

    Returns dict with keys `'basecolor'`, `'roughness'`, `'metallic'`, `'normal'`, `'web_basecolor'`.
    """
    os.makedirs(mj_textures_dir, exist_ok=True)
    os.makedirs(os.path.dirname(os.path.abspath(web_basecolor_path)), exist_ok=True)

    # Smart-project each mesh individually (avoids `pack_shared_uv_atlas` running
    # conformal unwrap on closed primitives without seams), then multi-object pack.
    valid_all = [o for o in all_vis_objs if o is not None and o.type == "MESH" and len(o.data.polygons) > 0]
    for o in valid_all:
        bmu.smart_uv_project([o], angle_limit_deg=66.0, island_margin=0.008)

    if valid_all:
        if bpy.context.active_object and bpy.context.active_object.mode != "OBJECT":
            bpy.ops.object.mode_set(mode="OBJECT")
        for o in bpy.data.objects:
            o.select_set(False)
        for o in valid_all:
            o.hide_viewport = False
            o.select_set(True)
        bpy.context.view_layer.objects.active = valid_all[0]
        prev_uv_sync = bpy.context.scene.tool_settings.use_uv_select_sync
        bpy.context.scene.tool_settings.use_uv_select_sync = True
        try:
            bpy.ops.object.mode_set(mode="EDIT")
            bpy.ops.mesh.select_mode(type="FACE")
            bpy.ops.mesh.reveal()
            bpy.ops.mesh.select_all(action="SELECT")
            try:
                bpy.ops.uv.average_islands_scale()
            except RuntimeError:
                pass
            bpy.ops.uv.pack_islands(
                rotate=True,
                rotate_method="CARDINAL",
                scale=True,
                margin=0.008,
            )
            bpy.ops.object.mode_set(mode="OBJECT")
        finally:
            bpy.context.scene.tool_settings.use_uv_select_sync = prev_uv_sync
        for o in bpy.data.objects:
            o.select_set(False)

    valid_opaque = [o for o in opaque_vis_objs if o is not None and o.type == "MESH" and len(o.data.polygons) > 0]
    if not valid_opaque:
        raise ValueError(f"pack_and_bake_cww_pbr({asset_id}): no valid opaque visual objects to bake")

    # Configure PNG 8-bit RGBA/RGB compression in Blender render settings
    scene = bpy.context.scene
    prev_depth = scene.render.image_settings.color_depth
    prev_comp = scene.render.image_settings.compression
    scene.render.image_settings.color_depth = "8"
    scene.render.image_settings.compression = 90
    try:
        baked = bmu.bake_pbr_maps(
            mj_textures_dir,
            material_groups={asset_id: valid_opaque},
            resolution=int(mj_res),
            samples=max(1, int(samples)),
        )
    finally:
        scene.render.image_settings.color_depth = prev_depth
        scene.render.image_settings.compression = prev_comp

    paths = baked[asset_id]
    # Recompress all 4 MuJoCo PBR maps with level-100 PNG compression;
    # store single-channel grayscale ('BW') for scalar roughness/metallic maps.
    _recompress_png(paths["basecolor"], color_mode="RGB", role="basecolor")
    _recompress_png(paths["normal"], color_mode="RGB", role="normal")
    _recompress_png(paths["roughness"], color_mode="BW", role="roughness")
    _recompress_png(paths["metallic"], color_mode="BW", role="metallic")
    _downscale_and_save_image(paths["basecolor"], web_basecolor_path, int(web_res), jpeg_quality=88)
    paths["web_basecolor"] = os.path.abspath(web_basecolor_path)
    return paths
