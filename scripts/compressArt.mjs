#!/usr/bin/env node
/**
 * Batch-convert the PNG sources under public/art to WebP.
 *
 * Usage:
 *   node scripts/compressArt.mjs             convert every PNG found under public/art
 *   node scripts/compressArt.mjs --dry-run   only report what would be written
 *
 * Recipes (aspect ratio is always preserved and art is never upscaled):
 *   icons/  fit inside 128x128, quality 88
 *   ui/     fit inside 128x128, quality 86
 *   chars/  fit inside 256x256, quality 88
 *   root    hero background, original size, quality 84
 *
 * The script never deletes the PNG sources: remove them once the WebP files
 * have been checked, the game only references the .webp paths.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ART_DIR = path.join(ROOT, 'public', 'art');
const DRY_RUN = process.argv.includes('--dry-run');

const RECIPES = {
  icons: { box: 128, quality: 88 },
  ui: { box: 128, quality: 86 },
  chars: { box: 256, quality: 88 },
  root: { box: 0, quality: 84 }
};

async function loadSharp() {
  try {
    return (await import('sharp')).default;
  } catch (err) {
    console.error('sharp could not be loaded. Reinstall it with: npm install --include=optional');
    console.error(String(err?.message ?? err));
    process.exit(1);
  }
}

async function collectPngs(dir) {
  const out = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await collectPngs(full)));
    else if (/\.png$/i.test(entry.name)) out.push(full);
  }
  return out;
}

const kb = (bytes) => `${(bytes / 1024).toFixed(1)}KB`;

async function main() {
  const sharp = await loadSharp();
  const pngs = (await collectPngs(ART_DIR)).sort();
  if (pngs.length === 0) {
    console.log('No PNG sources under public/art, nothing to do.');
    return;
  }

  let before = 0;
  let after = 0;
  const skipped = [];
  for (const src of pngs) {
    const rel = path.relative(ART_DIR, src).split(path.sep).join('/');
    const folder = path.dirname(rel);
    const recipe = RECIPES[folder] ?? RECIPES.root;
    const dst = src.replace(/\.png$/i, '.webp');
    const srcBytes = (await fs.stat(src)).size;

    let pipeline = sharp(src);
    if (recipe.box > 0) {
      pipeline = pipeline.resize({
        width: recipe.box,
        height: recipe.box,
        fit: 'inside',
        withoutEnlargement: true
      });
    }
    const buf = await pipeline
      .webp({ quality: recipe.quality, alphaQuality: 90, effort: 6, smartSubsample: true })
      .toBuffer();

    before += srcBytes;
    if (buf.length >= srcBytes) {
      skipped.push(rel);
      console.log(`skip  ${rel}  webp would be ${kb(buf.length)} >= ${kb(srcBytes)}`);
      continue;
    }
    after += buf.length;
    if (!DRY_RUN) await fs.writeFile(dst, buf);
    console.log(`${DRY_RUN ? 'plan' : 'ok  '}  ${rel}  ${kb(srcBytes)} -> ${kb(buf.length)}`);
  }

  const converted = pngs.length - skipped.length;
  console.log(
    `\n${converted} file(s) ${DRY_RUN ? 'would be converted' : 'converted'}: ${kb(before)} -> ${kb(after)}` +
      (skipped.length ? ` (${skipped.length} kept as PNG)` : '')
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
