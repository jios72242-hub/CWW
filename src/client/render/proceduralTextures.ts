import * as THREE from 'three';

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

function finalizeTexture(canvas: HTMLCanvasElement, repeatX = 1, repeatY = 1): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export interface MaterialKit {
  textures: THREE.Texture[];
  toonGradient: THREE.DataTexture;
  outlineMat: THREE.MeshBasicMaterial;
  woodDeck: THREE.MeshToonMaterial;
  woodTrim: THREE.MeshToonMaterial;
  rustIron: THREE.MeshToonMaterial;
  steel: THREE.MeshToonMaterial;
  darkSteel: THREE.MeshToonMaterial;
  hullRed: THREE.MeshToonMaterial;
  ceramicWhite: THREE.MeshToonMaterial;
  brassGold: THREE.MeshToonMaterial;
  copper: THREE.MeshToonMaterial;
  hazard: THREE.MeshToonMaterial;
  glassCyan: THREE.MeshToonMaterial;
  glowCyan: THREE.MeshBasicMaterial;
  glowYellow: THREE.MeshBasicMaterial;
  barrelBlue: THREE.MeshToonMaterial;
  barrelYellow: THREE.MeshToonMaterial;
  ropeTan: THREE.MeshToonMaterial;
  seabed: THREE.MeshToonMaterial;
  pirateHull: THREE.MeshToonMaterial;
  portRed: THREE.MeshBasicMaterial;
  portBlue: THREE.MeshBasicMaterial;
  portYellow: THREE.MeshBasicMaterial;
  dispose: () => void;
}

/**
 * Adds a uniform comic-book ink outline shell around mesh children of `root`.
 * Matches the bold cel-shaded outlines in the reference artworks at minimal draw cost.
 */
export function addComicOutline(
  root: THREE.Object3D,
  outlineMat: THREE.Material,
  scaleFactor = 1.06
): void {
  const originals: THREE.Mesh[] = [];
  root.traverse((obj) => {
    if (
      obj instanceof THREE.Mesh &&
      !obj.userData.isOutline &&
      !obj.userData.noOutline &&
      !(obj.material instanceof THREE.MeshBasicMaterial && (obj.material as THREE.MeshBasicMaterial).transparent)
    ) {
      originals.push(obj);
    }
  });
  for (const mesh of originals) {
    const shell = new THREE.Mesh(mesh.geometry, outlineMat);
    shell.userData.isOutline = true;
    shell.scale.setScalar(scaleFactor);
    mesh.add(shell);
  }
}

export function createMaterialKit(): MaterialKit {
  // 4-step crisp comic cel-shading gradient map (linear data, NearestFilter)
  const steps = new Uint8Array([92, 165, 224, 255]);
  const toonGradient = new THREE.DataTexture(steps, 4, 1, THREE.RedFormat);
  toonGradient.minFilter = THREE.NearestFilter;
  toonGradient.magFilter = THREE.NearestFilter;
  toonGradient.generateMipmaps = false;
  toonGradient.needsUpdate = true;

  // 1. Hand-painted stylized warm honey-oak planks with bold comic ink seams
  const [woodCanvas, wCtx] = makeCanvas(256);
  wCtx.fillStyle = '#d9914c';
  wCtx.fillRect(0, 0, 256, 256);
  const plankPalette = ['#e09b56', '#cc8340', '#e6a35e', '#d28a46'];
  for (let row = 0; row < 4; row++) {
    const y = row * 64;
    const seamX = row % 2 === 0 ? 128 : 64;
    wCtx.fillStyle = plankPalette[row % plankPalette.length];
    wCtx.fillRect(0, y + 4, 256, 56);
    // Bright top bevel stroke
    wCtx.fillStyle = 'rgba(255, 244, 214, 0.35)';
    wCtx.fillRect(0, y + 4, 256, 4);
    // Bold comic plank outline
    wCtx.fillStyle = '#271a12';
    wCtx.fillRect(0, y, 256, 4);
    wCtx.fillRect(seamX, y, 4, 64);

    // Stylised hand-drawn grain marks
    wCtx.fillStyle = 'rgba(85, 42, 16, 0.25)';
    for (let g = 0; g < 3; g++) {
      wCtx.fillRect(((g * 73 + row * 31) % 190) + 12, y + 16 + g * 14, 42, 3);
    }
    // Iron nail heads with ink ring
    for (const [nx, ny] of [
      [14, y + 18],
      [14, y + 46],
      [seamX - 12, y + 18],
      [seamX - 12, y + 46]
    ]) {
      wCtx.fillStyle = '#1b242c';
      wCtx.beginPath();
      wCtx.arc(nx, ny, 4, 0, Math.PI * 2);
      wCtx.fill();
      wCtx.fillStyle = '#94a3b8';
      wCtx.beginPath();
      wCtx.arc(nx, ny, 2.2, 0, Math.PI * 2);
      wCtx.fill();
    }
  }
  // Wasteland weathering: rust bleed, salt streaks and hairline cracks over the planks.
  wCtx.fillStyle = 'rgba(92, 48, 18, 0.16)';
  for (let i = 0; i < 12; i++) {
    wCtx.beginPath();
    wCtx.ellipse((i * 67 + 13) % 256, (i * 43 + 7) % 256, 12 + (i % 3) * 7, 4 + (i % 4) * 2, 0.5, 0, Math.PI * 2);
    wCtx.fill();
  }
  wCtx.fillStyle = 'rgba(210, 226, 232, 0.10)';
  for (let i = 0; i < 7; i++) {
    wCtx.fillRect((i * 53 + 19) % 256, (i * 37) % 256, 3, 22 + (i % 4) * 10);
  }
  wCtx.strokeStyle = 'rgba(34, 22, 12, 0.28)';
  wCtx.lineWidth = 1.6;
  for (let i = 0; i < 6; i++) {
    const cx = (i * 71 + 31) % 240;
    const cy = (i * 47 + 11) % 240;
    wCtx.beginPath();
    wCtx.moveTo(cx, cy);
    wCtx.lineTo(cx + 14 + (i % 4) * 6, cy + 6);
    wCtx.lineTo(cx + 26 + (i % 3) * 5, cy + 2);
    wCtx.stroke();
  }
  const woodTex = finalizeTexture(woodCanvas, 1, 1);

  // 2. Patchwork rusted scrap iron plate texture
  const [rustCanvas, rCtx] = makeCanvas(256);
  rCtx.fillStyle = '#78889b';
  rCtx.fillRect(0, 0, 256, 256);
  rCtx.fillStyle = '#93a3b5';
  rCtx.fillRect(6, 6, 118, 118);
  rCtx.fillStyle = '#c46437';
  rCtx.fillRect(132, 6, 118, 118);
  rCtx.fillStyle = '#6b7c90';
  rCtx.fillRect(6, 132, 118, 118);
  rCtx.fillStyle = '#a85d3b';
  rCtx.fillRect(132, 132, 118, 118);
  rCtx.strokeStyle = '#1b242c';
  rCtx.lineWidth = 6;
  rCtx.strokeRect(3, 3, 124, 124);
  rCtx.strokeRect(129, 3, 124, 124);
  rCtx.strokeRect(3, 129, 124, 124);
  rCtx.strokeRect(129, 129, 124, 124);
  // Rust blooms, weld scratches and chipped paint for the dieselpunk scrap look.
  for (let i = 0; i < 14; i++) {
    rCtx.fillStyle = i % 2 === 0 ? 'rgba(150, 70, 26, 0.35)' : 'rgba(60, 44, 36, 0.28)';
    rCtx.beginPath();
    rCtx.ellipse((i * 47 + 9) % 256, (i * 71 + 5) % 256, 8 + (i % 4) * 5, 3 + (i % 3) * 3, 0.4, 0, Math.PI * 2);
    rCtx.fill();
  }
  rCtx.strokeStyle = 'rgba(232, 238, 244, 0.28)';
  rCtx.lineWidth = 1.4;
  for (let i = 0; i < 8; i++) {
    rCtx.beginPath();
    rCtx.moveTo((i * 59 + 7) % 250, (i * 83 + 3) % 250);
    rCtx.lineTo((i * 59 + 47) % 250, (i * 83 + 17) % 250);
    rCtx.stroke();
  }
  const rustTex = finalizeTexture(rustCanvas, 1, 1);

  // 3. Bold yellow/black hazard stripe texture
  const [hazCanvas, hCtx] = makeCanvas(128);
  hCtx.fillStyle = '#fbbf24';
  hCtx.fillRect(0, 0, 128, 128);
  hCtx.fillStyle = '#1b242c';
  for (let i = -128; i < 256; i += 32) {
    hCtx.beginPath();
    hCtx.moveTo(i, 0);
    hCtx.lineTo(i + 15, 0);
    hCtx.lineTo(i + 143, 128);
    hCtx.lineTo(i + 128, 128);
    hCtx.closePath();
    hCtx.fill();
  }
  // Chipped paint and scuffed edges so the hazard plating reads as salvaged scrap.
  hCtx.fillStyle = 'rgba(120, 118, 108, 0.28)';
  for (let i = 0; i < 18; i++) {
    hCtx.fillRect((i * 29 + 7) % 120, (i * 41 + 11) % 120, 3 + (i % 4) * 3, 2 + (i % 3) * 3);
  }
  hCtx.strokeStyle = 'rgba(28, 26, 22, 0.42)';
  hCtx.lineWidth = 1.5;
  for (let i = 0; i < 7; i++) {
    hCtx.beginPath();
    hCtx.moveTo((i * 37 + 9) % 122, (i * 53 + 5) % 122);
    hCtx.lineTo((i * 37 + 31) % 122, (i * 53 + 19) % 122);
    hCtx.stroke();
  }
  const hazTex = finalizeTexture(hazCanvas, 2, 1);

  // 4. Stylized ocean seabed
  const [seaCanvas, seaCtx] = makeCanvas(256);
  seaCtx.fillStyle = '#126483';
  seaCtx.fillRect(0, 0, 256, 256);
  seaCtx.fillStyle = 'rgba(103, 232, 249, 0.2)';
  for (let i = 0; i < 16; i++) {
    seaCtx.beginPath();
    seaCtx.ellipse((i * 53) % 240 + 8, (i * 71) % 240 + 8, 26, 12, 0.35, 0, Math.PI * 2);
    seaCtx.fill();
  }
  const seabedTex = finalizeTexture(seaCanvas, 18, 18);

  const outlineMat = new THREE.MeshBasicMaterial({
    color: 0x1b242c,
    side: THREE.BackSide
  });

  const toon = (opts: THREE.MeshToonMaterialParameters) => {
    const m = new THREE.MeshToonMaterial({ ...opts, gradientMap: toonGradient });
    m.userData.sharedMat = true;
    return m;
  };

  const woodDeck = toon({ map: woodTex, color: 0xffffff });
  const woodTrim = toon({ color: 0x9b5a25 });
  const rustIron = toon({ map: rustTex, color: 0xffffff });
  const steel = toon({ color: 0x8ea2b8 });
  const darkSteel = toon({ color: 0x3b4958 });
  const hullRed = toon({ color: 0xef4444 });
  const ceramicWhite = toon({ color: 0xfef3c7 });
  const brassGold = toon({ color: 0xfacc15, emissive: 0x713f12, emissiveIntensity: 0.18 });
  const copper = toon({ color: 0xea580c });
  const hazard = toon({ map: hazTex, color: 0xffffff });
  const glassCyan = toon({ color: 0x38bdf8, transparent: true, opacity: 0.68 });
  const glowCyan = new THREE.MeshBasicMaterial({ color: 0x22d3ee });
  const glowYellow = new THREE.MeshBasicMaterial({ color: 0xfde047 });
  const barrelBlue = toon({ color: 0x2596ff });
  const barrelYellow = toon({ color: 0xfbbf24 });
  const ropeTan = toon({ color: 0xd6b07a });
  const seabed = toon({ map: seabedTex, color: 0x157496 });
  const pirateHull = toon({ color: 0x334155, emissive: 0x7f1d1d, emissiveIntensity: 0.16 });

  const portRed = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  const portBlue = new THREE.MeshBasicMaterial({ color: 0x0ea5e9 });
  const portYellow = new THREE.MeshBasicMaterial({ color: 0xfacc15 });

  const textures: THREE.Texture[] = [toonGradient, woodTex, rustTex, hazTex, seabedTex];

  // Asynchronously upgrade procedural materials with generated bright comic WebP textures
  // stored in `public/assets/textures/` when running in a browser context.
  if (typeof Image !== 'undefined') {
    const baseUrl =
      (typeof import.meta !== 'undefined' && (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL) ||
      './';
    const prefix = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    const swapMap = (
      file: string,
      mat: THREE.MeshToonMaterial,
      repeatX: number,
      repeatY: number
    ) => {
      const img = new Image();
      img.onload = () => {
        const tex = new THREE.Texture(img);
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.repeat.set(repeatX, repeatY);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.needsUpdate = true;
        textures.push(tex);
        mat.map = tex;
        mat.needsUpdate = true;
      };
      img.src = `${prefix}assets/textures/${file}`;
    };
    swapMap('wood_deck.webp', woodDeck, 1, 1);
    swapMap('rust_iron.webp', rustIron, 1, 1);
    swapMap('hazard_steel.webp', hazard, 2, 1);
    swapMap('sea_ripple.webp', seabed, 18, 18);
  }
  const materials: THREE.Material[] = [
    outlineMat,
    woodDeck,
    woodTrim,
    rustIron,
    steel,
    darkSteel,
    hullRed,
    ceramicWhite,
    brassGold,
    copper,
    hazard,
    glassCyan,
    glowCyan,
    glowYellow,
    barrelBlue,
    barrelYellow,
    ropeTan,
    seabed,
    pirateHull,
    portRed,
    portBlue,
    portYellow
  ];
  for (const m of materials) m.userData.sharedMat = true;

  return {
    textures,
    toonGradient,
    outlineMat,
    woodDeck,
    woodTrim,
    rustIron,
    steel,
    darkSteel,
    hullRed,
    ceramicWhite,
    brassGold,
    copper,
    hazard,
    glassCyan,
    glowCyan,
    glowYellow,
    barrelBlue,
    barrelYellow,
    ropeTan,
    seabed,
    pirateHull,
    portRed,
    portBlue,
    portYellow,
    dispose: () => {
      textures.forEach((t) => t.dispose());
      materials.forEach((m) => m.dispose());
    }
  };
}
