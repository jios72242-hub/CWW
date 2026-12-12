import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const ROOT = process.cwd();
const MODELS_DIR = path.join(ROOT, 'public', 'assets', 'models');
const MANIFEST_PATH = path.join(MODELS_DIR, 'manifest.json');

function parseArgs(argv) {
  const opts = {
    filter: '',
    limit: 0,
    panelSize: 380,
    outDir: path.join(ROOT, '.artifacts', 'renders_threejs'),
    requireManifest: false
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--filter=')) opts.filter = arg.slice('--filter='.length).trim();
    else if (arg === '--filter' && argv[i + 1]) opts.filter = argv[++i].trim();
    else if (arg.startsWith('--limit=')) opts.limit = Number.parseInt(arg.slice('--limit='.length), 10) || 0;
    else if (arg === '--limit' && argv[i + 1]) opts.limit = Number.parseInt(argv[++i], 10) || 0;
    else if (arg.startsWith('--panel-size=')) opts.panelSize = Number.parseInt(arg.slice('--panel-size='.length), 10) || 380;
    else if (arg.startsWith('--out-dir=')) opts.outDir = path.resolve(ROOT, arg.slice('--out-dir='.length));
    else if (arg === '--require-manifest') opts.requireManifest = true;
  }
  return opts;
}

async function launchBrowser() {
  const executablePath = process.env.PLAYWRIGHT_EXECUTABLE_PATH;
  const envChannel = process.env.PLAYWRIGHT_CHANNEL;
  const args = [
    '--no-sandbox',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--mute-audio'
  ];
  const attempts = [];
  if (executablePath) {
    attempts.push({ executablePath });
  } else if (envChannel) {
    attempts.push({ channel: envChannel });
  } else if (process.platform === 'win32') {
    attempts.push({ channel: 'msedge' }, { channel: 'chrome' }, {});
  } else {
    for (const candidate of [
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    ]) {
      if (fs.existsSync(candidate)) attempts.push({ executablePath: candidate });
    }
    attempts.push({ channel: 'chrome' }, { channel: 'msedge' }, {});
  }

  let lastErr = null;
  for (const opts of attempts) {
    try {
      return await chromium.launch({ ...opts, headless: true, args });
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`Failed to launch Chromium/Chrome: ${String(lastErr)}`);
}

const PREVIEW_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>CWW Building Asset Preview Harness</title>
    <link rel="icon" href="data:," />
    <style>
      html, body { margin: 0; padding: 0; background: #10141c; overflow: hidden; }
      canvas { display: block; }
    </style>
  </head>
  <body>
    <canvas id="preview-webgl"></canvas>
    <script type="module">
      import * as THREE from 'three';
      import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
      import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
      import { createMaterialKit } from '/src/client/render/proceduralTextures.ts';
      import {
        ModelAssetManager,
        attachFishFarmSpeciesVisuals,
        getBuildingAssetKey,
        getWallAssetKey
      } from '/src/client/render/modelLoader.ts';
      import { createShelterBuildingModel } from '/src/client/render/buildingModels.ts';
      import { createRaftWallModel } from '/src/client/render/wallModels.ts';
      import { disposeObject3D } from '/src/client/render/geometryOwnership.ts';
      import { BUILDING_ORDER } from '/src/shared/config/buildings.ts';
      import { WALL_ORDER } from '/src/shared/config/walls.ts';

      window.__PREVIEW_DEPS__ = {
        THREE,
        DRACOLoader,
        GLTFLoader,
        createMaterialKit,
        ModelAssetManager,
        attachFishFarmSpeciesVisuals,
        getBuildingAssetKey,
        getWallAssetKey,
        createShelterBuildingModel,
        createRaftWallModel,
        disposeObject3D,
        BUILDING_ORDER,
        WALL_ORDER
      };
    </script>
  </body>
</html>
`;

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(opts.outDir, { recursive: true });

  const existingGlbs = new Set(
    fs.existsSync(MODELS_DIR)
      ? fs.readdirSync(MODELS_DIR).filter((f) => f.endsWith('.glb'))
      : []
  );
  const manifestJson = fs.existsSync(MANIFEST_PATH)
    ? JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'))
    : { models: {} };
  const manifestModels = manifestJson.models ?? {};

  const viteServer = await createServer({
    root: ROOT,
    configFile: path.join(ROOT, 'vite.config.ts'),
    logLevel: 'silent',
    server: {
      host: '127.0.0.1',
      port: 0,
      strictPort: false
    },
    plugins: [
      {
        name: 'cww-asset-preview-html',
        configureServer(server) {
          server.middlewares.use('/__asset_preview.html', async (req, res, next) => {
            try {
              const html = await server.transformIndexHtml(req.originalUrl || '/__asset_preview.html', PREVIEW_HTML);
              res.statusCode = 200;
              res.setHeader('Content-Type', 'text/html; charset=utf-8');
              res.end(html);
            } catch (err) {
              next(err);
            }
          });
        }
      }
    ]
  });

  await viteServer.listen();
  const addr = viteServer.httpServer?.address();
  const port = typeof addr === 'object' && addr ? addr.port : 5173;
  const baseUrl = `http://127.0.0.1:${port}`;

  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const httpErrors = [];

  let browser;
  try {
    browser = await launchBrowser();
    const context = await browser.newContext({
      viewport: { width: opts.panelSize, height: opts.panelSize }
    });
    const page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(String(err));
    });
    page.on('requestfailed', (req) => {
      failedRequests.push(`${req.url()} (${req.failure()?.errorText ?? 'failed'})`);
    });
    page.on('response', (res) => {
      if (res.status() >= 400) {
        httpErrors.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.goto(`${baseUrl}/__asset_preview.html`, { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForFunction(() => Boolean(window.__PREVIEW_DEPS__), null, { timeout: 20000 });

    // Initialize shared Three.js scene & asset list in browser context
    const variants = await page.evaluate(async ({ panelSize }) => {
      const {
        THREE,
        DRACOLoader,
        GLTFLoader,
        createMaterialKit,
        ModelAssetManager,
        attachFishFarmSpeciesVisuals,
        getBuildingAssetKey,
        getWallAssetKey,
        createShelterBuildingModel,
        createRaftWallModel,
        disposeObject3D,
        BUILDING_ORDER,
        WALL_ORDER
      } = window.__PREVIEW_DEPS__;

      const canvas = document.getElementById('preview-webgl');
      const renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        preserveDrawingBuffer: true,
        alpha: false
      });
      renderer.setPixelRatio(1);
      renderer.setSize(panelSize, panelSize, false);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.NoToneMapping;

      const scene = new THREE.Scene();
      const BG_HEX = 0x8fd3f4;
      scene.background = new THREE.Color(BG_HEX);

      const hemiLight = new THREE.HemisphereLight(0xffffff, 0x0e7490, 1.05);
      const sunLight = new THREE.DirectionalLight(0xfffbeb, 1.45);
      sunLight.position.set(28, 48, 22);
      const rimLight = new THREE.DirectionalLight(0x8fe3ff, 0.32);
      rimLight.position.set(-30, 16, -26);
      scene.add(hemiLight, sunLight, rimLight);

      const grid1x1 = new THREE.GridHelper(3.0, 6, 0x1d4e6b, 0x3b7ca0);
      grid1x1.position.y = 0.002;
      const grid2x2 = new THREE.GridHelper(6.0, 12, 0x1d4e6b, 0x3b7ca0);
      grid2x2.position.y = 0.002;
      scene.add(grid1x1, grid2x2);

      const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 120);
      const kit = createMaterialKit();
      const kitMaterials = new Set();
      for (const val of Object.values(kit)) {
        if (val instanceof THREE.Material) kitMaterials.add(val);
      }
      const modelLoader = new ModelAssetManager('/');
      const rawLoader = new GLTFLoader();
      const rawDraco = new DRACOLoader();
      rawDraco.setDecoderPath('/assets/draco/');
      rawDraco.setDecoderConfig({ type: 'wasm' });
      rawDraco.setWorkerLimit(2);
      rawLoader.setDRACOLoader(rawDraco);

      const list = [];
      for (const kind of BUILDING_ORDER) {
        if (kind === 'camp_core') {
          for (const stage of [1, 2, 3, 4, 5]) {
            const level = Math.min(3, stage);
            list.push({
              outputId: `camp_core_lv${stage}`,
              assetId: `camp_core_lv${stage}`,
              assetKey: getBuildingAssetKey(kind, level, { campStage: stage }),
              category: 'building',
              kind,
              level,
              campStage: stage
            });
          }
        } else if (kind === 'pedal_generator') {
          for (const level of [1, 2, 3]) {
            list.push({
              outputId: `pedal_generator_lv${level}`,
              assetId: `pedal_generator_lv${level}`,
              assetKey: getBuildingAssetKey(kind, level, { worker: false }),
              category: 'building',
              kind,
              level,
              worker: false
            });
            list.push({
              outputId: `pedal_generator_lv${level}_worker`,
              assetId: `pedal_generator_lv${level}_worker`,
              assetKey: getBuildingAssetKey(kind, level, { worker: true }),
              category: 'building',
              kind,
              level,
              worker: true
            });
          }
        } else {
          for (const level of [1, 2, 3]) {
            list.push({
              outputId: `${kind}_lv${level}`,
              assetId: `${kind}_lv${level}`,
              assetKey: getBuildingAssetKey(kind, level),
              category: 'building',
              kind,
              level,
              fishSpecies: kind === 'fish_farm' ? 'striped_bream' : undefined
            });
          }
        }
      }
      for (const kind of WALL_ORDER) {
        for (const level of [1, 2, 3]) {
          list.push({
            outputId: `${kind}_lv${level}`,
            assetId: `${kind}_lv${level}`,
            assetKey: getWallAssetKey(kind, level),
            category: 'wall',
            kind,
            level
          });
        }
      }

      // Add fish_farm species showcase samples
      for (const species of ['golden_koi_king', 'bulb_angler', 'volt_eel', 'bottle_cap_puffer']) {
        list.push({
          outputId: `fish_farm_lv3_${species}`,
          assetId: 'fish_farm_lv3',
          assetKey: 'fish_farm:lv3',
          category: 'building',
          kind: 'fish_farm',
          level: 3,
          fishSpecies: species,
          isSpeciesSample: true
        });
      }

      window.__PREVIEW_CTX__ = {
        THREE,
        renderer,
        scene,
        camera,
        grid1x1,
        grid2x2,
        kit,
        kitMaterials,
        modelLoader,
        rawLoader,
        rawDraco,
        attachFishFarmSpeciesVisuals,
        createShelterBuildingModel,
        createRaftWallModel,
        disposeObject3D,
        panelSize,
        bgColor: new THREE.Color(BG_HEX)
      };

      return list;
    }, { panelSize: opts.panelSize });

    let selected = variants;
    if (opts.filter) {
      const needle = opts.filter.toLowerCase();
      selected = selected.filter(
        (v) =>
          v.outputId.toLowerCase().includes(needle) ||
          v.assetId.toLowerCase().includes(needle) ||
          v.assetKey.toLowerCase().includes(needle) ||
          v.kind.toLowerCase().includes(needle)
      );
    }
    if (opts.limit > 0) {
      selected = selected.slice(0, opts.limit);
    }

    assert.ok(selected.length > 0, `No variants matched filter=${opts.filter}`);

    const manifestPopulated = Object.keys(manifestModels).length > 0;
    const results = [];
    const t0 = Date.now();

    for (const v of selected) {
      const hasManifestKey = Boolean(manifestModels[v.assetKey]);
      const directFile = `${v.assetId}.glb`;
      const hasDirectGlb = existingGlbs.has(directFile);

      if ((opts.requireManifest || manifestPopulated) && !hasManifestKey) {
        throw new Error(`Manifest missing canonical key ${v.assetKey} for ${v.outputId}`);
      }
      if (!hasManifestKey && !hasDirectGlb) {
        throw new Error(`Neither manifest entry (${v.assetKey}) nor GLB (${directFile}) exists`);
      }

      const rendered = await page.evaluate(
        async ({ variant, hasManifestKey, directFile }) => {
          const ctx = window.__PREVIEW_CTX__;
          const {
            THREE,
            renderer,
            scene,
            camera,
            grid1x1,
            grid2x2,
            kit,
            kitMaterials,
            modelLoader,
            rawLoader,
            attachFishFarmSpeciesVisuals,
            createShelterBuildingModel,
            createRaftWallModel,
            disposeObject3D,
            panelSize,
            bgColor
          } = ctx;

          // Verify synchronous procedural fallback also constructs cleanly without errors
          const fallback =
            variant.category === 'building'
              ? createShelterBuildingModel(kit, variant.kind, variant.level, {
                  worker: variant.worker,
                  campStage: variant.campStage,
                  fishSpecies: variant.fishSpecies
                })
              : createRaftWallModel(kit, variant.kind, variant.level);
          disposeObject3D(fallback, kitMaterials);

          let root = null;
          let source = 'manifest_glb';
          if (hasManifestKey) {
            const tpl = await modelLoader.tryLoadGlb(variant.assetKey, kit);
            if (!tpl) {
              throw new Error(`ModelAssetManager.tryLoadGlb returned null for ${variant.assetKey}`);
            }
            root = tpl.clone(true);
          } else {
            source = 'direct_glb_bootstrap';
            const gltf = await rawLoader.loadAsync(`/assets/models/${directFile}`);
            root = gltf.scene;
            modelLoader.adaptToCelShaded(root, kit, variant.assetKey);
          }

          if (variant.kind === 'fish_farm') {
            attachFishFarmSpeciesVisuals(
              root,
              kit,
              variant.level,
              variant.fishSpecies || 'striped_bream'
            );
          }

          grid1x1.visible = variant.kind !== 'camp_core';
          grid2x2.visible = variant.kind === 'camp_core';

          scene.add(root);
          root.updateMatrixWorld(true);

          let meshCount = 0;
          root.traverse((o) => {
            if (o instanceof THREE.Mesh) meshCount += 1;
          });

          const box = new THREE.Box3().setFromObject(root);
          const center = new THREE.Vector3();
          const size = new THREE.Vector3();
          box.getCenter(center);
          box.getSize(size);

          const maxDim = Math.max(size.x, size.y, size.z, 0.5);
          const halfFovRad = THREE.MathUtils.degToRad(camera.fov * 0.5);
          const dist = (maxDim * 0.62) / Math.tan(halfFovRad) + maxDim * 0.35;

          const views = [
            { label: '3/4 Front-Right', dir: new THREE.Vector3(0.62, 0.44, 0.65).normalize() },
            { label: 'Front +Z', dir: new THREE.Vector3(0, 0.14, 1).normalize() },
            { label: 'Right +X', dir: new THREE.Vector3(1, 0.14, 0).normalize() },
            { label: 'Top +Y', dir: new THREE.Vector3(0, 1, 0.08).normalize() }
          ];

          const pad = 10;
          const headerH = 26;
          const footerH = 28;
          const compW = panelSize * 2 + pad * 3;
          const compH = (panelSize + headerH) * 2 + pad * 3 + footerH;
          const compCanvas = document.createElement('canvas');
          compCanvas.width = compW;
          compCanvas.height = compH;
          const c2d = compCanvas.getContext('2d');
          c2d.fillStyle = '#10141c';
          c2d.fillRect(0, 0, compW, compH);

          const srgbBg = bgColor.clone().convertLinearToSRGB();
          const bgR = Math.round(srgbBg.r * 255);
          const bgG = Math.round(srgbBg.g * 255);
          const bgB = Math.round(srgbBg.b * 255);
          const gl = renderer.getContext();
          const pxBuf = new Uint8Array(panelSize * panelSize * 4);
          const viewCoverage = [];

          for (let i = 0; i < views.length; i++) {
            const view = views[i];
            camera.position.copy(center).addScaledVector(view.dir, dist);
            camera.up.set(0, 1, 0);
            camera.lookAt(center);
            camera.updateMatrixWorld(true);
            renderer.render(scene, camera);

            gl.readPixels(0, 0, panelSize, panelSize, gl.RGBA, gl.UNSIGNED_BYTE, pxBuf);
            let nonBgCount = 0;
            const totalPx = panelSize * panelSize;
            // Sample stride 2 for fast accurate coverage check
            let sampled = 0;
            for (let p = 0; p < totalPx * 4; p += 8) {
              sampled += 1;
              const dr = Math.abs(pxBuf[p] - bgR);
              const dg = Math.abs(pxBuf[p + 1] - bgG);
              const db = Math.abs(pxBuf[p + 2] - bgB);
              if (dr + dg + db > 18) nonBgCount += 1;
            }
            const cov = nonBgCount / Math.max(1, sampled);
            viewCoverage.push(Number(cov.toFixed(4)));

            const col = i % 2;
            const row = Math.floor(i / 2);
            const x0 = pad + col * (panelSize + pad);
            const y0 = pad + row * (panelSize + headerH + pad);

            c2d.fillStyle = '#1e2e44';
            c2d.fillRect(x0, y0, panelSize, headerH);
            c2d.fillStyle = '#f0f5ff';
            c2d.font = 'bold 13px monospace';
            c2d.fillText(`${view.label} (${(cov * 100).toFixed(1)}% px)`, x0 + 8, y0 + 18);
            c2d.drawImage(renderer.domElement, x0, y0 + headerH, panelSize, panelSize);
          }

          c2d.fillStyle = '#cbd5e1';
          c2d.font = '12px monospace';
          c2d.fillText(
            `${variant.outputId} | key=${variant.assetKey} | meshes=${meshCount} | size=(${size.x.toFixed(2)}, ${size.y.toFixed(2)}, ${size.z.toFixed(2)}) | ${source}`,
            pad,
            compH - 9
          );

          scene.remove(root);
          disposeObject3D(root, kitMaterials);

          return {
            outputId: variant.outputId,
            assetKey: variant.assetKey,
            source,
            meshCount,
            boundsMin: [Number(box.min.x.toFixed(4)), Number(box.min.y.toFixed(4)), Number(box.min.z.toFixed(4))],
            boundsMax: [Number(box.max.x.toFixed(4)), Number(box.max.y.toFixed(4)), Number(box.max.z.toFixed(4))],
            sizeXyz: [Number(size.x.toFixed(4)), Number(size.y.toFixed(4)), Number(size.z.toFixed(4))],
            viewCoverage,
            pngDataUrl: compCanvas.toDataURL('image/png')
          };
        },
        { variant: v, hasManifestKey, directFile }
      );

      assert.ok(rendered.meshCount >= 1, `${v.outputId}: meshCount must be >= 1`);
      assert.ok(rendered.meshCount <= 35, `${v.outputId}: meshCount ${rendered.meshCount} exceeds 35`);
      if (v.kind === 'camp_core') {
        assert.ok(rendered.meshCount >= 5, `${v.outputId}: camp_core meshCount ${rendered.meshCount} < 5`);
      }
      for (let vi = 0; vi < rendered.viewCoverage.length; vi++) {
        assert.ok(
          rendered.viewCoverage[vi] > 0.01,
          `${v.outputId}: view ${vi} appears empty (coverage=${rendered.viewCoverage[vi]})`
        );
      }

      const b64 = rendered.pngDataUrl.replace(/^data:image\/png;base64,/, '');
      const outPng = path.join(opts.outDir, `${v.outputId}.png`);
      fs.writeFileSync(outPng, Buffer.from(b64, 'base64'));

      const { pngDataUrl: _drop, ...meta } = rendered;
      results.push({ ...meta, pngPath: path.relative(ROOT, outPng) });
      console.log(
        `[preview] ${v.outputId.padEnd(34)} meshes=${String(rendered.meshCount).padStart(2)} size=(${rendered.sizeXyz.join(', ')}) cov=[${rendered.viewCoverage.join(', ')}]`
      );
    }

    await page.evaluate(() => {
      const ctx = window.__PREVIEW_CTX__;
      if (ctx) {
        ctx.rawDraco?.dispose();
        ctx.modelLoader.dispose();
        ctx.kit.dispose();
        ctx.renderer.dispose();
      }
    });

    assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `Page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(failedRequests, [], `Failed network requests: ${failedRequests.join('; ')}`);
    assert.deepEqual(httpErrors, [], `HTTP 4xx/5xx errors: ${httpErrors.join('; ')}`);

    const summary = {
      renderedCount: results.length,
      durationMs: Date.now() - t0,
      manifestPopulated,
      consoleErrors,
      pageErrors,
      failedRequests,
      httpErrors,
      assets: results
    };
    const summaryPath = path.join(opts.outDir, 'summary.json');
    fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2));
    console.log(`[preview] Done: rendered ${results.length} assets in ${summary.durationMs} ms -> ${summaryPath}`);
  } finally {
    if (browser) await browser.close();
    await viteServer.close();
  }
}

main().catch((err) => {
  console.error('[preview] FAILED:', err);
  process.exitCode = 1;
});
