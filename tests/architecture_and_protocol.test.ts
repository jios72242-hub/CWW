import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ITEMS } from '../src/shared/config/items.ts';
import { parseClientMessage, PROTOCOL_VERSION } from '../src/shared/protocol/messages.ts';
import { CURRENT_SAVE_VERSION, migrateSaveData } from '../src/shared/save/saveMigration.ts';

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('M0 Architecture & Protocol & Save Migration', () => {
  it('shared layer has zero Three.js, DOM, or node:* dependencies', () => {
    const sharedDir = path.resolve(process.cwd(), 'src/shared');
    const files = collectTsFiles(sharedDir);
    expect(files.length).toBeGreaterThan(8);

    for (const file of files) {
      const code = fs.readFileSync(file, 'utf8');
      expect(code).not.toMatch(/from\s+['"]three['"]/);
      expect(code).not.toMatch(/from\s+['"]node:/);
      expect(code).not.toMatch(/\bdocument\./);
      expect(code).not.toMatch(/\bwindow\./);
    }
  });

  it('validates protocolVersion and rejects malformed or NaN client messages', () => {
    const valid = parseClientMessage({
      type: 'INPUT_FRAME',
      protocolVersion: PROTOCOL_VERSION,
      input: { seq: 1, moveX: 0.5, moveZ: -1, diveDelta: 0, sprint: true, extractHold: false }
    });
    expect(valid.ok).toBe(true);

    const wrongVer = parseClientMessage({
      type: 'INPUT_FRAME',
      protocolVersion: PROTOCOL_VERSION + 99,
      input: { seq: 1, moveX: 0, moveZ: 0, diveDelta: 0, sprint: false, extractHold: false }
    });
    expect(wrongVer.ok).toBe(false);

    const nanHook = parseClientMessage({
      type: 'FIRE_HOOK',
      protocolVersion: PROTOCOL_VERSION,
      aimX: Number.NaN,
      aimY: 0,
      aimZ: 5
    });
    expect(nanHook.ok).toBe(false);

    const unknownType = parseClientMessage({
      type: 'GRANT_FREE_LOOT',
      protocolVersion: PROTOCOL_VERSION
    });
    expect(unknownType.ok).toBe(false);
  });

  it('migrates legacy v1 save data cleanly into v2 room save', () => {
    const legacyV1 = {
      version: 1,
      resources: { scrap: 9, polymer: 4, copper: 2, fish: 3, freshWater: 5 },
      upgrades: { winchLevel: 2, oxygenLevel: 2, hullLevel: 1 }
    };
    const migrated = migrateSaveData(legacyV1, 'MIG001');
    expect(migrated).not.toBeNull();
    expect(migrated!.version).toBe(CURRENT_SAVE_VERSION);
    expect(migrated!.roomCode).toBe('MIG001');
    const scrap = migrated!.shelter.storage.find((s) => s.itemId === 'scrap_alloy');
    // Starter storage already has 3 scrap_alloy + 9 migrated = 12
    expect(scrap?.qty).toBe(12);
    const prof = Object.values(migrated!.profiles)[0];
    expect(prof.gear.hookLevel).toBe(2);
    expect(prof.gear.oxygenLevel).toBe(2);
    expect(ITEMS.abyssal_core.securePodAllowed).toBe(false);
  });
});
