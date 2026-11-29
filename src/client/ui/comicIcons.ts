import type { AvatarStyleId, BuildingKind, ItemId, WallKind } from '../../shared/types.ts';

export const HERO_SCENE_URL = './art/hero_scene.png';
export const TUB_BOAT_ICON_URL = './art/icons/tub_boat.png';
export const HOOK_SLING_ICON_URL = './art/icons/hook_sling.png';
export const RAFT_TILE_ICON_URLS: Record<1 | 2 | 3, string> = {
  1: './art/icons/raft_lv1.png',
  2: './art/icons/raft_lv2.png',
  3: './art/icons/raft_lv3.png'
};

export const AVATAR_PORTRAIT_URLS: Record<AvatarStyleId, string> = {
  orange_diver: './art/chars/orange_diver.png',
  cyan_ranger: './art/chars/cyan_ranger.png',
  lime_tinker: './art/chars/lime_tinker.png'
};

export const WEAPON_ICON_URLS: Record<1 | 2 | 3, string> = {
  1: './art/icons/wpn_lv1.png',
  2: './art/icons/wpn_lv2.png',
  3: './art/icons/wpn_lv3.png'
};

const ITEM_PNG_MAP: Partial<Record<ItemId, string>> = {
  driftwood: './art/icons/driftwood.png',
  polymer_scrap: './art/icons/polymer_scrap.png',
  scrap_alloy: './art/icons/scrap_alloy.png',
  copper_coil: './art/icons/copper_coil.png',
  titanium_frame: './art/icons/shredder.png',
  blueprint_chip: './art/icons/blueprint_chip.png',
  treasure_cask: './art/icons/treasure_cask.png',
  abyssal_core: './art/icons/abyssal_core.png'
};

const BUILDING_PNG_MAP: Partial<Record<BuildingKind, string>> = {
  water_purifier: './art/icons/water_purifier.png',
  crop_planter: './art/icons/crop_planter.png',
  salt_rack: './art/icons/salt_rack.png',
  storage_chest: './art/icons/storage_chest.png',
  gear_bench: './art/icons/gear_bench.png',
  respawn_beacon: './art/icons/respawn_beacon.png'
};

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
 * Returns a texture URL for an item exactly like the inventory icon: the shared PNG art when
 * available, otherwise the generated comic SVG as a data URL. Used by floating loot models.
 */
export function getItemIconTextureUrl(itemId: ItemId): string {
  const png = ITEM_PNG_MAP[itemId];
  if (png) return png;
  const html = renderItemIconHtml(itemId, 64);
  const img = html.match(/src="([^"]+)"/);
  if (img) return img[1];
  if (html.trim().startsWith('<svg')) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(html)}`;
  }
  return '';
}

export function renderItemIconHtml(itemId: ItemId, size = 34): string {
  const png = ITEM_PNG_MAP[itemId];
  if (png) {
    return `<img src="${png}" alt="${itemId}" width="${size}" height="${size}" class="comic-sprite-icon" />`;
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
    return `<img src="./art/icons/turret_lv${lv}.png" alt="${kind}" width="${size}" height="${size}" class="comic-sprite-icon" />`;
  }
  const png = BUILDING_PNG_MAP[kind];
  if (png) {
    return `<img src="${png}" alt="${kind}" width="${size}" height="${size}" class="comic-sprite-icon" />`;
  }
  // fishing_net custom bold comic SVG
  return makeComicSvg(
    `<path d="M6 8v17M26 8v17M5 9h22" stroke="#92400e" stroke-width="3" stroke-linecap="round"/><path d="M7 11l18 11M25 11L7 22M16 11v11" stroke="#38bdf8" stroke-width="2"/><circle cx="16" cy="10" r="2.6" fill="#fb923c" stroke="#1b242c" stroke-width="1.8"/>`,
    size
  );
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
         <path d="M14 8l6-4M20 10l6-4M9 9l3-5" stroke="#e2e8f0" stroke-width="3" stroke-linecap="round"/>
         <path d="M14 8l6-4M20 10l6-4" stroke="#1b242c" stroke-width="1" opacity="0.5"/>`,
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
         <path d="M23 12l5-2M23 16l5-2M23 20l5-2M23 24l5-2" stroke="#cfd8e3" stroke-width="3.2" stroke-linecap="round"/>
         <path d="M8 9l2-5M13 9l2-5M18 9l2-5" stroke="#cfd8e3" stroke-width="2.6" stroke-linecap="round"/>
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
