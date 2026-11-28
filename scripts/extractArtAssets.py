#!/usr/bin/env python3
"""
Extracts hero art, character portraits, and transparent comic-cel icons from
captured Gemini shared conversation lightbox screenshots into public/art/.
"""
from collections import deque
from pathlib import Path
import numpy as np
from PIL import Image

SRC_DIR = Path(
    "/home/yue/.gemini/antigravity/brain/e723f811-8675-462b-9c4a-d4173960e4bf/browser_sandbox/screenshots"
)
OUT_ROOT = Path("/home/yue/桌面/CWW/public/art")
ICONS_DIR = OUT_ROOT / "icons"
CHARS_DIR = OUT_ROOT / "chars"


def border_flood_matting(img_rgb: Image.Image, tol: float = 28.0) -> Image.Image:
    """
    Border-seeded BFS flood fill to strip uniform card background cleanly
    without eroding white highlights or salt crystals sealed inside black ink lines.
    """
    arr = np.array(img_rgb.convert("RGB"), dtype=np.float32)
    h, w, _ = arr.shape

    # Sample median color along 3px outer border ring
    border_pixels = np.concatenate(
        [
            arr[:3, :, :].reshape(-1, 3),
            arr[-3:, :, :].reshape(-1, 3),
            arr[:, :3, :].reshape(-1, 3),
            arr[:, -3:, :].reshape(-1, 3),
        ],
        axis=0,
    )
    bg = np.median(border_pixels, axis=0)

    dist = np.linalg.norm(arr - bg, axis=2)
    visited = np.zeros((h, w), dtype=bool)
    q: deque[tuple[int, int]] = deque()

    def try_push(y: int, x: int) -> None:
        if 0 <= y < h and 0 <= x < w and not visited[y, x] and dist[y, x] < tol:
            visited[y, x] = True
            q.append((y, x))

    for x in range(w):
        try_push(0, x)
        try_push(h - 1, x)
    for y in range(h):
        try_push(y, 0)
        try_push(y, w - 1)

    while q:
        cy, cx = q.popleft()
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            try_push(cy + dy, cx + dx)

    rgba = np.dstack([arr.astype(np.uint8), np.full((h, w), 255, dtype=np.uint8)])
    rgba[visited, 3] = 0

    # Soft 1px feather on foreground pixels touching transparent background
    fg_mask = ~visited
    bg_up = np.roll(visited, 1, axis=0)
    bg_dn = np.roll(visited, -1, axis=0)
    bg_lf = np.roll(visited, 1, axis=1)
    bg_rt = np.roll(visited, -1, axis=1)
    edge = fg_mask & (bg_up | bg_dn | bg_lf | bg_rt)
    edge_dist = np.clip((dist - tol * 0.65) / (tol * 0.75), 0.2, 1.0)
    rgba[edge, 3] = (edge_dist[edge] * 255).astype(np.uint8)

    return Image.fromarray(rgba, mode="RGBA")


def trim_and_pad_square(rgba: Image.Image, out_size: int = 128, pad_frac: float = 0.08) -> Image.Image:
    """Trims transparent margin around sprite and centers it cleanly into out_size x out_size."""
    bbox = rgba.getbbox()
    if bbox:
        cropped = rgba.crop(bbox)
    else:
        cropped = rgba
    cw, ch = cropped.size
    inner = max(8, int(out_size * (1.0 - 2.0 * pad_frac)))
    scale = min(inner / max(1, cw), inner / max(1, ch))
    nw = max(1, int(round(cw * scale)))
    nh = max(1, int(round(ch * scale)))
    resized = cropped.resize((nw, nh), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", (out_size, out_size), (0, 0, 0, 0))
    canvas.paste(resized, ((out_size - nw) // 2, (out_size - nh) // 2), resized)
    return canvas


def keep_primary_foreground(rgba: Image.Image) -> Image.Image:
    """Removes small stray neighbor-icon slivers on crop borders while keeping multi-part main sprite."""
    arr = np.array(rgba)
    alpha = arr[:, :, 3] > 20
    h, w = alpha.shape
    labels = np.zeros((h, w), dtype=np.int32)
    comps: list[tuple[int, bool]] = []
    cid = 0
    for y in range(h):
        for x in range(w):
            if alpha[y, x] and labels[y, x] == 0:
                cid += 1
                q: deque[tuple[int, int]] = deque([(y, x)])
                labels[y, x] = cid
                count = 0
                touches_edge = False
                while q:
                    cy, cx = q.popleft()
                    count += 1
                    if cy <= 1 or cy >= h - 2 or cx <= 1 or cx >= w - 2:
                        touches_edge = True
                    for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                        ny, nx = cy + dy, cx + dx
                        if 0 <= ny < h and 0 <= nx < w and alpha[ny, nx] and labels[ny, nx] == 0:
                            labels[ny, nx] = cid
                            q.append((ny, nx))
                comps.append((count, touches_edge))

    if not comps:
        return rgba
    max_area = max(c[0] for c in comps)
    for idx, (area, touches_edge) in enumerate(comps, start=1):
        # Drop small disconnected edge fragments (<12% of main subject and touching crop boundary)
        if area < max_area * 0.12 and (touches_edge or area < max_area * 0.03):
            arr[labels == idx, 3] = 0
    return Image.fromarray(arr, mode="RGBA")


def extract_subsprite(
    card_img: Image.Image,
    rel_box: tuple[float, float, float, float],
    out_path: Path,
    out_size: int = 128,
    tol: float = 28.0,
) -> None:
    """Crops normalized sub-box (x0, y0, x1, y1 in 0..1) from card, strips background, and saves PNG."""
    w, h = card_img.size
    x0 = max(0, int(round(rel_box[0] * w)))
    y0 = max(0, int(round(rel_box[1] * h)))
    x1 = min(w, int(round(rel_box[2] * w)))
    y1 = min(h, int(round(rel_box[3] * h)))
    sub = card_img.crop((x0, y0, x1, y1))
    matted = keep_primary_foreground(border_flood_matting(sub, tol=tol))
    final = trim_and_pad_square(matted, out_size=out_size)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    final.save(out_path)


def main() -> None:
    OUT_ROOT.mkdir(parents=True, exist_ok=True)
    ICONS_DIR.mkdir(parents=True, exist_ok=True)
    CHARS_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Artwork 1: Hero Scene Banner (step_20_shot_1.png)
    art1 = Image.open(SRC_DIR / "step_20_shot_1.png").crop((136, 236, 888, 648)).convert("RGB")
    art1.save(OUT_ROOT / "hero_scene.png")

    # 2. Artwork 4: Character Portraits (step_46_shot_3.png, 5 standing characters)
    art4 = Image.open(SRC_DIR / "step_46_shot_3.png").crop((142, 240, 880, 642)).convert("RGB")
    char_cols = [
        ("orange_diver.png", (0.01, 0.04, 0.19, 0.54)),
        ("guard_sui.png", (0.20, 0.04, 0.39, 0.54)),
        ("aunt_tao.png", (0.40, 0.04, 0.59, 0.54)),
        ("cyan_ranger.png", (0.59, 0.04, 0.78, 0.54)),
        ("lime_tinker.png", (0.79, 0.04, 0.99, 0.54)),
    ]
    for fn, box in char_cols:
        extract_subsprite(art4, box, CHARS_DIR / fn, out_size=160, tol=25.0)

    # 3. Artwork 3: Bathtub Boat + Salvage Items (step_46_shot_2.png)
    art3 = Image.open(SRC_DIR / "step_46_shot_2.png").crop((138, 236, 884, 646)).convert("RGB")
    art3_items = [
        ("tub_boat.png", (0.27, 0.04, 0.75, 0.66)),
        ("driftwood.png", (0.02, 0.02, 0.28, 0.34)),
        ("polymer_scrap.png", (0.02, 0.35, 0.27, 0.65)),
        ("copper_coil.png", (0.02, 0.66, 0.28, 0.98)),
        ("blueprint_chip.png", (0.76, 0.02, 0.98, 0.34)),
        ("treasure_cask.png", (0.75, 0.36, 0.98, 0.68)),
        ("storage_chest.png", (0.33, 0.67, 0.49, 0.98)),
        ("abyssal_core.png", (0.48, 0.67, 0.72, 0.98)),
        ("scrap_alloy.png", (0.73, 0.68, 0.98, 0.99)),
    ]
    for fn, box in art3_items:
        extract_subsprite(art3, box, ICONS_DIR / fn, out_size=128, tol=25.0)

    # 4. Artwork 2: Machines (step_46_shot_1.png, 2x3 grid)
    art2 = Image.open(SRC_DIR / "step_46_shot_1.png").crop((138, 236, 884, 646)).convert("RGB")
    art2_items = [
        ("water_purifier.png", (0.34, 0.01, 0.67, 0.50)),
        ("respawn_beacon.png", (0.67, 0.01, 0.99, 0.50)),
        ("shredder.png", (0.01, 0.49, 0.34, 0.99)),
        ("gear_bench.png", (0.34, 0.49, 0.67, 0.99)),
    ]
    for fn, box in art2_items:
        extract_subsprite(art2, box, ICONS_DIR / fn, out_size=128, tol=24.0)

    # 5. Artwork 5: Raft Expansion & Homestead Farming Assets (step_18_shot_2.png)
    art5 = Image.open(SRC_DIR / "step_18_shot_2.png").crop((138, 236, 884, 646)).convert("RGB")
    art5_items = [
        ("raft_lv1.png", (0.01, 0.03, 0.32, 0.50)),
        ("raft_lv2.png", (0.32, 0.03, 0.63, 0.50)),
        ("crop_planter.png", (0.26, 0.52, 0.52, 0.97)),
        ("salt_rack.png", (0.51, 0.52, 0.76, 0.97)),
    ]
    for fn, box in art5_items:
        extract_subsprite(art5, box, ICONS_DIR / fn, out_size=128, tol=24.0)

    # 6. Artwork 7: Defensive Turrets (step_18_shot_1.png)
    art7 = Image.open(SRC_DIR / "step_18_shot_1.png").crop((138, 236, 884, 646)).convert("RGB")
    art7_items = [
        ("turret_lv1.png", (0.02, 0.02, 0.28, 0.52)),
        ("turret_lv2.png", (0.265, 0.33, 0.51, 0.97)),
        ("turret_lv3.png", (0.50, 0.14, 0.74, 0.97)),
    ]
    for fn, box in art7_items:
        extract_subsprite(art7, box, ICONS_DIR / fn, out_size=128, tol=24.0)

    # 7. Artwork 8: Handheld Weapons (step_16_shot_1.png) — crop above text labels!
    art8 = Image.open(SRC_DIR / "step_16_shot_1.png").crop((138, 236, 884, 646)).convert("RGB")
    art8_items = [
        ("wpn_lv1.png", (0.02, 0.02, 0.36, 0.42)),
        ("wpn_lv2.png", (0.36, 0.02, 0.69, 0.42)),
        ("hook_sling.png", (0.71, 0.02, 0.97, 0.42)),
        ("wpn_lv3.png", (0.725, 0.55, 0.985, 0.885)),
    ]
    for fn, box in art8_items:
        extract_subsprite(art8, box, ICONS_DIR / fn, out_size=128, tol=24.0)

    print(f"Extracted assets successfully into {OUT_ROOT}")
    print("hero_scene:", (OUT_ROOT / "hero_scene.png").stat().st_size)
    print("chars:", sorted(p.name for p in CHARS_DIR.glob("*.png")))
    print("icons:", sorted(p.name for p in ICONS_DIR.glob("*.png")))


if __name__ == "__main__":
    main()
