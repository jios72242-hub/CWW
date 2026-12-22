import * as T from 'three';

// Pure scenery, attached to the shelter only. No changes to the ocean or navigation.
export function createAnchorage() {
  const sea = new T.Group();
  const rad = Math.PI * 2,
    rand = (() => {
      let a = 2439;
      return () => (a = (Math.imul(a, 1664525) + 1013904223) >>> 0) / 4294967296;
    })();
  const cylinder = new T.CylinderGeometry(1, 1, 1, 9),
    dome = new T.IcosahedronGeometry(1, 0);
  const batch = new Map<T.BufferGeometry, [T.Matrix4, T.Color][]>();
  function addgeo(
    geom: T.BufferGeometry,
    color: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    rx = 0,
    ry = 0,
    rz = 0
  ) {
    const a = new T.Matrix4().compose(
      new T.Vector3(x, y, z),
      new T.Quaternion().setFromEuler(new T.Euler(rx, ry, rz)),
      new T.Vector3(w, h, d)
    );
    if (!batch.has(geom)) batch.set(geom, []);
    batch.get(geom)!.push([a, new T.Color(color)]);
  }
  // Sand shelves, granite, and curved palms just beyond the anchorage.
  const lowSphere = new T.IcosahedronGeometry(1, 1);
  const frond = new T.BufferGeometry(),
    leaves: number[] = [];
  for (let j = 0; j < 6; j++) {
    const l = (i: number) => {
      let u = i / 6;
      return [u, 0.34 * Math.sin(u * Math.PI) - 0.195 * u, 0.122 * Math.sin(Math.PI * u)];
    };
    const [a, on, w] = l(j),
      [b, bn, h] = l(j + 1);
    for (const s of [-1, 1]) {
      const tri = [
        a,
        on - 0.059,
        s * w,
        a,
        on,
        0,
        b,
        bn,
        0,
        a,
        on - 0.059,
        s * w,
        b,
        bn,
        0,
        b,
        bn - 0.059,
        s * h
      ];
      for (let i = 0; i < 18; i += 9)
        leaves.push(
          ...tri.slice(i, i + 9),
          ...tri.slice(i + 6, i + 9),
          ...tri.slice(i + 3, i + 6),
          ...tri.slice(i, i + 3)
        );
    }
  }
  frond.setAttribute('position', new T.Float32BufferAttribute(leaves, 3));
  frond.computeVertexNormals();
  function palm(x: number, z: number, height: number, lean: number) {
    const y = 0.47;
    let a = x;
    for (let j = 0; j < 6; j++) {
      const w = height * (0.026 - 0.0016 * j),
        tilt = lean * (1.34 - j * 0.205);
      const dx = (height / 6) * Math.tan(tilt);
      addgeo(
        cylinder,
        j % 2 ? 0x9c633c : 0x845632,
        a + dx / 2,
        y + (height / 6) * (j + 0.5),
        z,
        w,
        height / 5.2,
        w,
        0,
        0,
        -tilt
      );
      a += dx;
    }
    const t = rand();
    for (let j = 0; j < 10; j++) {
      const length = height * (0.47 + rand() * 0.24);
      addgeo(
        frond,
        [0x2c7345, 0x5b9646, 0x73a843, 0x216f54][j % 4],
        a,
        y + height,
        z,
        length,
        length * 0.76,
        length,
        0,
        t + j * 0.634,
        0.26 - rand() * 0.54
      );
    }
  }
  for (let i = 0; i < 12; i++) {
    const a = (rad * i) / 12 + 0.24,
      x = Math.sin(a) * 70,
      z = Math.cos(a) * 70;
    const s = rand() * 1.1 + 0.81;
    addgeo(lowSphere, 0xd2b684, x, -0.23, z, 6.5 * s, 0.74 * s, 5.6 * s, 0, -a, 0.013);
    for (let j = 0; j < 15; j++) {
      const u = x + (rand() - 0.5) * 8 * s,
        v = z + (rand() - 0.5) * 5.3 * s,
        h = s * (0.48 + rand() * 1.42);
      addgeo(dome, j % 2 ? 0x606773 : 0x515965, u, 0.25, v, s * 1.24, h, s * 1.62, 0.05, rand(), 0.17);
      if (j < 11)
        addgeo(
          lowSphere,
          j % 2 ? 0x2d7650 : 0x749643,
          u,
          h * 0.77,
          v,
          s * 1.26,
          h * 0.506,
          s * 1.42,
          0.07,
          rand(),
          0.16
        );
    }
    for (let j = 0; j < 3; j++)
      palm(
        x + (j - 1) * s * 2.32,
        z + rand() - 0.5,
        (2.83 + rand() * 2.48) * Math.sqrt(s),
        j === 0 ? -0.296 : j === 1 ? 0.04 : 0.255
      );
  }
  const land = new T.MeshStandardMaterial({ roughness: 0.82 });
  for (const [geometry, parts] of batch) {
    const mesh = new T.InstancedMesh(geometry, land, parts.length);
    parts.forEach(([matrix, tint], i) => {
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, tint);
    });
    sea.add(mesh);
  }
  // A small lateen-rigged cutter on the horizon, visible from both decks.
  const cutter = new T.Group();
  sea.add(cutter);
  function rig(geom: T.BufferGeometry, col: number, x = 0, y = 0, z = 0) {
    const m = new T.Mesh(
      geom,
      new T.MeshStandardMaterial({ color: col, roughness: 0.73, side: T.DoubleSide })
    );
    m.position.set(x, y, z);
    cutter.add(m);
    return m;
  }
  function cloth(col: number, ...a: number[]) {
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(a, 3));
    geo.computeVertexNormals();
    return rig(geo, col);
  }
  function hull(r1: number, r2: number, y: number, h: number, col: number) {
    const o = rig(new T.CylinderGeometry(r1, r2, h, 12), col, 0, y, 0);
    o.scale.z = 0.306;
  }
  hull(2.37, 1.83, 0.126, 0.584, 0x154557);
  hull(2.399, 2.34, 0.434, 0.106, 0xf8e0a6);
  rig(new T.BoxGeometry(1.16, 0.316, 0.8), 0xab542b, 0.33, 0.531);
  rig(new T.CylinderGeometry(0.037, 0.071, 5.1, 8), 0x845034, 0.134, 2.86);
  cloth(0xfff0be, 0.21, 5.08, 0, 0.21, 0.986, 0, 2.358, 1.12, 0);
  cloth(0xffcd7f, 0.015, 4.54, 0.16, -0.078, 0.931, 0.16, -2.01, 1.082, 0.16);
  cloth(0xc9492c, 0.21, 1.337, -0.013, 0.21, 1.783, -0.013, 1.93, 1.337, -0.013);
  cloth(0xe24e2a, 0.126, 5.43, 0.12, 0.126, 5.053, 0.12, 1.116, 5.229, 0.12);
  cutter.position.set(-3.65, 0, 43);
  cutter.rotation.y = 0.318;
  return { sea, cutter };
}
