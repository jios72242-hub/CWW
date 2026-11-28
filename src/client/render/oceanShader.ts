import * as THREE from 'three';
import { addComicOutline, type MaterialKit } from './proceduralTextures.ts';

export function createOceanShaderMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uShallowColor: { value: new THREE.Color('#3de4ee') },
      uDeepColor: { value: new THREE.Color('#139ac5') },
      uStormFactor: { value: 0 },
      uDaylight: { value: 1 },
      uShowRaftFoam: { value: 1 },
      uRaftBounds: { value: new THREE.Vector4(-5.5, -5.5, 3.3, 3.3) }
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uStormFactor;
      uniform float uShowRaftFoam;
      uniform vec4 uRaftBounds;
      varying vec3 vWorldPos;
      varying float vWaveHeight;

      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        float calmFactor = 1.0;
        if (uShowRaftFoam > 0.5) {
          vec2 center = (uRaftBounds.xy + uRaftBounds.zw) * 0.5;
          vec2 halfExt = (uRaftBounds.zw - uRaftBounds.xy) * 0.5 + vec2(0.8);
          float distOut = length(max(abs(wp.xz - center) - halfExt, 0.0));
          calmFactor = smoothstep(0.0, 2.8, distOut);
        }
        float amp = (1.0 + uStormFactor * 2.5) * calmFactor;
        float speed = 1.0 + uStormFactor * 0.7;
        float wave = (sin(wp.x * 0.25 + uTime * 1.4 * speed) * 0.14
                    + cos(wp.z * 0.29 - uTime * 1.1 * speed) * 0.11) * amp;
        wp.y += wave;
        vWaveHeight = wave;
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uShallowColor;
      uniform vec3 uDeepColor;
      uniform float uStormFactor;
      uniform float uDaylight;
      uniform float uShowRaftFoam;
      uniform vec4 uRaftBounds;
      varying vec3 vWorldPos;
      varying float vWaveHeight;

      float wavePattern(vec2 p, float t) {
        float w1 = sin(p.x * 0.42 + t * 1.25 + sin(p.y * 0.34 - t * 0.75));
        float w2 = cos(p.y * 0.48 - t * 1.05 + sin(p.x * 0.38 + t * 0.65));
        return (w1 + w2) * 0.5;
      }

      void main() {
        vec2 uv = vWorldPos.xz;
        float w = wavePattern(uv * 0.4, uTime);
        float c = wavePattern(uv * 0.88 + vec2(3.5, -2.8), -uTime * 0.8);

        // Stepped cel-shaded water bands (bright turquoise comic water)
        float rawBand = clamp(0.5 + w * 0.36 + vWaveHeight * 0.9, 0.0, 1.0);
        float celBand = floor(rawBand * 3.5) / 3.5;
        vec3 baseCol = mix(uDeepColor, uShallowColor, celBand);

        vec3 stormCol = vec3(0.08, 0.21, 0.33);
        vec3 col = mix(baseCol, stormCol, uStormFactor * 0.58) * (0.48 + 0.52 * uDaylight);

        // Crisp comic current streaks & foam crests
        float crestThresh = mix(0.62, 0.36, uStormFactor);
        float crest = step(crestThresh, w * 0.58 + c * 0.52);
        col = mix(col, vec3(0.95, 0.99, 1.0), crest * (0.42 + uStormFactor * 0.35));

        // Stylized cartoon current ribbons
        float streamLine = step(0.92, sin(uv.x * 0.22 + uv.y * 0.14 - uTime * 1.4));
        col = mix(col, vec3(0.86, 0.98, 1.0), streamLine * 0.22 * uDaylight);

        // Shoreline cartoon foam ring outside the shelter raft perimeter only
        if (uShowRaftFoam > 0.5) {
          vec2 center = (uRaftBounds.xy + uRaftBounds.zw) * 0.5;
          vec2 halfExt = (uRaftBounds.zw - uRaftBounds.xy) * 0.5;
          float distOut = length(max(abs(uv - center) - halfExt, 0.0));
          float pulse = 0.2 + 0.16 * sin(uTime * 2.6 + uv.x * 0.6 + uv.y * 0.6);
          if (distOut > 0.0 && distOut < 1.05 + pulse) {
            col = mix(col, vec3(0.96, 0.99, 1.0), 0.68);
          }
        }

        // Sea transparency lets sunken commercial city silhouettes peek through shallow water!
        float alpha = mix(0.76, 0.9, uStormFactor);
        gl_FragColor = vec4(col, alpha);
      }
    `
  });
}

export function createSkyBackdrop(): {
  group: THREE.Group;
  skyMat: THREE.ShaderMaterial;
  clouds: THREE.Group[];
} {
  const group = new THREE.Group();
  const skyGeo = new THREE.SphereGeometry(520, 22, 14);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTopColor: { value: new THREE.Color('#2794e8') },
      uHorizonColor: { value: new THREE.Color('#e0f7ff') },
      uSunDir: { value: new THREE.Vector3(0.42, 0.58, -0.68).normalize() }
    },
    vertexShader: /* glsl */ `
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uTopColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uSunDir;
      varying vec3 vLocalPos;
      void main() {
        vec3 dir = normalize(vLocalPos);
        float h = clamp(dir.y * 1.4, 0.0, 1.0);
        vec3 col = mix(uHorizonColor, uTopColor, pow(max(0.0001, h), 0.68));
        float sunAmt = max(0.0, dot(dir, uSunDir));
        col += vec3(1.0, 0.95, 0.76) * pow(max(0.0001, sunAmt), 18.0) * 0.42;
        gl_FragColor = vec4(col, 1.0);
      }
    `
  });
  group.add(new THREE.Mesh(skyGeo, skyMat));

  // Fluffy cel-shaded comic cloud clusters
  const cloudMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const puffGeo = new THREE.SphereGeometry(1, 10, 8);
  const clouds: THREE.Group[] = [];
  for (const [cx, cy, cz, scale] of [
    [-110, 48, -140, 5.8],
    [40, 54, -180, 6.8],
    [135, 44, -120, 5.2],
    [-160, 40, 90, 4.9]
  ]) {
    const c = new THREE.Group();
    const p1 = new THREE.Mesh(puffGeo, cloudMat);
    p1.scale.set(2.4 * scale, 1.15 * scale, 1.4 * scale);
    const p2 = new THREE.Mesh(puffGeo, cloudMat);
    p2.position.set(-1.7 * scale, -0.2 * scale, 0);
    p2.scale.set(1.5 * scale, 0.9 * scale, 1.1 * scale);
    const p3 = new THREE.Mesh(puffGeo, cloudMat);
    p3.position.set(1.6 * scale, -0.25 * scale, 0.2 * scale);
    p3.scale.set(1.55 * scale, 0.9 * scale, 1.1 * scale);
    c.add(p1, p2, p3);
    c.position.set(cx, cy, cz);
    group.add(c);
    clouds.push(c);
  }

  return { group, skyMat, clouds };
}

/**
 * Builds stylized sunken commercial street silhouettes beneath the shallow translucent sea
 * (ruined storefronts, awnings, tilted streetlamps) directly echoing Artwork 1.
 */
export function createSunkenCityScenery(kit: MaterialKit): THREE.Group {
  const g = new THREE.Group();
  const ruinMat = new THREE.MeshToonMaterial({
    color: 0x164e63,
    gradientMap: kit.toonGradient
  });
  const signMat = new THREE.MeshToonMaterial({
    color: 0x0e7490,
    gradientMap: kit.toonGradient
  });
  const awningMat = new THREE.MeshToonMaterial({
    color: 0x155e75,
    gradientMap: kit.toonGradient
  });

  const placements: Array<[number, number, number, number]> = [
    [-15, -14, 0.18, 1.0],
    [-22, 6, -0.25, 1.15],
    [16, -18, -0.15, 0.95],
    [22, 10, 0.22, 1.1],
    [-8, 22, 0.08, 1.05],
    [12, 24, -0.32, 0.9]
  ];

  for (const [rx, rz, rotY, sc] of placements) {
    const building = new THREE.Group();
    const block = new THREE.Mesh(new THREE.BoxGeometry(5.5, 6.2, 4.2), ruinMat);
    block.position.y = -4.2;
    const roof = new THREE.Mesh(new THREE.BoxGeometry(5.9, 0.45, 4.6), signMat);
    roof.position.y = -1.1;
    const awning = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.28, 1.6), awningMat);
    awning.position.set(0, -2.5, 2.5);
    awning.rotation.x = 0.25;
    const signboard = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.9, 0.22), signMat);
    signboard.position.set(0, -1.7, 2.2);

    const lampPost = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.14, 4.8, 6), ruinMat);
    lampPost.position.set(3.4, -3.5, 2.4);
    lampPost.rotation.z = 0.22;

    building.add(block, roof, awning, signboard, lampPost);
    addComicOutline(building, kit.outlineMat, 1.03);
    building.position.set(rx, -2.2, rz);
    building.rotation.y = rotY;
    building.scale.setScalar(sc);
    g.add(building);
  }

  return g;
}
