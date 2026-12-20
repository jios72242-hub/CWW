import * as THREE from 'three';
import type { PlacedBuilding } from '../../shared/types.ts';

// Only the machine closest to the centre of the shelter gets the extra detail.
// Keep the current pick across small camera movements and zoom-wheel jitter.
export function chooseOxygenFocus(
  buildings: readonly PlacedBuilding[], target: {x:number; z:number}, tile: number,
  zoom: number, previous: string | undefined
): string | undefined {
  let pick: string | undefined;
  let best = Infinity;
  for (const b of buildings) {
    if (b.kind !== 'puffer_oxygen' || b.hp <= 0 || (b.constructionSec ?? 0) > 0) continue;
    const current = b.uid === previous;
    if (zoom > (current ? 1.15 : 1.045)) continue;
    const offsetX = b.gx*tile-target.x, offsetZ = b.gz*tile-target.z;
    const distance2 = offsetX*offsetX+offsetZ*offsetZ;
    if (distance2 > (current ? 81 : 56)) continue;
    const score = distance2 - (current ? 4 : 0);
    if (score < best) { best = score; pick = b.uid; }
  }
  return pick;
}

// This bell needs a clear view through its centre at the shelter camera pitch.
// Only this material gets the custom rim. No screen refraction or extra passes.
export function finishOxygenMaterial(mat: THREE.MeshStandardMaterial): void {
  if (mat.name === 'mat_glass_oxygen') {
    mat.transparent = true;
    mat.depthWrite = false;
    mat.side = THREE.FrontSide;
    mat.customProgramCacheKey = () => 'oxygen-clear-bell-2';
    mat.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
        vec3 viewDir = normalize(vViewPosition);
        float f = pow(1.0-clamp(dot(normal,viewDir),0.0,1.0), 2.65);
        vec3 r = inverseTransformDirection(reflect(-viewDir,normal),viewMatrix);
        float strip = pow(max(0.,dot(r,normalize(vec3(-.8,.56,.28)))),32.);
        float sky = smoothstep(.35,.9,r.y);
        outgoingLight = outgoingLight*.36 + vec3(.17,.57,.72)*(.37+f)
                      + vec3(.74,.93,1.)*(.12*sky+.48*strip);
        diffuseColor.a = min(.76,.057 + f*.69 + sky*.075 + strip*.37);
        #include <opaque_fragment>
      `);
    };
    return;
  }
  if (mat.transparent) {
    mat.depthWrite = false;
    return;
  }
  // Vertex pigment carries local occlusion. Do not tint the yellow skin as timber.
  // A sky strip on the metal replaces an expensive cubemap in the shared raft scene.
  mat.customProgramCacheKey = () => 'oxygen-enamel-2';
  mat.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
      vec3 eye = normalize(vViewPosition);
      vec3 refl = inverseTransformDirection(reflect(-eye,normal),viewMatrix);
      float sky = smoothstep(-.20,.34,refl.y);
      float strip = pow(max(0.,dot(refl,normalize(vec3(-.55,.68,.5)))),9.);
      float edge = pow(1.0-clamp(dot(normal,eye),0.,1.),3.);
      vec3 env = mix(vec3(.085,.26,.26),vec3(.79,.93,1.),sky);
      float day = clamp(dot(totalDiffuse+totalSpecular,vec3(1.05,2.25,.62))+.16,.1,1.);
      outgoingLight += (env*(.27+strip)*metalnessFactor*diffuseColor.rgb
                       + edge*env*.126 + diffuseColor.rgb*.125)*day;
      #include <opaque_fragment>
    `);
  };
}
