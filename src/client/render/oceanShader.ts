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
      uNight: { value: 0 },
      uQuality: { value: 1 },
      uSunDir: { value: new THREE.Vector3(0.42, 0.58, -0.68).normalize() },
      uSunColor: { value: new THREE.Color(1, 0.98, 0.92) },
      uSkyTop: { value: new THREE.Color('#6ba5b4') },
      uSkyHorizon: { value: new THREE.Color('#d4e3df') },
      uBoatWake: { value: new THREE.Vector4(0, 0, 0, 1) },
      uBoatSpeed: { value: 0 }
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

          wp.xyz += disp * distFade;
          vWaveHeight = disp.y * distFade;
          vWaveNormal = normalize(vec3(-slopeXZ.x * distFade, 1.0, -slopeXZ.y * distFade));
          vCrest = crest * distFade;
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

      vec2 rippleSlope(vec2 uv, float t, float camDist, float quality) {
        vec2 s = vec2(0.0);
        float medFade = smoothstep(110.0, 24.0, camDist);
        if (medFade > 0.005) {
          vec2 d1 = vec2(0.76, 0.65);
          vec2 d2 = vec2(-0.62, 0.78);
          float p1 = dot(d1, uv) * 1.05 + t * 1.55;
          float p2 = dot(d2, uv) * 1.65 - t * 1.95;
          s += d1 * (0.135 * cos(p1) * medFade);
          s += d2 * (0.115 * cos(p2) * medFade);
        }
        if (quality > 0.5 && camDist < 62.0) {
          float fineFade = smoothstep(62.0, 14.0, camDist);
          vec2 d3 = vec2(0.92, -0.39);
          vec2 d4 = vec2(0.36, 0.93);
          float p3 = dot(d3, uv) * 3.2 + t * 2.5;
          float p4 = dot(d4, uv) * 5.1 - t * 3.1;
          s += d3 * (0.095 * cos(p3) * fineFade);
          s += d4 * (0.075 * cos(p4) * fineFade);
        }
        return s;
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
          vec2 rSlope = rippleSlope(uv, uTime, camDist, uQuality) * (1.0 + uStormFactor * 0.45);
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
            float c1 = valueNoise(uv * 0.022 + vec2(uTime * 0.018, -uTime * 0.012));
            float c2 = valueNoise(uv * 0.047 - vec2(uTime * 0.011, uTime * 0.015));
            float cloudMask = c1 * 0.65 + c2 * 0.35;
            float rawCloud = mix(0.70, 1.10, smoothstep(0.28, 0.76, cloudMask));
            cloudLight = mix(rawCloud, 1.0, clamp(uNight * 0.75 + uStormFactor * 0.65, 0.0, 1.0));
          }

          float ndotl = dot(N, L);
          float litFace = smoothstep(-0.15, 0.82, ndotl);
          float trough = smoothstep(-0.55, 0.42, vWaveHeight);

          vec3 abyssDeep = vec3(0.015, 0.125, 0.255);
          vec3 midOcean = vec3(0.030, 0.345, 0.485);
          vec3 brightShallows = vec3(0.115, 0.620, 0.720);
          vec3 waterBody = mix(abyssDeep, midOcean, trough);
          waterBody = mix(waterBody, brightShallows, litFace * (0.45 + 0.55 * trough));
          float leeShadow = smoothstep(0.32, -0.22, ndotl) * (1.0 - trough * 0.5);
          waterBody *= 1.0 - leeShadow * 0.42;
          waterBody = mix(waterBody, vec3(0.05, 0.18, 0.27), uStormFactor * 0.45);
          waterBody *= cloudLight * (0.42 + 0.58 * uDaylight) * uTint;

          float sssHeight = smoothstep(0.04, 0.52, vWaveHeight + vCrest * 0.55);
          float sssView = pow(clamp(dot(V, normalize(-L + N * 0.48)), 0.0, 1.0), 2.6) * 0.7 + 0.3;
          waterBody += vec3(0.06, 0.74, 0.72) * sssHeight * sssView * (0.55 * cloudLight) * uDaylight * (1.0 - uStormFactor * 0.45);

          float fresnel = 0.04 + 0.96 * pow(1.0 - max(dot(N, V), 0.0), 4.0);
          vec3 R = reflect(-V, N);
          vec3 skyRefl = mix(uSkyHorizon, uSkyTop, pow(clamp(R.y * 1.35, 0.0, 1.0), 0.75));
          col = mix(waterBody, skyRefl, clamp(fresnel * (0.68 - uStormFactor * 0.14), 0.0, 0.74));

          float ndoth = max(dot(N, H), 0.0);
          float specBroad = pow(ndoth, 34.0) * 0.30;
          float specSharp = pow(ndoth, 210.0) * 1.55;
          col += uSunColor * (specBroad + specSharp) * cloudLight * (0.28 + 0.72 * uDaylight) * (1.0 - uStormFactor * 0.58);

          float foamNoise = valueNoise(uv * 1.45 + vec2(uTime * 0.18, -uTime * 0.14));
          if (uQuality > 0.5) {
            float foamNoise2 = valueNoise(uv * 3.8 - vec2(uTime * 0.32, uTime * 0.25));
            foamNoise = foamNoise * 0.52 + foamNoise2 * 0.48;
          }
          float crestFoam = smoothstep(0.46 - uStormFactor * 0.16, 0.92, vWaveHeight + vCrest * 0.68)
                          * smoothstep(0.48, 0.76, foamNoise);
          float slopeMag = length(rSlope) + length(vWaveNormal.xz) * 0.35;
          float contourFoam = smoothstep(0.22, 0.48, slopeMag)
                            * smoothstep(0.56, 0.86, foamNoise)
                            * (1.0 - smoothstep(32.0, 95.0, camDist));
          float stormStreak = uStormFactor * smoothstep(0.70, 0.92, foamNoise) * 0.30;
          float foam = clamp(crestFoam * 0.78 + contourFoam * 0.28 + stormStreak + wakeFoam * 1.15, 0.0, 0.92);
          vec3 foamCol = mix(vec3(0.68, 0.84, 0.90), vec3(0.98, 1.0, 1.0), (0.35 + 0.65 * litFace) * cloudLight)
                       * (0.45 + 0.55 * uDaylight);
          col = mix(col, foamCol, foam);

          float horizonFade = smoothstep(95.0, 380.0, camDist);
          col = mix(col, uSkyHorizon * (0.85 + 0.15 * uDaylight), horizonFade * 0.78);
          outAlpha = clamp(mix(0.76, 0.96, fresnel * 0.85 + uStormFactor * 0.18) + foam * 0.25, 0.74, 0.98);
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
          // At night the lit facilities spill warm light onto the water around the raft.
          if (uNight > 0.01) {
            float spill = (1.0 - smoothstep(0.0, 8.0, distOut)) * uNight;
            float flicker = 0.78 + 0.22 * sin(uv.x * 1.3 + uTime * 1.6) * cos(uv.y * 1.1 - uTime * 1.3);
            col += vec3(1.0, 0.70, 0.34) * spill * 0.20 * flicker;
          }
          // Clean cartoon shoreline foam ring outside the shelter raft perimeter only
          float pulse = 0.16 + 0.12 * sin(uTime * 2.2 + uv.x * 0.45 + uv.y * 0.45);
          if (distOut > 0.0 && distOut < 0.95 + pulse) {
            col = mix(col, vec3(0.820, 0.920, 0.885), 0.50);
          }
        }

        gl_FragColor = vec4(col, outAlpha);
      }
    `
  });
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
