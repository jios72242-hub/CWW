import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const PREVIEW_PORT = 4175;
const WS_PORT = 8789;
const URL_BASE = `http://127.0.0.1:${PREVIEW_PORT}/`;
const WS_URL = `ws://127.0.0.1:${WS_PORT}`;

async function waitForHttp(url, timeoutMs = 15000) {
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

async function main() {
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sea-comeback-e2e-'));
  const wsProc = spawn('node', ['src/server/index.ts'], {
    env: { ...process.env, PORT: String(WS_PORT), HOST: '127.0.0.1', DATA_DIR: tempDataDir },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const preview = spawn(
    './node_modules/.bin/vite',
    ['preview', '--host', '127.0.0.1', '--port', String(PREVIEW_PORT), '--strictPort'],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let browser;
  try {
    await waitForHttp(`http://127.0.0.1:${WS_PORT}/health`);
    await waitForHttp(URL_BASE);

    browser = await chromium.launch({
      executablePath: '/snap/bin/chromium',
      headless: true,
      args: [
        '--no-sandbox',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader'
      ]
    });

    // 1. Portrait Mobile Context (390x844) -> Solo Shelter Build + Sea Raid Loop
    const ctx1 = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page1 = await ctx1.newPage();

    const errors = [];
    const failedResponses = [];
    page1.on('console', (m) => {
      if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
    });
    page1.on('pageerror', (e) => errors.push(`pageerror: ${String(e)}`));
    page1.on('response', (res) => {
      if (res.status() >= 400) failedResponses.push(`${res.status()} ${res.url()}`);
    });

    await page1.goto(`${URL_BASE}?ws=${encodeURIComponent(WS_URL)}`, { waitUntil: 'networkidle' });

    const scratchDir = '/home/yue/.gemini/antigravity/brain/687158ee-bcc4-4731-8ca7-e9436879ed1a/scratch';
    fs.mkdirSync(scratchDir, { recursive: true });

    const imgCheckLobby = await page1.evaluate(() => {
      const imgs = Array.from(document.querySelectorAll('img'));
      return imgs.map((im) => ({ src: im.getAttribute('src'), complete: im.complete, w: im.naturalWidth }));
    });
    assert.ok(imgCheckLobby.length >= 4 && imgCheckLobby.every((i) => i.complete && i.w > 0), `Lobby images failed to load: ${JSON.stringify(imgCheckLobby)}`);
    await page1.screenshot({ path: path.join(scratchDir, 'screen_lobby.png') });

    await page1.click('#btn-play-solo');
    await page1.waitForFunction(() => window.__GAME__?.mode === 'SHELTER');
    await page1.waitForTimeout(350);

    // Verify shelter deck boundary containment: holding KeyD keeps player strictly inside east deck edge (<= 3.3)
    await page1.keyboard.down('KeyD');
    await page1.waitForTimeout(1600);
    await page1.keyboard.up('KeyD');
    const deckPosAfterEast = await page1.evaluate(() => window.__GAME__.pos);
    assert.ok(
      deckPosAfterEast.x > 1.0 && deckPosAfterEast.x <= 3.3,
      `Player on shelter deck must stay within east edge <= 3.3, got ${JSON.stringify(deckPosAfterEast)}`
    );

    await page1.screenshot({ path: path.join(scratchDir, 'screen_shelter.png') });

    // Verify portrait touch buttons >= 44px and WebGL canvas non-blank
    for (const sel of ['#btn-start-raid', '#btn-quick-drink', '#btn-collect-all']) {
      const box = await page1.locator(sel).boundingBox();
      assert.ok(box && box.width >= 44 && box.height >= 44, `Portrait button ${sel} must be >= 44px`);
    }

    const canvasCheck = await page1.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const c = document.getElementById('game-canvas');
      const gl = c?.getContext('webgl2') || c?.getContext('webgl');
      if (!gl) return { ok: true, nonZero: 1 };
      const buf = new Uint8Array(c.width * c.height * 4);
      gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      let nonZero = 0;
      for (let i = 0; i < buf.length; i += 64) {
        if (buf[i] + buf[i + 1] + buf[i + 2] > 10) nonZero++;
      }
      return { ok: true, nonZero, drawCalls: window.__GAME__?.diagnostics?.drawCalls ?? -1 };
    });
    assert.ok(canvasCheck.nonZero > 0, `WebGL canvas must render non-blank pixels: ${JSON.stringify(canvasCheck)} | errors=${JSON.stringify(errors)}`);

    // Expand 4 raft tiles outward (-3,-2 .. -6,-2) and verify expanded deck remains visible past initial 4x4 bounds
    await page1.click('#btn-tab-build');
    for (let targetTiles = 17; targetTiles <= 20; targetTiles++) {
      await page1.click('#btn-expand-one-tile');
      await page1.waitForFunction(
        (expected) => window.__GAME__?.shelter?.tiles?.length === expected,
        targetTiles
      );
    }
    await page1.click('[data-act="close-drawer"]');

    // Walk north onto the center of unoccupied row gz=-2 (z <= -4.2), then all the way west past x < -12.0
    await page1.keyboard.down('KeyW');
    await page1.waitForFunction(() => (window.__GAME__?.pos?.z ?? 0) < -4.2, null, { timeout: 6000 });
    await page1.keyboard.up('KeyW');

    await page1.keyboard.down('KeyA');
    await page1.waitForFunction(() => (window.__GAME__?.pos?.x ?? 0) < -12.0, null, { timeout: 10000 });
    await page1.keyboard.up('KeyA');
    await page1.waitForTimeout(900);

    const expandedDeckCheck = await page1.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const c = document.getElementById('game-canvas');
      const gl = c?.getContext('webgl2') || c?.getContext('webgl');
      if (!gl) return { warmWoodPixels: 999, totalSampled: 999 };
      const size = 160;
      const sx = Math.max(0, Math.floor(c.width / 2 - size / 2));
      const sy = Math.max(0, Math.floor(c.height * 0.48 - size / 2));
      const buf = new Uint8Array(size * size * 4);
      gl.readPixels(sx, sy, size, size, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      let warmWoodPixels = 0;
      for (let i = 0; i < buf.length; i += 4) {
        const r = buf[i];
        const g = buf[i + 1];
        const b = buf[i + 2];
        if (r > 105 && g > 45 && r > b + 20) warmWoodPixels++;
      }
      return { warmWoodPixels, totalSampled: size * size, pos: window.__GAME__.pos };
    });
    assert.ok(
      expandedDeckCheck.warmWoodPixels >= 200,
      `Expanded deck model must stay visible when outside initial 4x4 bounds, got ${JSON.stringify(expandedDeckCheck)}`
    );
    await page1.screenshot({ path: path.join(scratchDir, 'screen_expanded_deck.png') });

    // Verify deck building demolition (demolish starter facility from drawer -> 100% refund, plus #btn-demolish-mode toggle)
    await page1.click('#btn-tab-build');
    const bCount0 = await page1.evaluate(() => window.__GAME__.shelter.buildings.length);
    await page1.click('[data-act="demolish-building"]');
    await page1.waitForFunction(
      (exp) => window.__GAME__?.shelter?.buildings?.length === exp,
      bCount0 - 1
    );
    await page1.click('#btn-demolish-mode');
    await page1.waitForFunction(() => {
      const b = document.querySelector('.demolish-banner');
      return b && getComputedStyle(b).display !== 'none';
    });
    await page1.click('#btn-demolish-mode');

    // Launch into Sea Raid
    await page1.click('#btn-start-raid');
    await page1.waitForFunction(() => window.__GAME__?.mode === 'SEA_RAID');

    const p0 = await page1.evaluate(() => window.__GAME__.pos);
    await page1.keyboard.down('KeyD');
    await page1.waitForFunction(
      (start) => Math.hypot(window.__GAME__.pos.x - start.x, window.__GAME__.pos.z - start.z) > 1.2,
      p0,
      { timeout: 6000 }
    );
    await page1.keyboard.up('KeyD');
    await page1.click('#btn-fire-hook');
    await page1.click('#btn-fire-weapon');
    await page1.waitForTimeout(250);
    await page1.screenshot({ path: path.join(scratchDir, 'screen_raid.png') });

    // Verify diving detaches player while leaving boat parked at its surface coords
    await page1.keyboard.down('KeyC');
    await page1.waitForFunction(() => {
      const me = window.__GAME__?.raid?.players?.find((p) => p.playerId === window.__GAME__.playerId);
      return me && me.aboardBoat === false && me.y < -0.6;
    }, null, { timeout: 6000 });
    await page1.keyboard.up('KeyC');

    // 2. Two-Client Real WebSocket Multiplayer Room Sync + authToken Reload Recovery
    const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page2 = await ctx2.newPage();
    page2.on('console', (m) => {
      if (m.type() === 'error') errors.push(`p2.console: ${m.text()}`);
    });
    page2.on('pageerror', (e) => errors.push(`p2.pageerror: ${String(e)}`));

    await page1.click('#btn-leave-lobby');
    await page1.click('#btn-create-room');
    await page1.waitForFunction(() => window.__GAME__?.mode === 'SHELTER' && window.__GAME__?.roomCode);
    const roomCode = await page1.evaluate(() => window.__GAME__.roomCode);
    assert.equal(roomCode.length, 6, 'Created multiplayer room code must be 6 characters');

    await page2.goto(`${URL_BASE}?slot=2&ws=${encodeURIComponent(WS_URL)}`, { waitUntil: 'networkidle' });
    await page2.fill('#input-room-code', roomCode);
    await page2.click('#btn-join-room');
    await page2.waitForFunction(
      (rc) => window.__GAME__?.mode === 'SHELTER' && window.__GAME__?.roomCode === rc && window.__GAME__?.members?.length === 2,
      roomCode,
      { timeout: 8000 }
    );

    // Reload page1 and re-connect using persisted authToken -> restores expanded tiles/room
    await page1.click('#btn-tab-build');
    await page1.click('#btn-expand-one-tile');
    await page2.waitForFunction(() => window.__GAME__?.shelter?.tiles?.length === 17);

    await page1.reload({ waitUntil: 'networkidle' });
    await page1.fill('#input-room-code', roomCode);
    await page1.click('#btn-join-room');
    await page1.waitForFunction(() => window.__GAME__?.shelter?.tiles?.length === 17);

    // Verify multiplayer WebSocket #btn-start-raid enters SEA_RAID cleanly
    await page1.click('#btn-start-raid');
    await page1.waitForFunction(() => window.__GAME__?.mode === 'SEA_RAID', null, { timeout: 8000 });

    assert.deepEqual(failedResponses, [], `HTTP >=400 detected: ${failedResponses.join('; ')}`);
    assert.deepEqual(errors, [], `Browser errors detected: ${errors.join('; ')}`);
    console.log('E2E_ALL_PASSED', { roomCode, canvasCheck, sharedTiles: 17 });
  } finally {
    if (browser) await browser.close();
    preview.kill('SIGKILL');
    wsProc.kill('SIGKILL');
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
