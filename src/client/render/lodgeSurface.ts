import * as T from 'three';

// Identical micro-grain is used on the cut planks, house, and indoor props.
export function lodgeGrain(kind: string) {
  const rad = Math.PI * 2,
    rand = (function () {
      let a = 539;
      return () => (a = (Math.imul(a, 1664525) + 1013904223) >>> 0) / 4294967296;
    })();
  const n = 384,
    a = new Uint8Array(n * n * 4);
  const noise = (k: number, h: number) => {
    const f = Array.from({ length: k * h }, () => rand() - 0.5);
    const at = (x: number, y: number) => f[(x % k) + k * (y % h)];
    return (u: number, v: number) => {
      const s = (u + 2) * k,
        t = (v + 2) * h,
        x = Math.floor(s),
        y = Math.floor(t),
        fx = s - x,
        fy = t - y;
      return (
        (at(x, y) * (1 - fx) + at(x + 1, y) * fx) * (1 - fy) +
        (at(x, y + 1) * (1 - fx) + at(x + 1, y + 1) * fx) * fy
      );
    };
  };
  const grain = noise(8, 164),
    fine = noise(37, 196),
    fleck = noise(53, 57),
    smudge = noise(7, 9),
    fray = noise(4, 27);
  for (let i = 0; i < n * n; i++) {
    const x = (i % n) / n,
      y = Math.floor(i / n) / n,
      coarse = smudge(x, y);
    const v = y + 0.052 * coarse + 0.009 * fray(x, y) + 0.011 * Math.sin(6.283 * x);
    const w = grain(x, v) * 0.7 + fine(x, v) * 0.3,
      marks = fleck(x, y),
      small = rand() - 0.5;
    const t =
      kind === 'wood'
        ? 222 + coarse * 28 + w * 62 + marks * 16 + small * 17 + Math.sin(v * rad * 31 + w * 2) * 5
        : kind === 'cloth'
          ? 231 + (i % 2) * 8 + small * 33 + coarse * 15
          : 241 + marks * 21 + small * 13 + coarse * 15;
    a.set([Math.min(255, t), Math.min(255, t), Math.min(255, t), 255], i * 4);
  }
  const m = new T.DataTexture(a, n, n);
  m.generateMipmaps = true;
  m.minFilter = T.LinearMipmapLinearFilter;
  m.magFilter = T.LinearFilter;
  m.wrapS = m.wrapT = T.RepeatWrapping;
  m.anisotropy = 4;
  m.needsUpdate = true;
  return m;
}

export function finishLodgeMaterial(m: T.MeshStandardMaterial, maps: Map<string, T.DataTexture>) {
  const role = m.name;
  if (['wood', 'paint', 'cloth'].includes(role)) {
    if (!maps.has(role)) maps.set(role, lodgeGrain(role));
    m.map = maps.get(role)!;
    m.color.setRGB(1.09, 1.09, 1.09);
  }
  if (role === 'metal') {
    m.metalness = 0.36;
    m.roughness = 0.344;
  }
  if (role === 'light' || role === 'window') {
    m.toneMapped = false;
    m.emissiveIntensity = role === 'light' ? 2 : 1.39;
  }
  if (role === 'pane') {
    m.emissive.setHex(0x164154);
    m.emissiveIntensity = 0.42;
    m.metalness = 0.23;
  }
  m.shadowSide = T.FrontSide;
}

const flags = new WeakMap<T.Group, { attr: T.BufferAttribute; base: Float32Array } | null>();
export function sailFlag(group: T.Group, time: number): void {
  let flag = flags.get(group);
  if (flag === undefined) {
    const obj = group.getObjectByName('Burgee__cloth') as T.Mesh | undefined;
    const attr = obj?.geometry.getAttribute('position') as T.BufferAttribute | undefined;
    flag = attr ? { attr, base: Float32Array.from(attr.array) } : null;
    flags.set(group, flag);
  }
  if (!flag) return;
  const { attr, base } = flag;
  for (let i = 0; i < base.length; i += 3) {
    const x = base[i];
    attr.array[i + 2] = base[i + 2] + 0.11 * x * Math.sin(time * 3.21 - x * 5);
    attr.array[i + 1] = base[i + 1] + 0.036 * x * Math.cos(time * 2.52 - x * 3.83);
  }
  attr.needsUpdate = true;
}
