import * as THREE from 'three';
import { RAFT_GRID_CONFIG, buildingCenter } from '../../shared/config/buildings.ts';
import { isHostileFishKind, HOSTILE_FISH } from '../../shared/config/hostileFish.ts';
import { PIRATE_FACTIONS } from '../../shared/config/threatsAndWeather.ts';
import { NPC_DEFS, findNpcEvent } from '../../shared/config/npcEvents.ts';
import type { AuthoritativeWorldSnapshot } from '../../shared/types.ts';
import { BOAT_DANGER_PCT } from './sceneConsts.ts';
import { getCachedAdjacency } from './shelterRenderer.ts';
import type { SceneRenderer } from './sceneRenderer.ts';

interface FloatingLabelCache {
  cls: string;
  text: string;
  display: string;
  transform: string;
}

const labelRenderCache = new WeakMap<HTMLElement, FloatingLabelCache>();

interface ShipHpBarStyleCache {
  display: string;
  transform: string;
  isSelf: boolean;
  isEnemy: boolean;
  isLow: boolean;
}

const shipHpStyleCache = new WeakMap<HTMLElement, ShipHpBarStyleCache>();

export type WorldOverlayHost = Pick<
  SceneRenderer,
  | 'adjacencyPreview'
  | 'camera'
  | 'comboEffectText'
  | 'floatingLabelLayer'
  | 'floatingLabels'
  | 'getNpcPosition'
  | 'lastCanvasH'
  | 'lastCanvasW'
  | 'lastRenderDt'
  | 'shipHpBars'
  | 'shipHpLayer'
  | 'shipSmoothScreen'
  | 'worldToScreen'
>;

/**
 * Floating hull-durability bars for the player boat and every pirate boat, projected from
 * world space each frame. Values come from the authoritative boatHp/boatMaxHp fields.
 */
export function updateShipHealthBars(
  self: WorldOverlayHost,
  snap: AuthoritativeWorldSnapshot | null,
  inRaid: boolean
): void {
  if (!self.shipHpLayer) return;
  if (!inRaid || !snap || snap.mode !== 'SEA_RAID' || !snap.raid) {
    if (self.shipHpBars.size > 0) {
      for (const bar of self.shipHpBars.values()) bar.el.remove();
      self.shipHpBars.clear();
      self.shipSmoothScreen.clear();
    }
    return;
  }
  const active = new Set<string>();
  const viewW = self.lastCanvasW || window.innerWidth;
  const viewH = self.lastCanvasH || window.innerHeight;
  for (const pl of snap.raid.players) {
    if (!pl.alive || pl.extracted) continue;
    const maxHp = pl.boatMaxHp ?? 0;
    const hp = pl.boatHp ?? maxHp;
    if (maxHp <= 0) continue;
    const isSelf = pl.playerId === snap.youPlayerId;
    const key = pl.playerId;
    active.add(key);
    let bar = self.shipHpBars.get(key);
    if (!bar) {
      const el = document.createElement('div');
      el.className = 'ship-hp-bar';
      el.innerHTML = '<span class="ship-hp-label"></span><div class="ship-hp-track"><i></i></div><span class="ship-hp-value"></span>';
      self.shipHpLayer.appendChild(el);
      bar = {
        el,
        labelEl: el.querySelector('.ship-hp-label') as HTMLElement,
        fillEl: el.querySelector('.ship-hp-track i') as HTMLElement,
        valueEl: el.querySelector('.ship-hp-value') as HTMLElement,
        lastLabel: '',
        lastValue: '',
        lastWidth: '',
        lastBg: ''
      };
      self.shipHpBars.set(key, bar);
    }
    const { el, labelEl, fillEl, valueEl } = bar;
    const pct = Math.max(0, Math.min(100, (hp / Math.max(1, maxHp)) * 100));
    let sc = shipHpStyleCache.get(el);
    if (!sc) {
      sc = { display: '', transform: '', isSelf: false, isEnemy: false, isLow: false };
      shipHpStyleCache.set(el, sc);
    }
    const isEnemy = !isSelf;
    const isLow = pct <= BOAT_DANGER_PCT;
    if (isSelf) {
      self.shipSmoothScreen.delete(key);
      if (sc.display !== 'block') {
        sc.display = 'block';
        el.style.display = 'block';
      }
      const tf = 'translate3d(50vw, 56vh, 0) translate(-50%, -100%)';
      if (sc.transform !== tf) {
        sc.transform = tf;
        el.style.transform = tf;
      }
    } else {
      const aboard = pl.aboardBoat !== false;
      const bx = aboard ? pl.x : (pl.boatX ?? pl.x);
      const bz = aboard ? pl.z : (pl.boatZ ?? pl.z);
      const screen = self.worldToScreen(bx, 2.9, bz);
      if (!screen || screen.x < -100 || screen.x > viewW + 100 || screen.y < -30 || screen.y > viewH + 60) {
        if (sc.display !== 'none') {
          sc.display = 'none';
          el.style.display = 'none';
        }
        self.shipSmoothScreen.delete(key);
        continue;
      }
      const prev = self.shipSmoothScreen.get(key);
      let sx = screen.x;
      let sy = screen.y;
      if (prev) {
        const k = 1 - Math.exp(-Math.max(0.001, self.lastRenderDt) * 18);
        sx = prev.x + (screen.x - prev.x) * k;
        sy = prev.y + (screen.y - prev.y) * k;
      }
      self.shipSmoothScreen.set(key, { x: sx, y: sy });
      if (sc.display !== 'block') {
        sc.display = 'block';
        el.style.display = 'block';
      }
      const tf = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
      if (sc.transform !== tf) {
        sc.transform = tf;
        el.style.transform = tf;
      }
    }
    if (sc.isSelf !== isSelf) {
      sc.isSelf = isSelf;
      el.classList.toggle('self', isSelf);
    }
    if (sc.isEnemy !== isEnemy) {
      sc.isEnemy = isEnemy;
      el.classList.toggle('enemy', isEnemy);
    }
    if (sc.isLow !== isLow) {
      sc.isLow = isLow;
      el.classList.toggle('low', isLow);
    }
    const labelText = isSelf ? '我方船' : (pl.isBot ? '敌船' : pl.name);
    if (labelText !== bar.lastLabel) {
      bar.lastLabel = labelText;
      labelEl.textContent = labelText;
    }
    const valText = `${Math.ceil(pct)}%`;
    if (valText !== bar.lastValue) {
      bar.lastValue = valText;
      valueEl.textContent = valText;
    }
    const widthStr = `${pct.toFixed(1)}%`;
    if (widthStr !== bar.lastWidth) {
      bar.lastWidth = widthStr;
      fillEl.style.width = widthStr;
    }
    const bg = isSelf
      ? pct > 55 ? '#22c55e' : pct > 25 ? '#f59e0b' : '#ef4444'
      : pct > 55 ? '#f97316' : pct > 25 ? '#ef4444' : '#991b1b';
    if (bg !== bar.lastBg) {
      bar.lastBg = bg;
      fillEl.style.background = bg;
    }
  }
  for (const [key, bar] of self.shipHpBars) {
    if (!active.has(key)) {
      bar.el.remove();
      self.shipHpBars.delete(key);
      self.shipSmoothScreen.delete(key);
    }
  }
}

/** Hides projected world labels while a HUD drawer would cover them. */
export function setFloatingLabelsVisible(self: WorldOverlayHost, visible: boolean): void {
  if (self.floatingLabelLayer) {
    self.floatingLabelLayer.style.display = visible ? 'block' : 'none';
  }
}

/** Reused by every projection so picking never allocates a vector per call. */
const TMP_PROJECT = new THREE.Vector3();

export function projectWorld(
  self: WorldOverlayHost,
  x: number,
  y: number,
  z: number
): { x: number; y: number } | null {
  const width = self.lastCanvasW;
  const height = self.lastCanvasH;
  if (!width || !height) return null;
  const v = TMP_PROJECT.set(x, y, z).project(self.camera);
  if (v.z < -1 || v.z > 1) return null;
  return { x: (v.x * 0.5 + 0.5) * width, y: (-v.y * 0.5 + 0.5) * height };
}

export function comboEffectText(self: WorldOverlayHost, rule: string, bonus: number): string {
  const pct = Math.round(bonus * 100);
  switch (rule) {
    case 'crop_growth':
      return `菜圃生长 +${pct}%`;
    case 'glow_fish':
      return `鱼获 ${pct}% 霓虹变异`;
    case 'koi_mutation':
      return `鱼获 ${pct}% 锦鲤变异`;
    case 'salt_speed':
      return `晒盐 +${pct}%`;
    case 'power':
      return `发电 +${pct}%`;
    case 'dorm_rest':
      return `休整恢复 +${pct}%`;
    case 'crop_bonus':
      return `菜圃增速 +${pct}%`;
    case 'lightning_salt':
      return `晒盐 +${pct}% · 接雷暴产`;
    case 'water_prefilter':
      return `产水 +${pct}%`;
    default:
      return `+${pct}%`;
  }
}

/** Projected world labels: adjacency combos, burning facilities, capturable pirates. */
export function updateWorldLabels(
  self: WorldOverlayHost,
  snap: AuthoritativeWorldSnapshot,
  inRaid: boolean
): void {
  if (!self.floatingLabelLayer) return;
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const entries: Array<{ key: string; text: string; x: number; y: number; z: number; cls: string }> = [];

  if (inRaid && snap.raid) {
    for (const poi of snap.raid.pois ?? []) {
      if (poi.looted) continue;
      const d = Math.hypot(poi.x - snap.selfPos.x, poi.z - snap.selfPos.z);
      const selfSim = snap.raid.players.find((p) => p.playerId === snap.youPlayerId);
      const sonarBoost = (selfSim?.sonarPulseSec ?? 0) > 0;
      if (d <= 125 || sonarBoost) {
        const pct = Math.round((poi.progressSec / Math.max(0.1, poi.channelRequiredSec)) * 100);
        entries.push({
          key: `poi:${poi.uid}`,
          text: pct > 0 ? `📦 ${poi.name} 撬锁 ${pct}%` : `📦 ${poi.name} (${Math.round(d)}m)`,
          x: poi.x,
          y: 3.1,
          z: poi.z,
          cls: 'floating-combo'
        });
      }
    }
    for (const ping of snap.raid.pings ?? []) {
      entries.push({
        key: `ping:${ping.uid}`,
        text: `${ping.label} · ${ping.playerName}`,
        x: ping.x,
        y: 3.6,
        z: ping.z,
        cls: ping.kind === 'danger' ? 'floating-fire' : 'floating-npc'
      });
    }
    for (const shark of snap.raid.sharks ?? []) {
      if (shark.hp >= shark.maxHp) continue;
      entries.push({
        key: `shark:${shark.uid}`,
        text: `🦈 鲨鱼 ${Math.max(0, Math.ceil((shark.hp / Math.max(1, shark.maxHp)) * 100))}% · 可炮击`,
        x: shark.x,
        y: 1.8,
        z: shark.z,
        cls: 'floating-shark'
      });
    }
    for (const pirate of snap.raid.pirates) {
      if (pirate.aiState !== 'STUNNED') {
        const d = Math.hypot(pirate.x - snap.selfPos.x, pirate.z - snap.selfPos.z);
        if (d <= 38) {
          entries.push({
            key: `faction:${pirate.uid}`,
            text: `⚑ ${PIRATE_FACTIONS[pirate.faction ?? 'salt_crew'].shortName} · ${pirate.name.split('·').at(-1) ?? pirate.name}`,
            x: pirate.x,
            y: 2.7,
            z: pirate.z,
            cls: pirate.faction === 'rust_fleet' ? 'floating-faction rust' : 'floating-faction salt'
          });
        }
        continue;
      }
      entries.push({
        key: `cap:${pirate.uid}`,
        text: `🪝 落水海盗 · 可钩捕 ${Math.ceil(pirate.stunSec ?? 0)}s`,
        x: pirate.x,
        y: 1.8,
        z: pirate.z,
        cls: 'floating-capture'
      });
    }
  } else {
    // Placement preview first: these labels are the reason the player is in build mode, so they
    // must survive the 32-entry cap.
    const preview = self.adjacencyPreview;
    preview.hoverHits.forEach((hit, idx) => {
      entries.push({
        key: `adj-preview:${hit.rule.id}:${hit.partner.uid}`,
        text: hit.needsLevel
          ? `【${hit.rule.name}】需 Lv${hit.needsLevel}+ 才触发`
          : `🔗【${hit.rule.name}】${self.comboEffectText(hit.rule.effect, hit.value)}`,
        x: hit.partner.gx * step,
        y: 1.95 + idx * 0.22,
        z: hit.partner.gz * step,
        cls: hit.needsLevel ? 'floating-combo adjacency-preview gated' : 'floating-combo adjacency-preview'
      });
    });
    if (preview.hoverGx !== null && preview.hoverGz !== null) {
      const active = preview.hoverHits.filter((h) => !h.needsLevel).length;
      entries.push({
        key: 'adj-preview:self',
        text:
          active > 0
            ? `🔗 此处触发 ${active} 个相邻组合`
            : preview.hoverHits.length > 0
              ? '升级后才触发相邻组合'
              : '此处无相邻组合',
        x: preview.hoverGx * step,
        y: 2.35,
        z: preview.hoverGz * step,
        cls: 'floating-combo adjacency-preview self'
      });
    }
    const adjacency = getCachedAdjacency(snap.shelter.buildings);
    adjacency.bonuses.forEach((bonus, idx) => {
      entries.push({
        key: `combo:${bonus.rule.id}:${bonus.targetUid}`,
        text: `【${bonus.rule.name}】${self.comboEffectText(bonus.rule.effect, bonus.value)}`,
        x: bonus.gx * step,
        y: 1.55 + (idx % 3) * 0.2,
        z: bonus.gz * step,
        cls: 'floating-combo'
      });
    });
    if (snap.sleepingInCamp) {
      const camp = snap.shelter.buildings.find((b) => b.kind === 'camp_core' && b.hp > 0);
      if (camp) {
        const bc = buildingCenter(camp.gx, camp.gz, camp.kind, step);
        entries.push({
          key: 'camp-sleep',
          text: `💤 屋内休息中 · 体力 ${Math.round(snap.selfVitals.stamina)}%`,
          x: bc.x,
          y: 3.45,
          z: bc.z,
          cls: 'floating-npc'
        });
      }
    }
    for (const b of snap.shelter.buildings) {
      if (b.hp <= 0 || (b.constructionSec ?? 0) <= 0) continue;
      const bc = buildingCenter(b.gx, b.gz, b.kind, step);
      entries.push({
        key: `build:${b.uid}`,
        text: `🔨 建造中 ${Math.ceil(b.constructionSec ?? 0)}s`,
        x: bc.x,
        y: 2.05,
        z: bc.z,
        cls: 'floating-npc'
      });
    }
    for (const fire of snap.shelter.power?.fires ?? []) {
      const b = snap.shelter.buildings.find((it) => it.uid === fire.uid);
      if (!b) continue;
      const bc = buildingCenter(b.gx, b.gz, b.kind, step);
      entries.push({
        key: `fire:${fire.uid}`,
        text: `🔥 起火 ${Math.ceil(fire.ageSec)}s · 点击抢修`,
        x: bc.x,
        y: 1.95,
        z: bc.z,
        cls: 'floating-fire'
      });
    }
    const npcEvent = findNpcEvent(snap.shelter.npcEvents?.activeEventId);
    if (npcEvent) {
      const def = NPC_DEFS[npcEvent.npc];
      const p = self.getNpcPosition(npcEvent.npc);
      entries.push({
        key: 'npc-active',
        text: `💬 ${def.name} · ${def.title}`,
        x: p.x,
        y: 2.0,
        z: p.z,
        cls: 'floating-npc'
      });
    }
    for (const fish of snap.shelter.defense?.fish ?? []) {
      if (!isHostileFishKind(fish.kind)) continue;
      const def = HOSTILE_FISH[fish.kind];
      if (!def.boss) continue;
      entries.push({
        key: `hostile:${fish.uid}`,
        text: `⚠ ${def.name} ${Math.max(0, Math.ceil((fish.hp / Math.max(1, fish.maxHp)) * 100))}%`,
        x: fish.x,
        y: 2.35,
        z: fish.z,
        cls: 'floating-boss'
      });
    }
    for (const fish of snap.shelter.defense?.fish ?? []) {
      if ((fish.chargeSec ?? 0) <= 0) continue;
      if (fish.kind === 'mine_puffer') {
        entries.push({
          key: `fuse:${fish.uid}`,
          text: `💣 水雷引爆 ${Math.ceil(fish.chargeSec ?? 0)}s`,
          x: fish.x,
          y: 1.7,
          z: fish.z,
          cls: 'floating-fire'
        });
      } else if (fish.kind === 'vortex_swordfish') {
        entries.push({
          key: `vortex:${fish.uid}`,
          text: `🌪 龙卷蓄力 ${Math.ceil(fish.chargeSec ?? 0)}s`,
          x: fish.x,
          y: 1.7,
          z: fish.z,
          cls: 'floating-fire'
        });
      }
    }
  }

  const active = new Set<string>();
  const viewW = self.lastCanvasW || window.innerWidth;
  const viewH = self.lastCanvasH || window.innerHeight;
  for (const entry of entries.slice(0, 32)) {
    active.add(entry.key);
    let el = self.floatingLabels.get(entry.key);
    let cache = el ? labelRenderCache.get(el) : undefined;
    if (!el) {
      el = document.createElement('div');
      el.className = 'floating-label';
      el.style.left = '0px';
      el.style.top = '0px';
      self.floatingLabelLayer.appendChild(el);
      self.floatingLabels.set(entry.key, el);
      cache = { cls: 'floating-label', text: '', display: '', transform: '' };
      labelRenderCache.set(el, cache);
    } else if (!cache) {
      cache = { cls: el.className, text: el.textContent ?? '', display: el.style.display, transform: el.style.transform };
      labelRenderCache.set(el, cache);
    }
    const cls = `floating-label ${entry.cls}`;
    if (cache.cls !== cls) {
      el.className = cls;
      cache.cls = cls;
    }
    if (cache.text !== entry.text) {
      el.textContent = entry.text;
      cache.text = entry.text;
    }
    const screen = self.worldToScreen(entry.x, entry.y, entry.z);
    if (
      !screen ||
      screen.x < -100 ||
      screen.x > viewW + 100 ||
      screen.y < 0 ||
      screen.y > viewH + 40
    ) {
      if (cache.display !== 'none') {
        el.style.display = 'none';
        cache.display = 'none';
      }
      continue;
    }
    if (cache.display !== 'block') {
      el.style.display = 'block';
      cache.display = 'block';
    }
    const transform = `translate3d(${screen.x.toFixed(1)}px, ${screen.y.toFixed(1)}px, 0) translate(-50%, -100%)`;
    if (cache.transform !== transform) {
      el.style.transform = transform;
      cache.transform = transform;
    }
  }
  for (const [key, el] of self.floatingLabels) {
    if (!active.has(key)) {
      el.remove();
      self.floatingLabels.delete(key);
    }
  }
}
