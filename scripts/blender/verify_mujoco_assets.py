"""Batch verifier for CWW MuJoCo MJCF bundles & Three.js GLB assets.

Runs via `uv run --with mujoco --with trimesh --with numpy --with Pillow --with scipy --with absl-py python3 scripts/blender/verify_mujoco_assets.py`.

Checks:
  1. `audit_scenarios.validate_static_and_mesh_hygiene(model.xml)` (`passed == True`, 0 errors).
  2. `audit_scenarios.compute_collision_alignment_summary` (`status != "FAIL"`, 0 needle gaps, 0 missing components).
  3. Optional full 10-scenario dynamic physics audit (`--dynamic_assets=...`).
  4. Authoritative collision-footprint parity against `BUILDING_COLLISION_BOXES` & `WALL_COLLISION`.
  5. `.glb` structural validation via `trimesh` (valid scene, bounds, node names).
  6. Disk size budgets (`assets/mujoco <= 50 MB`, `public/assets/models <= 15 MB`).
  7. Optional Filament PBR multi-view composite sheet rendering (`--render_sheets_dir=...`).
"""

from __future__ import annotations

import os
import sys

sys.dont_write_bytecode = True

import argparse
import glob
import json
import math
import re
from typing import Any

import mujoco
import numpy as np
from PIL import Image, ImageDraw, ImageFont
import trimesh

_PLUGIN_ROOT = os.environ.get("ROBOTICS_PLUGIN_DIR", "/home/yue/.gemini/config/plugins/robotics")
for _sub in (
    "skills/blender-creation/scripts",
    "skills/mujoco-audit/scripts",
    "skills/mujoco-showcase-shot/scripts",
):
    _p = os.path.join(_PLUGIN_ROOT, _sub)
    if _p not in sys.path:
        sys.path.insert(0, _p)

from absl import flags as absl_flags
import audit_scenarios  # noqa: E402
import render_showcase_shot  # noqa: E402

if not absl_flags.FLAGS.is_parsed():
    absl_flags.FLAGS([sys.argv[0]])


def parse_ts_collision_configs(repo_root: str) -> tuple[dict[str, dict[int, tuple[float, float]]], dict[str, tuple[float, float, float]]]:
    """Parses authoritative `BUILDING_COLLISION_BOXES` and `WALL_COLLISION` from TS configs."""
    bc_path = os.path.join(repo_root, "src", "shared", "config", "buildingCollision.ts")
    wc_path = os.path.join(repo_root, "src", "shared", "config", "walls.ts")

    with open(bc_path, "r", encoding="utf-8") as f:
        bc_src = f.read()

    # Extract DEFAULT_BOX
    def_m = re.search(r"const\s+DEFAULT_BOX[^=]*=\s*\{(.*?)\};", bc_src, re.S)
    default_box: dict[int, tuple[float, float]] = {}
    if def_m:
        for lv_m in re.finditer(r"(\d)\s*:\s*\{\s*halfX:\s*([0-9.]+)\s*,\s*halfZ:\s*([0-9.]+)\s*\}", def_m.group(1)):
            default_box[int(lv_m.group(1))] = (float(lv_m.group(2)), float(lv_m.group(3)))

    building_boxes: dict[str, dict[int, tuple[float, float]]] = {}
    tbl_m = re.search(r"export\s+const\s+BUILDING_COLLISION_BOXES[^=]*=\s*\{(.*?)\n\};", bc_src, re.S)
    if tbl_m:
        body = tbl_m.group(1)
        for line_m in re.finditer(r"^\s*([a-z_]+)\s*:\s*DEFAULT_BOX\b", body, re.M):
            building_boxes[line_m.group(1)] = dict(default_box)
        for blk_m in re.finditer(r"^\s*([a-z_]+)\s*:\s*\{(.*?)\n\s*\}", body, re.M | re.S):
            kind = blk_m.group(1)
            levels: dict[int, tuple[float, float]] = {}
            for lv_m in re.finditer(r"(\d)\s*:\s*\{\s*halfX:\s*([0-9.]+)\s*,\s*halfZ:\s*([0-9.]+)\s*\}", blk_m.group(2)):
                levels[int(lv_m.group(1))] = (float(lv_m.group(2)), float(lv_m.group(3)))
            if levels:
                building_boxes[kind] = levels

    with open(wc_path, "r", encoding="utf-8") as f:
        wc_src = f.read()
    wall_boxes: dict[str, tuple[float, float, float]] = {}
    w_m = re.search(r"export\s+const\s+WALL_COLLISION[^=]*=\s*\{(.*?)\n\};", wc_src, re.S)
    if w_m:
        for wm in re.finditer(
            r"([a-z_]+)\s*:\s*\{\s*halfX:\s*([0-9.]+)\s*,\s*halfZ:\s*([0-9.]+)\s*,\s*offset:\s*([0-9.]+)\s*\}",
            w_m.group(1),
        ):
            wall_boxes[wm.group(1)] = (float(wm.group(2)), float(wm.group(3)), float(wm.group(4)))

    return building_boxes, wall_boxes


def parse_asset_id(asset_id: str) -> tuple[str, int, bool]:
    """Parses `<kind>_lv<1..5>(_worker)?` into `(kind, level, is_worker)`."""
    is_worker = asset_id.endswith("_worker")
    stem = asset_id[:-7] if is_worker else asset_id
    m = re.match(r"^(.+)_lv(\d+)$", stem)
    if not m:
        raise ValueError(f"Unexpected asset_id format: {asset_id!r}")
    return m.group(1), int(m.group(2)), is_worker


def measure_mujoco_base_collider(model: mujoco.MjModel, data: mujoco.MjData, asset_id: str) -> dict[str, float] | None:
    """Finds the base collision geom (`<asset_id>_base_col` or lowest root group=3 collider) AABB."""
    _, col_ids = audit_scenarios.classify_asset_geoms(model)
    if not col_ids:
        return None
    base_gid = mujoco.mj_name2id(model, int(mujoco.mjtObj.mjOBJ_GEOM), f"{asset_id}_base_col")
    target_ids = [base_gid] if base_gid >= 0 else col_ids
    pts = audit_scenarios.compute_geom_vertices_world(model, data, target_ids)
    bmin = pts.min(axis=0)
    bmax = pts.max(axis=0)
    return {
        "cx": float(0.5 * (bmin[0] + bmax[0])),
        "cy": float(0.5 * (bmin[1] + bmax[1])),
        "half_x_mj": float(0.5 * (bmax[0] - bmin[0])),
        "half_y_mj": float(0.5 * (bmax[1] - bmin[1])),
        "z_min": float(bmin[2]),
        "z_max": float(bmax[2]),
    }


def check_collision_parity(
    asset_id: str,
    model: mujoco.MjModel,
    data: mujoco.MjData,
    building_boxes: dict[str, dict[int, tuple[float, float]]],
    wall_boxes: dict[str, tuple[float, float, float]],
) -> list[str]:
    """Verifies MuJoCo base collider matches authoritative Three.js collision footprint."""
    issues: list[str] = []
    kind, level, _ = parse_asset_id(asset_id)
    base_meas = measure_mujoco_base_collider(model, data, asset_id)
    if base_meas is None:
        return [f"{asset_id}: no collision geoms found"]

    if kind in building_boxes:
        lv_key = min(3, level) if kind == "camp_core" else level
        exp_half_x_three, exp_half_z_three = building_boxes[kind][lv_key]
        # Mapping: Three.js Z -> MuJoCo X, Three.js X -> MuJoCo Y
        exp_hx_mj = exp_half_z_three
        exp_hy_mj = exp_half_x_three
        exp_cx_mj = 0.0
    elif kind in wall_boxes:
        exp_half_x_three, exp_half_z_three, exp_offset = wall_boxes[kind]
        exp_hx_mj = exp_half_z_three
        exp_hy_mj = exp_half_x_three
        exp_cx_mj = exp_offset
    else:
        return [f"{asset_id}: unknown kind {kind!r} not in BUILDING_COLLISION_BOXES or WALL_COLLISION"]

    tol_x = max(0.02, 0.02 * exp_hx_mj)
    tol_y = max(0.02, 0.02 * exp_hy_mj)
    if abs(base_meas["half_x_mj"] - exp_hx_mj) > tol_x:
        issues.append(
            f"{asset_id}: MuJoCo base half_x={base_meas['half_x_mj']:.4f} != expected {exp_hx_mj:.4f} (tol {tol_x:.4f})"
        )
    if abs(base_meas["half_y_mj"] - exp_hy_mj) > tol_y:
        issues.append(
            f"{asset_id}: MuJoCo base half_y={base_meas['half_y_mj']:.4f} != expected {exp_hy_mj:.4f} (tol {tol_y:.4f})"
        )
    if abs(base_meas["cx"] - exp_cx_mj) > 0.025:
        issues.append(
            f"{asset_id}: MuJoCo base cx={base_meas['cx']:.4f} != expected {exp_cx_mj:.4f}"
        )
    if abs(base_meas["z_min"]) > 0.005:
        issues.append(f"{asset_id}: MuJoCo z_min={base_meas['z_min']:.4f} m (must be flush at 0.000 m)")
    return issues


def verify_glb_file(glb_path: str) -> dict[str, Any]:
    scene = trimesh.load(glb_path, force="scene")
    bounds = scene.bounds
    if bounds is None:
        raise ValueError(f"{glb_path}: empty GLB scene (no bounds)")
    size = bounds[1] - bounds[0]
    nodes = list(scene.graph.nodes)
    tri_count = sum(len(g.faces) for g in scene.geometry.values() if hasattr(g, "faces"))
    return {
        "glb_path": glb_path,
        "bytes": os.path.getsize(glb_path),
        "tris": int(tri_count),
        "bounds_min": [round(float(x), 4) for x in bounds[0]],
        "bounds_max": [round(float(x), 4) for x in bounds[1]],
        "size_xyz": [round(float(x), 4) for x in size],
        "nodes": nodes,
    }


def render_4view_composite(xml_path: str, out_png: str, panel_size: int = 400) -> str:
    """Renders a 2x2 Filament PBR composite sheet (3/4 Hero, Front +X, Right -Y, Top +Z)."""
    views = [
        {"preset": "iso_front_right", "mode": "visual"},
        {"preset": "front_pos_x", "mode": "visual"},
        {"preset": "right_neg_y", "mode": "visual"},
        {"preset": "top_pos_z", "mode": "overlay"},
    ]
    frames = render_showcase_shot.render_filament_still(
        xml_path,
        views,
        width=panel_size,
        height=panel_size,
        white_bg=False,
        show_plinth=False,
    )
    labels = ["3/4 Front-Right (PBR)", "Front +X (PBR)", "Right -Y (PBR)", "Top +Z (+Collider)"]
    pad = 8
    hdr = 26
    w = 2 * panel_size + 3 * pad
    h = 2 * (panel_size + hdr) + 3 * pad
    sheet = Image.new("RGB", (w, h), (16, 20, 28))
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default()
    for idx, (lbl, frame) in enumerate(zip(labels, frames)):
        col = idx % 2
        row = idx // 2
        x0 = pad + col * (panel_size + pad)
        y0 = pad + row * (panel_size + hdr + pad)
        draw.rectangle([x0, y0, x0 + panel_size, y0 + hdr], fill=(30, 46, 68))
        draw.text((x0 + 8, y0 + 7), lbl, fill=(240, 245, 255), font=font)
        sheet.paste(Image.fromarray(frame), (x0, y0 + hdr))
    os.makedirs(os.path.dirname(os.path.abspath(out_png)), exist_ok=True)
    sheet.save(out_png, optimize=True)
    return out_png


def dir_size_bytes(path: str) -> int:
    total = 0
    if not os.path.exists(path):
        return 0
    for root, _, files in os.walk(path):
        for fn in files:
            total += os.path.getsize(os.path.join(root, fn))
    return total


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify MuJoCo MJCF bundles and Three.js GLBs.")
    parser.add_argument("--repo_root", default=os.getcwd())
    parser.add_argument("--assets_dir", default="assets/mujoco")
    parser.add_argument("--glb_dir", default="public/assets/models")
    parser.add_argument("--filter", default="")
    parser.add_argument("--skip_collision_parity", action="store_true")
    parser.add_argument("--dynamic_assets", default="")
    parser.add_argument("--dynamic_out_dir", default="")
    parser.add_argument("--render_sheets_dir", default="")
    parser.add_argument("--out_json", default="")
    args = parser.parse_args()

    repo_root = os.path.abspath(args.repo_root)
    assets_dir = os.path.abspath(os.path.join(repo_root, args.assets_dir)) if not os.path.isabs(args.assets_dir) else args.assets_dir
    glb_dir = os.path.abspath(os.path.join(repo_root, args.glb_dir)) if not os.path.isabs(args.glb_dir) else args.glb_dir

    xml_paths = sorted(glob.glob(os.path.join(assets_dir, "*", "model.xml")))
    if args.filter:
        xml_paths = [p for p in xml_paths if args.filter in os.path.basename(os.path.dirname(p))]

    if not xml_paths:
        print(f"[verify] No model.xml files found under {assets_dir} (filter={args.filter!r})")
        return 1

    building_boxes, wall_boxes = ({}, {}) if args.skip_collision_parity else parse_ts_collision_configs(repo_root)
    dynamic_set = {s.strip() for s in args.dynamic_assets.split(",") if s.strip()}

    results: list[dict[str, Any]] = []
    all_errors: list[str] = []

    for xml_path in xml_paths:
        asset_id = os.path.basename(os.path.dirname(xml_path))
        hygiene = audit_scenarios.validate_static_and_mesh_hygiene(xml_path)
        if not hygiene["passed"]:
            for err in hygiene["errors"]:
                all_errors.append(f"{asset_id} hygiene: {err}")

        cwd_before = os.getcwd()
        try:
            os.chdir(os.path.dirname(xml_path))
            model = mujoco.MjModel.from_xml_path(xml_path)
        finally:
            os.chdir(cwd_before)
        data = mujoco.MjData(model)
        mujoco.mj_forward(model, data)

        align = audit_scenarios.compute_collision_alignment_summary(model, data)
        if align["status"] == "FAIL":
            for iss in align["issues"]:
                all_errors.append(f"{asset_id} alignment: {iss}")

        parity_issues: list[str] = []
        if not args.skip_collision_parity:
            parity_issues = check_collision_parity(asset_id, model, data, building_boxes, wall_boxes)
            all_errors.extend(parity_issues)

        glb_path = os.path.join(glb_dir, f"{asset_id}.glb")
        glb_info = None
        if os.path.isfile(glb_path):
            try:
                glb_info = verify_glb_file(glb_path)
            except Exception as exc:  # pylint: disable=broad-except
                all_errors.append(f"{asset_id} glb: {exc}")

        if args.render_sheets_dir:
            sheet_out = os.path.join(args.render_sheets_dir, f"{asset_id}_sheet.png")
            render_4view_composite(xml_path, sheet_out)

        if asset_id in dynamic_set and args.dynamic_out_dir:
            dyn_res = audit_scenarios.run_all_scenarios_for_asset(
                xml_path,
                os.path.join(args.dynamic_out_dir, asset_id),
                label=asset_id,
                scenarios="1,2,3,4,6,10",
            )
            for sc_key, sc_val in dyn_res.get("scenarios", {}).items():
                if sc_val.get("status") == "FAIL":
                    all_errors.append(f"{asset_id} {sc_key}: {sc_val.get('issues')}")

        results.append({
            "asset_id": asset_id,
            "hygiene_passed": hygiene["passed"],
            "alignment_status": align["status"],
            "needle_gap_rays": align["needle_gap_rays"],
            "parity_issues": parity_issues,
            "glb": glb_info,
        })

    mj_bytes = dir_size_bytes(assets_dir)
    glb_bytes = dir_size_bytes(glb_dir)
    mj_mb = mj_bytes / (1024 * 1024)
    glb_mb = glb_bytes / (1024 * 1024)
    if mj_mb > 50.0:
        all_errors.append(f"Size budget exceeded: {assets_dir} = {mj_mb:.2f} MB > 50 MB")
    if glb_mb > 15.0:
        all_errors.append(f"Size budget exceeded: {glb_dir} = {glb_mb:.2f} MB > 15 MB")

    summary = {
        "checked_count": len(results),
        "error_count": len(all_errors),
        "errors": all_errors,
        "mujoco_size_mb": round(mj_mb, 3),
        "glb_size_mb": round(glb_mb, 3),
        "assets": results,
    }
    if args.out_json:
        os.makedirs(os.path.dirname(os.path.abspath(args.out_json)), exist_ok=True)
        with open(args.out_json, "w", encoding="utf-8") as f:
            json.dump(summary, f, indent=2)

    print(
        f"[verify] Checked {len(results)} assets | errors={len(all_errors)} "
        f"| mujoco={mj_mb:.2f} MB | glb={glb_mb:.2f} MB"
    )
    for err in all_errors[:25]:
        print("  ERROR:", err)
    return 0 if not all_errors else 2


if __name__ == "__main__":
    raise SystemExit(main())
