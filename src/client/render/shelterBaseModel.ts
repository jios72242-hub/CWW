import * as THREE from 'three';
import { addComicOutline, type MaterialKit } from './proceduralTextures.ts';

export type ShelterBaseStage = 0 | 1 | 2 | 3;

export const SHELTER_BASE_STAGE_META: Record<
  ShelterBaseStage,
  { name: string; subtitle: string; badge: string }
> = {
  0: {
    name: '破烂单木筏',
    subtitle: '浮木绑绳 + 废胎塑料桶 · 先在甲板建造「浮动大本营」',
    badge: 'Lv.0 破烂单木筏'
  },
  1: {
    name: '拼贴避风港',
    subtitle: '木板铁皮拼贴 + 帆布帐篷 + 简易木围栏与储物箱',
    badge: 'Lv.1 拼贴避风港'
  },
  2: {
    name: '电气化浮岛',
    subtitle: '锈铁加固甲板 + 双层波纹铁皮阁楼 + 黄电蓝水接口',
    badge: 'Lv.2 电气化浮岛'
  },
  3: {
    name: '海上钢铁要塞',
    subtitle: '铆钉装甲 + 旋转锅盖雷达 + 澡盆船坞 + 霓虹工业核心',
    badge: 'Lv.3 海上钢铁要塞'
  }
};

function addPart(
  parent: THREE.Object3D,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  x = 0,
  y = 0,
  z = 0,
  rx = 0,
  ry = 0,
  rz = 0,
  noOutline = false
): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  if (noOutline) m.userData.noOutline = true;
  parent.add(m);
  return m;
}

const rigToonCache = new WeakMap<MaterialKit, Map<number, THREE.MeshToonMaterial>>();

function toon(kit: MaterialKit, color: number): THREE.MeshToonMaterial {
  let byColor = rigToonCache.get(kit);
  if (!byColor) {
    byColor = new Map();
    rigToonCache.set(kit, byColor);
  }
  const hit = byColor.get(color);
  if (hit) return hit;
  const m = new THREE.MeshToonMaterial({ color, gradientMap: kit.toonGradient });
  m.userData.sharedMat = true;
  byColor.set(color, m);
  return m;
}

/**
 * 4-stage evolving Shelter Base (Lv 0 -> Lv 1 -> Lv 2 -> Lv 3).
 * Uses a shared base + 4 pre-built sub-groups toggled via `.visible` to avoid any GC/rebuild stutter on upgrade.
 */
export class ShelterBaseRig {
  public readonly root = new THREE.Group();
  private readonly animGroup = new THREE.Group();
  private readonly baseGroup = new THREE.Group();
  private readonly stageGroups: Record<ShelterBaseStage, THREE.Group> = {
    0: new THREE.Group(),
    1: new THREE.Group(),
    2: new THREE.Group(),
    3: new THREE.Group()
  };
  private currentStage: ShelterBaseStage = 0;
  private popTimer = 0;
  private popDuration = 0.65;

  private campfireGlow: THREE.Mesh | null = null;
  private radarDish: THREE.Group | null = null;
  private industrialCore: THREE.Mesh | null = null;
  private powerAnchors: Partial<Record<ShelterBaseStage, THREE.Object3D>> = {};
  private waterAnchors: Partial<Record<ShelterBaseStage, THREE.Object3D>> = {};

  constructor(kit: MaterialKit) {
    this.root.add(this.animGroup);
    this.animGroup.add(
      this.baseGroup,
      this.stageGroups[0],
      this.stageGroups[1],
      this.stageGroups[2],
      this.stageGroups[3]
    );

    this.buildSharedBase(kit);
    this.buildLv0(kit);
    this.buildLv1(kit);
    this.buildLv2(kit);
    this.buildLv3(kit);

    addComicOutline(this.baseGroup, kit.outlineMat, 1.035);
    addComicOutline(this.stageGroups[0], kit.outlineMat, 1.04);
    addComicOutline(this.stageGroups[1], kit.outlineMat, 1.04);
    addComicOutline(this.stageGroups[2], kit.outlineMat, 1.035);
    addComicOutline(this.stageGroups[3], kit.outlineMat, 1.03);

    this.setStage(0, false);
  }

  private buildSharedBase(kit: MaterialKit): void {
    const g = this.baseGroup;
    // Shared floating platform frame & colorful plastic drum pontoons with endcaps + twin straps
    addPart(g, new THREE.BoxGeometry(4.2, 0.2, 3.8), kit.woodTrim, 0, 0.12, 0);
    // Perimeter steel trim rails + corner bollards
    addPart(g, new THREE.BoxGeometry(4.28, 0.08, 0.12), kit.darkSteel, 0, 0.21, 1.9);
    addPart(g, new THREE.BoxGeometry(4.28, 0.08, 0.12), kit.darkSteel, 0, 0.21, -1.9);
    addPart(g, new THREE.BoxGeometry(0.12, 0.08, 3.88), kit.darkSteel, 2.1, 0.21, 0);
    addPart(g, new THREE.BoxGeometry(0.12, 0.08, 3.88), kit.darkSteel, -2.1, 0.21, 0);
    for (const x of [-1.75, 1.75]) {
      for (const z of [-1.35, 1.35]) {
        const pontoonMat = x < 0 ? kit.barrelBlue : kit.hullRed;
        addPart(
          g,
          new THREE.CylinderGeometry(0.36, 0.36, 1.25, 12),
          pontoonMat,
          x,
          -0.38,
          z,
          Math.PI / 2
        );
        // Domed endcaps & dual retaining straps
        addPart(g, new THREE.SphereGeometry(0.355, 10, 6), pontoonMat, x, -0.38, z + 0.62);
        addPart(g, new THREE.SphereGeometry(0.355, 10, 6), pontoonMat, x, -0.38, z - 0.62);
        addPart(g, new THREE.TorusGeometry(0.365, 0.036, 5, 12), kit.darkSteel, x, -0.38, z + 0.38);
        addPart(g, new THREE.TorusGeometry(0.365, 0.036, 5, 12), kit.darkSteel, x, -0.38, z - 0.38);
      }
    }
  }

  /** Lv 0: 破烂单木筏（浮木拼接 + 麻绳 + 废胎/塑料桶 + 破椅子 + 生火桶） */
  private buildLv0(kit: MaterialKit): void {
    const g = this.stageGroups[0];
    const ropeMat = kit.ropeTan;
    const tireMat = toon(kit, 0x272c33);
    // Uneven lashed driftwood logs
    for (let i = 0; i < 7; i++) {
      const lx = -1.75 + i * 0.58;
      const len = 3.6 + (i % 3) * 0.35;
      addPart(
        g,
        new THREE.CylinderGeometry(0.22, 0.25, len, 7),
        i % 2 === 0 ? kit.woodDeck : kit.woodTrim,
        lx,
        0.28,
        (i % 2 === 0 ? 0.08 : -0.1),
        Math.PI / 2,
        0,
        (i - 3) * 0.02
      );
    }
    // Hemp rope lashings & log end collars
    for (const z of [-1.15, 0, 1.15]) {
      addPart(g, new THREE.BoxGeometry(3.92, 0.08, 0.1), ropeMat, 0, 0.45, z);
    }
    for (const lx of [-1.75, 0, 1.73]) {
      addPart(g, new THREE.TorusGeometry(0.23, 0.032, 5, 10), ropeMat, lx, 0.28, 1.45);
      addPart(g, new THREE.TorusGeometry(0.23, 0.032, 5, 10), ropeMat, lx, 0.28, -1.45);
    }
    // Old scrap tires + colorful plastic floats
    addPart(g, new THREE.TorusGeometry(0.42, 0.14, 6, 12), tireMat, -1.9, 0.22, 1.1, Math.PI / 2);
    addPart(g, new THREE.TorusGeometry(0.38, 0.13, 6, 12), tireMat, 1.85, 0.24, -1.0, Math.PI / 2);
    addPart(g, new THREE.CylinderGeometry(0.26, 0.26, 0.62, 9), kit.barrelYellow, 1.65, 0.52, 1.05);
    // Broken wooden chair
    addPart(g, new THREE.BoxGeometry(0.56, 0.08, 0.52), kit.woodDeck, -0.95, 0.68, -0.35);
    addPart(g, new THREE.BoxGeometry(0.56, 0.64, 0.08), kit.woodTrim, -0.95, 1.02, -0.58, -0.1);
    for (const sx of [-0.22, 0.22]) {
      for (const sz of [-0.2, 0.2]) {
        addPart(g, new THREE.BoxGeometry(0.07, 0.36, 0.07), kit.woodTrim, -0.95 + sx, 0.48, -0.35 + sz);
      }
    }
    // Simple fire barrel
    addPart(g, new THREE.CylinderGeometry(0.32, 0.36, 0.72, 10), kit.rustIron, 0.6, 0.68, 0.2);
    addPart(g, new THREE.TorusGeometry(0.33, 0.03, 5, 12), kit.darkSteel, 0.6, 0.96, 0.2, Math.PI / 2);
    this.campfireGlow = addPart(
      g,
      new THREE.ConeGeometry(0.24, 0.48, 6),
      toon(kit, 0xf97316),
      0.6,
      1.12,
      0.2,
      0,
      0,
      0,
      true
    );
    const ember = addPart(g, new THREE.SphereGeometry(0.16, 7, 5), kit.glowYellow, 0.6, 1.05, 0.2, 0, 0, 0, true);
    ember.scale.setScalar(0.95);
  }

  /** Lv 1: 拼贴避风港（平整木板 + 局部铁皮 + 简易木围栏 + 帆布帐篷 + 木箱） */
  private buildLv1(kit: MaterialKit): void {
    const g = this.stageGroups[1];
    const cloth = toon(kit, 0xf1d69c);
    const teal = toon(kit, 0x2c8c92);
    // Even wooden planks + patchwork scrap iron sheets
    for (let i = 0; i < 8; i++) {
      addPart(
        g,
        new THREE.BoxGeometry(0.52, 0.16, 3.85),
        i % 3 === 0 ? kit.woodTrim : kit.woodDeck,
        -1.85 + i * 0.53,
        0.24,
        0
      );
    }
    addPart(g, new THREE.BoxGeometry(1.3, 0.05, 1.1), kit.rustIron, 1.05, 0.34, 0.65);
    addPart(g, new THREE.BoxGeometry(0.95, 0.05, 0.85), kit.steel, -1.15, 0.34, -0.9);
    for (const [rx, rz] of [
      [0.45, 0.15],
      [1.65, 0.15],
      [0.45, 1.15],
      [1.65, 1.15]
    ]) {
      addPart(g, new THREE.CylinderGeometry(0.025, 0.025, 0.03, 6), kit.darkSteel, rx, 0.37, rz, 0, 0, 0, true);
    }
    // Simple wooden perimeter fence (front gap left open)
    for (const x of [-1.95, -0.95, 0.95, 1.95]) {
      addPart(g, new THREE.BoxGeometry(0.12, 0.68, 0.12), kit.woodTrim, x, 0.64, -1.8);
      addPart(g, new THREE.BoxGeometry(0.16, 0.05, 0.16), kit.woodDeck, x, 0.99, -1.8);
    }
    addPart(g, new THREE.BoxGeometry(4.0, 0.1, 0.08), kit.woodDeck, 0, 0.82, -1.8);
    // Canvas tent canopy on timber posts with ridge pole
    for (const x of [-1.45, 1.05]) {
      for (const z of [-1.25, 0.95]) {
        addPart(g, new THREE.CylinderGeometry(0.06, 0.07, 1.95, 7), kit.woodTrim, x, 1.25, z);
        addPart(g, new THREE.BoxGeometry(0.16, 0.06, 0.16), kit.darkSteel, x, 0.35, z);
      }
    }
    addPart(g, new THREE.CylinderGeometry(0.05, 0.05, 2.86, 8), kit.woodTrim, -0.2, 2.48, 0, 0, 0, Math.PI / 2);
    addPart(g, new THREE.BoxGeometry(2.8, 0.1, 1.5), cloth, -0.2, 2.25, -0.55, -0.32, 0, 0);
    addPart(g, new THREE.BoxGeometry(2.8, 0.1, 1.45), cloth, -0.2, 2.25, 0.55, 0.32, 0, 0);
    addPart(g, new THREE.BoxGeometry(1.1, 0.05, 0.95), teal, 0.4, 2.35, -0.45, -0.32, 0, 0);
    // Wooden crates + small drying rack
    addPart(g, new THREE.BoxGeometry(0.84, 0.68, 0.78), kit.woodTrim, -0.85, 0.68, -0.45);
    addPart(g, new THREE.BoxGeometry(0.56, 0.48, 0.56), kit.woodDeck, -0.1, 0.58, -0.6);
    addPart(g, new THREE.BoxGeometry(0.75, 0.62, 0.7), kit.hazard, 1.35, 0.65, 0.75);
    addPart(g, new THREE.CylinderGeometry(0.28, 0.28, 0.68, 10), kit.barrelBlue, 1.35, 0.68, -0.95);
  }

  /** Lv 2: 电气化浮岛（锈铁加固甲板 + 轮胎护角 + 双层波纹铁皮阁楼 + 黄电蓝水接口锚点） */
  private buildLv2(kit: MaterialKit): void {
    const g = this.stageGroups[2];
    const tireMat = toon(kit, 0x232830);
    const corrugated = toon(kit, 0x458b94);
    // Rust-iron reinforced deck
    addPart(g, new THREE.BoxGeometry(4.3, 0.18, 3.9), kit.rustIron, 0, 0.26, 0);
    addPart(g, new THREE.BoxGeometry(3.8, 0.06, 3.4), kit.steel, 0, 0.37, 0);
    // Corner tire bumpers
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        addPart(
          g,
          new THREE.TorusGeometry(0.32, 0.11, 6, 12),
          tireMat,
          sx * 2.1,
          0.32,
          sz * 1.9,
          Math.PI / 2
        );
      }
    }
    // 2-story corrugated iron loft + ladder
    addPart(g, new THREE.BoxGeometry(2.9, 1.8, 2.35), kit.rustIron, -0.25, 1.28, -0.25);
    addPart(g, new THREE.BoxGeometry(2.6, 1.45, 2.05), corrugated, -0.25, 2.9, -0.35);
    addPart(g, new THREE.BoxGeometry(3.05, 0.14, 2.45), kit.darkSteel, -0.25, 2.18, -0.25);
    addPart(g, new THREE.BoxGeometry(2.95, 0.16, 2.4), kit.woodDeck, -0.25, 3.68, -0.35, 0.14, 0, 0);
    // Door + glowing window
    addPart(g, new THREE.BoxGeometry(0.75, 1.4, 0.12), kit.darkSteel, -0.75, 1.08, 0.96);
    addPart(g, new THREE.BoxGeometry(0.8, 0.56, 0.12), kit.glassCyan, 0.4, 1.48, 0.96);
    addPart(g, new THREE.BoxGeometry(1.1, 0.5, 0.1), kit.glowCyan, -0.25, 2.92, 0.72, 0, 0, 0, true);
    // Side steel ladder
    for (const x of [1.28, 1.62]) {
      addPart(g, new THREE.CylinderGeometry(0.035, 0.035, 2.25, 6), kit.steel, x, 1.45, 0.68);
    }
    for (let y = 0.65; y <= 2.35; y += 0.34) {
      addPart(g, new THREE.CylinderGeometry(0.025, 0.025, 0.36, 5), kit.steel, 1.45, y, 0.68, 0, 0, Math.PI / 2);
    }
    // Exposed yellow power cable tray & blue water pipe manifold w/ flanged collars + standard anchors
    addPart(g, new THREE.BoxGeometry(1.6, 0.14, 0.18), kit.portYellow, 0.65, 2.15, 0.98, 0, 0, 0, true);
    addPart(g, new THREE.CylinderGeometry(0.09, 0.09, 1.9, 8), kit.portBlue, -1.8, 1.45, 0.6, 0, 0, 0, true);
    for (const py of [0.65, 1.45, 2.25]) {
      addPart(g, new THREE.TorusGeometry(0.115, 0.024, 5, 10), kit.darkSteel, -1.8, py, 0.6, Math.PI / 2);
    }
    addPart(g, new THREE.CylinderGeometry(0.45, 0.45, 0.95, 12), kit.barrelBlue, 0.6, 4.18, -0.6);
    addPart(g, new THREE.TorusGeometry(0.46, 0.032, 5, 14), kit.darkSteel, 0.6, 3.88, -0.6, Math.PI / 2);
    addPart(g, new THREE.TorusGeometry(0.46, 0.032, 5, 14), kit.darkSteel, 0.6, 4.48, -0.6, Math.PI / 2);

    const pAnchor = new THREE.Group();
    pAnchor.name = 'anchor_power_in';
    pAnchor.position.set(1.65, 1.35, 0.95);
    addPart(pAnchor, new THREE.BoxGeometry(0.28, 0.28, 0.2), kit.darkSteel);
    addPart(pAnchor, new THREE.SphereGeometry(0.14, 8, 6), kit.portYellow, 0, 0, 0.12, 0, 0, 0, true);
    g.add(pAnchor);
    this.powerAnchors[2] = pAnchor;

    const wAnchor = new THREE.Group();
    wAnchor.name = 'anchor_water_in';
    wAnchor.position.set(-1.82, 1.2, 0.95);
    addPart(wAnchor, new THREE.CylinderGeometry(0.16, 0.16, 0.26, 8), kit.darkSteel, 0, 0, 0, Math.PI / 2);
    addPart(wAnchor, new THREE.SphereGeometry(0.14, 8, 6), kit.portBlue, 0, 0, 0.14, 0, 0, 0, true);
    g.add(wAnchor);
    this.waterAnchors[2] = wAnchor;
  }

  /** Lv 3: 海上钢铁要塞（铆钉装甲甲板 + 黄黑警戒条 + 多层塔楼 + 旋转锅盖雷达 + 船坞 + 工业核心） */
  private buildLv3(kit: MaterialKit): void {
    const g = this.stageGroups[3];
    // Dark riveted steel armor deck + yellow/black hazard trim
    addPart(g, new THREE.BoxGeometry(4.5, 0.22, 4.1), kit.darkSteel, 0, 0.28, 0);
    addPart(g, new THREE.BoxGeometry(4.2, 0.08, 3.8), kit.steel, 0, 0.4, 0);
    for (const z of [-2.02, 2.02]) {
      addPart(g, new THREE.BoxGeometry(4.45, 0.16, 0.14), kit.hazard, 0, 0.36, z);
    }
    for (const x of [-2.22, 2.22]) {
      addPart(g, new THREE.BoxGeometry(0.14, 0.16, 4.05), kit.hazard, x, 0.36, 0);
    }
    // Multi-tier fortress tower
    addPart(g, new THREE.BoxGeometry(3.2, 1.9, 2.6), kit.darkSteel, -0.15, 1.35, -0.2);
    addPart(g, new THREE.BoxGeometry(2.6, 1.55, 2.1), kit.steel, -0.15, 3.05, -0.25);
    addPart(g, new THREE.BoxGeometry(1.75, 1.05, 1.55), kit.darkSteel, -0.2, 4.35, -0.3);
    addPart(g, new THREE.BoxGeometry(3.35, 0.14, 2.75), kit.hazard, -0.15, 2.28, -0.2);
    // Glowing neon industrial core on front deck
    addPart(g, new THREE.CylinderGeometry(0.45, 0.5, 1.25, 10), kit.darkSteel, 1.15, 1.05, 0.85);
    this.industrialCore = addPart(
      g,
      new THREE.CylinderGeometry(0.32, 0.32, 0.85, 10),
      kit.glowCyan,
      1.15,
      1.1,
      0.85,
      0,
      0,
      0,
      true
    );
    addPart(g, new THREE.TorusGeometry(0.42, 0.05, 6, 14), kit.copper, 1.15, 1.45, 0.85, Math.PI / 2);
    addPart(g, new THREE.TorusGeometry(0.42, 0.05, 6, 14), kit.copper, 1.15, 0.78, 0.85, Math.PI / 2);
    // Solar panel + rainwater collector on side roof
    addPart(g, new THREE.BoxGeometry(1.4, 0.08, 1.0), toon(kit, 0x1d4ed8), -1.35, 3.92, 0.45, 0.35, 0, 0.15);
    addPart(g, new THREE.CylinderGeometry(0.05, 0.05, 0.45, 6), kit.darkSteel, -1.35, 3.65, 0.45);
    addPart(g, new THREE.CylinderGeometry(0.42, 0.25, 0.55, 10), kit.barrelBlue, 1.2, 3.95, -0.7);
    // Independent tub-boat drydock gantry arm with pulley wheel
    addPart(g, new THREE.BoxGeometry(0.22, 2.2, 0.22), kit.hazard, 2.05, 1.4, 0.2);
    addPart(g, new THREE.BoxGeometry(1.35, 0.18, 0.22), kit.hazard, 2.6, 2.45, 0.2);
    addPart(g, new THREE.TorusGeometry(0.11, 0.03, 5, 10), kit.darkSteel, 3.1, 2.34, 0.2);
    addPart(g, new THREE.CylinderGeometry(0.03, 0.03, 0.9, 6), kit.steel, 3.1, 1.95, 0.2);
    // Rotating top wok-lid radar dish with rim collar
    this.radarDish = new THREE.Group();
    this.radarDish.position.set(-0.2, 5.15, -0.3);
    addPart(this.radarDish, new THREE.CylinderGeometry(0.1, 0.14, 0.5, 8), kit.steel, 0, 0.15, 0);
    addPart(this.radarDish, new THREE.TorusGeometry(0.145, 0.025, 5, 10), kit.darkSteel, 0, -0.08, 0, Math.PI / 2);
    addPart(this.radarDish, new THREE.CylinderGeometry(0.75, 0.18, 0.26, 14), kit.steel, 0, 0.55, 0.1, 0.45, 0, 0);
    addPart(this.radarDish, new THREE.TorusGeometry(0.75, 0.025, 5, 14), kit.darkSteel, 0, 0.61, 0.04, Math.PI / 2 + 0.45, 0, 0);
    addPart(this.radarDish, new THREE.SphereGeometry(0.11, 8, 6), kit.portRed, 0, 0.72, 0.36, 0, 0, 0, true);
    g.add(this.radarDish);

    const pAnchor = new THREE.Group();
    pAnchor.name = 'anchor_power_in';
    pAnchor.position.set(1.85, 1.45, 1.15);
    addPart(pAnchor, new THREE.BoxGeometry(0.3, 0.3, 0.22), kit.darkSteel);
    addPart(pAnchor, new THREE.SphereGeometry(0.15, 8, 6), kit.portYellow, 0, 0, 0.14, 0, 0, 0, true);
    g.add(pAnchor);
    this.powerAnchors[3] = pAnchor;

    const wAnchor = new THREE.Group();
    wAnchor.name = 'anchor_water_in';
    wAnchor.position.set(-1.95, 1.35, 1.15);
    addPart(wAnchor, new THREE.CylinderGeometry(0.18, 0.18, 0.28, 8), kit.darkSteel, 0, 0, 0, Math.PI / 2);
    addPart(wAnchor, new THREE.SphereGeometry(0.15, 8, 6), kit.portBlue, 0, 0, 0.15, 0, 0, 0, true);
    g.add(wAnchor);
    this.waterAnchors[3] = wAnchor;
  }

  public getStage(): ShelterBaseStage {
    return this.currentStage;
  }

  public setStage(stage: ShelterBaseStage, animateUpgrade = true): boolean {
    const changed = this.currentStage !== stage;
    this.currentStage = stage;
    this.stageGroups[0].visible = stage === 0;
    this.stageGroups[1].visible = stage === 1;
    this.stageGroups[2].visible = stage === 2;
    this.stageGroups[3].visible = stage === 3;
    if (changed && animateUpgrade) {
      this.triggerUpgradePop();
    }
    return changed;
  }

  public triggerUpgradePop(): void {
    this.popTimer = this.popDuration;
  }

  public getAnchorWorldPos(kind: 'power' | 'water', out = new THREE.Vector3()): THREE.Vector3 {
    const anchor =
      kind === 'power'
        ? (this.powerAnchors[this.currentStage] ?? this.powerAnchors[2] ?? this.root)
        : (this.waterAnchors[this.currentStage] ?? this.waterAnchors[2] ?? this.root);
    this.root.updateMatrixWorld(true);
    return anchor.getWorldPosition(out);
  }

  public update(animTime: number, dt: number): void {
    if (this.popTimer > 0) {
      this.popTimer = Math.max(0, this.popTimer - dt);
      const t = 1 - this.popTimer / this.popDuration;
      // Elastic overshoot bounce
      const bounce = 1 + Math.sin(t * Math.PI * 2.5) * Math.exp(-t * 3.5) * 0.28;
      this.animGroup.scale.set(bounce, 1 + (bounce - 1) * 1.2, bounce);
    } else if (this.animGroup.scale.x !== 1 || this.animGroup.scale.y !== 1) {
      this.animGroup.scale.set(1, 1, 1);
    }

    if (this.currentStage === 0 && this.campfireGlow) {
      const f = 0.88 + Math.sin(animTime * 11) * 0.16;
      this.campfireGlow.scale.set(f, 0.92 + Math.cos(animTime * 14) * 0.2, f);
    }
    if (this.currentStage === 3) {
      if (this.radarDish) {
        this.radarDish.rotation.y = animTime * 1.4;
      }
      if (this.industrialCore) {
        const pulse = 0.94 + Math.sin(animTime * 5) * 0.08;
        this.industrialCore.scale.set(pulse, 1, pulse);
      }
    }
  }

  public dispose(): void {
    const disposedGeos = new Set<THREE.BufferGeometry>();
    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        if (obj.geometry && !obj.geometry.userData?.sharedGeo && !disposedGeos.has(obj.geometry)) {
          disposedGeos.add(obj.geometry);
          obj.geometry.dispose();
        }
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m && !m.userData?.sharedMat) m.dispose();
        }
      }
    });
  }
}
