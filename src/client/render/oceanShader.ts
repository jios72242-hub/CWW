import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { type MaterialKit } from './proceduralTextures.ts';
import { mergeStaticSubtree } from './meshBatching.ts';

/**
 * Concentrated ocean plane geometry: dense vertices near the player/raft (~0.9-2.5m inside 45m)
 * stretching smoothly to +/-500m at the horizon, keeping 3D Gerstner waves crisp at 1 draw call.
 */
export function createOceanGeometry(size = 1000, segments = 64): THREE.PlaneGeometry {
  const geo = new THREE.PlaneGeometry(size, size, segments, segments);
  const pos = geo.getAttribute('position');
  const half = size * 0.5;
  const remap = (t: number): number =>
    Math.sign(t) * (0.055 * Math.abs(t) + 0.945 * Math.pow(Math.abs(t), 2.7)) * half;
  for (let i = 0; i < pos.count; i++) {
    const nx = pos.getX(i) / half;
    const ny = pos.getY(i) / half;
    pos.setXY(i, remap(nx), remap(ny));
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Samples the primary Gerstner sea swells matching the vertex shader so boats
 * ride and tilt naturally on open-sea waves without touching authoritative physics.
 */
export function sampleRaidWave(
  x: number,
  z: number,
  time: number,
  storm = 0
): { height: number; slopeX: number; slopeZ: number } {
  const s = Math.max(0, Math.min(1, storm));
  const stormGain = 1 + s * 1.15;
  const speedScale = 1 + s * 0.45;
  const ph1 = (0.841 * x + 0.541 * z) * 0.24 - time * (1.65 * speedScale);
  const ph2 = (-0.560 * x + 0.829 * z) * 0.38 - time * (2.05 * speedScale);
  const a1 = 0.34 * stormGain;
  const a2 = 0.21 * stormGain;
  const c1 = Math.cos(ph1);
  const c2 = Math.cos(ph2);
  return {
    height: a1 * Math.sin(ph1) + a2 * Math.sin(ph2),
    slopeX: 0.841 * 0.24 * a1 * c1 + -0.560 * 0.38 * a2 * c2,
    slopeZ: 0.541 * 0.24 * a1 * c1 + 0.829 * 0.38 * a2 * c2
  };
}

/**
 * Generates a deterministic, seamless tileable 256×256 dual-octave ripple slope map.
 * RG encodes medium-scale wave slopes `(dH/dx, dH/dz)` mapped from `[-1, 1]` to `[0, 255]`,
 * and BA encodes fine capillary chop slopes. Mipmapping replaces the old per-pixel 6-octave
 * Simplex-derivative loop with 2-3 cheap hardware texture lookups on mobile GPUs.
 */
export function createOceanRippleTexture(size = 256): THREE.DataTexture {
  const n = Math.max(32, size | 0);
  const hMed = new Float32Array(n * n);
  const hFine = new Float32Array(n * n);
  const tau = Math.PI * 2;

  // Deterministic tileable integer-frequency wave sums (periodic on [0, n)).
  const medWaves: ReadonlyArray<readonly [number, number, number, number]> = [
    [2, 1, 0.36, 0.4],
    [-1, 3, 0.28, 1.7],
    [3, -2, 0.22, 2.9],
    [-3, -2, 0.16, 4.1],
    [4, 2, 0.12, 0.9],
    [-2, 5, 0.09, 5.2]
  ];
  const fineWaves: ReadonlyArray<readonly [number, number, number, number]> = [
    [5, -3, 0.30, 0.6],
    [-4, 7, 0.24, 2.1],
    [8, 3, 0.18, 3.8],
    [-7, -5, 0.15, 1.3],
    [11, -4, 0.11, 4.7],
    [-6, 12, 0.09, 2.8]
  ];

  for (let y = 0; y < n; y++) {
    const v = (y / n) * tau;
    for (let x = 0; x < n; x++) {
      const u = (x / n) * tau;
      let m = 0;
      for (let k = 0; k < medWaves.length; k++) {
        const w = medWaves[k];
        m += Math.sin(w[0] * u + w[1] * v + w[3]) * w[2];
      }
      let f = 0;
      for (let k = 0; k < fineWaves.length; k++) {
        const w = fineWaves[k];
        f += Math.sin(w[0] * u + w[1] * v + w[3]) * w[2];
      }
      const idx = y * n + x;
      hMed[idx] = m;
      hFine[idx] = f;
    }
  }

  const data = new Uint8Array(n * n * 4);
  const scaleMed = 0.095 * (n / 64);
  const scaleFine = 0.055 * (n / 64);
  const toByte = (v: number): number => Math.max(0, Math.min(255, Math.round((v * 0.5 + 0.5) * 255)));

  for (let y = 0; y < n; y++) {
    const ym = (y - 1 + n) % n;
    const yp = (y + 1) % n;
    for (let x = 0; x < n; x++) {
      const xm = (x - 1 + n) % n;
      const xp = (x + 1) % n;
      const dmx = (hMed[y * n + xp] - hMed[y * n + xm]) * 0.5 * scaleMed;
      const dmz = (hMed[yp * n + x] - hMed[ym * n + x]) * 0.5 * scaleMed;
      const dfx = (hFine[y * n + xp] - hFine[y * n + xm]) * 0.5 * scaleFine;
      const dfz = (hFine[yp * n + x] - hFine[ym * n + x]) * 0.5 * scaleFine;
      const o = (y * n + x) * 4;
      data[o] = toByte(dmx);
      data[o + 1] = toByte(dmz);
      data[o + 2] = toByte(dfx);
      data[o + 3] = toByte(dfz);
    }
  }

  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapNearestFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export function createOceanShaderMaterial(style = 1): THREE.ShaderMaterial {
  const rippleTex = createOceanRippleTexture(256);
  const mat = new THREE.ShaderMaterial({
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
      uNight: { value: 0 },
      uQuality: { value: 1 },
      uSunDir: { value: new THREE.Vector3(0.42, 0.58, -0.68).normalize() },
      uSunColor: { value: new THREE.Color(1, 0.98, 0.92) },
      uSkyTop: { value: new THREE.Color('#6ba5b4') },
      uSkyHorizon: { value: new THREE.Color('#d4e3df') },
      uBoatWake: { value: new THREE.Vector4(0, 0, 0, 1) },
      uBoatSpeed: { value: 0 },
      uLightningFlash: { value: 0 },
      uRainFactor: { value: 0 },
      uRippleTex: { value: rippleTex }
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uStormFactor;
      uniform float uShowRaftFoam;
      uniform float uStyle;
      uniform vec4 uRaftBounds;
      varying vec3 vWorldPos;
      varying float vWaveHeight;
      varying vec3 vWaveNormal;
      varying float vCrest;

      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        if (uStyle > 2.5) {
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
          vWaveNormal = vec3(0.0, 1.0, 0.0);
          vCrest = 0.0;
        } else {
          float distFade = 1.0 - smoothstep(115.0, 290.0, length(wp.xz - cameraPosition.xz));
          float shelterScale = 1.0;
          if (uShowRaftFoam > 0.5) {
            vec2 center = (uRaftBounds.xy + uRaftBounds.zw) * 0.5;
            vec2 halfExt = (uRaftBounds.zw - uRaftBounds.xy) * 0.5 + vec2(0.7);
            float distOut = length(max(abs(wp.xz - center) - halfExt, 0.0));
            float calmFactor = smoothstep(0.0, 3.2, distOut);
            shelterScale = 0.62 * calmFactor;
          }
          float waveScale = distFade * shelterScale;
          float stormGain = 1.0 + uStormFactor * 1.15;
          float speedScale = 1.0 + uStormFactor * 0.45;
          vec3 disp = vec3(0.0);
          vec2 slopeXZ = vec2(0.0);
          float crest = 0.0;

          // W1: primary rolling ocean swell
          {
            vec2 d = vec2(0.841, 0.541);
            float k = 0.24;
            float a = 0.34 * stormGain;
            float ph = dot(d, wp.xz) * k - uTime * (1.65 * speedScale);
            float s = sin(ph);
            float c = cos(ph);
            disp.xz += d * (0.42 * a * c);
            disp.y += a * s;
            slopeXZ += d * (k * a * c);
            crest += a * (0.65 * s + 0.35 * 0.42 * k * max(0.0, s));
          }
          // W2: secondary crossing swell
          {
            vec2 d = vec2(-0.560, 0.829);
            float k = 0.38;
            float a = 0.21 * stormGain;
            float ph = dot(d, wp.xz) * k - uTime * (2.05 * speedScale);
            float s = sin(ph);
            float c = cos(ph);
            disp.xz += d * (0.38 * a * c);
            disp.y += a * s;
            slopeXZ += d * (k * a * c);
            crest += a * (0.65 * s + 0.35 * 0.38 * k * max(0.0, s));
          }
          // W3: mid-frequency wind wave
          {
            vec2 d = vec2(0.320, -0.947);
            float k = 0.62;
            float a = 0.11 * stormGain;
            float ph = dot(d, wp.xz) * k - uTime * (2.55 * speedScale);
            float s = sin(ph);
            float c = cos(ph);
            disp.xz += d * (0.30 * a * c);
            disp.y += a * s;
            slopeXZ += d * (k * a * c);
            crest += a * (0.65 * s + 0.35 * 0.30 * k * max(0.0, s));
          }
          // W4: crisp surface chop wave
          {
            vec2 d = vec2(-0.912, -0.410);
            float k = 0.96;
            float a = 0.06 * stormGain;
            float ph = dot(d, wp.xz) * k - uTime * (3.10 * speedScale);
            float s = sin(ph);
            float c = cos(ph);
            disp.xz += d * (0.24 * a * c);
            disp.y += a * s;
            slopeXZ += d * (k * a * c);
            crest += a * (0.65 * s + 0.35 * 0.24 * k * max(0.0, s));
          }

          wp.xyz += disp * waveScale;
          vWaveHeight = disp.y * waveScale;
          vWaveNormal = normalize(vec3(-slopeXZ.x * waveScale, 1.0, -slopeXZ.y * waveScale));
          vCrest = crest * waveScale;
        }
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
      uniform float uQuality;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyTop;
      uniform vec3 uSkyHorizon;
      uniform vec4 uBoatWake;
      uniform float uBoatSpeed;
      uniform float uLightningFlash;
      uniform float uRainFactor;
      uniform sampler2D uRippleTex;
      varying vec3 vWorldPos;
      varying float vWaveHeight;
      varying vec3 vWaveNormal;
      varying float vCrest;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 345.45));
        p += dot(p, p + 34.345);
        return fract(p.x * p.y);
      }

      float valueNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float fbm2(vec2 p) {
        float v = valueNoise(p) * 0.65;
        v += valueNoise(p * 2.13 + vec2(17.3, 9.7)) * 0.35;
        return v;
      }

      vec2 oceanRippleSlope(vec2 uv, float t, float camDist, float storm, float quality) {
        // Hardware-mipmapped dual-channel ripple normal lookups replace the old 6-octave
        // per-pixel Simplex derivative loop. RG = medium swells, BA = fine chop.
        vec2 stretch = vec2(0.82, 1.55);
        mat2 r1 = mat2(0.87, -0.49, 0.49, 0.87);
        mat2 invR1 = mat2(0.87, 0.49, -0.49, 0.87);
        mat2 r2 = mat2(0.46, 0.89, -0.89, 0.46);
        mat2 invR2 = mat2(0.46, -0.89, 0.89, 0.46);

        float fadeFar = smoothstep(260.0, 24.0, camDist);
        float fadeMid = smoothstep(145.0, 14.0, camDist);
        float fadeNear = smoothstep(68.0, 8.0, camDist);

        vec2 uv1 = stretch * ((r1 * uv) * 0.042) + vec2(t * 0.018, t * 0.011);
        vec4 s1 = texture2D(uRippleTex, uv1) * 2.0 - 1.0;
        vec2 total = invR1 * (s1.rg * (0.24 * fadeFar) + s1.ba * (0.14 * fadeMid));

        vec2 uv2 = stretch * ((r2 * uv) * 0.088) + vec2(-t * 0.024, t * 0.016);
        vec4 s2 = texture2D(uRippleTex, uv2) * 2.0 - 1.0;
        total += invR2 * (s2.rg * (0.18 * fadeMid) + s2.ba * (0.12 * fadeNear));

        if (quality > 0.5 && camDist < 82.0) {
          mat2 r3 = mat2(-0.76, 0.65, -0.65, -0.76);
          mat2 invR3 = mat2(-0.76, -0.65, 0.65, -0.76);
          vec2 uv3 = stretch * ((r3 * uv) * 0.195) + vec2(t * 0.032, -t * 0.021);
          vec4 s3 = texture2D(uRippleTex, uv3) * 2.0 - 1.0;
          total += invR3 * (s3.rg * 0.11 + s3.ba * 0.08) * fadeNear;
        }
        return total * (1.0 + storm * 0.55);
      }

      vec2 sparseRainPingSlope(vec2 uv, float t, float camDist, float rainFactor) {
        float fade = smoothstep(36.0, 12.0, camDist) * rainFactor;
        if (fade <= 0.005) return vec2(0.0);
        vec2 p = uv * 1.15;
        vec2 cell = floor(p);
        vec2 f = fract(p) - 0.5;
        float rnd = hash21(cell);
        if (rnd <= 0.91) return vec2(0.0);
        float phase = fract(t * 0.72 + rnd * 17.3);
        if (phase >= 0.65) return vec2(0.0);
        float dist = length(f);
        float rad = phase * 0.36;
        float cellMask = smoothstep(0.42, 0.24, dist);
        float ring = exp(-pow((dist - rad) * 28.0, 2.0)) * (1.0 - phase / 0.65) * cellMask;
        vec2 dir = f / max(dist, 0.001);
        return dir * (ring * sin((dist - rad) * 34.0) * 0.16 * fade);
      }

      float ggxD(float ndoth, float rough) {
        float a = rough * rough;
        float a2 = a * a;
        float d = ndoth * ndoth * (a2 - 1.0) + 1.0;
        return (a2 / (d * d + 0.00001));
      }

      vec3 acesFilm(vec3 x) {
        return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
      }

      void main() {
        vec2 uv = vWorldPos.xz;
        vec3 col;
        float outAlpha = mix(0.80, 0.92, uStormFactor);

        if (uStyle <= 0.5) {
          float w1 = sin(uv.x * 0.16 + uTime * 0.95) * cos(uv.y * 0.18 - uTime * 0.72);
          float w2 = sin((uv.x + uv.y) * 0.11 - uTime * 0.6);
          float grad = clamp(0.5 + w1 * 0.3 + vWaveHeight * 0.75, 0.0, 1.0);
          vec3 baseCol = mix(uDeepColor, uShallowColor, smoothstep(0.15, 0.85, grad));
          vec3 stormCol = vec3(0.08, 0.21, 0.33);
          col = mix(baseCol, stormCol, uStormFactor * 0.52) * (0.54 + 0.46 * uDaylight);
          float sparkle = pow(max(0.0, w1 * 0.55 + w2 * 0.45), 4.0);
          col = mix(col, vec3(0.92, 0.99, 1.0), sparkle * (0.34 + uStormFactor * 0.24) * uDaylight);
          float ribbon = abs(sin(uv.x * 0.34 + uv.y * 0.12 + sin(uv.y * 0.19 - uTime * 0.45) * 1.25 - uTime * 0.72));
          float inkWave = 1.0 - smoothstep(0.0, 0.052, ribbon);
          float broken = smoothstep(0.05, 0.72, sin(uv.y * 0.63 - uv.x * 0.08 + uTime * 0.35));
          col = mix(col, vec3(0.86, 0.99, 1.0), inkWave * broken * 0.32 * uDaylight * (1.0 - uStormFactor * 0.45));
          col *= uTint;
        } else if (uStyle <= 2.5) {
          float camDist = length(uv - cameraPosition.xz);
          vec2 rSlope = oceanRippleSlope(uv, uTime, camDist, uStormFactor, uQuality);
          if (uRainFactor > 0.04 && uQuality > 0.5 && camDist < 36.0) {
            rSlope += sparseRainPingSlope(uv, uTime, camDist, uRainFactor);
          }
          float wakeFoam = 0.0;

          if (uShowRaftFoam < 0.5) {
            vec2 rel = uv - uBoatWake.xy;
            vec2 fwdVec = uBoatWake.zw;
            vec2 rightVec = vec2(uBoatWake.w, -uBoatWake.z);
            float fwd = dot(rel, fwdVec);
            float side = dot(rel, rightVec);
            float hullDist = length(rel * vec2(1.0, 0.85));
            float hullMask = (1.0 - smoothstep(1.1, 5.2, hullDist)) * smoothstep(0.65, 1.25, hullDist);
            float hullWave = cos(hullDist * 4.6 - uTime * 3.8);
            rSlope += normalize(rel + vec2(0.0001, 0.0001)) * (hullWave * hullMask * 0.22);
            wakeFoam += smoothstep(0.62, 0.98, sin(hullDist * 4.6 - uTime * 3.8)) * hullMask * 0.34;

            float moveMask = smoothstep(0.5, 4.2, uBoatSpeed);
            if (moveMask > 0.01 && fwd < 1.6 && fwd > -24.0) {
              float trailT = clamp(-fwd / 24.0, 0.0, 1.0);
              float wakeArm = abs(side) - (0.78 + max(0.0, -fwd) * 0.34);
              float armBand = exp(-wakeArm * wakeArm * 2.4) * (1.0 - trailT) * moveMask;
              float chevron = sin(abs(side) * 5.2 - fwd * 1.6 - uTime * 6.5);
              float sideSign = side >= 0.0 ? 1.0 : -1.0;
              rSlope += rightVec * (sideSign * armBand * chevron * 0.28);
              float armLace = smoothstep(0.34, 0.78, valueNoise(uv * 2.9 + vec2(uTime * 0.4, -uTime * 0.3)));
              wakeFoam += armBand * (0.50 + 0.50 * armLace) * (0.55 + 0.45 * max(0.0, chevron));

              float sternMask = (1.0 - smoothstep(0.0, 0.75, abs(side)))
                              * smoothstep(0.4, -1.6, fwd)
                              * (1.0 - smoothstep(-2.0, -14.0, fwd))
                              * moveMask;
              wakeFoam += sternMask * (0.48 + 0.52 * armLace) * 0.95;
            }
          }

          vec3 N = normalize(vWaveNormal + vec3(-rSlope.x, 0.0, -rSlope.y));
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uSunDir);
          vec3 H = normalize(L + V);

          float cloudLight = 1.0;
          if (uQuality > 0.5) {
            float cloudMask = fbm2(uv * 0.022 + vec2(uTime * 0.016, -uTime * 0.011));
            float rawCloud = mix(0.76, 1.08, smoothstep(0.28, 0.76, cloudMask));
            cloudLight = mix(rawCloud, 1.0, clamp(uNight * 0.72 + uStormFactor * 0.65, 0.0, 1.0));
          }

          float ndotl = dot(N, L);
          float litFace = smoothstep(-0.18, 0.84, ndotl);
          float trough = smoothstep(-0.52, 0.44, vWaveHeight);

          vec3 abyssDeep = vec3(0.010, 0.095, 0.175);
          vec3 midOcean = vec3(0.022, 0.220, 0.315);
          vec3 brightShallows = vec3(0.055, 0.365, 0.455);
          vec3 waterBody = mix(abyssDeep, midOcean, trough);
          waterBody = mix(waterBody, brightShallows, litFace * (0.42 + 0.58 * trough));
          float leeShadow = smoothstep(0.32, -0.22, ndotl) * (1.0 - trough * 0.5);
          waterBody *= 1.0 - leeShadow * 0.42;
          waterBody = mix(waterBody, vec3(0.012, 0.038, 0.068), uStormFactor * 0.78);
          waterBody *= cloudLight * (0.42 + 0.58 * uDaylight) * uTint;

          float sssHeight = smoothstep(0.03, 0.48, vWaveHeight + vCrest * 0.55);
          float sssView = pow(clamp(dot(V, normalize(-L + N * 0.48)), 0.0, 1.0), 2.5) * 0.7 + 0.3;
          waterBody += vec3(0.06, 0.58, 0.54) * sssHeight * sssView * (0.55 * cloudLight) * uDaylight * (1.0 - uStormFactor * 0.65);

          float NdotV = max(dot(N, V), 0.0);
          float fresnel = 0.02 + 0.98 * pow(1.0 - NdotV, 5.0);
          vec3 R = reflect(-V, N);
          R.y = max(R.y, 0.002);
          vec3 skyRefl = mix(uSkyHorizon, uSkyTop, pow(clamp(R.y * 1.35, 0.0, 1.0), 0.72));
          float reflSun = pow(max(dot(R, L), 0.0), 6.0);
          skyRefl += uSunColor * reflSun * 0.34 * (1.0 - uStormFactor * 0.88) * (1.0 - uNight * 0.55);
          if (uQuality > 0.5) {
            float skyCloudRefl = fbm2(R.xz / (R.y + 0.16) * 0.8 + vec2(uTime * 0.02, 0.0));
            skyRefl = mix(skyRefl, mix(uSkyHorizon, uSkyTop, 0.48), smoothstep(0.40, 0.82, skyCloudRefl) * 0.24);
          }
          if (uLightningFlash > 0.005) {
            skyRefl += vec3(0.80, 0.86, 0.96) * uLightningFlash * (0.38 + 0.65 * clamp(R.y * 1.5, 0.0, 1.0));
          }
          col = mix(waterBody, skyRefl, clamp(fresnel * mix(0.94, 0.80, uStormFactor), 0.0, 0.95));

          float sunVis = (1.0 - uStormFactor * 0.92) * (1.0 - uNight * 0.62) * (0.28 + 0.72 * uDaylight);
          float ndoth = max(dot(N, H), 0.0);
          float roughNarrow = mix(0.045, 0.14, uStormFactor);
          float roughMid = mix(0.14, 0.28, uStormFactor);
          float specNarrow = ggxD(ndoth, roughNarrow) * (roughNarrow * roughNarrow) * 2.2;
          float specMid = ggxD(ndoth, roughMid) * (roughMid * roughMid) * 0.42;
          float specBroad = pow(ndoth, 14.0) * 0.14;
          col += uSunColor * (specNarrow + specMid + specBroad) * sunVis * cloudLight;

          if (uLightningFlash > 0.005) {
            vec3 flashL = normalize(vec3(-0.20, 0.55, -0.81));
            vec3 flashH = normalize(flashL + V);
            float fndoth = max(dot(N, flashH), 0.0);
            float fSharp = ggxD(fndoth, 0.09) * (0.09 * 0.09) * 1.45;
            float fBroad = ggxD(fndoth, 0.24) * (0.24 * 0.24) * 0.35;
            float flashSheen = 0.08 + 0.22 * fresnel;
            col += vec3(0.82, 0.88, 0.98) * (fSharp + fBroad + flashSheen) * uLightningFlash;
          }

          col = mix(col, acesFilm(col), 0.72);

          float foamNoise = fbm2(uv * 1.35 + vec2(uTime * 0.16, -uTime * 0.12));
          if (uQuality > 0.5) {
            float foamFine = valueNoise(uv * 3.7 - vec2(uTime * 0.28, uTime * 0.21));
            foamNoise = foamNoise * 0.58 + foamFine * 0.42;
          }
          float foamDistFade = smoothstep(145.0, 32.0, camDist);
          float stormPresence = smoothstep(0.12, 0.85, uStormFactor);
          float crestFoam = smoothstep(0.40 - uStormFactor * 0.18, 0.88, vWaveHeight + vCrest * 0.65)
                          * smoothstep(0.46, 0.78, foamNoise)
                          * (0.22 + 0.78 * stormPresence)
                          * foamDistFade;
          float slopeMag = length(rSlope) + length(vWaveNormal.xz) * 0.35;
          float stormPatch = stormPresence
                           * smoothstep(0.56, 0.84, foamNoise)
                           * smoothstep(0.16, 0.42, slopeMag)
                           * foamDistFade * 0.45;
          float foam = clamp(crestFoam * 0.72 + stormPatch + wakeFoam * 1.15, 0.0, 0.92);
          vec3 foamCol = mix(
            vec3(0.62, 0.74, 0.82),
            vec3(0.95, 0.98, 1.0),
            (0.35 + 0.65 * litFace) * cloudLight
          ) * (0.42 + 0.58 * uDaylight);
          foamCol += vec3(0.72, 0.80, 0.92) * uLightningFlash * 0.42;
          col = mix(col, foamCol, foam);

          float horizonFade = smoothstep(95.0, 360.0, camDist);
          vec3 horizonCol = uSkyHorizon * (0.85 + 0.15 * uDaylight) + vec3(0.58, 0.66, 0.76) * uLightningFlash * 0.45;
          col = mix(col, horizonCol, horizonFade * 0.88);
          if (uShowRaftFoam > 0.5) {
            outAlpha = clamp(mix(0.88, 0.99, fresnel * 0.72 + uStormFactor * 0.16) + foam * 0.18, 0.88, 0.99);
          } else {
            outAlpha = clamp(mix(0.76, 0.98, fresnel * 0.75 + uStormFactor * 0.18) + foam * 0.25, 0.76, 0.98);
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

          // Hand-drawn broken wave contours and sparse caps. The mask keeps them from
          // becoming a solid bright ribbon or a screen-wide glare patch.
          float contour = 1.0 - smoothstep(0.0, 0.038, abs(field));
          float visible = smoothstep(
            0.48,
            0.86,
            sin(uv.x * 0.075 + uv.y * 0.052 + uTime * 0.09) * 0.5 + 0.5
          );
          flood = mix(flood, vec3(0.855, 0.945, 0.920), contour * visible * 0.48);

          float camDist = length(uv - cameraPosition.xz);
          if (uQuality > 0.5) {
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

            float contour2 = 1.0 - smoothstep(0.0, 0.028, abs(field + 0.34));
            flood = mix(flood, vec3(0.790, 0.910, 0.885), contour2 * visible * 0.18);
          }

          float cap = smoothstep(0.72, 0.96, band) * smoothstep(0.55, 0.92, visible);
          flood = mix(flood, vec3(0.780, 0.900, 0.875), cap * 0.18);

          // Fine hand-painted ripple strokes, matching the reference's ink water without
          // introducing any sparkle or broad specular glare. Only evaluated near the camera in HD.
          if (uQuality > 0.5 && camDist < 58.0) {
            float detailFade = smoothstep(58.0, 38.0, camDist) * visible;
            float ripple = 1.0 - smoothstep(
              0.0,
              0.022,
              abs(sin(uv.y * 0.64 + sin(uv.x * 0.28 + uTime * 0.38) * 0.85 - uTime * 0.36))
            );
            flood = mix(flood, vec3(0.640, 0.820, 0.800), ripple * detailFade * 0.12);
            float fineLine = 1.0 - smoothstep(
              0.0,
              0.016,
              abs(sin(uv.y * 1.12 + sin(uv.x * 0.44 + uTime * 0.50) * 0.75 - uTime * 0.58))
            );
            flood = mix(flood, vec3(0.710, 0.850, 0.840), fineLine * detailFade * 0.07);
          }

          // Rain impact rings. Sparse, muted, only slightly brighter than the water.
          if (uQuality > 0.5 && camDist < 42.0) {
            float rainFade = smoothstep(42.0, 26.0, camDist);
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
              rainRing * rainFade * (0.045 + uStormFactor * 0.09)
            );
          }

          vec3 stormFlood = vec3(0.100, 0.235, 0.300);
          flood = mix(flood, stormFlood, uStormFactor * 0.22);
          flood *= 0.86 + 0.14 * uDaylight;

          // Distance haze matches the light overcast flood horizon.
          float haze = smoothstep(8.0, 62.0, camDist);
          flood = mix(flood, vec3(0.625, 0.735, 0.720), haze * 0.14);
          col = flood;
        }

        // Shelter flood-cel colour temperature already includes uTint; open-sea applies uTint to waterBody above.
        if (uStyle > 2.5) {
          col *= uTint;
        }

        if (uShowRaftFoam > 0.5) {
          vec2 center = (uRaftBounds.xy + uRaftBounds.zw) * 0.5;
          vec2 halfExt = (uRaftBounds.zw - uRaftBounds.xy) * 0.5;
          float distOut = length(max(abs(uv - center) - halfExt, 0.0));
          // At twilight/night the lit facilities spill warm light shimmering on nearby ripples.
          if (uNight > 0.01) {
            float spill = (1.0 - smoothstep(0.0, 8.8, distOut)) * uNight;
            float flicker = 0.75 + 0.25 * sin(uv.x * 1.7 + uTime * 2.1) * cos(uv.y * 1.5 - uTime * 1.6);
            float rippleBoost = uStyle <= 2.5
              ? (0.65 + 0.65 * smoothstep(0.04, 0.24, abs(sin(uv.x * 2.4 + uTime * 1.8) * cos(uv.y * 2.1 - uTime * 1.5))))
              : 1.0;
            col += vec3(1.0, 0.72, 0.36) * spill * 0.24 * flicker * rippleBoost;
          }
          if (uStyle <= 2.5 && distOut > 0.0 && distOut < 2.2) {
            // Organic frothy shoreline foam collar hugging the raft perimeter.
            float edgeNoise = valueNoise(uv * 1.45 + vec2(uTime * 0.16, -uTime * 0.12)) * 0.6
                            + valueNoise(uv * 3.3 - vec2(uTime * 0.28, uTime * 0.22)) * 0.4;
            float collarW = mix(0.68, 1.42, uStormFactor);
            float wash = 0.13 * sin(uTime * 2.1 - distOut * 2.8 + uv.x * 0.42 + uv.y * 0.35);
            float warped = distOut - (edgeNoise - 0.5) * mix(0.45, 0.95, uStormFactor) + wash;
            float collar = (1.0 - smoothstep(0.04, collarW, warped)) * smoothstep(0.0, 0.05, distOut);
            float frothMask = smoothstep(0.26, 0.68, edgeNoise + (1.0 - clamp(distOut / collarW, 0.0, 1.0)) * 0.52);
            float shoreAlpha = clamp(collar * frothMask * mix(0.86, 0.96, uStormFactor), 0.0, 0.94);
            vec3 shoreFoamCol = mix(vec3(0.84, 0.92, 0.95), vec3(0.98, 0.99, 1.0), 0.35 + 0.65 * uDaylight)
                              * (0.45 + 0.55 * uDaylight);
            shoreFoamCol += vec3(0.75, 0.82, 0.94) * uLightningFlash * 0.45;
            col = mix(col, shoreFoamCol, shoreAlpha);
            outAlpha = max(outAlpha, clamp(outAlpha + shoreAlpha * 0.22, 0.78, 0.98));
          } else if (uStyle > 2.5) {
            // Clean cartoon shoreline foam ring outside the shelter raft perimeter only
            float pulse = 0.16 + 0.12 * sin(uTime * 2.2 + uv.x * 0.45 + uv.y * 0.45);
            if (distOut > 0.0 && distOut < 0.95 + pulse) {
              col = mix(col, vec3(0.820, 0.920, 0.885), 0.50);
            }
          }
        }

        gl_FragColor = vec4(col, outAlpha);
      }
    `
  });
  const origDispose = mat.dispose.bind(mat);
  let rippleDisposed = false;
  mat.dispose = () => {
    if (!rippleDisposed) {
      rippleDisposed = true;
      rippleTex.dispose();
    }
    origDispose();
  };
  return mat;
}

export interface CloudSlot {
  x: number;
  y: number;
  z: number;
  scale: number;
}

export function createSkyBackdrop(): {
  group: THREE.Group;
  skyMat: THREE.ShaderMaterial;
  cloudMesh: THREE.InstancedMesh;
  cloudSlots: CloudSlot[];
} {
  const group = new THREE.Group();
  const skyGeo = new THREE.SphereGeometry(520, 22, 14);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTopColor: { value: new THREE.Color('#6ba5b4') },
      uHorizonColor: { value: new THREE.Color('#d4e3df') },
      uSunDir: { value: new THREE.Vector3(0.42, 0.58, -0.68).normalize() },
      uSunColor: { value: new THREE.Color(1, 0.92, 0.76) },
      uTime: { value: 0 },
      uStormFactor: { value: 0 },
      uNight: { value: 0 },
      uLightningFlash: { value: 0 }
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
      uniform vec3 uSunColor;
      uniform float uTime;
      uniform float uStormFactor;
      uniform float uNight;
      uniform float uLightningFlash;
      varying vec3 vLocalPos;

      float skyHash(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.5);
        return fract(p.x * p.y);
      }

      float skyNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(skyHash(i), skyHash(i + vec2(1.0, 0.0)), u.x),
          mix(skyHash(i + vec2(0.0, 1.0)), skyHash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      float skyFbm(vec2 p) {
        float v = skyNoise(p) * 0.58;
        v += skyNoise(p * 2.15 + vec2(13.1, 7.7)) * 0.28;
        v += skyNoise(p * 4.4 - vec2(5.3, 19.2)) * 0.14;
        return v;
      }

      void main() {
        vec3 dir = normalize(vLocalPos);
        float h = clamp(dir.y * 1.4, 0.0, 1.0);
        vec3 col = mix(uHorizonColor, uTopColor, pow(max(0.0001, h), 0.64));

        // Soft misty horizon band
        float horizonMist = exp(-abs(dir.y) * 9.0);
        col = mix(col, uHorizonColor * (1.0 + 0.06 * (1.0 - uStormFactor)), horizonMist * 0.52);

        // Diffused glowing sun disc + warm Mie aureole
        vec3 sunDir = normalize(uSunDir);
        float sunAmt = max(0.0, dot(dir, sunDir));
        float sunVis = (1.0 - uStormFactor * 0.92) * (1.0 - uNight * 0.68);
        float mieGlow = pow(max(0.0001, sunAmt), 12.0) * 0.36 + pow(max(0.0001, sunAmt), 52.0) * 0.28;
        float sunDisc = smoothstep(0.9972, 0.9994, sunAmt) * 0.50;
        col += uSunColor * (mieGlow + sunDisc) * sunVis;

        // Subtle stars on clear nights
        float clearNight = clamp(uNight * (1.0 - uStormFactor * 1.25), 0.0, 1.0) * smoothstep(0.08, 0.35, dir.y);
        if (clearNight > 0.02) {
          vec2 starUv = dir.xz / (max(dir.y, 0.05) + 0.15) * 38.0;
          vec2 cell = floor(starUv);
          vec2 f = fract(starUv) - 0.5;
          float sr = skyHash(cell);
          float star = smoothstep(0.12, 0.0, length(f)) * step(0.986, sr);
          col += vec3(0.86, 0.92, 1.0) * star * clearNight * 0.65;
        }

        // Drifting 2-layer procedural cloud dome tuned for the low three-quarter sky band
        if (dir.y > -0.01) {
          vec2 skyUv = dir.xz / (max(dir.y, 0.015) + 0.10);
          float cBase = skyFbm(skyUv * 0.42 + vec2(uTime * 0.007, uTime * 0.003));
          float cDetail = skyFbm(skyUv * 0.95 - vec2(uTime * 0.011, -uTime * 0.005));
          float cloudDensity = smoothstep(
            mix(0.42, 0.22, uStormFactor),
            mix(0.76, 0.62, uStormFactor),
            cBase * 0.62 + cDetail * 0.38
          );
          float horizonFade = smoothstep(-0.01, 0.055, dir.y);
          vec3 cloudLit = mix(uHorizonColor, uSunColor, 0.34 + 0.36 * sunAmt * (1.0 - uStormFactor));
          vec3 cloudShade = mix(
            mix(uTopColor, vec3(0.32, 0.25, 0.36), 0.45),
            vec3(0.11, 0.13, 0.19),
            0.25 + 0.68 * uStormFactor
          );
          vec3 cloudCol = mix(cloudShade, cloudLit, smoothstep(0.28, 0.76, cDetail) * (1.0 - uStormFactor * 0.58));

          // Dramatic upper-cloud silver-white flash during lightning
          float upperBank = smoothstep(0.02, 0.18, dir.y);
          cloudCol += vec3(0.84, 0.90, 1.0) * uLightningFlash * (0.48 + 0.85 * upperBank);

          col = mix(col, cloudCol, cloudDensity * horizonFade * mix(0.74, 0.92, uStormFactor));
        }

        if (uLightningFlash > 0.005) {
          col += vec3(0.62, 0.70, 0.84) * uLightningFlash * (0.28 + 0.42 * smoothstep(0.05, 0.45, dir.y));
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `
  });
  group.add(new THREE.Mesh(skyGeo, skyMat));

  // Fluffy cel-shaded comic cloud clusters (all 8 clouds instanced in 1 draw call)
  const cloudMat = new THREE.MeshBasicMaterial({ color: 0xeef0e8 });
  const p1Geo = new THREE.SphereGeometry(1, 10, 8);
  p1Geo.scale(2.4, 1.15, 1.4);
  const p2Geo = new THREE.SphereGeometry(1, 10, 8);
  p2Geo.scale(1.5, 0.9, 1.1);
  p2Geo.translate(-1.7, -0.2, 0);
  const p3Geo = new THREE.SphereGeometry(1, 10, 8);
  p3Geo.scale(1.55, 0.9, 1.1);
  p3Geo.translate(1.6, -0.25, 0.2);
  const cloudGeo = mergeGeometries([p1Geo, p2Geo, p3Geo], false)!;
  p1Geo.dispose();
  p2Geo.dispose();
  p3Geo.dispose();

  const cloudSpecs: ReadonlyArray<[number, number, number, number]> = [
    [-110, 48, -140, 5.8],
    [40, 54, -180, 6.8],
    [135, 44, -120, 5.2],
    [-160, 40, 90, 4.9],
    // Two lower banks sit near the horizon so the new three-quarter camera catches them.
    [-85, 17, -165, 4.4],
    [70, 20, -155, 5.0],
    [-12, 13, -150, 3.4],
    [145, 26, -140, 4.0]
  ];
  const cloudMesh = new THREE.InstancedMesh(cloudGeo, cloudMat, cloudSpecs.length);
  cloudMesh.frustumCulled = false;
  const cloudSlots: CloudSlot[] = [];
  const dummy = new THREE.Object3D();
  for (let i = 0; i < cloudSpecs.length; i++) {
    const [x, y, z, scale] = cloudSpecs[i];
    cloudSlots.push({ x, y, z, scale });
    dummy.position.set(x, y, z);
    dummy.scale.setScalar(scale);
    dummy.updateMatrix();
    cloudMesh.setMatrixAt(i, dummy.matrix);
  }
  cloudMesh.instanceMatrix.needsUpdate = true;
  group.add(cloudMesh);

  return { group, skyMat, cloudMesh, cloudSlots };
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
    building.position.set(rx, -2.2, rz);
    building.rotation.y = rotY;
    building.scale.setScalar(sc);
    g.add(building);
  }

  mergeStaticSubtree(g, kit, { outlineThickness: 0.06 });
  return g;
}
