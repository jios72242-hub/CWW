import * as THREE from 'three';

const { clamp } = THREE.MathUtils;

/** User offsets live outside the follow rig. They never enter a snapshot, or the raid camera. */
export class ShelterCamera {
  public readonly target = new THREE.Vector3();
  public yaw = 0;
  public tilt = 0;
  public zoom = 1;
  public x = 0;
  public z = 0;
  private distance = 25;
  private azimuth = 0.28;
  private readonly offset = new THREE.Vector3();

  public reset(): void {
    this.yaw = this.tilt = this.x = this.z = 0;
    this.zoom = 1;
  }

  public pan(dx: number, dy: number, height: number, fov: number): void {
    const k = (2 * this.distance * Math.tan((fov * Math.PI) / 360)) / Math.max(height, 1);
    const c = Math.cos(this.azimuth),
      s = Math.sin(this.azimuth);
    this.x = clamp(this.x - k * (dx * c + dy * s), -52, 52);
    this.z = clamp(this.z + k * (dx * s - dy * c), -52, 52);
  }

  public orbit(dx: number, dy: number): void {
    this.yaw = (this.yaw - dx * 0.007) % (Math.PI * 2);
    this.tilt = clamp(this.tilt + dy * 0.005, -0.35, 1.26);
  }

  public dolly(delta: number): void {
    this.zoom = clamp(this.zoom * Math.exp(delta), 0.255, 2.8);
  }

  public apply(camera: THREE.PerspectiveCamera, look: THREE.Vector3): void {
    const offset = this.offset.subVectors(camera.position, look);
    this.distance = offset.length() * this.zoom;
    this.azimuth = Math.atan2(offset.x, offset.z) + this.yaw;
    this.target.copy(look);
    this.target.x += this.x;
    this.target.z += this.z;
    if (!this.x && !this.z && !this.tilt && !this.yaw && this.zoom === 1) return;
    const elevation = clamp(Math.atan2(offset.y, Math.hypot(offset.x, offset.z)) + this.tilt, 0.076, 1.532);
    offset.setFromSphericalCoords(this.distance, Math.PI / 2 - elevation, this.azimuth);
    camera.position.copy(this.target).add(offset);
    camera.lookAt(this.target);
  }
}

type Handlers = {
  available: () => boolean;
  canOrbit: () => boolean;
  drag: (pan: boolean, dx: number, dy: number) => void;
  tap: (event: PointerEvent) => void;
  menu: (event: MouseEvent) => void;
};

/** Browser contextmenu may precede or follow pointerup. Decide on release only. */
export function bindShelterDrag(canvas: HTMLCanvasElement, handlers: Handlers) {
  let down: { id: number; right: boolean; x: number; y: number; at: number; moved: boolean } | null = null;
  let lastRight = -Infinity;
  const reset = () => {
    if (down && canvas.hasPointerCapture(down.id)) canvas.releasePointerCapture(down.id);
    down = null;
    canvas.style.removeProperty('cursor');
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (!handlers.available() || down || !e.isPrimary) return;
    const right = e.button === 2;
    if (!right && (e.button !== 0 || !handlers.canOrbit())) return;
    if (right) {
      lastRight = performance.now();
      e.preventDefault();
    }
    down = { id: e.pointerId, right, x: e.clientX, y: e.clientY, at: performance.now(), moved: false };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!down || e.pointerId !== down.id) return;
    if (!handlers.available()) return reset();
    const dx = e.clientX - down.x,
      dy = e.clientY - down.y;
    if (!down.moved && Math.hypot(dx, dy) < (performance.now() - down.at > 180 ? 3 : 6)) return;
    down.moved = true;
    canvas.style.cursor = 'grabbing';
    handlers.drag(down.right, dx, dy);
    down.x = e.clientX;
    down.y = e.clientY;
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!down || e.pointerId !== down.id) return;
    const { moved, at, right, x, y } = down;
    if (right) lastRight = performance.now();
    reset();
    if (!handlers.available() || moved || Math.hypot(e.clientX - x, e.clientY - y) >= 6) return;
    if (right) {
      if (performance.now() - at < 400) handlers.menu(e);
    } else if (handlers.canOrbit()) handlers.tap(e);
  });
  canvas.addEventListener('contextmenu', (e) => {
    if (!handlers.available()) return;
    e.preventDefault();
    if (!down && performance.now() - lastRight > 650) handlers.menu(e);
  });
  for (const type of ['pointercancel', 'lostpointercapture']) canvas.addEventListener(type, reset);
  window.addEventListener('blur', reset);
  return {
    reset,
    get dragging() {
      return !!down?.moved;
    }
  };
}
