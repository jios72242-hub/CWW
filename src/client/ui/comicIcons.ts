import type { AvatarStyleId, BuildingKind, ItemId, WallKind } from '../../shared/types.ts';

export const HERO_SCENE_URL = './art/hero_scene.webp';
export const TUB_BOAT_ICON_URL = './art/icons/tub_boat.webp';
export const HOOK_SLING_ICON_URL = './art/icons/hook_sling.webp';
export const RAFT_TILE_ICON_URLS: Record<1 | 2 | 3, string> = {
  1: './art/icons/raft_lv1.webp',
  2: './art/icons/raft_lv2.webp',
  3: './art/icons/raft_lv3.webp'
};

export const AVATAR_PORTRAIT_URLS: Record<AvatarStyleId, string> = {
  orange_diver: './art/chars/orange_diver.webp',
  cyan_ranger: './art/chars/cyan_ranger.webp',
  lime_tinker: './art/chars/lime_tinker.webp'
};

export const WEAPON_ICON_URLS: Record<1 | 2 | 3, string> = {
  1: './art/icons/wpn_lv1.webp',
  2: './art/icons/wpn_lv2.webp',
  3: './art/icons/wpn_lv3.webp'
};

const ITEM_ART_MAP: Partial<Record<ItemId, string>> = {
  driftwood: './art/icons/driftwood.webp',
  polymer_scrap: './art/icons/polymer_scrap.webp',
  scrap_alloy: './art/icons/scrap_alloy.webp',
  copper_coil: './art/icons/copper_coil.webp',
  titanium_frame: './art/icons/shredder.webp',
  blueprint_chip: './art/icons/blueprint_chip.webp',
  treasure_cask: './art/icons/treasure_cask.webp',
  abyssal_core: './art/icons/abyssal_core.webp'
};

const BUILDING_ART_MAP: Partial<Record<BuildingKind, string>> = {
  water_purifier: './art/icons/water_purifier.webp',
  sea_purifier: './art/icons/sea_purifier.webp',
  eel_generator: './art/icons/eel_generator.webp',
  crop_planter: './art/icons/crop_planter.webp',
  salt_rack: './art/icons/salt_rack.webp',
  storage_chest: './art/icons/storage_chest.webp',
  gear_bench: './art/icons/gear_bench.webp',
  respawn_beacon: './art/icons/respawn_beacon.webp'
};

const TURRET_ICON_URLS: Record<1 | 2 | 3, string> = {
  1: './art/icons/turret_lv1.webp',
  2: './art/icons/turret_lv2.webp',
  3: './art/icons/turret_lv3.webp'
};

/**
 * Every art URL the in-game HUD can show. The lobby portraits are left out because they are
 * already on screen when the preloader runs. Used by the lobby idle preloader.
 */
export function getInGameArtUrls(): string[] {
  const urls = [
    TUB_BOAT_ICON_URL,
    HOOK_SLING_ICON_URL,
    ...Object.values(RAFT_TILE_ICON_URLS),
    ...Object.values(WEAPON_ICON_URLS),
    ...Object.values(TURRET_ICON_URLS),
    ...Object.values(ITEM_ART_MAP),
    ...Object.values(BUILDING_ART_MAP)
  ];
  return urls.filter((url): url is string => typeof url === 'string');
}

function makeComicSvg(inner: string, size = 26): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg" class="comic-svg">${inner}</svg>`;
}

export const HUD_SVGS = {
  heart: makeComicSvg(
    `<path d="M16 27s-11-6.8-11-14.2C5 8.5 8.3 5.5 12 5.5c2 0 3.3 1 4 2.2.7-1.2 2-2.2 4-2.2 3.7 0 7 3 7 7.3C27 20.2 16 27 16 27z" fill="#ef4444" stroke="#1b242c" stroke-width="2.6" stroke-linejoin="round"/>`,
    18
  ),
  hunger: makeComicSvg(
    `<path d="M10 19c-3-4-2-10 3-13 5-3 11 0 12 5 1 4-2 8-6 10l-3 5-4-2 1-4-3-1z" fill="#f59e0b" stroke="#1b242c" stroke-width="2.4" stroke-linejoin="round"/>`,
    18
  ),
  thirst: makeComicSvg(
    `<path d="M16 4s9 10.2 9 16.2A9 9 0 0 1 7 20.2C7 14.2 16 4 16 4z" fill="#38bdf8" stroke="#1b242c" stroke-width="2.5" stroke-linejoin="round"/><circle cx="13" cy="21" r="2.2" fill="#e0f2fe"/>`,
    18
  ),
  stamina: makeComicSvg(
    `<path d="M18 3L7 18h8l-2 11 12-16h-8l1-10z" fill="#facc15" stroke="#1b242c" stroke-width="2.4" stroke-linejoin="round"/>`,
    18
  ),
  o2: makeComicSvg(
    `<rect x="10" y="8" width="12" height="19" rx="5" fill="#0ea5e9" stroke="#1b242c" stroke-width="2.4"/><rect x="13" y="4" width="6" height="4" rx="1" fill="#94a3b8" stroke="#1b242c" stroke-width="2"/><text x="16" y="21" text-anchor="middle" font-size="8" font-weight="900" fill="#fff">O₂</text>`,
    18
  ),
  dive: makeComicSvg(
    `<path d="M16 6v17m0 0l-6-6m6 6l6-6" stroke="#fde047" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M6 25h20" stroke="#38bdf8" stroke-width="3" stroke-linecap="round"/>`,
    24
  ),
  surface: makeComicSvg(
    `<path d="M16 26V9m0 0l-6 6m6-6l6 6" stroke="#67e8f9" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/><circle cx="10" cy="23" r="2.2" fill="#e0f2fe"/><circle cx="22" cy="19" r="1.8" fill="#e0f2fe"/>`,
    24
  ),
  pickup: makeComicSvg(
    `<path d="M9 17V9a2 2 0 0 1 4 0v6m0-7a2 2 0 0 1 4 0v7m0-5a2 2 0 0 1 4 0v6l2 2v5a6 6 0 0 1-6 6h-3a6 6 0 0 1-6-6v-6a2 2 0 0 1 4 0" fill="#fde68a" stroke="#1b242c" stroke-width="2.3" stroke-linejoin="round"/>`,
    24
  ),
  backpack: makeComicSvg(
    `<rect x="7" y="10" width="18" height="17" rx="4" fill="#d97706" stroke="#1b242c" stroke-width="2.5"/><path d="M12 10V7a4 4 0 0 1 8 0v3" fill="none" stroke="#1b242c" stroke-width="2.5"/><rect x="10" y="17" width="12" height="6" rx="2" fill="#fbbf24" stroke="#1b242c" stroke-width="2"/>`,
    20
  ),
  hammer: makeComicSvg(
    `<path d="M7 25L18 14m-4-7l7 7-3 3-7-7 3-3z" stroke="#1b242c" stroke-width="2.6" fill="#94a3b8" stroke-linecap="round" stroke-linejoin="round"/>`,
    20
  ),
  wrench: makeComicSvg(
    `<path d="M21 6a6 6 0 0 0-7 8l-7 7a2.5 2.5 0 0 0 3.5 3.5l7-7a6 6 0 0 0 8-7l-3.5 3.5-2.8-2.8L21 6z" fill="#cbd5e1" stroke="#1b242c" stroke-width="2.3" stroke-linejoin="round"/>`,
    20
  )
};

/**
 * Hand-drawn menu glyphs. The build drawer and the right-click inspector used to lean on OS
 * emoji, which render with a different font on every platform (and vanish into the cream row
 * background on some of them). These keep the menus on one consistent comic icon set.
 */
const UI_ICON_INNER = {
  hammer: `<path d="M7 26L18 15" stroke="#1b242c" stroke-width="3.8" stroke-linecap="round"/><path d="M7 26L18 15" stroke="#c08a52" stroke-width="1.9" stroke-linecap="round"/><path d="M13 7l8 8-3.5 3.5-8-8z" fill="#94a3b8" stroke="#1b242c" stroke-width="2.4" stroke-linejoin="round"/><path d="M19 4l6 6-3 3-6-6z" fill="#e2e8f0" stroke="#1b242c" stroke-width="2.2" stroke-linejoin="round"/>`,
  plank: `<rect x="4" y="6" width="24" height="6" rx="1.5" fill="#d9a05b" stroke="#1b242c" stroke-width="2.2"/><rect x="4" y="13" width="24" height="6" rx="1.5" fill="#c08a52" stroke="#1b242c" stroke-width="2.2"/><rect x="4" y="20" width="24" height="6" rx="1.5" fill="#a8703f" stroke="#1b242c" stroke-width="2.2"/>`,
  swords: `<path d="M6 26L22 10M26 26L10 10" stroke="#1b242c" stroke-width="3.8" stroke-linecap="round"/><path d="M6 26L22 10M26 26L10 10" stroke="#e2e8f0" stroke-width="1.8" stroke-linecap="round"/><path d="M20 6l6 6-3 3-6-6z" fill="#cbd5e1" stroke="#1b242c" stroke-width="2.2" stroke-linejoin="round"/><path d="M12 6L6 12l3 3 6-6z" fill="#cbd5e1" stroke="#1b242c" stroke-width="2.2" stroke-linejoin="round"/><circle cx="6" cy="26" r="2.6" fill="#f59e0b" stroke="#1b242c" stroke-width="2"/><circle cx="26" cy="26" r="2.6" fill="#f59e0b" stroke="#1b242c" stroke-width="2"/>`,
  shield: `<path d="M16 4l10 3v8c0 6-4.4 10.4-10 12-5.6-1.6-10-6-10-12V7z" fill="#38bdf8" stroke="#1b242c" stroke-width="2.6" stroke-linejoin="round"/><path d="M16 8v14M9 13h14" stroke="#1b242c" stroke-width="1.8" opacity="0.5"/>`,
  crane: `<path d="M8 28V8M8 8h18M8 13l7-5" stroke="#1b242c" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><path d="M23 8v6" stroke="#1b242c" stroke-width="2"/><rect x="19" y="14" width="8" height="6" rx="1" fill="#f59e0b" stroke="#1b242c" stroke-width="2.2"/><rect x="13" y="22" width="13" height="6" fill="#94a3b8" stroke="#1b242c" stroke-width="2.2"/>`,
  clipboard: `<rect x="7" y="7" width="18" height="21" rx="2.5" fill="#f6dfae" stroke="#1b242c" stroke-width="2.4"/><rect x="12" y="4" width="8" height="5" rx="1.5" fill="#94a3b8" stroke="#1b242c" stroke-width="2.2"/><path d="M11 15h10M11 19h10M11 23h6" stroke="#1b242c" stroke-width="2" stroke-linecap="round"/>`,
  brick: `<rect x="4" y="8" width="24" height="16" rx="1.5" fill="#c2593f" stroke="#1b242c" stroke-width="2.4"/><path d="M4 16h24M12 8v8M20 8v8M8 16v8M16 16v8M24 16v8" stroke="#1b242c" stroke-width="1.8"/>`,
  link: `<path d="M14 18l-4 4a4.5 4.5 0 0 1-6.4-6.4l4-4" fill="none" stroke="#1b242c" stroke-width="3.6" stroke-linecap="round"/><path d="M18 14l4-4a4.5 4.5 0 0 1 6.4 6.4l-4 4" fill="none" stroke="#1b242c" stroke-width="3.6" stroke-linecap="round"/><path d="M12 20l8-8" stroke="#f59e0b" stroke-width="3.2" stroke-linecap="round"/>`,
  lock: `<rect x="8" y="14" width="16" height="13" rx="2.5" fill="#f59e0b" stroke="#1b242c" stroke-width="2.4"/><path d="M11 14v-3a5 5 0 0 1 10 0v3" fill="none" stroke="#1b242c" stroke-width="3" stroke-linecap="round"/><circle cx="16" cy="20.5" r="2.2" fill="#1b242c"/>`,
  bolt: `<path d="M17 3L7 17h7l-3 12 12-17h-8z" fill="#fde047" stroke="#1b242c" stroke-width="2.5" stroke-linejoin="round"/>`,
  drop: `<path d="M16 4s9 10.2 9 16.2A9 9 0 0 1 7 20.2C7 14.2 16 4 16 4z" fill="#38bdf8" stroke="#1b242c" stroke-width="2.5"/><circle cx="13" cy="21" r="2.2" fill="#e0f2fe"/>`,
  plug: `<path d="M12 4v6M20 4v6" stroke="#1b242c" stroke-width="3" stroke-linecap="round"/><rect x="8" y="10" width="16" height="9" rx="2.5" fill="#22c55e" stroke="#1b242c" stroke-width="2.4"/><path d="M16 19v5M11 27h10" stroke="#1b242c" stroke-width="2.8" stroke-linecap="round"/>`,
  truck: `<rect x="3" y="11" width="14" height="10" rx="1.5" fill="#f59e0b" stroke="#1b242c" stroke-width="2.4"/><path d="M17 14h6l4 4v3H17z" fill="#fbbf24" stroke="#1b242c" stroke-width="2.4" stroke-linejoin="round"/><circle cx="9" cy="23" r="3.2" fill="#334155" stroke="#1b242c" stroke-width="2.2"/><circle cx="22" cy="23" r="3.2" fill="#334155" stroke="#1b242c" stroke-width="2.2"/>`,
  bed: `<path d="M4 10v15M28 17v8" stroke="#1b242c" stroke-width="3.2" stroke-linecap="round"/><rect x="4" y="16" width="24" height="6" rx="2" fill="#f6dfae" stroke="#1b242c" stroke-width="2.4"/><rect x="7" y="11" width="9" height="6" rx="2" fill="#e0f2fe" stroke="#1b242c" stroke-width="2.2"/>`,
  sun: `<circle cx="16" cy="16" r="6.5" fill="#fde047" stroke="#1b242c" stroke-width="2.4"/><path d="M16 3v4M16 25v4M3 16h4M25 16h4M6.8 6.8l2.8 2.8M22.4 22.4l2.8 2.8M25.2 6.8l-2.8 2.8M9.6 22.4l-2.8 2.8" stroke="#1b242c" stroke-width="2.6" stroke-linecap="round"/>`,
  mouse: `<rect x="9" y="4" width="14" height="24" rx="7" fill="#e2e8f0" stroke="#1b242c" stroke-width="2.4"/><path d="M16 4v9M9 13h14" stroke="#1b242c" stroke-width="2.2"/>`,
  arrowUp: `<path d="M16 27V8M8 15l8-9 8 9" fill="none" stroke="#1b242c" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><path d="M16 27V8M8 15l8-9 8 9" fill="none" stroke="#fde047" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`,
  close: `<path d="M9 9l14 14M23 9L9 23" stroke="#1b242c" stroke-width="4" stroke-linecap="round"/>`
} as const;

export type UiIconName = keyof typeof UI_ICON_INNER;

export function uiIcon(name: UiIconName, size = 16): string {
  return makeComicSvg(UI_ICON_INNER[name], size);
}

/**
 * Returns a texture URL for an item exactly like the inventory icon: the shared WebP art when
 * available, otherwise the generated comic SVG as a data URL. Used by floating loot models.
 */
export function getItemIconTextureUrl(itemId: ItemId): string {
  const art = ITEM_ART_MAP[itemId];
  if (art) return art;
  const html = renderItemIconHtml(itemId, 64);
  const img = html.match(/src="([^"]+)"/);
  if (img) return img[1];
  if (html.trim().startsWith('<svg')) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(html)}`;
  }
  return '';
}

export function renderItemIconHtml(itemId: ItemId, size = 34): string {
  const art = ITEM_ART_MAP[itemId];
  if (art) {
    return `<img src="${art}" alt="${itemId}" width="${size}" height="${size}" loading="lazy" decoding="async" class="comic-sprite-icon" />`;
  }
  switch (itemId) {
    case 'water_pouch':
      return makeComicSvg(
        `<path d="M16 4s8 9.8 8 15.5a8 8 0 0 1-16 0C8 13.8 16 4 16 4z" fill="#0ea5e9" stroke="#1b242c" stroke-width="2.4"/><circle cx="13" cy="20" r="2.2" fill="#e0f2fe"/>`,
        size
      );
    case 'raw_fish':
    case 'dried_fish':
    case 'salted_fish':
      return makeComicSvg(
        `<ellipse cx="14" cy="16" rx="9" ry="5.5" fill="${itemId === 'salted_fish' ? '#fb923c' : itemId === 'dried_fish' ? '#f59e0b' : '#fb7185'}" stroke="#1b242c" stroke-width="2.3"/><polygon points="22,16 28,11 28,21" fill="#f97316" stroke="#1b242c" stroke-width="2.2"/><circle cx="10" cy="15" r="1.4" fill="#1b242c"/>`,
        size
      );
    case 'sea_greens':
    case 'seed_pack':
      return makeComicSvg(
        `<path d="M16 27V13m0 4c-5-1-8-6-7-10 5 0 8 4 7 10zm0-2c4-2 8-6 7-10-4 0-7 4-7 10z" fill="#22c55e" stroke="#1b242c" stroke-width="2.2" stroke-linejoin="round"/>`,
        size
      );
    case 'sealed_crate':
      return makeComicSvg(
        `<rect x="5" y="10" width="22" height="15" rx="2.5" fill="#f59e0b" stroke="#1b242c" stroke-width="2.4"/><rect x="4" y="6" width="24" height="6" rx="2" fill="#fbbf24" stroke="#1b242c" stroke-width="2.2"/><path d="M14 17a3 3 0 0 1 5.2 1.8c0 1.7-2.2 2-2.2 3.6" fill="none" stroke="#1b242c" stroke-width="2" stroke-linecap="round"/><circle cx="17" cy="25" r="1.2" fill="#1b242c"/><path d="M7 13v9M25 13v9" stroke="#b45309" stroke-width="1.6"/>`,
        size
      );
    case 'filter_core':
      return makeComicSvg(
        `<rect x="7" y="8" width="18" height="18" rx="4" fill="#38bdf8" stroke="#1b242c" stroke-width="2.4"/><path d="M10 8v18M22 8v18M10 13h12M10 19h12" stroke="#0e7490" stroke-width="1.8"/><path d="M12 22c2-4 6-4 8 0" fill="none" stroke="#e0f2fe" stroke-width="1.8"/><circle cx="16" cy="6" r="2" fill="#22d3ee" stroke="#1b242c" stroke-width="1.4"/>`,
        size
      );
    case 'industrial_core':
      return makeComicSvg(
        `<circle cx="16" cy="16" r="11" fill="#f59e0b" stroke="#1b242c" stroke-width="2.6"/><circle cx="16" cy="16" r="6" fill="#78350f" stroke="#1b242c" stroke-width="2"/><circle cx="16" cy="16" r="2.2" fill="#fef3c7"/><path d="M16 3v5M16 24v5M3 16h5M24 16h5M7 7l3 3M22 22l3 3M25 7l-3 3M10 22l-3 3" stroke="#78350f" stroke-width="2.4" stroke-linecap="round"/>`,
        size
      );
    case 'glow_fish':
      return makeComicSvg(
        `<ellipse cx="14" cy="16" rx="9" ry="5.5" fill="#22d3ee" stroke="#1b242c" stroke-width="2.3"/><polygon points="22,16 28,11 28,21" fill="#a5f3fc" stroke="#1b242c" stroke-width="2.2"/><circle cx="10" cy="15" r="1.6" fill="#1b242c"/><path d="M8 8l1.4 2.4M14 6l.6 2.6M20 8l-1 2.4" stroke="#fef08a" stroke-width="1.6" stroke-linecap="round"/>`,
        size
      );
    case 'sea_salt':
      return makeComicSvg(
        `<polygon points="16,6 25,22 7,22" fill="#f8fafc" stroke="#1b242c" stroke-width="2.4" stroke-linejoin="round"/><polygon points="10,16 16,24 4,24" fill="#e2e8f0" stroke="#1b242c" stroke-width="2"/>`,
        size
      );
    case 'med_gel':
      return makeComicSvg(
        `<rect x="7" y="7" width="18" height="18" rx="4" fill="#10b981" stroke="#1b242c" stroke-width="2.4"/><path d="M16 11v10M11 16h10" stroke="#fff" stroke-width="3.2" stroke-linecap="round"/>`,
        size
      );
    case 'oxygen_canister':
      return makeComicSvg(
        `<rect x="10" y="8" width="12" height="19" rx="5" fill="#22d3ee" stroke="#1b242c" stroke-width="2.4"/><rect x="13" y="4" width="6" height="4" fill="#fbbf24" stroke="#1b242c" stroke-width="2"/>`,
        size
      );
    default:
      return makeComicSvg(
        `<circle cx="16" cy="16" r="10" fill="#facc15" stroke="#1b242c" stroke-width="2.4"/>`,
        size
      );
  }
}

export function renderBuildingIconHtml(kind: BuildingKind, level = 1, size = 40): string {
  if (kind === 'defense_turret') {
    const lv = level === 3 ? 3 : level === 2 ? 2 : 1;
    return `<img src="${TURRET_ICON_URLS[lv]}" alt="${kind}" width="${size}" height="${size}" loading="lazy" decoding="async" class="comic-sprite-icon" />`;
  }
  const art = BUILDING_ART_MAP[kind];
  if (art) {
    return `<img src="${art}" alt="${kind}" width="${size}" height="${size}" loading="lazy" decoding="async" class="comic-sprite-icon" />`;
  }
  switch (kind) {
    case 'camp_core':
      return makeComicSvg(
        `<path d="M5 27h22M7 23l9-7 9 7" fill="#b45309" stroke="#1b242c" stroke-width="2.2" stroke-linejoin="round"/>
         <rect x="10" y="15" width="12" height="8" fill="#f6c445" stroke="#1b242c" stroke-width="2"/>
         <rect x="14" y="18" width="4" height="5" fill="#0f3a44" stroke="#1b242c" stroke-width="1.4"/>
         <path d="M23 8v12M23 8h7l-2 3 2 3h-7" fill="#ef4444" stroke="#1b242c" stroke-width="1.8" stroke-linejoin="round"/>
         <circle cx="23" cy="6" r="2" fill="#fde047" stroke="#1b242c" stroke-width="1.4"/>`,
        size
      );
    case 'dormitory':
      return makeComicSvg(
        `<path d="M5 27h22M7 24l9-8 9 8" fill="#b45309" stroke="#1b242c" stroke-width="2.2" stroke-linejoin="round"/>
         <rect x="9" y="13" width="14" height="11" fill="#e7c89b" stroke="#1b242c" stroke-width="2"/>
         <rect x="12" y="17" width="3" height="4" fill="#0f3a44" stroke="#1b242c" stroke-width="1.2"/>
         <rect x="18" y="17" width="3" height="4" fill="#0f3a44" stroke="#1b242c" stroke-width="1.2"/>
         <path d="M8 13l8-6 8 6" fill="#ef4444" stroke="#1b242c" stroke-width="2" stroke-linejoin="round"/>`,
        size
      );
    case 'fishing_net':
      return makeComicSvg(
        `<path d="M6 8v17M26 8v17M5 9h22" stroke="#92400e" stroke-width="3" stroke-linecap="round"/><path d="M7 11l18 11M25 11L7 22M16 11v11" stroke="#38bdf8" stroke-width="2"/><circle cx="16" cy="10" r="2.6" fill="#fb923c" stroke="#1b242c" stroke-width="1.8"/>`,
        size
      );
    case 'golden_toilet':
      return makeComicSvg(
        `<rect x="10" y="5" width="13" height="8" rx="2" fill="#f2c14e" stroke="#1b242c" stroke-width="2"/>
         <rect x="9" y="3" width="15" height="3" rx="1" fill="#b07d1c" stroke="#1b242c" stroke-width="1.6"/>
         <path d="M8 16h17c0 5-3 8-8 8h-2c-5 0-7-3-7-8z" fill="#fff6d8" stroke="#1b242c" stroke-width="2"/>
         <ellipse cx="16.5" cy="16" rx="8.5" ry="2.6" fill="#f2c14e" stroke="#1b242c" stroke-width="1.6"/>
         <ellipse cx="16.5" cy="16" rx="5" ry="1.4" fill="#0e7490"/>
         <path d="M10 24h13l2 4H8z" fill="#f2c14e" stroke="#1b242c" stroke-width="1.8"/>
         <circle cx="23" cy="6" r="1.6" fill="#fde047"/>`,
        size
      );
    case 'puffer_oxygen':
      return makeComicSvg(
        `<circle cx="15" cy="17" r="9" fill="#f6c445" stroke="#1b242c" stroke-width="2.2"/>
         <path d="M6 17l-4-2v6l4-1M21 16l4-2M18 9l3-3M10 8L8 5M24 22l3 2M8 24l-2 3" stroke="#c98a1e" stroke-width="2.2" stroke-linecap="round"/>
         <circle cx="12" cy="15" r="2" fill="#fff" stroke="#1b242c" stroke-width="1.3"/>
         <circle cx="12.5" cy="15" r="0.8" fill="#1b242c"/>
         <circle cx="18" cy="15" r="2" fill="#fff" stroke="#1b242c" stroke-width="1.3"/>
         <circle cx="18.5" cy="15" r="0.8" fill="#1b242c"/>
         <path d="M12 20c2 1.6 5 1.6 7 0" stroke="#1b242c" stroke-width="1.4" fill="none"/>
         <circle cx="26" cy="8" r="1.4" fill="#67e8f9"/><circle cx="28" cy="12" r="1" fill="#67e8f9"/>`,
        size
      );
    case 'fish_farm':
      return makeComicSvg(
        `<rect x="4" y="9" width="24" height="17" rx="2" fill="#2fb7d8" stroke="#1b242c" stroke-width="2.2"/>
         <rect x="4" y="9" width="24" height="4" fill="#8b5a2b" stroke="#1b242c" stroke-width="1.6"/>
         <rect x="4" y="22" width="24" height="4" fill="#8b5a2b" stroke="#1b242c" stroke-width="1.6"/>
         <ellipse cx="14" cy="18" rx="5" ry="3" fill="#f59e0b" stroke="#1b242c" stroke-width="1.6"/>
         <polygon points="19,18 23,15 23,21" fill="#fb923c" stroke="#1b242c" stroke-width="1.4"/>
         <circle cx="11" cy="17" r="0.9" fill="#1b242c"/>
         <path d="M6 26c3-2 5 2 8 0s5 2 8 0" stroke="#a5f3fc" stroke-width="1.4" fill="none"/>
         <path d="M6 7l2-3M26 7l-2-3" stroke="#1b242c" stroke-width="1.6"/>`,
        size
      );
    case 'lightning_rod':
      return makeComicSvg(
        `<path d="M16 3l-7 13h5l-2 12 9-16h-6l3-9z" fill="#fde047" stroke="#1b242c" stroke-width="2.2" stroke-linejoin="round"/>
         <path d="M16 25v4M11 29h10" stroke="#22d3ee" stroke-width="2.4" stroke-linecap="round"/>
         <path d="M20 7l4-3M22 11l5-1" stroke="#fde047" stroke-width="1.8"/>`,
        size
      );
    case 'wok_radar':
      return makeComicSvg(
        `<ellipse cx="17" cy="12" rx="10" ry="5" fill="#94a3b8" stroke="#1b242c" stroke-width="2.2"/>
         <path d="M9 13c1 5 5 8 8 8s7-3 8-8" fill="#64748b" stroke="#1b242c" stroke-width="2"/>
         <path d="M17 21v6M12 27h10" stroke="#1b242c" stroke-width="2.4" stroke-linecap="round"/>
         <circle cx="17" cy="12" r="1.6" fill="#22d3ee"/>
         <path d="M24 6c2-2 4-2 5-1s0 4-2 5" fill="none" stroke="#22d3ee" stroke-width="1.8"/>`,
        size
      );
    case 'megaphone':
      return makeComicSvg(
        `<path d="M6 15l11-6v14L6 17z" fill="#b8c4d0" stroke="#1b242c" stroke-width="2.2" stroke-linejoin="round"/>
         <rect x="3" y="13" width="4" height="6" rx="1" fill="#7f8c9b" stroke="#1b242c" stroke-width="1.6"/>
         <rect x="18" y="10" width="9" height="12" rx="1.5" fill="#7f8c9b" stroke="#1b242c" stroke-width="2"/>
         <rect x="20" y="12" width="5" height="4" fill="#67e8f9" stroke="#1b242c" stroke-width="1.2"/>
         <path d="M24 9l3-4M27 10l4-2" stroke="#1b242c" stroke-width="1.6"/>
         <path d="M22 5c1 1 3 1 4 0s3-1 4 0" stroke="#f472b6" stroke-width="1.8" fill="none"/>`,
        size
      );
    case 'pedal_generator':
      return makeComicSvg(
        `<circle cx="9" cy="20" r="5.5" fill="none" stroke="#1b242c" stroke-width="2.2"/>
         <circle cx="23" cy="20" r="5.5" fill="none" stroke="#1b242c" stroke-width="2.2"/>
         <path d="M9 20l6-7h5l3 7M15 13l-2 7h6" stroke="#facc15" stroke-width="2.2" fill="none" stroke-linecap="round"/>
         <path d="M19 8h4l-2 4h3l-4 6" stroke="#fde047" stroke-width="2" fill="none" stroke-linejoin="round"/>
         <path d="M4 26h24" stroke="#1b242c" stroke-width="2"/>`,
        size
      );
    default:
      return makeComicSvg(
        `<rect x="6" y="9" width="20" height="16" rx="2" fill="#b08a5a" stroke="#1b242c" stroke-width="2"/><path d="M6 14h20M16 9v16" stroke="#1b242c" stroke-width="1.4"/>`,
        size
      );
  }
}

/** Bold comic icons for the four modular defensive walls (drawn to match the art sheet). */
export function renderWallIconHtml(kind: WallKind, size = 40): string {
  switch (kind) {
    case 'scrap_seawall':
      return makeComicSvg(
        `<rect x="4" y="23" width="24" height="5" rx="1" fill="#d9914c" stroke="#1b242c" stroke-width="2"/>
         <path d="M6 12l20-2M6 16l20-2M7 20l19-3" stroke="#a06f3e" stroke-width="4" stroke-linecap="round"/>
         <path d="M8 13l18-2M8 17l18-2" stroke="#1b242c" stroke-width="1.4" opacity="0.6"/>
         <circle cx="11" cy="18" r="4" fill="#24282e" stroke="#1b242c" stroke-width="2"/>
         <circle cx="11" cy="18" r="1.4" fill="#8b95a2"/>
         <circle cx="22" cy="17" r="3.6" fill="#24282e" stroke="#1b242c" stroke-width="2"/>
         <path d="M14 8l6-4M20 10l6-4M9 9l3-5" stroke="#1b242c" stroke-width="5.4" stroke-linecap="round"/>
         <path d="M14 8l6-4M20 10l6-4M9 9l3-5" stroke="#e2e8f0" stroke-width="2.6" stroke-linecap="round"/>`,
        size
      );
    case 'barrel_wall':
      return makeComicSvg(
        `<rect x="4" y="7" width="24" height="19" rx="1" fill="#8d9dad" stroke="#1b242c" stroke-width="2"/>
         <path d="M7 7v19M11 7v19M15 7v19M19 7v19M23 7v19" stroke="#5f7189" stroke-width="1.4"/>
         <rect x="4" y="9" width="24" height="4" fill="#fbbf24" stroke="#1b242c" stroke-width="1.4"/>
         <path d="M6 9l4 4M12 9l4 4M18 9l4 4M24 9l4 4" stroke="#1b242c" stroke-width="2"/>
         <rect x="12" y="15" width="7" height="6" fill="#7b8b9c" stroke="#1b242c" stroke-width="1.4"/>
         <circle cx="22" cy="23" r="4.4" fill="#2596ff" stroke="#1b242c" stroke-width="2"/>
         <path d="M18 23h8M22 19v8" stroke="#93c5fd" stroke-width="1.2"/>
         <path d="M4 6c2-2 3 2 5 0s3 2 5 0 3 2 5 0 3 2 5 0" stroke="#4a535e" stroke-width="1.5" fill="none"/>`,
        size
      );
    case 'spike_fortress':
      return makeComicSvg(
        `<rect x="4" y="9" width="20" height="15" rx="1" fill="#8d9dad" stroke="#1b242c" stroke-width="2"/>
         <rect x="6" y="12" width="8" height="7" fill="#3b4958" stroke="#1b242c" stroke-width="1.4"/>
         <path d="M7 14h6M7 16.5h6" stroke="#8ea2b8" stroke-width="1.2"/>
         <rect x="16" y="12" width="6" height="10" fill="#6f8296" stroke="#1b242c" stroke-width="1.4"/>
         <path d="M23 12l5-2M23 16l5-2M23 20l5-2M23 24l5-2M8 9l2-5M13 9l2-5M18 9l2-5" stroke="#1b242c" stroke-width="5.2" stroke-linecap="round"/>
         <path d="M23 12l5-2M23 16l5-2M23 20l5-2M23 24l5-2M8 9l2-5M13 9l2-5M18 9l2-5" stroke="#cfd8e3" stroke-width="2.6" stroke-linecap="round"/>
         <rect x="3" y="24" width="22" height="4" rx="2" fill="#2596ff" stroke="#1b242c" stroke-width="1.6"/>
         <path d="M7 24v4M13 24v4M19 24v4" stroke="#0b63b8" stroke-width="1.2"/>`,
        size
      );
    case 'water_boom':
      return makeComicSvg(
        `<rect x="3" y="22" width="26" height="7" rx="2" fill="#38bdf8" opacity="0.55"/>
         <path d="M5 24l22-9M27 24L5 15" stroke="#b07a45" stroke-width="3.4" stroke-linecap="round"/>
         <path d="M5 24l22-9M27 24L5 15" stroke="#1b242c" stroke-width="0.9" opacity="0.55"/>
         <circle cx="9" cy="23" r="3" fill="#f97316" stroke="#1b242c" stroke-width="1.6"/>
         <circle cx="18" cy="25" r="2.6" fill="#fbbf24" stroke="#1b242c" stroke-width="1.6"/>
         <circle cx="24" cy="22" r="2.6" fill="#f97316" stroke="#1b242c" stroke-width="1.6"/>
         <path d="M26 8c1 3-1 4 0 7M6 7c1 3-1 4 0 7" stroke="#4a535e" stroke-width="1.4" fill="none"/>
         <path d="M26 15v4M26 19l-2 3M26 19l2 3M6 14v4M6 18l-2 3M6 18l2 3" stroke="#4a535e" stroke-width="1.8" stroke-linecap="round"/>`,
        size
      );
    default:
      return makeComicSvg(
        `<rect x="6" y="10" width="20" height="14" fill="#8d9dad" stroke="#1b242c" stroke-width="2"/>`,
        size
      );
  }
}
