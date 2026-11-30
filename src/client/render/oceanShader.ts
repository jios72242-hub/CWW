import * as THREE from 'three';
import { addComicOutline, type MaterialKit } from './proceduralTextures.ts';

export function createOceanShaderMaterial(style = 0): THREE.ShaderMaterial {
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
      uStyle: { value: style },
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
      uniform float uStyle;
      uniform vec4 uRaftBounds;
      varying vec3 vWorldPos;
      varying float vWaveHeight;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 345.45));
        p += dot(p, p + 34.345);
        return fract(p.x * p.y);
      }

      float wavePattern(vec2 p, float t) {
        float w1 = sin(p.x * 0.42 + t * 1.25 + sin(p.y * 0.34 - t * 0.75));
        float w2 = cos(p.y * 0.48 - t * 1.05 + sin(p.x * 0.38 + t * 0.65));
        return (w1 + w2) * 0.5;
      }

      void main() {
        vec2 uv = vWorldPos.xz;
        float w1 = sin(uv.x * 0.16 + uTime * 0.95) * cos(uv.y * 0.18 - uTime * 0.72);
        float w2 = sin((uv.x + uv.y) * 0.11 - uTime * 0.6);
        float grad = clamp(0.5 + w1 * 0.3 + vWaveHeight * 0.75, 0.0, 1.0);
        vec3 baseCol = mix(uDeepColor, uShallowColor, smoothstep(0.15, 0.85, grad));

        vec3 stormCol = vec3(0.08, 0.21, 0.33);
        vec3 col = mix(baseCol, stormCol, uStormFactor * 0.52) * (0.54 + 0.46 * uDaylight);

        // Clean sunlit specular sparkles & gentle foam crests
        float sparkle = pow(max(0.0, w1 * 0.55 + w2 * 0.45), 4.0);
        col = mix(col, vec3(0.92, 0.99, 1.0), sparkle * (0.34 + uStormFactor * 0.24) * uDaylight);

        // Hand-drawn broken wave contours: bright, sparse curves instead of realistic glare.
        float ribbon = abs(sin(uv.x * 0.34 + uv.y * 0.12 + sin(uv.y * 0.19 - uTime * 0.45) * 1.25 - uTime * 0.72));
        float inkWave = 1.0 - smoothstep(0.0, 0.052, ribbon);
        float broken = smoothstep(0.05, 0.72, sin(uv.y * 0.63 - uv.x * 0.08 + uTime * 0.35));
        col = mix(col, vec3(0.86, 0.99, 1.0), inkWave * broken * 0.32 * uDaylight * (1.0 - uStormFactor * 0.45));

        // Experimental anime+realism water styles (preview only: ?sea=anime / ?sea=cinematic).
        if (uStyle > 0.5) {
          float turb = sin(uv.x * 0.52 + uTime * 1.25) * 0.50
                     + cos(uv.y * 0.58 - uTime * 1.05) * 0.35
                     + sin((uv.x + uv.y) * 0.27 + uTime * 0.55) * 0.25;
          float fine = sin(uv.x * 1.42 - uTime * 1.7) * 0.07 + cos(uv.y * 1.58 + uTime * 1.4) * 0.07;
          float soft = clamp(0.5 + turb * 0.13 + vWaveHeight * 1.25 + fine, 0.0, 1.0);
          float baseT = smoothstep(0.12, 0.88, soft);
          vec3 deepA = uStyle > 1.5 ? vec3(0.02, 0.19, 0.32) : vec3(0.03, 0.34, 0.48);
          vec3 shallowA = uStyle > 1.5 ? vec3(0.30, 0.82, 0.82) : vec3(0.30, 0.88, 0.95);
          vec3 a = mix(deepA, shallowA, baseT);
          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          float fres = pow(1.0 - clamp(viewDir.y, 0.0, 1.0), 2.2);
          a = mix(a, vec3(0.78, 0.97, 1.0), fres * (uStyle > 1.5 ? 0.22 : 0.14));
          // Warm sun path and soft glitter.
          float sunPath = pow(max(0.0, sin((uv.x - uv.y) * 0.09 + 0.6)), 6.0);
          float shimmer = pow(max(0.0, sin(uv.x * 0.9 + uTime * 2.2) * cos(uv.y * 0.8 - uTime * 1.7)), 16.0);
          a += vec3(1.0, 0.93, 0.72) * (sunPath * 0.07 + shimmer * 0.16) * uDaylight;
          // Small, sparse anime glitter (not large patches).
          vec2 gp = uv * 5.5 + vec2(uTime * 0.12, -uTime * 0.09);
          vec2 cell = floor(gp);
          vec2 f = fract(gp) - 0.5;
          float rnd = hash21(cell);
          float speck = smoothstep(0.075, 0.0, length(f)) * step(0.988, rnd) * (0.55 + 0.45 * sin(uTime * 4.0 + rnd * 30.0));
          a += vec3(1.0, 1.0, 0.92) * speck * 0.55 * uDaylight;
          // Hand-drawn white wave contours + crest foam.
          float contour = 1.0 - smoothstep(0.0, 0.035, abs(sin(uv.y * 0.33 + sin(uv.x * 0.13 + uTime * 0.4) * 1.2 - uTime * 0.8)));
          float crest = smoothstep(0.84, 0.99, soft);
          float foam = contour * (uStyle > 1.5 ? 0.30 : 0.28) + crest * (uStyle > 1.5 ? 0.30 : 0.26);
          a = mix(a, vec3(0.97, 1.0, 1.0), clamp(foam, 0.0, 0.52));
          if (uStyle > 1.5) {
            // Filmic anime depth: subtle cool trough tint + warm horizon rim.
            a = mix(a, vec3(0.03, 0.23, 0.34), (1.0 - baseT) * 0.10);
            a += vec3(1.0, 0.86, 0.66) * fres * 0.09;
          }
          col = mix(col, a, 0.92);
        }

        // Clean cartoon shoreline foam ring outside the shelter raft perimeter only
        if (uShowRaftFoam > 0.5) {
          vec2 center = (uRaftBounds.xy + uRaftBounds.zw) * 0.5;
          vec2 halfExt = (uRaftBounds.zw - uRaftBounds.xy) * 0.5;
          float distOut = length(max(abs(uv - center) - halfExt, 0.0));
          float pulse = 0.16 + 0.12 * sin(uTime * 2.2 + uv.x * 0.45 + uv.y * 0.45);
          if (distOut > 0.0 && distOut < 0.95 + pulse) {
            col = mix(col, vec3(0.96, 0.99, 1.0), 0.72);
          }
        }

        // Translucent bright water lets underwater loot & sunken ruins remain readable
        float alpha = mix(0.80, 0.92, uStormFactor);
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
    [-160, 40, 90, 4.9],
    // Two lower banks sit near the horizon so the new three-quarter camera catches them.
    [-85, 17, -165, 4.4],
    [70, 20, -155, 5.0]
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
