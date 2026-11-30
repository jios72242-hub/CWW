// First-run end-to-end acceptance test (P0/P1 milestone).
// Portable: works on Windows/macOS/Linux, uses the locally installed Edge/Chrome via
// PLAYWRIGHT_CHANNEL (default msedge) instead of a hardcoded Linux browser path.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const PREVIEW_PORT = 4179;
const DEV_PORT = 5180;
const PREVIEW_URL = `http://127.0.0.1:${PREVIEW_PORT}/`;
const DEV_URL = `http://127.0.0.1:${DEV_PORT}/`;
const SHOTS = path.join(ROOT, 'e2e-artifacts');
fs.mkdirSync(SHOTS, { recursive: true });

const VITE = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const NODE = process.execPath;

function startVite(args) {
  return spawn(NODE, [VITE, ...args], {
    cwd: ROOT,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env }
  });
}

async function waitForHttp(url, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Service not ready at ${url}`);
}

async function launchBrowser() {
  const executablePath = process.env.PLAYWRIGHT_EXECUTABLE_PATH;
  const channel = process.env.PLAYWRIGHT_CHANNEL || 'msedge';
  const args = ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio'];
  try {
    if (executablePath) {
      return await chromium.launch({
        executablePath,
        headless: true,
        args
      });
    }
    return await chromium.launch({
      channel,
      headless: true,
      args
    });
  } catch (err) {
    throw new Error(
      `无法启动浏览器 channel=${channel} executablePath=${executablePath || 'auto'}。请安装 Edge/Chrome，或设置 PLAYWRIGHT_CHANNEL / PLAYWRIGHT_EXECUTABLE_PATH 重试。原始错误: ${err}`
    );
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function snapshot(page) {
  return page.evaluate(() => window.__GAME__?.snapshot ?? null);
}

const KEY_FOR = { xPos: 'KeyD', xNeg: 'KeyA', zPos: 'KeyS', zNeg: 'KeyW' };

/** Steers the boat towards (tx,tz) using W/A/S/D, re-evaluating every ~120ms. */
async function sailTo(page, tx, tz, { tolerance = 3, timeoutMs = 30000 } = {}) {
  const start = Date.now();
  let held = new Set();
  while (Date.now() - start < timeoutMs) {
    const s = await snapshot(page);
    if (!s || s.mode !== 'SEA_RAID' || !s.player) break;
    const dx = tx - s.player.x;
    const dz = tz - s.player.z;
    if (Math.hypot(dx, dz) <= tolerance) break;
    const want = new Set();
    if (Math.abs(dx) > 1.5) want.add(dx > 0 ? KEY_FOR.xPos : KEY_FOR.xNeg);
    if (Math.abs(dz) > 1.5) want.add(dz > 0 ? KEY_FOR.zPos : KEY_FOR.zNeg);
    for (const key of held) if (!want.has(key)) await page.keyboard.up(key);
    for (const key of want) if (!held.has(key)) await page.keyboard.down(key);
    held = want;
    await sleep(120);
  }
  for (const key of held) await page.keyboard.up(key);
  await sleep(200);
}

async function holdKey(page, key, ms) {
  await page.keyboard.down(key);
  await sleep(ms);
  await page.keyboard.up(key);
}

async function main() {
  const preview = startVite(['preview', '--host', '127.0.0.1', '--port', String(PREVIEW_PORT), '--strictPort']);
  const dev = startVite(['--host', '127.0.0.1', '--port', String(DEV_PORT), '--strictPort']);
  const report = { steps: [], consoleErrors: [] };
  const step = (name, data) => {
    report.steps.push({ name, data });
    console.log(`[e2e] ${name}: ${JSON.stringify(data).slice(0, 500)}`);
  };

  let browser;
  try {
    await waitForHttp(PREVIEW_URL);
    await waitForHttp(DEV_URL);
    browser = await launchBrowser();

    // ======================= Normal playable environment =======================
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    page.on('console', (m) => {
      if (m.type() === 'error') report.consoleErrors.push(m.text());
    });
    page.on('pageerror', (e) => report.consoleErrors.push(`pageerror: ${String(e)}`));

    await page.goto(PREVIEW_URL, { waitUntil: 'networkidle', timeout: 90000 });
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: 'networkidle' });

    const diag = await page.evaluate(() => window.__GAME__?.diagnostics);
    assert.equal(diag.webglActive, true, `RENDER-02: WebGL must be active, got ${JSON.stringify(diag)}`);
    assert.ok(diag.drawCalls > 0, `RENDER-02: drawCalls must be > 0, got ${diag.drawCalls}`);
    step('RENDER-02 webgl active', diag);

    await page.click('#btn-play-solo');
    await page.waitForFunction(() => window.__GAME__?.mode === 'SHELTER', null, { timeout: 20000 });
    await sleep(400);
    let s = await snapshot(page);
    assert.equal(s.tutorial.step, 'AWAIT_LAUNCH');
    const polymer0 = s.storage.find((x) => x.itemId === 'polymer_scrap')?.qty ?? 0;
    assert.equal(polymer0, 2, `LOOP-01: new save must have 2 polymer bundles, got ${polymer0}`);
    step('LOOP-01 new save', { polymer0 });

    // START-BARE-01: a new save starts with the exploration boat and deck tiles only;
    // the camp, storage and workbench must be built by the player.
    assert.equal(s.buildings.length, 0, 'START-BARE-01: new save must not pre-place facilities');
    const starterTiles = await page.evaluate(() => window.__GAME__.shelter?.tiles?.length ?? 0);
    assert.ok(starterTiles >= 4, 'START-BARE-01: new save must keep the starter deck');
    step('START-BARE-01 bare starting raft', { buildings: s.buildings.length, tiles: starterTiles });

    // P0-5: Esc pauses the local authoritative simulation; Esc again resumes it.
    const tickBeforePause = (await snapshot(page)).tick;
    await page.keyboard.press('Escape');
    await page.waitForSelector('.pause-backdrop', { state: 'visible', timeout: 5000 });
    // A snapshot may already have been in flight when the key landed; take the tick after
    // the pause overlay is up, then prove it does not move while paused.
    const tickAtPause = (await snapshot(page)).tick;
    await sleep(2000);
    const pausedSnap = await snapshot(page);
    assert.equal(pausedSnap.paused, true, 'PAUSE-01: snapshot.paused must be true');
    assert.equal(pausedSnap.tick, tickAtPause, 'PAUSE-01: tick must not advance while paused');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__GAME__.paused === false, null, { timeout: 5000 });
    await sleep(600);
    assert.ok((await snapshot(page)).tick > tickBeforePause, 'PAUSE-01: simulation must resume');
    step('PAUSE-01 pause/resume', { tickBeforePause });

    // INPUT-03: losing window focus clears held movement (no sticky keys).
    await page.keyboard.down('KeyD');
    await sleep(350);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await sleep(350);
    const afterBlur = await snapshot(page);
    await page.keyboard.up('KeyD');
    assert.equal(afterBlur.input.moveX, 0, 'INPUT-03: blur must clear held movement');
    step('INPUT-03 blur clears input', { moveX: afterBlur.input.moveX });

    // INPUT-04: touch pointercancel must reset the joystick and dive hold states.
    // (Dispatched in the shelter; the dive button is hidden there but still bound, and the
    // resulting input state is observable through the read-only playtest snapshot.)
    await page.evaluate(() => {
      window.__E2E_FIRE__ = (sel, type) => {
        const el = document.querySelector(sel);
        el.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId: 7,
            pointerType: 'touch',
            clientX: 20,
            clientY: 20
          })
        );
      };
    });
    await page.evaluate(() => window.__E2E_FIRE__('#touch-joystick', 'pointerdown'));
    await page.waitForFunction(
      () => Math.abs(window.__GAME__.snapshot.input.moveX) + Math.abs(window.__GAME__.snapshot.input.moveZ) > 0.1,
      null,
      { timeout: 5000 }
    );
    const joyPressed = await page.evaluate(() => ({ ...window.__GAME__.snapshot.input }));
    await page.evaluate(() => window.__E2E_FIRE__('#touch-joystick', 'pointercancel'));
    await page.waitForFunction(
      () => window.__GAME__.snapshot.input.moveX === 0 && window.__GAME__.snapshot.input.moveZ === 0,
      null,
      { timeout: 5000 }
    );
    const joyCancelled = await page.evaluate(() => ({ ...window.__GAME__.snapshot.input }));
    await page.evaluate(() => window.__E2E_FIRE__('#btn-dive-down', 'pointerdown'));
    await page.waitForFunction(() => window.__GAME__.snapshot.input.diveDelta === -1, null, { timeout: 5000 });
    const divePressed = await page.evaluate(() => ({ ...window.__GAME__.snapshot.input }));
    await page.evaluate(() => window.__E2E_FIRE__('#btn-dive-down', 'pointercancel'));
    await page.waitForFunction(() => window.__GAME__.snapshot.input.diveDelta === 0, null, { timeout: 5000 });
    const diveCancelled = await page.evaluate(() => ({ ...window.__GAME__.snapshot.input }));
    const pointerCancel = { joyPressed, joyCancelled, divePressed, diveCancelled };
    assert.ok(
      Math.abs(pointerCancel.joyPressed.moveX) + Math.abs(pointerCancel.joyPressed.moveZ) > 0.1,
      `INPUT-04: joystick press should produce movement input, got ${JSON.stringify(pointerCancel.joyPressed)}`
    );
    assert.equal(pointerCancel.joyCancelled.moveX, 0, 'INPUT-04: pointercancel must reset joystick X');
    assert.equal(pointerCancel.joyCancelled.moveZ, 0, 'INPUT-04: pointercancel must reset joystick Z');
    assert.equal(pointerCancel.divePressed.diveDelta, -1, 'INPUT-04: dive press should dive');
    assert.equal(pointerCancel.diveCancelled.diveDelta, 0, 'INPUT-04: pointercancel must reset dive');
    step('INPUT-04 pointercancel resets touch inputs', pointerCancel);

    // Start the first (teaching) raid.
    await page.click('#btn-start-raid');
    await page.waitForFunction(() => window.__GAME__?.mode === 'SEA_RAID', null, { timeout: 20000 });
    await sleep(500);
    s = await snapshot(page);
    assert.equal(s.tutorial.step, 'AWAIT_FIRST_SALVAGE');
    assert.ok(s.seed !== null, 'raid seed must be exposed for playtest replays');
    const beacons = await page.evaluate(() => window.__GAME__.raid.beacons);
    const own = beacons.find((b) => b.teamId === 'SOLO01');
    const spawnDist = Math.hypot(s.player.x - own.x, s.player.z - own.z);
    assert.ok(Math.abs(spawnDist - 18) < 1, `EXT-01: spawn should be 18m from beacon, got ${spawnDist}`);
    step('EXT-01 spawn distance', { spawnDist });

    // EXT-02: no input for 6s must not auto-extract.
    await sleep(6000);
    s = await snapshot(page);
    assert.equal(s.mode, 'SEA_RAID', 'EXT-02: must not auto-extract without holding R');
    assert.equal(s.extraction.progressSec, 0, 'EXT-02: extraction progress must stay 0');
    step('EXT-02 no auto extraction', { progress: s.extraction.progressSec });

    // Point-targeted salvage: select the hook, verify all cancel paths (re-click button toggle, cancel button, Esc, right-click),
    // then re-select, sail next to the starter polymer node, and left-click to salvage.
    await page.click('#btn-fire-hook');
    let armed = await page.evaluate(() => window.__GAME__.hookArmed);
    assert.equal(armed, true, 'SALVAGE-01: clicking the hook button must select the hook tool');
    assert.equal(
      await page.evaluate(() => document.querySelector('#fire-hook-label')?.textContent),
      '取消打捞',
      'SALVAGE-CANCEL-01: armed hook button label must show 取消打捞'
    );
    await page.waitForSelector('#btn-smart-salvage', { state: 'visible', timeout: 5000 });
    await page.waitForSelector('#btn-cancel-hook', { state: 'visible', timeout: 5000 });

    // Clicking the salvage button a second time must toggle/cancel immediately.
    await page.click('#btn-fire-hook');
    assert.equal(await page.evaluate(() => window.__GAME__.hookArmed), false, 'SALVAGE-CANCEL-01: clicking hook button again must cancel');
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.querySelector('#hook-aim-bar')).display),
      'none',
      'SALVAGE-CANCEL-01: aim bar must hide after toggle off'
    );

    await page.click('#btn-fire-hook');
    await page.waitForSelector('#btn-cancel-hook', { state: 'visible', timeout: 5000 });
    await page.click('#btn-cancel-hook');
    assert.equal(await page.evaluate(() => window.__GAME__.hookArmed), false, 'SALVAGE-CANCEL-01: cancel button must disarm hook');
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.querySelector('#hook-aim-bar')).display),
      'none',
      'SALVAGE-CANCEL-01: aim bar must hide after cancel'
    );

    await page.click('#btn-fire-hook');
    assert.equal(await page.evaluate(() => window.__GAME__.hookArmed), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.__GAME__.hookArmed), false, 'SALVAGE-CANCEL-01: Esc must cancel hook aiming');
    assert.equal(await page.evaluate(() => window.__GAME__.paused), false, 'SALVAGE-CANCEL-01: Esc canceling hook must not open pause');

    await page.click('#btn-fire-hook');
    assert.equal(await page.evaluate(() => window.__GAME__.hookArmed), true);
    await page.evaluate(() => {
      document.getElementById('game-canvas').dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })
      );
    });
    assert.equal(await page.evaluate(() => window.__GAME__.hookArmed), false, 'SALVAGE-CANCEL-01: right-click must cancel hook');
    step('SALVAGE-CANCEL-01 toggle button, cancel button, Esc, right-click', { cancelledAll: true });

    await page.click('#btn-fire-hook');
    armed = await page.evaluate(() => window.__GAME__.hookArmed);
    assert.equal(armed, true, 'SALVAGE-01: re-selecting hook after cancel must arm it');

    const polymer = await page.evaluate(() => {
      const g = window.__GAME__;
      const raid = g.raid;
      const me = raid && raid.players.find((p) => p.playerId === g.playerId);
      if (!raid || !me) return null;
      const nodes = raid.lootNodes
        .filter((n) => !n.collected && n.itemId === 'polymer_scrap')
        .map((n) => ({ x: n.x, y: n.y, z: n.z, d: Math.hypot(n.x - me.x, n.z - me.z) }))
        .sort((a, b) => a.d - b.d);
      return nodes[0] ? { x: nodes[0].x, y: nodes[0].y, z: nodes[0].z, d: +nodes[0].d.toFixed(1) } : null;
    });
    assert.ok(polymer, 'SALVAGE-01: teaching raid should include a polymer starter node');
    await sailTo(page, polymer.x, polymer.z, { tolerance: 4 });

    const clickTarget = await page.evaluate(({ x, y, z }) => {
      const g = window.__GAME__;
      const pr = g.project(x, y, z);
      return pr ? { cx: x, cz: z, pr } : null;
    }, polymer);
    assert.ok(clickTarget, 'SALVAGE-01: no clickable spot for the polymer icon');
    // The loot icon itself is the target; the tiny hook circle is centred on it.
    await page.mouse.click(clickTarget.pr.x, clickTarget.pr.y);
    await sleep(1700);
    let backpackGrab = await page.evaluate(() => window.__GAME__.snapshot.inventory);
    if (!backpackGrab.some((b) => b.itemId === 'polymer_scrap' && b.qty > 0)) {
      // One retry covers a projected icon that moves a few pixels while the boat settles.
      await page.click('#btn-fire-hook');
      await page.mouse.click(clickTarget.pr.x, clickTarget.pr.y);
      await sleep(1700);
      backpackGrab = await page.evaluate(() => window.__GAME__.snapshot.inventory);
    }
    assert.ok(
      backpackGrab.some((b) => b.itemId === 'polymer_scrap' && b.qty > 0),
      `SALVAGE-01: point-targeted hook should collect polymer, backpack=${JSON.stringify(backpackGrab)}`
    );
    s = await snapshot(page);
    assert.equal(s.tutorial.step, 'AWAIT_RETURN', 'TUT-01: first salvage must advance the tutorial');
    step('SALVAGE-01 point-targeted hook', {
      armed,
      polymerDistance: polymer.d,
      clicked: { x: Math.round(clickTarget.pr.x), y: Math.round(clickTarget.pr.y) },
      backpack: backpackGrab,
      tutorial: s.tutorial.step
    });
    await page.screenshot({ path: path.join(SHOTS, '01-first-salvage.png') });

    // CAMERA-01: sailing must not shake the view. Sample the camera while moving forward.
    const cameraSamples = [];
    await page.keyboard.down('KeyW');
    for (let i = 0; i < 24; i++) {
      await sleep(60);
      cameraSamples.push(await page.evaluate(() => window.__GAME__.diagnostics.camera));
    }
    await page.keyboard.up('KeyW');
    await sleep(300);
    for (const sample of cameraSamples) assert.ok(sample, 'CAMERA-01: camera diagnostics missing');
    const cameraSteps = [];
    for (let i = 1; i < cameraSamples.length; i++) {
      const a = cameraSamples[i - 1];
      const b = cameraSamples[i];
      cameraSteps.push(Math.hypot(b.x - a.x, b.z - a.z));
    }
    const secondDiffs = [];
    for (let i = 1; i < cameraSteps.length - 1; i++) {
      secondDiffs.push(Math.abs(cameraSteps[i + 1] - cameraSteps[i]));
    }
    const verticalJitter = [];
    for (let i = 1; i < cameraSamples.length; i++) {
      verticalJitter.push(Math.abs(cameraSamples[i].y - cameraSamples[i - 1].y));
    }
    const maxStep = Math.max(...cameraSteps);
    const maxSecondDiff = Math.max(...secondDiffs);
    const maxVerticalJitter = Math.max(...verticalJitter);
    assert.ok(maxStep < 2.5, `CAMERA-01: camera jumped ${maxStep.toFixed(3)}m between samples`);
    assert.ok(maxSecondDiff < 1.8, `CAMERA-01: camera shake detected (2nd diff ${maxSecondDiff.toFixed(3)}m)`);
    assert.ok(maxVerticalJitter < 0.15, `CAMERA-01: vertical camera jitter ${maxVerticalJitter.toFixed(3)}m`);
    step('CAMERA-01 stable camera while sailing', {
      samples: cameraSamples.length,
      maxStep: +maxStep.toFixed(3),
      maxSecondDiff: +maxSecondDiff.toFixed(3),
      maxVerticalJitter: +maxVerticalJitter.toFixed(3)
    });

    // CAMERA-02: frame-level motion stability while sailing (20Hz corrections must not snap).
    await page.keyboard.down('KeyW');
    const motionSamples = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const out = [];
          const step = () => {
            const cam = window.__GAME__?.diagnostics?.camera;
            if (cam) out.push({ t: performance.now(), x: cam.x, y: cam.y, z: cam.z });
            if (out.length < 70) requestAnimationFrame(step);
            else resolve(out);
          };
          requestAnimationFrame(step);
        })
    );
    await page.keyboard.up('KeyW');
    const motionSpeeds = [];
    for (let i = 1; i < motionSamples.length; i++) {
      const dt = Math.max(1, motionSamples[i].t - motionSamples[i - 1].t) / 1000;
      motionSpeeds.push(
        Math.hypot(motionSamples[i].x - motionSamples[i - 1].x, motionSamples[i].z - motionSamples[i - 1].z) / dt
      );
    }
    const steady = motionSpeeds.slice(15);
    const sortedSpeeds = [...steady].sort((a, b) => a - b);
    const pct = (q) => sortedSpeeds[Math.floor(q * (sortedSpeeds.length - 1))];
    const speedSpread = pct(0.9) - pct(0.1);
    let maxJerk = 0;
    for (let i = 1; i < steady.length; i++) maxJerk = Math.max(maxJerk, Math.abs(steady[i] - steady[i - 1]));
    assert.ok(speedSpread < 4.2, `CAMERA-02: camera speed oscillation too large (${speedSpread.toFixed(2)} m/s)`);
    assert.ok(maxJerk < 6.5, `CAMERA-02: camera motion snapped (jerk ${maxJerk.toFixed(2)} m/s)`);
    step('CAMERA-02 smooth forward motion', {
      samples: steady.length,
      speedSpread: +speedSpread.toFixed(2),
      maxJerk: +maxJerk.toFixed(2)
    });

    // Return and single-tap the return button to extract immediately (no 5s hold required).
    await sailTo(page, own.x, own.z, { tolerance: 4 });
    await page.waitForSelector('#btn-return-hold', { state: 'visible', timeout: 5000 });
    await page.click('#btn-return-hold');
    await page.waitForFunction(() => window.__GAME__?.mode === 'SHELTER', null, { timeout: 4000 });
    await sleep(500);
    const resultConfirm = await page.$('#btn-result-confirm');
    if (resultConfirm) {
      await resultConfirm.click();
      await sleep(400);
    }
    s = await snapshot(page);
    assert.equal(s.tutorial.step, 'AWAIT_PURIFIER', 'P1-3: extraction with loot must advance to purifier step');
    const polymerAfterExtract = s.storage.find((x) => x.itemId === 'polymer_scrap')?.qty ?? 0;
    assert.ok(polymerAfterExtract >= 3, `P1-3: polymer must be enough after salvage, got ${polymerAfterExtract}`);
    step('P0-1 active extraction', { polymerAfterExtract, tutorial: s.tutorial.step });
    await page.screenshot({ path: path.join(SHOTS, '02-extracted.png') });

    // BUILD-PLACE-01: select the purifier option, then explicitly pick a free deck tile.
    await page.click('#btn-tab-build');
    await sleep(250);
    const placeBtn = await page.$('[data-act="select-build-kind"][data-kind="water_purifier"]');
    assert.ok(placeBtn, 'P1-4: water purifier placement option must be available');
    await page.evaluate(() => {
      const btn = document.querySelector('[data-act="select-build-kind"][data-kind="water_purifier"]');
      btn?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await sleep(250);
    const placementDiag = await page.evaluate(() => {
      const bar = document.querySelector('#build-placement-bar');
      return {
        selected: window.__GAME__?.selectedBuildKind ?? null,
        barExists: Boolean(bar),
        barStyle: bar ? bar.getAttribute('style') : null,
        barRect: bar ? bar.getBoundingClientRect().toJSON() : null,
        hudVisible: document.querySelector('.hud-top') ? getComputedStyle(document.querySelector('.hud-top')).display : null
      };
    });
    console.log('[e2e] placement diag', JSON.stringify(placementDiag));
    await page.waitForSelector('#build-placement-bar', { state: 'visible', timeout: 5000 });
    const placementTarget = await page.evaluate(() => {
      const g = window.__GAME__;
      const sh = g.shelter;
      const step = window.__GAME__.tileSize ?? 3.0;
      const occupied = new Set(sh.buildings.map((b) => `${b.gx},${b.gz}`));
      for (const t of sh.tiles) {
        if (occupied.has(`${t.gx},${t.gz}`)) continue;
        const p = g.project(t.gx * step, 0.5, t.gz * step);
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
        if (p.x < 60 || p.x > window.innerWidth - 60 || p.y < 160 || p.y > window.innerHeight - 190) continue;
        const hit = document.elementFromPoint(p.x, p.y);
        if (hit && hit.id === 'game-canvas') return { gx: t.gx, gz: t.gz, x: p.x, y: p.y };
      }
      return null;
    });
    assert.ok(placementTarget, 'BUILD-PLACE-01: no unblocked free deck tile found');
    await page.mouse.click(placementTarget.x, placementTarget.y);
    await page.waitForFunction(
      () => window.__GAME__.shelter.buildings.some((b) => b.kind === 'water_purifier'),
      null,
      { timeout: 5000 }
    );
    const placementState = await page.evaluate(() => ({
      barHidden: document.querySelector('#build-placement-bar')?.style.display === 'none',
      drawerHidden: document.querySelector('.drawer-panel')?.style.display === 'none'
    }));
    assert.equal(placementState.barHidden, true, 'BUILD-PLACE-01: placement bar must close after building');
    assert.equal(placementState.drawerHidden, true, 'BUILD-PLACE-01: drawer stays closed while placing');
    await sleep(300);
    s = await snapshot(page);
    const purifier = s.buildings.find((b) => b.kind === 'water_purifier');
    assert.ok(purifier, 'P1-4: water purifier must be placed');
    step('BUILD-PLACE-01 select option then choose tile', placementTarget);
    assert.equal(purifier.state, 'OFF', 'P1-4: new purifier must start OFF');
    step('P1-4 purifier placed', purifier);

    // Reopen the build drawer (placement mode closed it) and switch to the built-facilities
    // category to start the new machine.
    await page.click('#btn-tab-build');
    await page.click('[data-act="build-category"][data-cat="built"]');
    await page.waitForSelector('[data-act="start-machine"]', { state: 'visible', timeout: 5000 });
    const startBtn = await page.$('[data-act="start-machine"]');
    assert.ok(startBtn, 'P1-4: start button must exist');
    // The start ritual listens for a bubbling pointerdown on the drawer, so dispatch it
    // explicitly instead of relying on Playwright's default event init.
    await page.evaluate(() => {
      const btn = document.querySelector('[data-act="start-machine"]');
      btn?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    });
    await sleep(1600);
    await page.evaluate(() => {
      const btn = document.querySelector('[data-act="start-machine"]');
      btn?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(
      () => window.__GAME__.snapshot.buildings.some((b) => b.kind === 'water_purifier' && b.state === 'RUNNING'),
      null,
      { timeout: 8000 }
    );
    step('P1-4 purifier running', await snapshot(page).then((x) => x.buildings));

    // Wait for the real production cycle to reach OUTPUT_FULL. Poll instead of a fixed sleep:
    // under software WebGL (CI) the frame dt cap makes simulation time run slower than wall
    // clock, so a fixed 27s sleep can be too short even though the cycle is progressing.
    await page.waitForFunction(
      () => {
        const b = window.__GAME__.snapshot.buildings.find((x) => x.kind === 'water_purifier');
        return Boolean(b && (b.state === 'OUTPUT_FULL' || b.readyQty > 0 || b.progressSec >= 26));
      },
      null,
      { timeout: 90000 }
    );
    await page.click('#btn-collect-all');
    await sleep(800);
    s = await snapshot(page);
    const water = s.storage.find((x) => x.itemId === 'water_pouch')?.qty ?? 0;
    assert.equal(s.tutorial.completed, true, 'P1-6: first water must complete the tutorial');
    const unlocked = await page.evaluate(() => window.__GAME__.unlockedHookLv2);
    assert.equal(unlocked, true, 'P1-6: first water must unlock Hook Lv.2');
    step('P1-6 first water', { water, tutorial: s.tutorial.step, unlocked });
    await page.screenshot({ path: path.join(SHOTS, '03-first-water.png') });

    // Reload persistence (SAVE-01).
    await page.reload({ waitUntil: 'networkidle' });
    await page.click('#btn-play-solo');
    await page.waitForFunction(() => window.__GAME__?.mode === 'SHELTER', null, { timeout: 20000 });
    await sleep(600);
    s = await snapshot(page);
    const purifierReloaded = s.buildings.find((b) => b.kind === 'water_purifier');
    assert.equal(purifierReloaded?.state, 'RUNNING', 'SAVE-01: purifier run state must persist');
    assert.equal(s.tutorial.completed, true, 'SAVE-01: tutorial must persist');
    step('SAVE-01 reload', { purifier: purifierReloaded, tutorial: s.tutorial.step });
    assert.deepEqual(report.consoleErrors, [], `unexpected console errors: ${report.consoleErrors.join('; ')}`);

    // DEFENSE-01: continuous random attacks. The defense panel stays in WAVE mode and fish
    // arrive on a random timer; there is no manual "start wave" button any more.
    await page.waitForFunction(
      () => window.__GAME__?.shelter?.defense?.phase === 'WAVE',
      null,
      { timeout: 15000 }
    );
    assert.equal(await page.isVisible('#defense-panel'), true, 'DEFENSE-01: defense panel must be visible in shelter');
    await page.waitForFunction(
      () => (window.__GAME__?.shelter?.defense?.fish?.length ?? 0) > 0,
      null,
      { timeout: 45000 }
    );
    const defenseWave = await page.evaluate(() => {
      const d = window.__GAME__.shelter.defense;
      return { phase: d.phase, wave: d.wave, fish: d.fish.length, integrity: d.integrity, events: d.events.length };
    });
    assert.equal(defenseWave.phase, 'WAVE', 'DEFENSE-01: random attacks should be active');
    assert.ok(defenseWave.fish >= 1, `DEFENSE-01: expected random fish, got ${defenseWave.fish}`);
    assert.ok(defenseWave.events > 0, 'DEFENSE-01: random attacks should emit HUD events');
    await sleep(1600);
    await page.screenshot({ path: path.join(SHOTS, '09-defense-wave.png') });
    step('DEFENSE-01 random fish', defenseWave);
    await ctx.close();

    // ======================= RESPONSIVE-LANDSCAPE-01: mobile landscape + rotation =======================
    const landCtx = await browser.newContext({ viewport: { width: 844, height: 390 } });
    const landPage = await landCtx.newPage();
    const landErrors = [];
    landPage.on('console', (m) => {
      if (m.type() === 'error') landErrors.push(m.text());
    });
    landPage.on('pageerror', (e) => landErrors.push(`pageerror: ${String(e)}`));

    await landPage.goto(PREVIEW_URL, { waitUntil: 'networkidle', timeout: 90000 });
    await landPage.evaluate(() => localStorage.clear());
    await landPage.reload({ waitUntil: 'networkidle' });
    await landPage.screenshot({ path: path.join(SHOTS, '05-landscape-lobby.png') });

    const assertNoOverlapAndInside = async (label, pairs, insideSelectors) => {
      const res = await landPage.evaluate(
        ({ pairs, insideSelectors }) => {
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const rectOf = (sel) => {
            const el = document.querySelector(sel);
            if (!el) return null;
            const st = getComputedStyle(el);
            if (st.display === 'none' || st.visibility === 'hidden') return null;
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) return null;
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
          };
          const outOfBounds = [];
          for (const sel of insideSelectors) {
            const r = rectOf(sel);
            if (!r) continue;
            if (r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1) {
              outOfBounds.push({ sel, r, vw, vh });
            }
          }
          const overlaps = [];
          for (const [aSel, bSel] of pairs) {
            const a = rectOf(aSel);
            const b = rectOf(bSel);
            if (!a || !b) continue;
            const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
            const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
            if (ix > 1 && iy > 1) {
              overlaps.push({ aSel, bSel, ix, iy, a, b });
            }
          }
          return { outOfBounds, overlaps };
        },
        { pairs, insideSelectors }
      );
      assert.deepEqual(res.outOfBounds, [], `${label}: elements clipped outside viewport: ${JSON.stringify(res.outOfBounds)}`);
      assert.deepEqual(res.overlaps, [], `${label}: overlapping HUD elements: ${JSON.stringify(res.overlaps)}`);
    };

    await landPage.click('#btn-play-solo');
    await landPage.waitForFunction(() => window.__GAME__?.mode === 'SHELTER', null, { timeout: 20000 });
    await sleep(400);
    await assertNoOverlapAndInside(
      'LANDSCAPE-SHELTER-844x390',
      [
        ['.hud-top', '.joy-base'],
        ['.hud-top', '#shelter-actions'],
        ['.hud-top', '.drawer-tabs'],
        ['.drawer-tabs', '.joy-wrap'],
        ['.drawer-tabs', '#shelter-actions']
      ],
      ['.joy-base', '#btn-sprint', '#shelter-actions', '.drawer-tabs', '#hud-res-strip', '.vitals-panel']
    );
    await landPage.screenshot({ path: path.join(SHOTS, '06-landscape-shelter.png') });

    await landPage.click('#btn-tab-build');
    await landPage.waitForSelector('.drawer-panel', { state: 'visible', timeout: 5000 });
    const drawerBox = await landPage.evaluate(() => {
      const r = document.querySelector('.drawer-panel')?.getBoundingClientRect();
      return r ? { top: r.top, bottom: r.bottom, height: r.height, vh: window.innerHeight } : null;
    });
    assert.ok(drawerBox && drawerBox.top >= 0 && drawerBox.bottom <= drawerBox.vh + 1 && drawerBox.height >= 160, `LANDSCAPE-DRAWER: bad drawer bounds ${JSON.stringify(drawerBox)}`);
    await landPage.screenshot({ path: path.join(SHOTS, '07-landscape-drawer.png') });
    await landPage.click('[data-act="close-drawer"]');
    await sleep(200);

    await landPage.click('#btn-start-raid');
    await landPage.waitForFunction(() => window.__GAME__?.mode === 'SEA_RAID', null, { timeout: 20000 });
    await sleep(400);
    await landPage.click('#btn-fire-hook');
    await landPage.waitForSelector('#btn-cancel-hook', { state: 'visible', timeout: 5000 });
    await assertNoOverlapAndInside(
      'LANDSCAPE-RAID-HOOK-844x390',
      [
        ['#hook-aim-bar', '.hud-top'],
        ['#hook-aim-bar', '.joy-wrap'],
        ['#hook-aim-bar', '#raid-actions'],
        ['#hook-aim-bar', '.drawer-tabs'],
        ['.drawer-tabs', '.joy-wrap'],
        ['.drawer-tabs', '#raid-actions']
      ],
      ['#hook-aim-bar', '#btn-smart-salvage', '#btn-cancel-hook', '.joy-base', '#raid-actions', '.drawer-tabs']
    );
    await landPage.screenshot({ path: path.join(SHOTS, '08-landscape-raid-hook.png') });
    await landPage.click('#btn-fire-hook');
    assert.equal(await landPage.evaluate(() => window.__GAME__.hookArmed), false, 'LANDSCAPE: toggling hook button must cancel');

    // Compact landscape (iPhone SE / small phone 667x375)
    await landPage.setViewportSize({ width: 667, height: 375 });
    await sleep(300);
    await assertNoOverlapAndInside(
      'LANDSCAPE-RAID-667x375',
      [
        ['.drawer-tabs', '.joy-wrap'],
        ['.drawer-tabs', '#raid-actions'],
        ['.hud-top', '.joy-base'],
        ['.hud-top', '#raid-actions']
      ],
      ['.joy-base', '#raid-actions', '.drawer-tabs']
    );
    const landCanvasSize = await landPage.evaluate(() => {
      const c = document.getElementById('game-canvas');
      return { w: c.width, h: c.height };
    });
    assert.ok(landCanvasSize.w > landCanvasSize.h, `LANDSCAPE: canvas should be wider than tall, got ${JSON.stringify(landCanvasSize)}`);

    // Rotate back to portrait (390x844) and confirm canvas updates
    await landPage.setViewportSize({ width: 390, height: 844 });
    await sleep(300);
    const portCanvasSize = await landPage.evaluate(() => {
      const c = document.getElementById('game-canvas');
      return { w: c.width, h: c.height };
    });
    assert.ok(portCanvasSize.h > portCanvasSize.w, `PORTRAIT: canvas should be taller than wide after rotation, got ${JSON.stringify(portCanvasSize)}`);
    assert.deepEqual(landErrors, [], `unexpected landscape console errors: ${landErrors.join('; ')}`);
    step('RESPONSIVE-LANDSCAPE-01 844x390 & 667x375 & rotation', { drawerBox, landCanvasSize, portCanvasSize });
    await landCtx.close();

    // ========== MOBILE-UPGRADE-01: 390x844 touch preview, wiring, base Lv0->Lv3 ==========
    const mobCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true
    });
    const mobPage = await mobCtx.newPage();
    const mobErrors = [];
    mobPage.on('console', (m) => {
      if (m.type() === 'error') mobErrors.push(m.text());
    });
    mobPage.on('pageerror', (e) => mobErrors.push(`pageerror: ${String(e)}`));

    await mobPage.goto(PREVIEW_URL, { waitUntil: 'networkidle', timeout: 90000 });
    await mobPage.evaluate(() => localStorage.clear());
    await mobPage.reload({ waitUntil: 'networkidle' });
    await mobPage.click('#btn-play-solo');
    await mobPage.waitForFunction(() => window.__GAME__?.mode === 'SHELTER', null, { timeout: 20000 });
    await sleep(300);

    // Seed local save with ample upgrade resources + pedal_generator + defense_turret (no camp_core yet -> stage 0)
    await mobPage.evaluate(() => {
      const raw = localStorage.getItem('sea_comeback_save_v2');
      const save = JSON.parse(raw);
      save.shelter.progression.level = 25;
      save.shelter.progression.campLevel = 1;
      const extra = [
        { itemId: 'driftwood', qty: 300 },
        { itemId: 'polymer_scrap', qty: 120 },
        { itemId: 'scrap_alloy', qty: 200 },
        { itemId: 'copper_coil', qty: 100 },
        { itemId: 'blueprint_chip', qty: 20 }
      ];
      for (const item of extra) {
        const cur = save.shelter.storage.find((s) => s.itemId === item.itemId);
        if (cur) cur.qty = Math.max(cur.qty, item.qty);
        else save.shelter.storage.push(item);
      }
      const ensureTile = (gx, gz) => {
        if (!save.shelter.tiles.some((t) => t.gx === gx && t.gz === gz)) {
          save.shelter.tiles.push({ gx, gz, hp: 100, maxHp: 100, tier: 1 });
        }
      };
      [
        [0, 0],
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
        [1, -1]
      ].forEach(([gx, gz]) => ensureTile(gx, gz));
      save.shelter.buildings = [
        {
          uid: 'e2e_gen_1',
          kind: 'pedal_generator',
          gx: 1,
          gz: 0,
          level: 1,
          rotation: 0,
          progressSec: 0,
          readyQty: 0,
          hp: 100,
          maxHp: 100
        },
        {
          uid: 'e2e_turret_1',
          kind: 'defense_turret',
          gx: -1,
          gz: 0,
          level: 1,
          rotation: 0,
          progressSec: 0,
          readyQty: 0,
          hp: 100,
          maxHp: 100
        }
      ];
      save.shelter.links = [];
      localStorage.setItem('sea_comeback_save_v2', JSON.stringify(save));
    });
    await mobPage.reload({ waitUntil: 'networkidle' });
    await mobPage.click('#btn-load-save');
    await mobPage.waitForFunction(() => window.__GAME__?.mode === 'SHELTER', null, { timeout: 20000 });
    await sleep(450);

    const mobStage0 = await mobPage.evaluate(() => ({
      stage: window.__GAME__?.diagnostics?.shelterBaseStage,
      avgFrameMs: window.__GAME__?.diagnostics?.avgFrameMs
    }));
    assert.equal(mobStage0.stage, 0, `MOBILE-UPGRADE-01: expected base stage 0 without camp_core, got ${JSON.stringify(mobStage0)}`);
    assert.ok(mobStage0.avgFrameMs > 0, `MOBILE-UPGRADE-01: avgFrameMs should be recorded, got ${mobStage0.avgFrameMs}`);

    // Touch 1x1 preview -> rotate -> confirm to build camp_core (stage 0 -> 1)
    await mobPage.click('#btn-tab-build');
    await sleep(250);
    await mobPage.evaluate(() => {
      const btn = document.querySelector('[data-act="select-build-kind"][data-kind="camp_core"]');
      btn?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await sleep(250);

    const mobPlacePt = await mobPage.evaluate(() => {
      const g = window.__GAME__;
      const sh = g.shelter;
      const step = g.tileSize ?? 3.0;
      const me = g.pos ?? { x: 0, z: 0 };
      const occupied = new Set(sh.buildings.map((b) => `${b.gx},${b.gz}`));
      for (const t of sh.tiles) {
        if (occupied.has(`${t.gx},${t.gz}`)) continue;
        if (Math.hypot(t.gx * step - me.x, t.gz * step - me.z) < 1.9) continue;
        const p = g.project(t.gx * step, 0.5, t.gz * step);
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
        if (p.x < 30 || p.x > window.innerWidth - 30 || p.y < 140 || p.y > window.innerHeight - 170) continue;
        const hit = document.elementFromPoint(p.x, p.y);
        if (hit && hit.id === 'game-canvas') return { gx: t.gx, gz: t.gz, x: p.x, y: p.y };
      }
      return null;
    });
    assert.ok(mobPlacePt, 'MOBILE-UPGRADE-01: no unobstructed free tile for touch camp_core preview');

    await mobPage.evaluate(({ x, y }) => {
      const canvas = document.getElementById('game-canvas');
      canvas.dispatchEvent(
        new PointerEvent('pointerdown', {
          pointerId: 11,
          pointerType: 'touch',
          clientX: x,
          clientY: y,
          button: 0,
          bubbles: true,
          cancelable: true
        })
      );
    }, mobPlacePt);
    await mobPage.waitForSelector('#placement-confirm-bar', { state: 'visible', timeout: 5000 });
    const infoBeforeRot = await mobPage.textContent('#placement-confirm-info');
    await mobPage.click('#btn-placement-rotate');
    await sleep(120);
    const infoAfterRot = await mobPage.textContent('#placement-confirm-info');
    assert.notEqual(infoAfterRot, infoBeforeRot, 'MOBILE-UPGRADE-01: rotate button should update preview angle');
    await mobPage.click('#btn-placement-confirm');
    await mobPage.waitForFunction(
      () =>
        window.__GAME__.shelter.buildings.some((b) => b.kind === 'camp_core') &&
        window.__GAME__?.diagnostics?.shelterBaseStage === 1,
      null,
      { timeout: 6000 }
    );
    await sleep(250);
    const confirmHidden = await mobPage.evaluate(
      () => document.getElementById('placement-confirm-bar')?.style.display === 'none'
    );
    assert.equal(confirmHidden, true, 'MOBILE-UPGRADE-01: confirm bar must close after confirmation');
    await mobPage.screenshot({ path: path.join(SHOTS, '05-base-lv1.png') });

    // Upgrade camp Lv1 -> Lv2 -> Lv3 and capture screenshots
    await mobPage.click('#btn-upgrade-camp');
    await mobPage.waitForFunction(() => window.__GAME__?.diagnostics?.shelterBaseStage === 2, null, {
      timeout: 5000
    });
    await sleep(250);
    await mobPage.screenshot({ path: path.join(SHOTS, '06-base-lv2.png') });

    await mobPage.click('#btn-upgrade-camp');
    await mobPage.waitForFunction(() => window.__GAME__?.diagnostics?.shelterBaseStage === 3, null, {
      timeout: 5000
    });
    await sleep(250);
    await mobPage.screenshot({ path: path.join(SHOTS, '07-base-lv3.png') });

    // Wire mode tap-to-connect pedal_generator <-> defense_turret
    await mobPage.click('#btn-wire-mode');
    await mobPage.waitForSelector('#wire-mode-banner', { state: 'visible', timeout: 5000 });
    const wireTargets = await mobPage.evaluate(() => {
      const g = window.__GAME__;
      const step = g.tileSize ?? 3.0;
      const gen = g.shelter.buildings.find((b) => b.kind === 'pedal_generator');
      const tur = g.shelter.buildings.find((b) => b.kind === 'defense_turret');
      if (!gen || !tur) return null;
      return {
        gen: g.project(gen.gx * step, 0.7, gen.gz * step),
        tur: g.project(tur.gx * step, 0.7, tur.gz * step)
      };
    });
    assert.ok(wireTargets?.gen && wireTargets?.tur, 'MOBILE-UPGRADE-01: generator & turret screen coords missing');
    await mobPage.evaluate(({ gen, tur }) => {
      const canvas = document.getElementById('game-canvas');
      canvas.dispatchEvent(
        new PointerEvent('pointerdown', {
          pointerId: 12,
          pointerType: 'touch',
          clientX: gen.x,
          clientY: gen.y,
          button: 0,
          bubbles: true,
          cancelable: true
        })
      );
      canvas.dispatchEvent(
        new PointerEvent('pointerdown', {
          pointerId: 13,
          pointerType: 'touch',
          clientX: tur.x,
          clientY: tur.y,
          button: 0,
          bubbles: true,
          cancelable: true
        })
      );
    }, wireTargets);
    await mobPage.waitForFunction(
      () => (window.__GAME__?.diagnostics?.wireLinkCount ?? 0) >= 1 && (window.__GAME__?.shelter?.links?.length ?? 0) >= 1,
      null,
      { timeout: 5000 }
    );
    await mobPage.screenshot({ path: path.join(SHOTS, '08-mobile-wiring.png') });
    assert.deepEqual(mobErrors, [], `MOBILE-UPGRADE-01 console errors: ${mobErrors.join('; ')}`);
    step('MOBILE-UPGRADE-01 touch preview, base Lv0->Lv3, wiring', {
      mobPlacePt,
      wireLinkCount: await mobPage.evaluate(() => window.__GAME__?.diagnostics?.wireLinkCount)
    });
    await mobCtx.close();

    // ======================= RENDER-01: forced WebGL failure =======================
    const failCtx = await browser.newContext({ viewport: { width: 900, height: 700 } });
    const failPage = await failCtx.newPage();
    await failPage.goto(`${DEV_URL}?forceWebglFail=1`, { waitUntil: 'networkidle', timeout: 90000 });
    await failPage.waitForSelector('.render-failure-overlay', { timeout: 10000 });
    const failure = await failPage.evaluate(() => ({
      panelVisible: getComputedStyle(document.querySelector('.render-failure-overlay')).display !== 'none',
      retry: Boolean(document.getElementById('btn-render-retry')),
      help: Boolean(document.getElementById('btn-render-help')),
      webglActive: window.__GAME__?.diagnostics?.webglActive,
      lastError: window.__GAME__?.diagnostics?.lastRenderError
    }));
    assert.equal(failure.panelVisible, true, 'RENDER-01: failure panel must be visible');
    assert.equal(failure.retry, true);
    assert.equal(failure.help, true);
    assert.equal(failure.webglActive, false, 'RENDER-01: must not pretend WebGL is active');
    step('RENDER-01 forced failure', failure);
    await failPage.screenshot({ path: path.join(SHOTS, '04-render-failure.png') });
    await failCtx.close();

    report.result = 'PASS';
    fs.writeFileSync(path.join(ROOT, 'e2e-report.json'), JSON.stringify(report, null, 2));
    console.log('E2E_PASSED');
  } catch (err) {
    report.result = 'FAIL';
    report.error = String(err);
    fs.writeFileSync(path.join(ROOT, 'e2e-report.json'), JSON.stringify(report, null, 2));
    console.error('E2E_FAILED', err);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    preview.kill();
    dev.kill();
  }
}

main();
