import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BARRICADE_SIDES, BARRICADE_SIDE_VECTORS } from '../../shared/config/barricades.ts';
import { isExposedBarricadeSide } from '../../shared/sim/shelterSim.ts';
import type { BarricadeSide, PlacedBuilding, ShelterState } from '../../shared/types.ts';

export function netSide(shelter: ShelterState, b: PlacedBuilding): BarricadeSide | null {
  for (const side of BARRICADE_SIDES) {
    if (!isExposedBarricadeSide(shelter, b.gx, b.gz, side)) continue;
    const {dx, dz} = BARRICADE_SIDE_VECTORS[side];
    if (shelter.walls?.some(w => w.hp > 0 && (
      (w.gx === b.gx && w.gz === b.gz && w.side === side) ||
      (w.gx === b.gx + dx && w.gz === b.gz + dz)))) continue;
    if (shelter.barricades?.some(w => w.hp > 0 && w.gx === b.gx && w.gz === b.gz && w.side === side)) continue;
    return side;
  }
  return null;
}

// This soft net is outside the walkable deck. It is only deployed on an open water edge.
// One indexed buffer per template, with no extra solid footprint or interaction surface.
export function addShoreNet(root: THREE.Group) {
  const fittings = root.getObjectByName('fittings');
  if (!(fittings instanceof THREE.Mesh)) return;
  const pieces: THREE.BufferGeometry[] = [];
  const put = (g: THREE.BufferGeometry, tint: number) => {
    const c = new THREE.Color(tint), count = g.getAttribute('position').count;
    const rgb = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    for (let i = 0; i < count; i++) rgb.setXYZ(i, c.r, c.g, c.b);
    g.setAttribute('color', rgb);
    pieces.push(g);
  };
  const V = THREE.Vector3;
  const cord = (p: THREE.Vector3, q: THREE.Vector3, r: number, color: number) => {
    const g = new THREE.CylinderGeometry(r, r, p.distanceTo(q), 5, 1, true);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new V(0,1,0), q.clone().sub(p).normalize()));
    put(g.translate(...p.lerp(q,0.5).toArray()), color);
  };
  for (const s of [-1,1]) {
    cord(new V(s*.54,.32,.61),new V(s*.82,.42,1.82),.048,0x905431);
    cord(new V(s*.78,.4,1.74),new V(s*.88,-.24,2.55),.028,0xd3b381);
    cord(new V(s*.88,-.24,2.55),new V(s*.8,-.31,1.73),.022,0x474c45);
  }
  cord(new V(-.82,.42,1.78),new V(.82,.42,1.78),.03,0x604227);
  cord(new V(-.88,-.24,2.55),new V(.88,-.24,2.55),.032,0x303e42);
  for (let i=-5;i<=5;i++) {
    const x=i*.152;
    for(const s of [-1,1]) cord(new V(x,.42,1.78),new V(x+s*.12,-.24,2.55),.012,0xbb975c);
    if (i%2===0) put(new THREE.SphereGeometry(.096,8,5).translate(x,-.21,2.55), i%4===0 ? 0xf65d22 : 0xffedc8);
  }
  for(let i=1;i<=3;i++) cord(new V(-.81,.42-i*.165,1.78+i*.1925),
    new V(.81,.42-i*.165,1.78+i*.1925),.012,0x99774b);
  const geometry = mergeGeometries(pieces);
  for(const p of pieces) p.dispose();
  geometry.userData.sharedGeo = true;
  const mesh = new THREE.Mesh(geometry, fittings.material);
  mesh.name = 'shoreNet';
  mesh.visible = false;
  root.add(mesh);
}
