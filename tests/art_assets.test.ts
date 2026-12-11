import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HUD_ART_BUTTON_SKINS } from '../src/client/ui/artPreload.ts';
import {
  AVATAR_PORTRAIT_URLS,
  HERO_SCENE_URL,
  getInGameArtUrls,
  renderBuildingIconHtml,
  renderItemIconHtml
} from '../src/client/ui/comicIcons.ts';
import { BUILDING_ORDER } from '../src/shared/config/buildings.ts';
import { ITEMS } from '../src/shared/config/items.ts';
import type { BuildingKind, ItemId } from '../src/shared/types.ts';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const ART_DIR = path.join(PUBLIC_DIR, 'art');

function publicPath(url: string): string {
  return path.join(PUBLIC_DIR, url.replace(/^\.\//, ''));
}

function srcOf(html: string): string | null {
  return html.match(/src="([^"]+)"/)?.[1] ?? null;
}

function listArtFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true })
    .map((entry) => String(entry))
    .filter((rel) => fs.statSync(path.join(dir, rel)).isFile());
}

describe('art assets', () => {
  it('keeps every referenced art file on disk as WebP', () => {
    const urls = [
      HERO_SCENE_URL,
      ...Object.values(AVATAR_PORTRAIT_URLS),
      ...getInGameArtUrls(),
      ...HUD_ART_BUTTON_SKINS.map(([, file]) => `./art/ui/${file}`)
    ];
    expect(urls.length).toBeGreaterThan(30);
    for (const url of urls) {
      expect(url.endsWith('.webp'), url).toBe(true);
      expect(fs.existsSync(publicPath(url)), url).toBe(true);
    }
  });

  it('ships no PNG left under public/art', () => {
    const pngs = listArtFiles(ART_DIR).filter((rel) => /\.png$/i.test(rel));
    expect(pngs).toEqual([]);
  });

  it('renders every item icon from an existing file or an inline SVG', () => {
    for (const itemId of Object.keys(ITEMS) as ItemId[]) {
      const html = renderItemIconHtml(itemId, 34);
      const src = srcOf(html);
      if (src === null) {
        expect(html.trim().startsWith('<svg'), itemId).toBe(true);
        continue;
      }
      expect(fs.existsSync(publicPath(src)), src).toBe(true);
      expect(html, itemId).toContain('loading="lazy"');
      expect(html, itemId).toContain('decoding="async"');
    }
  });

  it('renders every building icon from an existing file or an inline SVG', () => {
    for (const kind of BUILDING_ORDER as BuildingKind[]) {
      for (const level of [1, 2, 3]) {
        const html = renderBuildingIconHtml(kind, level, 40);
        const src = srcOf(html);
        if (src === null) {
          expect(html.trim().startsWith('<svg'), kind).toBe(true);
          continue;
        }
        expect(fs.existsSync(publicPath(src)), src).toBe(true);
        expect(html, kind).toContain('loading="lazy"');
      }
    }
  });

  it('keeps the art folder far below the 2.1MB of PNG sources it replaced', () => {
    const total = listArtFiles(ART_DIR).reduce((sum, rel) => sum + fs.statSync(path.join(ART_DIR, rel)).size, 0);
    expect(total).toBeLessThan(700 * 1024);
  });
});
