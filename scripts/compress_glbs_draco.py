"""Batch silhouette-preserving decimation + Draco mesh compression + WebP texture encoding
for all 74 production GLBs listed in `public/assets/models/manifest.json`.
Idempotent: skips GLBs that already carry `KHR_draco_mesh_compression` unless `--force` is passed.
"""

from __future__ import annotations

import json
import os
import struct
import sys

import bpy

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
MODELS_DIR = os.path.join(ROOT, "public", "assets", "models")
MANIFEST_PATH = os.path.join(MODELS_DIR, "manifest.json")
WALL_PREFIXES = ("scrap_seawall_", "barrel_wall_", "armored_wall_", "water_boom_")


def is_already_draco(glb_path: str) -> bool:
    with open(glb_path, "rb") as f:
        raw = f.read(24)
        if len(raw) < 20:
            return False
        magic, _ver, _total = struct.unpack("<III", raw[:12])
        if magic != 0x46546C67:
            return False
        json_len, chunk_type = struct.unpack("<II", raw[12:20])
        if chunk_type != 0x4E4F534A:
            return False
        f.seek(20)
        gltf = json.loads(f.read(json_len).decode("utf-8").rstrip("\x00 "))
    return "KHR_draco_mesh_compression" in gltf.get("extensionsUsed", [])


def count_scene_tris() -> int:
    total = 0
    for obj in bpy.data.objects:
        if obj.type != "MESH" or obj.data is None:
            continue
        obj.data.calc_loop_triangles()
        total += len(obj.data.loop_triangles)
    return total


def compress_one(glb_path: str, *, force: bool) -> dict[str, int | str | bool]:
    before_bytes = os.path.getsize(glb_path)
    if not force and is_already_draco(glb_path):
        return {
            "file": os.path.basename(glb_path),
            "before_bytes": before_bytes,
            "after_bytes": before_bytes,
            "before_tris": 0,
            "after_tris": 0,
            "skipped": True,
        }

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=glb_path)
    before_tris = count_scene_tris()

    fname = os.path.basename(glb_path)
    target_ratio = 0.50 if fname.startswith(WALL_PREFIXES) else 0.52

    for obj in list(bpy.data.objects):
        if obj.type != "MESH" or obj.data is None:
            continue
        obj.data.calc_loop_triangles()
        if len(obj.data.loop_triangles) > 180:
            mod = obj.modifiers.new("Decimate", "DECIMATE")
            mod.decimate_type = "COLLAPSE"
            mod.ratio = target_ratio
            mod.use_collapse_triangulate = True
            mod.delimit = {"MATERIAL", "UV", "SHARP"}
            bpy.context.view_layer.objects.active = obj
            bpy.ops.object.modifier_apply(modifier=mod.name)

    after_tris = count_scene_tris()
    tmp_path = f"{glb_path}.tmp.glb"
    bpy.ops.export_scene.gltf(
        filepath=tmp_path,
        export_format="GLB",
        export_yup=True,
        export_extras=True,
        export_materials="EXPORT",
        export_image_format="WEBP",
        export_image_quality=72,
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=6,
        export_draco_position_quantization=12,
        export_draco_normal_quantization=8,
        export_draco_texcoord_quantization=10,
        export_tangents=False,
        export_normals=True,
        export_texcoords=True,
    )
    os.replace(tmp_path, glb_path)
    after_bytes = os.path.getsize(glb_path)
    return {
        "file": fname,
        "before_bytes": before_bytes,
        "after_bytes": after_bytes,
        "before_tris": before_tris,
        "after_tris": after_tris,
        "skipped": False,
    }


def main() -> None:
    args = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    force = "--force" in args

    with open(MANIFEST_PATH, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    rel_paths = sorted(set(manifest.get("models", {}).values()))
    results = []
    for rel in rel_paths:
        glb_path = os.path.abspath(os.path.join(MODELS_DIR, rel))
        res = compress_one(glb_path, force=force)
        results.append(res)

    tot_before = sum(int(r["before_bytes"]) for r in results)
    tot_after = sum(int(r["after_bytes"]) for r in results)
    tot_tris_before = sum(int(r["before_tris"]) for r in results)
    tot_tris_after = sum(int(r["after_tris"]) for r in results)
    saved_pct = (1.0 - tot_after / tot_before) * 100.0 if tot_before else 0.0
    print(
        f"[compress_glbs_draco] processed={len(results)} "
        f"bytes={tot_before / 1048576:.2f}MB->{tot_after / 1048576:.2f}MB (-{saved_pct:.1f}%) "
        f"tris={tot_tris_before}->{tot_tris_after}"
    )
    top5 = sorted(results, key=lambda r: int(r["after_bytes"]), reverse=True)[:5]
    for r in top5:
        print(
            f"  top: {r['file']} {int(r['before_bytes']) / 1024:.1f}KB->{int(r['after_bytes']) / 1024:.1f}KB "
            f"(tris {r['before_tris']}->{r['after_tris']})"
        )


if __name__ == "__main__":
    main()
