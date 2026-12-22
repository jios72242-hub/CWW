export type Item = [floor: 0 | 1, kind: string, x: number, z: number, turns: number];
export interface Position {
  level: 0 | 1;
  x: number;
  y: number;
  z: number;
  stairs: boolean;
}
export const catalog: Record<string, [name: string, width: number, depth: number, category: string]>;
export const initial: Item[];
export const floorY: number;
export const zones: [number, number, number, number, string, (0 | 1)?][];
export const stair: { left: number; right: number; top: number; bottom: number };
export function bounds(item: Item): [number, number, number, number];
export function movement(p: Position, x: number, z: number, placed: Item[]): Position | null;
export function collides(placed: Item[], level: number, x: number, z: number, r?: number): boolean;
export function connected(list: Item[], f: number): boolean;
export function obstruction(item: Item, placed: Item[], oldIndex?: number, route?: boolean): string;
export function check(raw: unknown): Item[];
