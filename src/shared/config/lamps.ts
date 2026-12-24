/**
 * Varieties of the glowing jellyfish lamp. They share one price, one tile and one set of rules and
 * differ only in looks, so a raft can mix them freely and repaint a lamp at no cost.
 */
export const LAMP_VARIETIES = ['moon', 'aurora', 'nebula', 'sun', 'abyss'] as const;
export type LampVariety = (typeof LAMP_VARIETIES)[number];

/** What players can build. The abyssal one belongs to a trap that does not exist yet. */
export const OPEN_LAMP_VARIETIES = ['moon', 'aurora', 'nebula', 'sun'] as const satisfies readonly LampVariety[];

export const DEFAULT_LAMP_VARIETY: LampVariety = 'moon';

export const LAMP_LABELS: Readonly<Record<LampVariety, { name: string; swatch: string }>> = {
  moon: { name: '月光', swatch: '#dce9ff' },
  aurora: { name: '极光', swatch: '#52f0d0' },
  nebula: { name: '星云', swatch: '#8f83ff' },
  sun: { name: '暖阳', swatch: '#ffb85a' },
  abyss: { name: '深渊', swatch: '#e0362f' }
};

export function isOpenLampVariety(value: unknown): value is LampVariety {
  return (OPEN_LAMP_VARIETIES as readonly unknown[]).includes(value);
}
