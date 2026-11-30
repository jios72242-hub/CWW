import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { addComicOutline, type MaterialKit } from './proceduralTextures.ts';

interface ModelManifest {
  models?: Record<string, string>;
}

/**
 * Standard `.glb` asset loader with template cache and smooth procedural fallback.
 * Reads `public/assets/models/manifest.json` once so missing `.glb` assets never emit 404 console errors.
 */
export class ModelAssetManager {
  private loader = new GLTFLoader();
  private templateCache = new Map<string, THREE.Group>();
  private inFlight = new Map<string, Promise<THREE.Group | null>>();
  private manifestPromise: Promise<Record<string, string>> | null = null;
  private baseUrl: string;

  constructor(baseUrl = './') {
    this.baseUrl = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  }

  private getManifest(): Promise<Record<string, string>> {
    if (this.manifestPromise) return this.manifestPromise;
    if (typeof fetch !== 'function') {
      this.manifestPromise = Promise.resolve({});
      return this.manifestPromise;
    }
    this.manifestPromise = fetch(`${this.baseUrl}assets/models/manifest.json`)
      .then(async (res) => {
        if (!res.ok) return {};
        const parsed = (await res.json()) as ModelManifest;
        return parsed.models ?? {};
      })
      .catch(() => ({}));
    return this.manifestPromise;
  }

  /**
   * Returns a cached `.glb` clone immediately if loaded, otherwise returns the procedural
   * fallback immediately and optionally invokes `onReady` if a `.glb` entry exists in manifest.json.
   */
  public loadOrFallback(
    assetKey: string,
    fallbackBuilder: () => THREE.Group,
    kit: MaterialKit,
    onUpgrade?: (glbClone: THREE.Group) => void
  ): THREE.Group {
    const cached = this.templateCache.get(assetKey);
    if (cached) {
      return cached.clone(true);
    }

    if (onUpgrade) {
      void this.tryLoadGlb(assetKey, kit).then((tpl) => {
        if (tpl) onUpgrade(tpl.clone(true));
      });
    }
    return fallbackBuilder();
  }

  public async tryLoadGlb(assetKey: string, kit: MaterialKit): Promise<THREE.Group | null> {
    const cached = this.templateCache.get(assetKey);
    if (cached) return cached;

    const existingFlight = this.inFlight.get(assetKey);
    if (existingFlight) return existingFlight;

    const promise = (async () => {
      const manifest = await this.getManifest();
      const relPath = manifest[assetKey];
      if (!relPath) return null;
      const url = relPath.startsWith('http') || relPath.startsWith('/')
        ? relPath
        : `${this.baseUrl}assets/models/${relPath}`;
      try {
        const gltf = await this.loader.loadAsync(url);
        const root = gltf.scene;
        this.adaptToCelShaded(root, kit);
        this.templateCache.set(assetKey, root);
        return root;
      } catch {
        return null;
      } finally {
        this.inFlight.delete(assetKey);
      }
    })();

    this.inFlight.set(assetKey, promise);
    return promise;
  }

  private adaptToCelShaded(root: THREE.Group, kit: MaterialKit): void {
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (obj.geometry) obj.geometry.userData.sharedGeo = true;
      const src = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      const color =
        src && 'color' in src && src.color instanceof THREE.Color ? src.color.clone() : new THREE.Color(0xffffff);
      const map = src && 'map' in src ? (src.map as THREE.Texture | null) : null;
      const toon = new THREE.MeshToonMaterial({
        color,
        map: map ?? null,
        gradientMap: kit.toonGradient
      });
      toon.userData.sharedMat = true;
      if (src && typeof src.dispose === 'function' && !src.userData?.sharedMat) {
        src.dispose();
      }
      obj.material = toon;
    });
    addComicOutline(root, kit.outlineMat, 1.045);
  }

  public dispose(): void {
    for (const root of this.templateCache.values()) {
      root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry?.dispose();
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (m && !m.userData?.sharedMat) m.dispose();
          }
        }
      });
    }
    this.templateCache.clear();
    this.inFlight.clear();
  }
}
