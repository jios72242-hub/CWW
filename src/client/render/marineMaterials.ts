import * as THREE from 'three';

// Tileable, object-space material noise. A single mip chain serves the entire shelter.
// Small scratches fade at distance, even on a phone at reduced render scale.
export function makeSurfaceTexture(): THREE.DataTexture {
  const size = 256;
  let seed = 72831;
  const channel = new Float32Array(size * size);
  for (let i = 0; i < channel.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    channel[i] = seed / 4294967296;
  }
  function noise(x: number, y: number, scale: number): number {
    const x0 = x - x % scale, y0 = y - y % scale;
    const x1 = (x0 + scale) % size, y1 = (y0 + scale) % size;
    const a = (x - x0) / scale, b = (y - y0) / scale;
    const u = a * a * (3 - 2 * a), v = b * b * (3 - 2 * b);
    return THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(channel[x0 + y0 * size], channel[x1 + y0 * size], u),
      THREE.MathUtils.lerp(channel[x0 + y1 * size], channel[x1 + y1 * size], u), v);
  }
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < channel.length; i++) {
    const x = i % size, y = (i / size) | 0;
    const macro = noise(x, y, 32) * 0.52 + noise(x, y, 16) * 0.31 + noise(x, y, 8) * 0.17;
    const fine = noise(x, y, 4) * 0.41 + noise(x, y, 2) * 0.25 + channel[i] * 0.34;
    data[i * 4] = macro * 255;
    data[i * 4 + 1] = fine * 255;
    data[i * 4 + 2] = channel[i] * 255;
    data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, size, size);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.needsUpdate = true;
  return tex;
}

type Surface = 'deck' | 'planks' | 'metal' | 'paint' | 'hull' | 'glass' | 'skin';
export function finishSurface(mat: THREE.MeshStandardMaterial, tex: THREE.Texture, type: Surface): void {
  const deck = type === 'deck' || type === 'metal' || type === 'planks' || type === 'paint';
  const glass = type === 'glass';
  const alongZ = type === 'planks';
  const wood = deck ? (type === 'metal' ? 'step(0.0, localP.x)' : '1.0') :
    'smoothstep(0.018, 0.095, base.r - base.g) * smoothstep(0.01, 0.065, base.g - base.b)';
  mat.customProgramCacheKey = () => 'cww-surface-1-' + type;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.marineNoise = { value: tex };
    shader.vertexShader = 'varying vec3 localP;\nvarying vec3 surfaceP;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', `
      #include <begin_vertex>
      localP = position;
      surfaceP = position;${deck ? `
      #ifdef USE_INSTANCING
        surfaceP = (instanceMatrix * vec4(position,1.0)).xyz;
      #endif` : `
      // Building parts may be drawn through a PartBatcher instance; keep their grain and
      // waterline tint in object space so batching does not change how they look.`}`
    );
    shader.fragmentShader = 'varying vec3 localP;\nvarying vec3 surfaceP;\nuniform sampler2D marineNoise;\n' + shader.fragmentShader;
    if (glass) {
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
        float fresnel = pow(1.0 - clamp(dot(normal,normalize(vViewPosition)),0.0,1.0),3.0);
        vec3 worldN = inverseTransformDirection(normal,viewMatrix);
        float sky = smoothstep(-0.18,0.28,worldN.y);
        outgoingLight += vec3(0.41,0.75,0.89) * (0.08 + 0.47*fresnel + 0.13*sky);
        diffuseColor.a = clamp(0.32 + 0.51*fresnel,0.0,0.87);
        #include <opaque_fragment>`);
      return;
    }
    if (type === 'skin') {
      // Wet hide: soft blotches and a sea-sky sheen, none of the hull's rust, grain or tar line.
      shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `
        #include <color_fragment>
        vec2 st = surfaceP.xz + surfaceP.y * vec2(0.53,0.83);
        vec3 blotch = texture2D(marineNoise, st * 0.61).rgb - 0.5;
        float mottle = blotch.g*.30 + blotch.r*.22;
        diffuseColor.rgb *= (1.0 + mottle) * 1.5;
      `).replace('#include <metalnessmap_fragment>', `
        #include <metalnessmap_fragment>
        roughnessFactor = clamp(.44 + mottle*.5, .28, .7);
        metalnessFactor = 0.0;
      `).replace('#include <opaque_fragment>', `
        vec3 R = reflect(-normalize(vViewPosition), normal);
        float horizon = smoothstep(-.22,.29,inverseTransformDirection(R,viewMatrix).y);
        float grazing = pow(1.0-max(dot(normal,normalize(vViewPosition)),0.0),3.0);
        vec3 environment = mix(vec3(.11,.28,.32),vec3(.68,.84,.94),horizon);
        float brightness = clamp(dot(totalDiffuse,vec3(.52,1.52,.32)),.09,.79);
        outgoingLight += environment * (.05 + .3*grazing) * brightness;
        #include <opaque_fragment>
      `);
      return;
    }
    shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `
      #include <color_fragment>
      vec3 base = diffuseColor.rgb;
      float wood = ${wood};
      vec2 st = surfaceP.${alongZ ? 'zx' : 'xz'} + surfaceP.y * vec2(0.53,0.83);
      vec3 paint = texture2D(marineNoise, st * 0.79).rgb;
      vec2 grainUV = st * vec2(0.27, 2.85);
      grainUV.y += (paint.r - 0.5) * 0.085;
      vec3 grain = texture2D(marineNoise, grainUV).rgb;
      float knots = smoothstep(0.54,0.84,grain.r*0.64 + grain.g*0.36);
      float wear = smoothstep(0.592,0.755,paint.r*0.54 + paint.g*0.46);
      float pores = (grain.g-.5)*.85 + (grain.r-.5)*.56 - knots*.31;
      float tone = (paint.g-.5)*.52 + (paint.r-.5)*.31 + (paint.b-.5)*.19;
      base *= 1.0 + mix(tone,pores,wood);
      base = mix(base,vec3(.31,.131,.051),wear * (1.0-wood) * 0.38);
      ${deck ? `
        float side = max(abs(localP.x),abs(localP.z));
        float bevel = smoothstep(1.30,1.458,side);
        base *= 1.0-bevel*.27;
        base *= .85+.23*paint.r;
        float bare = smoothstep(.50,.87,paint.r*.59+grain.g*.41+bevel*.17);
        base = mix(base,vec3(.39,.23,.128),bare*wood*.41);
      ` : `
        // Cool damp timbers at the waterline, warmer sun-bleached panels higher up.
        base *= mix(vec3(.68,.77,.8),vec3(1.0), smoothstep(.06,.44,surfaceP.y));
      `}
      diffuseColor.rgb = base * ${deck ? '1.21' : '1.43'};
    `).replace('#include <metalnessmap_fragment>', `
      #include <metalnessmap_fragment>
      float metal = (1.0-wood) * (1.0-wear);
      roughnessFactor = clamp(.77 - metal*.34 + (paint.g-.5)*.32, .3, .92);
      metalnessFactor = metal*.26;
    `).replace('#include <opaque_fragment>', `
      // A broad sea/sky reflection, modulated by the actual daylight. No environment capture.
      vec3 R = reflect(-normalize(vViewPosition), normal);
      float horizon = smoothstep(-.22,.29,inverseTransformDirection(R,viewMatrix).y);
      float grazing = pow(1.0-max(dot(normal,normalize(vViewPosition)),0.0),3.0);
      vec3 environment = mix(vec3(.11,.28,.32),vec3(.68,.84,.94),horizon);
      float brightness = clamp(dot(totalDiffuse,vec3(.52,1.52,.32)),.09,.79);
      outgoingLight += environment * (.034 + .18*metal + .18*grazing) * brightness;
      #include <opaque_fragment>
    `);
  };
}

export function deckSurface(type: 'deck' | 'planks' | 'metal' | 'paint', tex: THREE.Texture): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({vertexColors:true});
  finishSurface(mat, tex, type);
  return mat;
}
