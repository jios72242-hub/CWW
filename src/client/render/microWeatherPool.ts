import * as THREE from 'three';
import { markSharedGeometry } from './geometryOwnership.ts';
import type { MaterialKit } from './proceduralTextures.ts';

export type MicroWeatherZoneType = 'local_thundercloud' | 'waterspout' | 'frost_hail' | string;

interface MicroWeatherAssets {
  cloudMat: THREE.MeshBasicMaterial;
  boltMat: THREE.MeshBasicMaterial;
  spoutMat: THREE.MeshBasicMaterial;
  fogMat: THREE.MeshBasicMaterial;
  iceMat: THREE.MeshBasicMaterial;
  cloudPuffGeo: THREE.SphereGeometry;
  boltGeo: THREE.ConeGeometry;
  spoutFunnelGeo: THREE.CylinderGeometry;
  spoutRingGeos: THREE.TorusGeometry[];
  fogGeo: THREE.SphereGeometry;
  iceShardGeo: THREE.ConeGeometry;
}

const poolByKit = new WeakMap<MaterialKit, MicroWeatherAssets>();

function sharedMat(opts: THREE.MeshBasicMaterialParameters): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial(opts);
  mat.userData.sharedMat = true;
  return mat;
}

function getAssets(kit: MaterialKit): MicroWeatherAssets {
  let assets = poolByKit.get(kit);
  if (assets) return assets;
  assets = {
    cloudMat: sharedMat({ color: 0x312e81, transparent: true, opacity: 0.5 }),
    boltMat: sharedMat({ color: 0xfde047 }),
    spoutMat: sharedMat({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.34,
      side: THREE.DoubleSide,
      depthWrite: false
    }),
    fogMat: sharedMat({ color: 0xe0f2fe, transparent: true, opacity: 0.14, depthWrite: false }),
    iceMat: sharedMat({ color: 0xbae6fd }),
    cloudPuffGeo: markSharedGeometry(new THREE.SphereGeometry(0.45, 8, 6)),
    boltGeo: markSharedGeometry(new THREE.ConeGeometry(0.14, 1.2, 4)),
    spoutFunnelGeo: markSharedGeometry(new THREE.CylinderGeometry(0.3, 1.25, 4.4, 10, 1, true)),
    spoutRingGeos: [0, 1, 2, 3].map((i) =>
      markSharedGeometry(new THREE.TorusGeometry(0.36 + i * 0.22, 0.045, 4, 16))
    ),
    fogGeo: markSharedGeometry(new THREE.SphereGeometry(0.72, 10, 8)),
    iceShardGeo: markSharedGeometry(new THREE.ConeGeometry(0.08, 0.4, 4))
  };
  poolByKit.set(kit, assets);
  return assets;
}

function makeMesh(geo: THREE.BufferGeometry, mat: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = false;
  m.receiveShadow = false;
  return m;
}

/**
 * Builds a micro-weather actor using cached shared geometries & materials so storm bursts
 * never allocate or leak GPU buffers per spawned zone.
 */
export function createPooledMicroWeatherGroup(
  kit: MaterialKit,
  zone: { type: MicroWeatherZoneType; x: number; z: number; radius: number }
): THREE.Group {
  const assets = getAssets(kit);
  const group = new THREE.Group();

  if (zone.type === 'local_thundercloud') {
    for (let i = 0; i < 5; i++) {
      const puff = makeMesh(assets.cloudPuffGeo, assets.cloudMat);
      puff.position.set((i - 2) * 0.36, Math.sin(i * 1.7) * 0.1, (i % 2) * 0.24);
      puff.scale.set(1.5, 0.8, 1.1);
      group.add(puff);
    }
    const bolt = makeMesh(assets.boltGeo, assets.boltMat);
    bolt.position.set(0, -0.72, 0);
    group.add(bolt);
    group.position.set(zone.x, 5.7, zone.z);
  } else if (zone.type === 'waterspout') {
    const funnel = makeMesh(assets.spoutFunnelGeo, assets.spoutMat);
    funnel.position.y = 2.2;
    group.add(funnel);
    for (let i = 0; i < 4; i++) {
      const ring = makeMesh(assets.spoutRingGeos[i], assets.spoutMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.55 + i * 1.0;
      group.add(ring);
    }
    group.position.set(zone.x, 0, zone.z);
    group.scale.setScalar(0.62);
  } else {
    const fog = makeMesh(assets.fogGeo, assets.fogMat);
    fog.scale.set(zone.radius, 0.4 * zone.radius, zone.radius);
    fog.position.y = 0.8;
    group.add(fog);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const shard = makeMesh(assets.iceShardGeo, assets.iceMat);
      shard.position.set(Math.cos(a) * zone.radius * 0.8, 0.8, Math.sin(a) * zone.radius * 0.8);
      group.add(shard);
    }
    group.position.set(zone.x, 0, zone.z);
  }

  return group;
}

/** Releases pooled micro-weather geometries and materials owned for `kit`. */
export function disposeMicroWeatherPool(kit: MaterialKit): void {
  const assets = poolByKit.get(kit);
  if (!assets) return;
  assets.cloudPuffGeo.dispose();
  assets.boltGeo.dispose();
  assets.spoutFunnelGeo.dispose();
  for (const g of assets.spoutRingGeos) g.dispose();
  assets.fogGeo.dispose();
  assets.iceShardGeo.dispose();
  assets.cloudMat.dispose();
  assets.boltMat.dispose();
  assets.spoutMat.dispose();
  assets.fogMat.dispose();
  assets.iceMat.dispose();
  poolByKit.delete(kit);
}
