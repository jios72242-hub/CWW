import type * as T from 'three';
export type LodgeSite = {
  x: number;
  z: number;
  level: number;
  extent: { x: number; z: number; size: number };
  building: T.Group;
};
export type LodgeVisit = {
  readonly active: boolean;
  readonly inside: boolean;
  readonly place: string;
  readonly dusk: boolean;
  open(site: LodgeSite, scope: string, multiplayer: boolean): void;
  close(): void;
  update(site: LodgeSite): void;
  frame(dt: number): T.PerspectiveCamera;
  drawRoom(dt: number): void;
};
export function createVisit(inputs: {
  renderer: T.WebGLRenderer;
  sky: T.Group;
  ocean: T.Mesh;
  islands: T.Group;
  room: T.Group;
  items: T.Group;
  leave: () => void;
}): LodgeVisit;
