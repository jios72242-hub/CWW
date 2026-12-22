import * as THREE from 'three';
import type {
  AvatarStyleId,
  HostileFishId,
  NpcId,
  PirateFaction,
  PirateTier,
  ShelterFishKind
} from '../../shared/types.ts';
import { cloneSharedModel } from './geometryOwnership.ts';
import { instantiateHero, isHeroTemplate, mountOnBone, type HeroInstance } from './heroRig.ts';
import type { ModelAssetManager } from './modelLoader.ts';
import type { MaterialKit } from './proceduralTextures.ts';

export type EntityModelKey =
  | 'entity:boat:lv1'
  | 'entity:boat:lv2'
  | 'entity:boat:lv3'
  | 'entity:boat:lv4'
  | 'entity:pirate:t1:salt_crew'
  | 'entity:pirate:t2:salt_crew'
  | 'entity:pirate:t3:salt_crew'
  | 'entity:pirate:t1:rust_fleet'
  | 'entity:pirate:t2:rust_fleet'
  | 'entity:pirate:t3:rust_fleet'
  | 'entity:player:orange_diver'
  | 'entity:player:cyan_ranger'
  | 'entity:player:lime_tinker'
  | 'entity:shark:sea'
  | `entity:fish:${ShelterFishKind}`
  | `entity:npc:${NpcId}`
  | 'entity:captive:t1'
  | 'entity:captive:t2'
  | 'entity:captive:t3'
  | 'entity:prop:mini_raft'
  | 'entity:prop:loot_bag';

export const ENTITY_ASSET_KEYS: readonly EntityModelKey[] = [
  'entity:boat:lv1',
  'entity:boat:lv2',
  'entity:boat:lv3',
  'entity:boat:lv4',
  'entity:pirate:t1:salt_crew',
  'entity:pirate:t2:salt_crew',
  'entity:pirate:t3:salt_crew',
  'entity:pirate:t1:rust_fleet',
  'entity:pirate:t2:rust_fleet',
  'entity:pirate:t3:rust_fleet',
  'entity:player:orange_diver',
  'entity:player:cyan_ranger',
  'entity:player:lime_tinker',
  'entity:shark:sea',
  'entity:fish:darter',
  'entity:fish:mutant',
  'entity:fish:puffer',
  'entity:fish:armor',
  'entity:fish:shark',
  'entity:fish:storm_eel',
  'entity:fish:fog_angler',
  'entity:fish:chainsaw_sawfish',
  'entity:fish:mine_puffer',
  'entity:fish:acid_archerfish',
  'entity:fish:storm_manta',
  'entity:fish:vortex_swordfish',
  'entity:fish:frost_hail_whale',
  'entity:npc:lao_sui',
  'entity:npc:tao_shen',
  'entity:npc:cen_jie',
  'entity:npc:a_wei',
  'entity:captive:t1',
  'entity:captive:t2',
  'entity:captive:t3',
  'entity:prop:mini_raft',
  'entity:prop:loot_bag'
] as const;

/** High-priority entity GLBs warmed during lobby idle so first frame uses sculpted assets. */
export const LOBBY_PREWARM_ENTITY_KEYS: readonly EntityModelKey[] = [
  'entity:boat:lv1',
  'entity:boat:lv2',
  'entity:player:orange_diver',
  'entity:pirate:t1:salt_crew',
  'entity:pirate:t1:rust_fleet',
  'entity:shark:sea',
  'entity:prop:loot_bag',
  'entity:prop:mini_raft',
  'entity:npc:lao_sui',
  'entity:npc:a_wei',
  'entity:fish:darter',
  'entity:fish:mutant',
  'entity:fish:chainsaw_sawfish',
  'entity:fish:mine_puffer'
] as const;

export function getBoatEntityKey(tier: 1 | 2 | 3 | 4): EntityModelKey {
  return `entity:boat:lv${tier}`;
}

export function getPirateBoatEntityKey(tier: PirateTier, faction: PirateFaction): EntityModelKey {
  return `entity:pirate:t${tier}:${faction}`;
}

export function getPlayerAvatarEntityKey(avatar: AvatarStyleId): EntityModelKey {
  return `entity:player:${avatar}`;
}

export function getSeaSharkEntityKey(): EntityModelKey {
  return 'entity:shark:sea';
}

export function getFishEntityKey(kind: ShelterFishKind): EntityModelKey {
  return `entity:fish:${kind}`;
}

export function getHostileFishEntityKey(kind: HostileFishId): EntityModelKey {
  return `entity:fish:${kind}`;
}

export function getNpcEntityKey(npcId: NpcId): EntityModelKey {
  return `entity:npc:${npcId}`;
}

export function getCaptiveEntityKey(tier: PirateTier): EntityModelKey {
  return `entity:captive:t${tier}`;
}

export function getMiniRaftEntityKey(): EntityModelKey {
  return 'entity:prop:mini_raft';
}

export function getLootBagEntityKey(): EntityModelKey {
  return 'entity:prop:loot_bag';
}

export const AVATAR_PIVOT_NAMES = [
  'bodyGroup',
  'headGroup',
  'leftArmPivot',
  'rightArmPivot',
  'leftLegPivot',
  'rightLegPivot'
] as const;

export type AvatarPivotName = (typeof AVATAR_PIVOT_NAMES)[number];

const NON_FLASH_NAME_RE = /shadow|wake|ring|aura|glow|halo/i;

function isTransparentOverlayMaterial(mat: THREE.Material | THREE.Material[]): boolean {
  if (Array.isArray(mat)) return mat.some((m) => m.transparent && m.depthWrite === false);
  return mat.transparent && mat.depthWrite === false;
}

export function markNonFlashOverlaysDeep(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (NON_FLASH_NAME_RE.test(obj.name) || isTransparentOverlayMaterial(obj.material)) {
      obj.userData.noHitFlash = true;
    }
  });
}

function disableShadowsDeep(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = false;
      obj.receiveShadow = false;
    }
  });
}

/**
 * Replaces visual children inside `wrapper` with a shared clone of `template`,
 * keeping any child flagged `userData.keepOnGlbUpgrade === true` (e.g. contact shadow discs)
 * and enforcing `castShadow = false` / `receiveShadow = false` on all dynamic entity meshes.
 */
export function replaceWrapperWithGlb(
  wrapper: THREE.Group,
  template: THREE.Group,
  opts?: { preserveCargoVisibility?: boolean; preserveFrustumCulledFalse?: boolean }
): void {
  const prevCargo = opts?.preserveCargoVisibility ? wrapper.getObjectByName('cargo') : null;
  const prevCargoVisible = prevCargo ? prevCargo.visible : undefined;

  for (const child of [...wrapper.children]) {
    if (child.userData?.keepOnGlbUpgrade) continue;
    wrapper.remove(child);
  }

  const cloned = cloneSharedModel(template);
  disableShadowsDeep(cloned);
  markNonFlashOverlaysDeep(cloned);
  if (opts?.preserveFrustumCulledFalse) {
    cloned.traverse((obj) => {
      if (obj instanceof THREE.Mesh) obj.frustumCulled = false;
    });
  }
  for (const child of [...cloned.children]) {
    wrapper.add(child);
  }

  if (prevCargoVisible !== undefined) {
    const nextCargo = wrapper.getObjectByName('cargo');
    if (nextCargo) nextCargo.visible = prevCargoVisible;
  }

  wrapper.userData.entityGlbUpgraded = true;
}

/**
 * Upgrades an articulated player rig's 6 named pivots in place from a loaded `entity:player:*` GLB.
 * Only children flagged `userData.isAvatarVisual === true` are replaced so runtime attachments
 * (`weaponHandMount`, `backTanks`, `mechanicWrench`) and pivot transforms remain untouched.
 */
export function upgradePlayerRigParts(
  pivots: Record<AvatarPivotName, THREE.Group>,
  template: THREE.Group
): boolean {
  let swappedAny = false;
  for (const pivotName of AVATAR_PIVOT_NAMES) {
    const srcPivot = template.getObjectByName(pivotName);
    const dstPivot = pivots[pivotName];
    if (!srcPivot || !dstPivot) continue;

    for (const child of [...dstPivot.children]) {
      if (child.userData?.isAvatarVisual) {
        dstPivot.remove(child);
      }
    }

    const cloned = cloneSharedModel(srcPivot);
    disableShadowsDeep(cloned);
    if (pivotName === 'leftLegPivot' || pivotName === 'rightLegPivot') {
      dstPivot.position.copy(srcPivot.position);
    }
    for (const child of [...cloned.children]) {
      child.userData.isAvatarVisual = true;
      dstPivot.add(child);
      swappedAny = true;
    }
  }
  return swappedAny;
}

/**
 * Applies a cached entity GLB synchronously if already loaded; otherwise leaves the procedural
 * fallback in place and upgrades `wrapper` asynchronously once `modelLoader.tryLoadGlb` resolves.
 */
export function attachEntityGlbUpgrade(
  wrapper: THREE.Group,
  key: EntityModelKey,
  kit: MaterialKit,
  modelLoader: ModelAssetManager | null,
  opts?: {
    preserveCargoVisibility?: boolean;
    preserveFrustumCulledFalse?: boolean;
    onAfterSwap?: (wrapper: THREE.Group) => void;
  }
): boolean {
  wrapper.userData.entityAssetKey = key;
  if (!modelLoader) return false;

  const cached = modelLoader.getCachedTemplate(key);
  if (cached) {
    replaceWrapperWithGlb(wrapper, cached, opts);
    opts?.onAfterSwap?.(wrapper);
    return true;
  }

  if (wrapper.userData.entityLoadingKey === key) return false;
  wrapper.userData.entityLoadingKey = key;
  void modelLoader.tryLoadGlb(key, kit).then((tpl) => {
    if (!tpl || wrapper.userData.entityAssetKey !== key) return;
    replaceWrapperWithGlb(wrapper, tpl, opts);
    opts?.onAfterSwap?.(wrapper);
  });
  return false;
}

/** Runtime attachments that follow the skinned hero's bones instead of the rigid pivots. */
export interface AvatarAttachments {
  weaponHandMount: THREE.Group;
  backTanks: THREE.Group;
}

const attachedHeroes = new WeakMap<THREE.Group, HeroInstance>();

/** The skinned hero driving `diverGroup`, or null while the avatar still uses rigid pivots. */
export function getAttachedHero(diverGroup: THREE.Group): HeroInstance | null {
  return attachedHeroes.get(diverGroup) ?? null;
}

/** Replaces the pivot visuals with a skinned hero and hands weapon and tanks to its bones. */
function installHero(
  diverGroup: THREE.Group,
  pivots: Record<AvatarPivotName, THREE.Group>,
  template: THREE.Group,
  attachments: AvatarAttachments | undefined
): boolean {
  const hero = instantiateHero(template);
  if (!hero) return false;
  for (const pivotName of AVATAR_PIVOT_NAMES) {
    const pivot = pivots[pivotName];
    for (const child of [...pivot.children]) {
      if (child.userData?.isAvatarVisual) pivot.remove(child);
    }
  }
  markNonFlashOverlaysDeep(hero.armature);
  diverGroup.add(hero.armature);
  hero.contactShadow = diverGroup.getObjectByName('contactShadow') ?? null;
  if (attachments) {
    // Grip in the palm with the muzzle along the forearm; the tanks keep their authored height,
    // pushed back to clear the vest.
    mountOnBone(hero, 'rightHand', attachments.weaponHandMount, 0.01, -0.06, 0.03);
    attachments.weaponHandMount.rotation.x = 1.42;
    mountOnBone(hero, 'spine', attachments.backTanks, 0, -0.9, -0.03);
  }
  attachedHeroes.set(diverGroup, hero);
  return true;
}

function upgradeAvatar(
  diverGroup: THREE.Group,
  pivots: Record<AvatarPivotName, THREE.Group>,
  template: THREE.Group,
  attachments: AvatarAttachments | undefined
): boolean {
  const ok = isHeroTemplate(template)
    ? installHero(diverGroup, pivots, template, attachments)
    : upgradePlayerRigParts(pivots, template);
  if (ok) diverGroup.userData.entityGlbUpgraded = true;
  return ok;
}

/**
 * Upgrades an articulated player avatar rig immediately if cached or asynchronously once loaded.
 */
export function attachAvatarGlbUpgrade(
  diverGroup: THREE.Group,
  pivots: Record<AvatarPivotName, THREE.Group>,
  key: EntityModelKey,
  kit: MaterialKit,
  modelLoader: ModelAssetManager | null,
  attachments?: AvatarAttachments
): boolean {
  diverGroup.userData.entityAssetKey = key;
  if (!modelLoader) return false;

  const cached = modelLoader.getCachedTemplate(key);
  if (cached) return upgradeAvatar(diverGroup, pivots, cached, attachments);

  if (diverGroup.userData.entityLoadingKey === key) return false;
  diverGroup.userData.entityLoadingKey = key;
  void modelLoader.tryLoadGlb(key, kit).then((tpl) => {
    if (!tpl || diverGroup.userData.entityAssetKey !== key) return;
    upgradeAvatar(diverGroup, pivots, tpl, attachments);
  });
  return false;
}
