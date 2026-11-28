import * as THREE from 'three';
import { RAFT_GRID_CONFIG } from '../../shared/config/buildings.ts';
import { ITEMS } from '../../shared/config/items.ts';
import type { PlacedBuilding, ProjectileState, RaftTile, WorldLootNode } from '../../shared/types.ts';
import type { MaterialKit } from './proceduralTextures.ts';

interface BurstParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  color: number;
}

/**
 * InstancedMesh batch renderers & object pools in comic cel-shaded style:
 * - Upper wood/rust deck tiles + Wooden perimeter guardrails + Underneath tied plastic barrels
 * - Floating sea loot collectibles + Projectile effects + Storm rain + Splash bursts
 */
export class InstancedPools {
  public readonly shelterTilesMesh: THREE.InstancedMesh;
  public readonly shelterRailsMesh: THREE.InstancedMesh;
  public readonly shelterBarrelsMesh: THREE.InstancedMesh;
  public readonly expandHintsMesh: THREE.InstancedMesh;
  public readonly lootNodesMesh: THREE.InstancedMesh;
  public readonly projectilesMesh: THREE.InstancedMesh;
  public readonly rainMesh: THREE.InstancedMesh;
  public readonly burstMesh: THREE.InstancedMesh;

  private dummy = new THREE.Object3D();
  private tmpColor = new THREE.Color();
  private lastTileTopologyKey = '';
  private particles: BurstParticle[] = [];
  private rainDrops: Array<{ x: number; y: number; z: number; spd: number }> = [];

  constructor(kit: MaterialKit) {
    const tileSize = RAFT_GRID_CONFIG.tileSizeMeters - 0.08;

    // 1. Raft deck tiles (wood/rust iron look tinted per tier)
    const tileGeo = new THREE.BoxGeometry(tileSize, 0.34, tileSize);
    const tileMat = new THREE.MeshToonMaterial({
      map: kit.woodDeck.map,
      gradientMap: kit.toonGradient
    });
    this.shelterTilesMesh = new THREE.InstancedMesh(tileGeo, tileMat, 256);
    this.shelterTilesMesh.count = 0;
    this.shelterTilesMesh.frustumCulled = false;

    // 1b. Perimeter wooden guardrails marking non-crossable raft boundaries
    const railGeo = new THREE.BoxGeometry(RAFT_GRID_CONFIG.tileSizeMeters * 0.94, 0.36, 0.14);
    const railMat = new THREE.MeshToonMaterial({ color: 0x9b5a25, gradientMap: kit.toonGradient });
    this.shelterRailsMesh = new THREE.InstancedMesh(railGeo, railMat, 600);
    this.shelterRailsMesh.count = 0;
    this.shelterRailsMesh.frustumCulled = false;

    // 2. Colorful blue/yellow/red plastic float barrels beneath raft tiles (2 per tile, up to 512)
    const barrelGeo = new THREE.CylinderGeometry(0.36, 0.36, tileSize * 0.88, 10);
    barrelGeo.rotateZ(Math.PI / 2);
    const barrelMat = new THREE.MeshToonMaterial({ gradientMap: kit.toonGradient });
    this.shelterBarrelsMesh = new THREE.InstancedMesh(barrelGeo, barrelMat, 512);
    this.shelterBarrelsMesh.count = 0;
    this.shelterBarrelsMesh.frustumCulled = false;

    // 3. Adjacent expansion ghost hints
    const hintGeo = new THREE.PlaneGeometry(tileSize * 0.9, tileSize * 0.9);
    hintGeo.rotateX(-Math.PI / 2);
    const hintMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide
    });
    this.expandHintsMesh = new THREE.InstancedMesh(hintGeo, hintMat, 256);
    this.expandHintsMesh.count = 0;
    this.expandHintsMesh.frustumCulled = false;

    // 4. Sea loot collectibles (toon shaded beveled boxes/octahedra)
    const lootGeo = new THREE.BoxGeometry(1.05, 0.78, 1.05);
    const lootMat = new THREE.MeshToonMaterial({ gradientMap: kit.toonGradient });
    this.lootNodesMesh = new THREE.InstancedMesh(lootGeo, lootMat, 420);
    this.lootNodesMesh.count = 0;
    this.lootNodesMesh.frustumCulled = false;

    // 5. Harpoons & pirate projectiles
    const projGeo = new THREE.SphereGeometry(0.3, 8, 8);
    const projMat = new THREE.MeshBasicMaterial();
    this.projectilesMesh = new THREE.InstancedMesh(projGeo, projMat, 80);
    this.projectilesMesh.count = 0;
    this.projectilesMesh.frustumCulled = false;

    // 6. Storm rain streaks
    const rainGeo = new THREE.BoxGeometry(0.05, 1.35, 0.05);
    const rainMat = new THREE.MeshBasicMaterial({
      color: 0xe0f7ff,
      transparent: true,
      opacity: 0.55
    });
    this.rainMesh = new THREE.InstancedMesh(rainGeo, rainMat, 160);
    this.rainMesh.count = 0;
    this.rainMesh.frustumCulled = false;
    for (let i = 0; i < 160; i++) {
      this.rainDrops.push({
        x: ((i * 37) % 54) - 27,
        y: (i * 19) % 24,
        z: ((i * 53) % 54) - 27,
        spd: 24 + (i % 7) * 2.5
      });
    }

    // 7. Splash & hit burst particles
    const burstGeo = new THREE.SphereGeometry(0.2, 6, 6);
    const burstMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.92 });
    this.burstMesh = new THREE.InstancedMesh(burstGeo, burstMat, 64);
    this.burstMesh.count = 0;
    this.burstMesh.frustumCulled = false;
    for (let i = 0; i < 64; i++) {
      this.particles.push({
        x: 0,
        y: -50,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 0.5,
        color: 0xbae6fd
      });
    }
  }

  public syncShelterTiles(
    tiles: readonly RaftTile[],
    showExpandHints: boolean,
    buildings: readonly PlacedBuilding[] = []
  ): void {
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    const count = Math.min(tiles.length, 256);
    this.shelterTilesMesh.count = count;
    this.shelterBarrelsMesh.count = count * 2;

    const barrelPalette = [0x2596ff, 0xfbbf24, 0xef4444];
    const occupied = new Set<string>();
    const fishingNets = new Set<string>();
    for (const b of buildings) {
      if (b.kind === 'fishing_net') fishingNets.add(`${b.gx},${b.gz}`);
    }

    for (let i = 0; i < count; i++) {
      const t = tiles[i];
      occupied.add(`${t.gx},${t.gz}`);
      const wx = t.gx * step;
      const wz = t.gz * step;

      this.dummy.position.set(wx, 0.34, wz);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.shelterTilesMesh.setMatrixAt(i, this.dummy.matrix);

      const hpRatio = Math.max(0.45, t.hp / t.maxHp);
      if (t.tier === 2) {
        this.tmpColor.setRGB(0.64 * hpRatio, 0.72 * hpRatio, 0.84 * hpRatio);
      } else {
        this.tmpColor.setRGB(1.0 * hpRatio, 0.96 * hpRatio, 0.92 * hpRatio);
      }
      this.shelterTilesMesh.setColorAt(i, this.tmpColor);

      // Pair of colorful tied barrels underneath
      for (let b = 0; b < 2; b++) {
        this.dummy.position.set(wx, -0.02, wz + (b === 0 ? -0.58 : 0.58));
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        const bi = i * 2 + b;
        this.shelterBarrelsMesh.setMatrixAt(bi, this.dummy.matrix);
        this.tmpColor.setHex(barrelPalette[Math.abs(t.gx + t.gz + b) % 3]);
        this.shelterBarrelsMesh.setColorAt(bi, this.tmpColor);
      }
    }

    this.shelterTilesMesh.instanceMatrix.needsUpdate = true;
    if (this.shelterTilesMesh.instanceColor) this.shelterTilesMesh.instanceColor.needsUpdate = true;
    this.shelterBarrelsMesh.instanceMatrix.needsUpdate = true;
    if (this.shelterBarrelsMesh.instanceColor) this.shelterBarrelsMesh.instanceColor.needsUpdate = true;

    // Build perimeter guardrails along every open-ocean edge (leaving fishing nets clear)
    let railCount = 0;
    const edgeOffset = step * 0.5 - 0.09;
    const edgeDirs: Array<[number, number, number]> = [
      [0, -1, 0],
      [0, 1, 0],
      [1, 0, Math.PI / 2],
      [-1, 0, Math.PI / 2]
    ];
    for (const t of tiles) {
      if (fishingNets.has(`${t.gx},${t.gz}`)) continue;
      for (const [dx, dz, rotY] of edgeDirs) {
        if (occupied.has(`${t.gx + dx},${t.gz + dz}`)) continue;
        if (railCount >= 600) break;
        this.dummy.position.set(t.gx * step + dx * edgeOffset, 0.68, t.gz * step + dz * edgeOffset);
        this.dummy.rotation.set(0, rotY, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.shelterRailsMesh.setMatrixAt(railCount, this.dummy.matrix);
        railCount++;
      }
    }
    this.shelterRailsMesh.count = railCount;
    this.shelterRailsMesh.instanceMatrix.needsUpdate = true;

    let hintCount = 0;
    if (showExpandHints) {
      const hintCoords = new Set<string>();
      const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      for (const t of tiles) {
        for (const [dx, dz] of dirs) {
          const nx = t.gx + dx;
          const nz = t.gz + dz;
          if (
            nx < RAFT_GRID_CONFIG.minCoord ||
            nx > RAFT_GRID_CONFIG.maxCoord ||
            nz < RAFT_GRID_CONFIG.minCoord ||
            nz > RAFT_GRID_CONFIG.maxCoord
          ) {
            continue;
          }
          const k = `${nx},${nz}`;
          if (occupied.has(k) || hintCoords.has(k)) continue;
          hintCoords.add(k);
          if (hintCount >= 256) break;

          this.dummy.position.set(nx * step, 0.36, nz * step);
          this.dummy.rotation.set(0, 0, 0);
          this.dummy.scale.set(1, 1, 1);
          this.dummy.updateMatrix();
          this.expandHintsMesh.setMatrixAt(hintCount, this.dummy.matrix);
          hintCount++;
        }
      }
      this.expandHintsMesh.instanceMatrix.needsUpdate = true;
    }
    this.expandHintsMesh.count = hintCount;

    const topologyKey = `${tiles.map((t) => `${t.gx},${t.gz}`).join(';')}:${railCount}:${hintCount}`;
    if (topologyKey !== this.lastTileTopologyKey) {
      this.lastTileTopologyKey = topologyKey;
      if (count > 0) {
        this.shelterTilesMesh.computeBoundingSphere();
        this.shelterBarrelsMesh.computeBoundingSphere();
      }
      if (railCount > 0) {
        this.shelterRailsMesh.computeBoundingSphere();
      }
      if (hintCount > 0) {
        this.expandHintsMesh.computeBoundingSphere();
      }
    }
  }

  public syncLootNodes(
    nodes: readonly WorldLootNode[],
    animTime: number,
    latchedUids?: ReadonlySet<string>
  ): void {
    let idx = 0;
    for (const n of nodes) {
      if (n.collected || idx >= 420) continue;
      const isLatched = latchedUids?.has(n.uid) ?? false;
      const bob = isLatched ? Math.sin(animTime * 18) * 0.12 : Math.sin(animTime * 2.4 + n.x * 0.4 + n.z * 0.3) * 0.16;
      const baseSc = n.rarity === 'epic' ? 1.55 : n.rarity === 'rare' ? 1.3 : 1.0;
      const sc = isLatched ? baseSc * (1.28 + Math.sin(animTime * 22) * 0.12) : baseSc;
      this.dummy.position.set(n.x, n.y + bob, n.z);
      this.dummy.rotation.set(
        isLatched ? Math.sin(animTime * 14) * 0.25 : Math.sin(animTime + idx) * 0.12,
        isLatched ? animTime * 5.2 : animTime * 0.65 + idx,
        0
      );
      this.dummy.scale.setScalar(sc);
      this.dummy.updateMatrix();
      this.lootNodesMesh.setMatrixAt(idx, this.dummy.matrix);

      const def = ITEMS[n.itemId];
      this.tmpColor.set(def?.color ?? '#facc15');
      this.lootNodesMesh.setColorAt(idx, this.tmpColor);
      idx++;
    }
    this.lootNodesMesh.count = idx;
    this.lootNodesMesh.instanceMatrix.needsUpdate = true;
    if (this.lootNodesMesh.instanceColor) {
      this.lootNodesMesh.instanceColor.needsUpdate = true;
    }
  }

  public syncProjectiles(projs: readonly ProjectileState[]): void {
    const count = Math.min(projs.length, 80);
    for (let i = 0; i < count; i++) {
      const p = projs[i];
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(p.isPirate ? 1.35 : 1.05);
      this.dummy.updateMatrix();
      this.projectilesMesh.setMatrixAt(i, this.dummy.matrix);
      this.tmpColor.setHex(p.isPirate ? 0xef4444 : 0x38bdf8);
      this.projectilesMesh.setColorAt(i, this.tmpColor);
    }
    this.projectilesMesh.count = count;
    this.projectilesMesh.instanceMatrix.needsUpdate = true;
    if (this.projectilesMesh.instanceColor) {
      this.projectilesMesh.instanceColor.needsUpdate = true;
    }
  }

  public spawnBurst(x: number, y: number, z: number, colorHex = 0xbae6fd, count = 8): void {
    let spawned = 0;
    for (const p of this.particles) {
      if (p.life > 0) continue;
      const ang = (spawned / Math.max(1, count)) * Math.PI * 2;
      p.x = x;
      p.y = y;
      p.z = z;
      p.vx = Math.cos(ang) * 3.2;
      p.vy = 2.4 + (spawned % 3) * 0.8;
      p.vz = Math.sin(ang) * 3.2;
      p.maxLife = 0.5;
      p.life = p.maxLife;
      p.color = colorHex;
      spawned++;
      if (spawned >= count) break;
    }
  }

  public stepEffects(dt: number, camCenterX: number, camCenterZ: number, stormIntensity: number): void {
    if (stormIntensity <= 0.05) {
      this.rainMesh.count = 0;
    } else {
      const activeRain = Math.min(160, Math.round(stormIntensity * 160));
      for (let i = 0; i < activeRain; i++) {
        const r = this.rainDrops[i];
        r.y -= r.spd * dt;
        r.x -= 4.5 * dt;
        if (r.y < -1) {
          r.y = 22;
          r.x = ((i * 37) % 54) - 27;
        }
        this.dummy.position.set(camCenterX + r.x, r.y, camCenterZ + r.z);
        this.dummy.rotation.set(0, 0, 0.16);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.rainMesh.setMatrixAt(i, this.dummy.matrix);
      }
      this.rainMesh.count = activeRain;
      this.rainMesh.instanceMatrix.needsUpdate = true;
    }

    let activeBursts = 0;
    for (const p of this.particles) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) continue;
      p.vy -= 8.0 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const t = p.life / p.maxLife;
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(0.35 + t * 0.85);
      this.dummy.updateMatrix();
      this.burstMesh.setMatrixAt(activeBursts, this.dummy.matrix);
      this.tmpColor.setHex(p.color);
      this.burstMesh.setColorAt(activeBursts, this.tmpColor);
      activeBursts++;
    }
    this.burstMesh.count = activeBursts;
    this.burstMesh.instanceMatrix.needsUpdate = true;
    if (this.burstMesh.instanceColor) {
      this.burstMesh.instanceColor.needsUpdate = true;
    }
  }
}
