import * as THREE from 'three';
import { addComicOutline, type MaterialKit } from './proceduralTextures.ts';

export function createOceanShaderMaterial(style = 0): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uShallowColor: { value: new THREE.Color('#6faaa4') },
      uDeepColor: { value: new THREE.Color('#15464d') },
      uStormFactor: { value: 0 },
      uDaylight: { value: 1 },
      uShowRaftFoam: { value: 1 },
      uStyle: { value: style },
      uRaftBounds: { value: new THREE.Vector4(-5.5, -5.5, 3.3, 3.3) },
      // Day-cycle colour temperature multiplier and night factor (warm facility spill).
      uTint: { value: new THREE.Color(1, 1, 1) },
      uNight: { value: 0 }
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
      uniform vec3 uTint;
      uniform float uNight;
      varying vec3 vWorldPos;
      varying float vWaveHeight;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 345.45));
        p += dot(p, p + 34.345);
        return fract(p.x * p.y);
      }

      void main() {
        vec2 uv = vWorldPos.xz;
        vec3 col;

        if (uStyle <= 2.5) {
          float w1 = sin(uv.x * 0.16 + uTime * 0.95) * cos(uv.y * 0.18 - uTime * 0.72);
          float w2 = sin((uv.x + uv.y) * 0.11 - uTime * 0.6);
          float grad = clamp(0.5 + w1 * 0.3 + vWaveHeight * 0.75, 0.0, 1.0);
          vec3 baseCol = mix(uDeepColor, uShallowColor, smoothstep(0.15, 0.85, grad));

          vec3 stormCol = vec3(0.08, 0.21, 0.33);
          col = mix(baseCol, stormCol, uStormFactor * 0.52) * (0.54 + 0.46 * uDaylight);

          // Clean sunlit specular sparkles & gentle foam crests
          float sparkle = pow(max(0.0, w1 * 0.55 + w2 * 0.45), 4.0);
          col = mix(col, vec3(0.92, 0.99, 1.0), sparkle * (0.34 + uStormFactor * 0.24) * uDaylight);

          // Hand-drawn broken wave contours: bright, sparse curves instead of realistic glare.
          float ribbon = abs(sin(uv.x * 0.34 + uv.y * 0.12 + sin(uv.y * 0.19 - uTime * 0.45) * 1.25 - uTime * 0.72));
          float inkWave = 1.0 - smoothstep(0.0, 0.052, ribbon);
          float broken = smoothstep(0.05, 0.72, sin(uv.y * 0.63 - uv.x * 0.08 + uTime * 0.35));
          col = mix(col, vec3(0.86, 0.99, 1.0), inkWave * broken * 0.32 * uDaylight * (1.0 - uStormFactor * 0.45));

          // Legacy anime / cinematic preview styles.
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
        } else {
          // Flood-apocalypse water: flat cel bands, drifting dark currents, sparse foam and rain
          // rings. No sun path, no high-frequency glitter, no big white specular patches.
          float waveA = sin(uv.x * 0.185 + uTime * 0.52 + sin(uv.y * 0.135 - uTime * 0.34) * 1.1);
          float waveB = cos(uv.y * 0.215 - uTime * 0.40 + sin(uv.x * 0.115 + uTime * 0.26) * 0.9);
          float field = waveA * 0.56 + waveB * 0.44 + vWaveHeight * 0.55;
          float band = smoothstep(-0.60, 0.62, field);
          float shelf = smoothstep(
            0.16,
            0.74,
            sin(uv.x * 0.061 - uv.y * 0.048 + uTime * 0.10) * 0.5 + 0.5
          );
          vec3 deepFlood = vec3(0.055, 0.330, 0.455);
          vec3 midFlood = vec3(0.100, 0.505, 0.630);
          vec3 lightFlood = vec3(0.270, 0.690, 0.775);
          vec3 flood = mix(deepFlood, midFlood, smoothstep(0.08, 0.72, band));
          flood = mix(flood, lightFlood, shelf * 0.40);

          // A touch of small chop breaks up the large bands without becoming glitter.
          float chop = sin(uv.x * 0.62 + uTime * 0.82) * 0.5
                     + cos(uv.y * 0.74 - uTime * 0.66) * 0.5;
          flood = mix(flood, lightFlood, smoothstep(-0.35, 0.55, chop) * 0.06);

          // Slow dark current / oil-slick patches, deliberately low contrast.
          float current = smoothstep(
            0.64,
            0.97,
            sin(uv.x * 0.105 + uv.y * 0.068 - uTime * 0.10) * 0.5 + 0.5
          );
          flood = mix(flood, vec3(0.045, 0.225, 0.310), current * 0.035);
          float slick = smoothstep(
            0.88,
            0.99,
            sin(uv.x * 0.054 - uv.y * 0.041 + uTime * 0.045) * 0.5 + 0.5
          );
          flood = mix(flood, vec3(0.045, 0.165, 0.225), slick * 0.025);

          // Hand-drawn broken wave contours and sparse caps. The mask keeps them from
          // becoming a solid bright ribbon or a screen-wide glare patch.
          float contour = 1.0 - smoothstep(0.0, 0.038, abs(field));
          float contour2 = 1.0 - smoothstep(0.0, 0.028, abs(field + 0.34));
          float visible = smoothstep(
            0.48,
            0.86,
            sin(uv.x * 0.075 + uv.y * 0.052 + uTime * 0.09) * 0.5 + 0.5
          );
          flood = mix(flood, vec3(0.855, 0.945, 0.920), contour * visible * 0.48);
          flood = mix(flood, vec3(0.790, 0.910, 0.885), contour2 * visible * 0.18);
          float cap = smoothstep(0.72, 0.96, band) * smoothstep(0.55, 0.92, visible);
          flood = mix(flood, vec3(0.780, 0.900, 0.875), cap * 0.18);

          // Fine hand-painted ripple strokes, matching the reference's ink water without
          // introducing any sparkle or broad specular glare.
          float ripple = 1.0 - smoothstep(
            0.0,
            0.022,
            abs(sin(uv.y * 0.64 + sin(uv.x * 0.28 + uTime * 0.38) * 0.85 - uTime * 0.36))
          );
          flood = mix(flood, vec3(0.640, 0.820, 0.800), ripple * visible * 0.12);
          float fineLine = 1.0 - smoothstep(
            0.0,
            0.016,
            abs(sin(uv.y * 1.12 + sin(uv.x * 0.44 + uTime * 0.50) * 0.75 - uTime * 0.58))
          );
          flood = mix(flood, vec3(0.710, 0.850, 0.840), fineLine * visible * 0.07);

          // Rain impact rings. Sparse, muted, only slightly brighter than the water.
          vec2 rainP = uv * 1.45 + vec2(uTime * 0.08, uTime * 0.22);
          vec2 rainCell = floor(rainP);
          vec2 rainF = fract(rainP) - 0.5;
          float rainRnd = hash21(rainCell);
          float rainPhase = fract(uTime * 0.26 + rainRnd);
          float rainRing = smoothstep(0.035, 0.0, abs(length(rainF) - rainPhase * 0.40))
                        * step(rainPhase, 0.46)
                        * (1.0 - rainPhase);
          flood = mix(
            flood,
            vec3(0.680, 0.800, 0.780),
            rainRing * (0.045 + uStormFactor * 0.09)
          );

          vec3 stormFlood = vec3(0.100, 0.235, 0.300);
          flood = mix(flood, stormFlood, uStormFactor * 0.22);
          flood *= 0.86 + 0.14 * uDaylight;

          // Distance haze matches the light overcast flood horizon.
          float haze = smoothstep(
            8.0,
            62.0,
            length(vWorldPos.xz - cameraPosition.xz)
          );
          flood = mix(flood, vec3(0.625, 0.735, 0.720), haze * 0.14);
          col = flood;
        }

        // Colour temperature of the day cycle (dawn gold, noon cyan, dusk amber, night indigo).
        col *= uTint;

        // At night the lit facilities spill warm light onto the water around the raft.
        if (uShowRaftFoam > 0.5 && uNight > 0.01) {
          vec2 glowCenter = (uRaftBounds.xy + uRaftBounds.zw) * 0.5;
          vec2 glowHalf = (uRaftBounds.zw - uRaftBounds.xy) * 0.5;
          float glowDist = length(max(abs(uv - glowCenter) - glowHalf, 0.0));
          float spill = (1.0 - smoothstep(0.0, 8.0, glowDist)) * uNight;
          float flicker = 0.78 + 0.22 * sin(uv.x * 1.3 + uTime * 1.6) * cos(uv.y * 1.1 - uTime * 1.3);
          col += vec3(1.0, 0.70, 0.34) * spill * 0.20 * flicker;
        }

        // Clean cartoon shoreline foam ring outside the shelter raft perimeter only
        if (uShowRaftFoam > 0.5) {
          vec2 center = (uRaftBounds.xy + uRaftBounds.zw) * 0.5;
          vec2 halfExt = (uRaftBounds.zw - uRaftBounds.xy) * 0.5;
          float distOut = length(max(abs(uv - center) - halfExt, 0.0));
          float pulse = 0.16 + 0.12 * sin(uTime * 2.2 + uv.x * 0.45 + uv.y * 0.45);
          if (distOut > 0.0 && distOut < 0.95 + pulse) {
            col = mix(col, vec3(0.820, 0.920, 0.885), 0.50);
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
      uTopColor: { value: new THREE.Color('#6ba5b4') },
      uHorizonColor: { value: new THREE.Color('#d4e3df') },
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
        // Overcast flood sky: only a faint warm haze, no glaring sun disc.
        col += vec3(0.92, 0.88, 0.74) * pow(max(0.0001, sunAmt), 10.0) * 0.05;
        gl_FragColor = vec4(col, 1.0);
      }
    `
  });
  group.add(new THREE.Mesh(skyGeo, skyMat));

  // Fluffy cel-shaded comic cloud clusters
  const cloudMat = new THREE.MeshBasicMaterial({ color: 0xeef0e8 });
  const puffGeo = new THREE.SphereGeometry(1, 10, 8);
  const clouds: THREE.Group[] = [];
  for (const [cx, cy, cz, scale] of [
    [-110, 48, -140, 5.8],
    [40, 54, -180, 6.8],
    [135, 44, -120, 5.2],
    [-160, 40, 90, 4.9],
    // Two lower banks sit near the horizon so the new three-quarter camera catches them.
    [-85, 17, -165, 4.4],
    [70, 20, -155, 5.0],
    [-12, 13, -150, 3.4],
    [145, 26, -140, 4.0]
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
