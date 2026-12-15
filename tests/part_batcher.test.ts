import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BATCHED_SOURCE_LAYER, PartBatcher, isBatchablePart } from '../src/client/render/partBatcher.ts';

const sharedGeo = new THREE.BoxGeometry(1, 1, 1);
sharedGeo.userData.sharedGeo = true;
const sharedMat = new THREE.MeshStandardMaterial();
sharedMat.userData.sharedMat = true;
const glowMat = new THREE.MeshStandardMaterial({ emissive: 0xffff00 });
glowMat.userData.sharedMat = true;
const glassMat = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.4 });
glassMat.userData.sharedMat = true;

/** A marine-style building: static body + glow part + an animated child + a glass pane. */
function building(x: number): { root: THREE.Group; spinner: THREE.Mesh } {
  const root = new THREE.Group();
  root.userData.marineRevision = 1;
  root.position.set(x, 0, 0);
  root.add(new THREE.Mesh(sharedGeo, sharedMat));
  root.add(new THREE.Mesh(sharedGeo, glowMat));
  const spinner = new THREE.Mesh(sharedGeo, sharedMat);
  spinner.name = 'spinner';
  spinner.position.y = 2;
  root.add(spinner);
  root.add(new THREE.Mesh(sharedGeo, glassMat));
  return { root, spinner };
}

function setup(n: number) {
  const scene = new THREE.Scene();
  const shelter = new THREE.Group();
  scene.add(shelter);
  const batcher = new PartBatcher();
  scene.add(batcher.group);
  const bs = Array.from({ length: n }, (_, i) => building(i * 3));
  for (const b of bs) shelter.add(b.root);
  const sync = (camera: THREE.Camera | null = null) => {
    scene.updateMatrixWorld();
    batcher.sync(bs.map((b) => b.root), camera);
  };
  const batches = () => batcher.group.children as THREE.InstancedMesh[];
  return { scene, shelter, batcher, bs, sync, batches };
}

describe('PartBatcher', () => {
  it('only takes shared, opaque, standard-material parts', () => {
    expect(isBatchablePart(new THREE.Mesh(sharedGeo, sharedMat))).toBe(true);
    expect(isBatchablePart(new THREE.Mesh(sharedGeo, glassMat))).toBe(false); // must stay sortable
    expect(isBatchablePart(new THREE.Mesh(new THREE.BoxGeometry(), sharedMat))).toBe(false); // per-clone geometry
    expect(isBatchablePart(new THREE.Mesh(sharedGeo, new THREE.MeshStandardMaterial()))).toBe(false);
    expect(isBatchablePart(new THREE.Mesh(sharedGeo, new THREE.MeshBasicMaterial()))).toBe(false);
  });

  it('draws N identical buildings with one instanced draw per geometry+material pair', () => {
    const { bs, sync, batches } = setup(5);
    sync();
    // body+spinner share sharedGeo|sharedMat, glow is a second pair; glass is left alone.
    expect(batches().length).toBe(2);
    const counts = batches().map((b) => b.count).sort((a, b) => a - b);
    expect(counts).toEqual([5, 10]);
    // Sources are hidden from the camera but keep their own visibility and transforms.
    const [body, , , glass] = bs[0].root.children as THREE.Mesh[];
    expect(body.layers.isEnabled(BATCHED_SOURCE_LAYER)).toBe(true);
    expect(body.layers.isEnabled(0)).toBe(false);
    expect(body.visible).toBe(true);
    expect(glass.layers.mask).toBe(1); // still rendered individually
  });

  it('follows animation, hidden parts, hidden buildings and removed buildings', () => {
    const { shelter, bs, sync, batches } = setup(3);
    const pair = () => batches().find((b) => b.material === sharedMat)!;
    bs[1].spinner.rotation.y = 1;
    sync();
    // The spinner of building 1 is written with its animated world matrix.
    const m = new THREE.Matrix4();
    // Instance matrices are Float32, so compare with a tolerance.
    const close = (a: THREE.Matrix4, b: THREE.Matrix4) => a.elements.every((v, i) => Math.abs(v - b.elements[i]) < 1e-5);
    const found = Array.from({ length: pair().count }, (_, i) => (pair().getMatrixAt(i, m), m.clone()))
      .some((mat) => close(mat, bs[1].spinner.matrixWorld));
    expect(found).toBe(true);

    bs[0].spinner.visible = false; // facilityMotion toggles parts like this
    sync();
    expect(pair().count).toBe(5);

    bs[2].root.visible = false;
    sync();
    expect(pair().count).toBe(3);

    shelter.visible = false; // e.g. out at sea
    sync();
    expect(batches().every((b) => b.count === 0 && !b.visible)).toBe(true);

    shelter.visible = true;
    shelter.remove(bs[1].root); // detached roots are skipped even if still passed in
    sync();
    expect(pair().count).toBe(1);
  });

  it('culls instances outside the camera unless every caster is needed', () => {
    const { sync, batches } = setup(4); // buildings at x = 0, 3, 6, 9
    const cam = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.1, 50);
    cam.position.set(0, 0, 10);
    cam.updateMatrixWorld();
    sync(cam);
    const glow = () => batches().find((b) => b.material === glowMat)!;
    expect(glow().count).toBe(1);
    sync(null); // shadow-map frame
    expect(glow().count).toBe(4);
  });

  it('grows past its initial capacity without losing instances', () => {
    const { sync, batches } = setup(40);
    sync();
    const glow = batches().find((b) => b.material === glowMat)!;
    expect(glow.count).toBe(40);
    expect(batches().filter((b) => b.material === glowMat).length).toBe(1);
  });

  it('ignores non-marine models', () => {
    const scene = new THREE.Scene();
    const batcher = new PartBatcher();
    const root = new THREE.Group();
    root.add(new THREE.Mesh(sharedGeo, sharedMat));
    scene.add(root, batcher.group);
    scene.updateMatrixWorld();
    batcher.sync([root], null);
    expect(batcher.group.children.length).toBe(0);
    expect(root.children[0].layers.mask).toBe(1);
  });
});
