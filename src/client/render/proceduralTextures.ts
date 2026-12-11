import * as THREE from 'three';

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return [canvas, ctx];
}

function makeFallbackDataTexture(hex: number, repeatX = 1, repeatY = 1): THREE.DataTexture {
  const r = (hex >> 16) & 0xff;
  const g = (hex >> 8) & 0xff;
  const b = hex & 0xff;
  const data = new Uint8Array([
    r, g, b, 255, r, g, b, 255,
    r, g, b, 255, r, g, b, 255
  ]);
  const tex = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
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

  // 1. High-craft 512x512 hand-painted warm honey-oak planks with bold comic ink seams
  const woodPair = makeCanvas(512);
  let woodTex: THREE.Texture;
  if (!woodPair) {
    woodTex = makeFallbackDataTexture(0xd9914c, 1, 1);
  } else {
    const [woodCanvas, wCtx] = woodPair;
    wCtx.fillStyle = '#cf8542';
    wCtx.fillRect(0, 0, 512, 512);
    const plankPalette = ['#e29e58', '#cb813d', '#e8a762', '#d48b46'];
    const plankEdgeBottom = ['rgba(94, 46, 16, 0.34)', 'rgba(84, 38, 12, 0.38)'];
    for (let row = 0; row < 4; row++) {
      const y = row * 128;
      const seamX = row % 2 === 0 ? 256 : 128;
      const secSeamX = row % 2 === 0 ? 448 : 384;
      wCtx.fillStyle = plankPalette[row % plankPalette.length];
      wCtx.fillRect(0, y + 6, 512, 118);

      // Bright top bevel stroke & warm lower bevel shadow
      wCtx.fillStyle = 'rgba(255, 245, 218, 0.38)';
      wCtx.fillRect(0, y + 6, 512, 6);
      wCtx.fillStyle = plankEdgeBottom[row % 2];
      wCtx.fillRect(0, y + 116, 512, 8);

      // Layered wavy wood grain lines
      for (let g = 0; g < 7; g++) {
        const gy = y + 18 + g * 15;
        wCtx.strokeStyle = g % 2 === 0 ? 'rgba(92, 46, 16, 0.24)' : 'rgba(255, 232, 190, 0.16)';
        wCtx.lineWidth = g % 3 === 0 ? 2.8 : 1.8;
        wCtx.beginPath();
        wCtx.moveTo(0, gy);
        wCtx.bezierCurveTo(140, gy + ((g + row) % 2 === 0 ? 5 : -4), 320, gy + ((g + row) % 2 === 0 ? -4 : 5), 512, gy);
        wCtx.stroke();
      }

      // Organic wood knot with concentric grain rings
      const kx = ((row * 173 + 96) % 360) + 70;
      const ky = y + 64 + ((row % 2 === 0 ? 1 : -1) * 14);
      for (let ring = 3; ring >= 1; ring--) {
        wCtx.strokeStyle = ring === 1 ? 'rgba(54, 24, 8, 0.42)' : 'rgba(92, 46, 16, 0.25)';
        wCtx.lineWidth = ring === 1 ? 2.4 : 1.6;
        wCtx.beginPath();
        wCtx.ellipse(kx, ky, ring * 14, ring * 6.5, 0.08 * (row - 1.5), 0, Math.PI * 2);
        wCtx.stroke();
      }
      wCtx.fillStyle = 'rgba(66, 31, 12, 0.45)';
      wCtx.beginPath();
      wCtx.ellipse(kx, ky, 6, 3.2, 0.1, 0, Math.PI * 2);
      wCtx.fill();

      // Bold comic plank outlines & butt-joint bevels
      wCtx.fillStyle = '#1b242c';
      wCtx.fillRect(0, y, 512, 6);
      wCtx.fillRect(seamX, y, 6, 128);
      wCtx.fillRect(secSeamX, y, 5, 128);
      wCtx.fillStyle = 'rgba(255, 244, 214, 0.24)';
      wCtx.fillRect(seamX + 6, y + 8, 3, 114);
      wCtx.fillRect(secSeamX + 5, y + 8, 3, 114);

      // Iron nail heads with bold ink ring & metallic highlight
      for (const [nx, ny] of [
        [24, y + 32],
        [24, y + 96],
        [seamX - 20, y + 32],
        [seamX - 20, y + 96],
        [seamX + 22, y + 32],
        [seamX + 22, y + 96],
        [secSeamX - 18, y + 32],
        [secSeamX - 18, y + 96]
      ]) {
        wCtx.fillStyle = '#1b242c';
        wCtx.beginPath();
        wCtx.arc(nx, ny, 7.5, 0, Math.PI * 2);
        wCtx.fill();
        wCtx.fillStyle = '#7c8ea3';
        wCtx.beginPath();
        wCtx.arc(nx, ny, 4.4, 0, Math.PI * 2);
        wCtx.fill();
        wCtx.fillStyle = '#e2e8f0';
        wCtx.beginPath();
        wCtx.arc(nx - 1.3, ny - 1.3, 1.8, 0, Math.PI * 2);
        wCtx.fill();
      }
    }
    // Wasteland weathering: rust bleed around nails, salt streaks & hairline cracks
    wCtx.fillStyle = 'rgba(116, 56, 20, 0.18)';
    for (let i = 0; i < 18; i++) {
      wCtx.beginPath();
      wCtx.ellipse((i * 89 + 21) % 512, (i * 67 + 15) % 512, 18 + (i % 4) * 9, 6 + (i % 3) * 3, 0.45, 0, Math.PI * 2);
      wCtx.fill();
    }
    wCtx.fillStyle = 'rgba(226, 240, 246, 0.14)';
    for (let i = 0; i < 12; i++) {
      wCtx.fillRect((i * 97 + 33) % 508, (i * 71) % 480, 4, 34 + (i % 4) * 16);
    }
    wCtx.strokeStyle = 'rgba(27, 36, 44, 0.34)';
    wCtx.lineWidth = 2.2;
    for (let i = 0; i < 10; i++) {
      const cx = (i * 113 + 41) % 460;
      const cy = (i * 83 + 19) % 480;
      wCtx.beginPath();
      wCtx.moveTo(cx, cy);
      wCtx.lineTo(cx + 24 + (i % 4) * 10, cy + 9);
      wCtx.lineTo(cx + 46 + (i % 3) * 8, cy + 3);
      wCtx.stroke();
    }
    woodTex = finalizeTexture(woodCanvas, 1, 1);
  }

  // 2. High-craft 512x512 patchwork rusted scrap iron plate texture
  const rustPair = makeCanvas(512);
  let rustTex: THREE.Texture;
  if (!rustPair) {
    rustTex = makeFallbackDataTexture(0x93a3b5, 1, 1);
  } else {
    const [rustCanvas, rCtx] = rustPair;
    rCtx.fillStyle = '#5f6f82';
    rCtx.fillRect(0, 0, 512, 512);
    const panels: Array<{ x: number; y: number; w: number; h: number; base: string; hi: string }> = [
      { x: 10, y: 10, w: 238, h: 238, base: '#94a4b6', hi: '#b4c2d0' },
      { x: 262, y: 10, w: 240, h: 238, base: '#c46437', hi: '#db7d4d' },
      { x: 10, y: 262, w: 238, h: 240, base: '#6d7e92', hi: '#8b9db2' },
      { x: 262, y: 262, w: 240, h: 240, base: '#a85c3a', hi: '#c77751' }
    ];
    for (const p of panels) {
      rCtx.fillStyle = p.base;
      rCtx.fillRect(p.x, p.y, p.w, p.h);
      // Bevel highlight & lower shadow
      rCtx.fillStyle = p.hi;
      rCtx.fillRect(p.x, p.y, p.w, 8);
      rCtx.fillRect(p.x, p.y, 8, p.h);
      rCtx.fillStyle = 'rgba(27, 36, 44, 0.25)';
      rCtx.fillRect(p.x, p.y + p.h - 10, p.w, 10);
      rCtx.fillRect(p.x + p.w - 10, p.y, 10, p.h);
      // Bold comic ink panel seam
      rCtx.strokeStyle = '#1b242c';
      rCtx.lineWidth = 9;
      rCtx.strokeRect(p.x - 4, p.y - 4, p.w + 8, p.h + 8);
      // Corner rivets with ink ring + specular dot
      for (const [rx, ry] of [
        [p.x + 22, p.y + 22],
        [p.x + p.w - 22, p.y + 22],
        [p.x + 22, p.y + p.h - 22],
        [p.x + p.w - 22, p.y + p.h - 22],
        [p.x + p.w * 0.5, p.y + 22],
        [p.x + p.w * 0.5, p.y + p.h - 22]
      ]) {
        rCtx.fillStyle = '#1b242c';
        rCtx.beginPath();
        rCtx.arc(rx, ry, 8, 0, Math.PI * 2);
        rCtx.fill();
        rCtx.fillStyle = '#cbd5e1';
        rCtx.beginPath();
        rCtx.arc(rx, ry, 5, 0, Math.PI * 2);
        rCtx.fill();
        rCtx.fillStyle = '#f8fafc';
        rCtx.beginPath();
        rCtx.arc(rx - 1.5, ry - 1.5, 2, 0, Math.PI * 2);
        rCtx.fill();
      }
    }
    // Rust patina blooms, pitting, salt drips & weld scratches
    for (let i = 0; i < 28; i++) {
      rCtx.fillStyle =
        i % 3 === 0
          ? 'rgba(154, 68, 22, 0.36)'
          : i % 3 === 1
            ? 'rgba(186, 88, 34, 0.28)'
            : 'rgba(54, 40, 34, 0.26)';
      rCtx.beginPath();
      rCtx.ellipse(
        (i * 79 + 19) % 512,
        (i * 113 + 11) % 512,
        14 + (i % 5) * 9,
        6 + (i % 4) * 5,
        (i % 5) * 0.4,
        0,
        Math.PI * 2
      );
      rCtx.fill();
    }
    // Salt streaks
    rCtx.fillStyle = 'rgba(226, 240, 248, 0.14)';
    for (let i = 0; i < 12; i++) {
      rCtx.fillRect((i * 83 + 27) % 504, (i * 47 + 14) % 440, 4 + (i % 2) * 2, 36 + (i % 4) * 18);
    }
    // Weld scratches & bright gouges
    rCtx.lineWidth = 2.2;
    for (let i = 0; i < 14; i++) {
      const sx = (i * 97 + 13) % 480;
      const sy = (i * 131 + 9) % 480;
      rCtx.strokeStyle = i % 2 === 0 ? 'rgba(241, 245, 249, 0.34)' : 'rgba(27, 36, 44, 0.36)';
      rCtx.beginPath();
      rCtx.moveTo(sx, sy);
      rCtx.lineTo(sx + 56, sy + 18 + (i % 3) * 8);
      rCtx.stroke();
    }
    rustTex = finalizeTexture(rustCanvas, 1, 1);
  }

  // 3. High-craft 512x512 scuffed yellow/black hazard stripe texture
  const hazPair = makeCanvas(512);
  let hazTex: THREE.Texture;
  if (!hazPair) {
    hazTex = makeFallbackDataTexture(0xfbbf24, 2, 1);
  } else {
    const [hazCanvas, hCtx] = hazPair;
    hCtx.fillStyle = '#fbbf24';
    hCtx.fillRect(0, 0, 512, 512);
    // Warm sunlit highlight band on yellow stripes
    hCtx.fillStyle = 'rgba(254, 249, 195, 0.28)';
    hCtx.fillRect(0, 0, 512, 36);
    hCtx.fillStyle = '#1b242c';
    for (let i = -512; i < 1024; i += 128) {
      hCtx.beginPath();
      hCtx.moveTo(i, 0);
      hCtx.lineTo(i + 60, 0);
      hCtx.lineTo(i + 572, 512);
      hCtx.lineTo(i + 512, 512);
      hCtx.closePath();
      hCtx.fill();
    }
    // Chipped paint exposing dark steel/rust & scuffed edges
    for (let i = 0; i < 42; i++) {
      hCtx.fillStyle = i % 3 === 0 ? 'rgba(154, 72, 26, 0.34)' : 'rgba(148, 163, 184, 0.34)';
      hCtx.fillRect((i * 67 + 15) % 496, (i * 89 + 21) % 496, 8 + (i % 4) * 7, 5 + (i % 3) * 6);
    }
    hCtx.strokeStyle = 'rgba(28, 26, 22, 0.45)';
    hCtx.lineWidth = 2.6;
    for (let i = 0; i < 14; i++) {
      const sx = (i * 73 + 17) % 470;
      const sy = (i * 107 + 11) % 470;
      hCtx.beginPath();
      hCtx.moveTo(sx, sy);
      hCtx.lineTo(sx + 48, sy + 26);
      hCtx.stroke();
    }
    // Ink border & corner rivets
    hCtx.strokeStyle = '#1b242c';
    hCtx.lineWidth = 8;
    hCtx.strokeRect(4, 4, 504, 504);
    for (const [rx, ry] of [
      [26, 26],
      [486, 26],
      [26, 486],
      [486, 486]
    ]) {
      hCtx.fillStyle = '#1b242c';
      hCtx.beginPath();
      hCtx.arc(rx, ry, 9, 0, Math.PI * 2);
      hCtx.fill();
      hCtx.fillStyle = '#94a3b8';
      hCtx.beginPath();
      hCtx.arc(rx, ry, 5.2, 0, Math.PI * 2);
      hCtx.fill();
    }
    hazTex = finalizeTexture(hazCanvas, 2, 1);
  }

  // 4. Stylized 512x512 ocean seabed
  const seaPair = makeCanvas(512);
  let seabedTex: THREE.Texture;
  if (!seaPair) {
    seabedTex = makeFallbackDataTexture(0x126483, 18, 18);
  } else {
    const [seaCanvas, seaCtx] = seaPair;
    seaCtx.fillStyle = '#126483';
    seaCtx.fillRect(0, 0, 512, 512);
    seaCtx.fillStyle = 'rgba(103, 232, 249, 0.18)';
    for (let i = 0; i < 28; i++) {
      seaCtx.beginPath();
      seaCtx.ellipse((i * 103) % 480 + 16, (i * 139) % 480 + 16, 48, 22, 0.35 + (i % 3) * 0.2, 0, Math.PI * 2);
      seaCtx.fill();
    }
    seaCtx.strokeStyle = 'rgba(186, 230, 253, 0.16)';
    seaCtx.lineWidth = 3;
    for (let i = 0; i < 12; i++) {
      const y = (i * 44 + 18) % 512;
      seaCtx.beginPath();
      seaCtx.moveTo(0, y);
      seaCtx.bezierCurveTo(170, y + 18, 340, y - 18, 512, y);
      seaCtx.stroke();
    }
    seabedTex = finalizeTexture(seaCanvas, 18, 18);
  }

  const outlineMat = new THREE.MeshBasicMaterial({
    color: 0x1b242c,
    side: THREE.BackSide
  });

  const toon = (opts: THREE.MeshToonMaterialParameters) =>
    new THREE.MeshToonMaterial({ ...opts, gradientMap: toonGradient });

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
  for (const m of materials) {
    m.userData.sharedMat = true;
  }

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
