import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { catalog, initial, check, bounds, movement, collides, obstruction, zones } from './plan.mjs';
import markup from './visit.html?raw';
import style from './visit.css?raw';

// The outdoor views borrow the actual shelter camera and models. Only the cabin
// and its plan have their own scene. Neither owns a game transport or the WebGL context.
export function createVisit({ renderer, sky, ocean, islands, room, items, leave }) {
  const host = document.createElement('div');
  host.id = 'cww-lodge';
  host.hidden = true;
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = '<style>' + style + '</style><div id="app" data-place="yard">' + markup + '</div>';
  const app = root.getElementById('app');
  const world = new T.Scene(),
    indoors = new T.Group(),
    sea = new T.Group();
  const water = ocean.clone(),
    skyDome = sky.clone(),
    shore = islands.clone();
  sea.add(skyDome, water, shore);
  world.add(indoors, sea);
  water.position.set(0, -2.6, 0);
  const fog = new T.FogExp2(0xcde6e8, 0.009);
  world.fog = fog;
  world.background = new T.Color(0x143642);
  const stock = {},
    groups = {},
    H = 3.18;
  for (const o of [...items.children]) {
    stock[o.name] = o;
    items.remove(o);
  }
  for (const o of room.children) groups[o.name] = o;
  indoors.add(room);
  let site,
    extent,
    dusk = false,
    timer,
    storageKey;
  function contact() {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d'),
      g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, 'rgba(17,12,9,.74)');
    g.addColorStop(0.45, 'rgba(21,12,5,.5)');
    g.addColorStop(0.76, 'rgba(8,3,0,.16)');
    g.addColorStop(1, 'rgba(5,2,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    return new T.MeshBasicMaterial({
      map: new T.CanvasTexture(c),
      transparent: true,
      depthWrite: false,
      opacity: 0.7
    });
  }
  const cmat = contact(),
    quad = new T.PlaneGeometry(1, 1);
  function shadow(w, d, y = 0.012) {
    const m = new T.Mesh(quad, cmat);
    m.rotation.x = -Math.PI / 2;
    m.position.y = y;
    m.scale.set(w * 1.65, d * 1.63, 1);
    m.name = 'contact';
    m.renderOrder = 1;
    return m;
  }
  const key = new T.DirectionalLight(0xffebcb, 2.53),
    hemi = new T.HemisphereLight(0xfff9ec, 0xc7c7ce, 1.62),
    rim = new T.DirectionalLight(0xffd6ae, 0.95);
  rim.position.set(2, 3, -6);
  key.position.set(-8, 16, 10);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -14, right: 14, bottom: -14, top: 14, near: 1, far: 50 });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.bias = -0.00033;
  key.shadow.normalBias = 0.022;
  key.shadow.radius = 2.2;
  world.add(key, key.target, hemi, rim);
  const roomlights = [];
  for (const p of [
    [-1.92, 2.4, 1.095],
    [1.52, 2.53, -1.665],
    [-2.35, 5.63, -1.1],
    [1.76, 5.64, 1.663]
  ]) {
    const l = new T.PointLight(0xffd398, 6.3, 7.21, 1.6);
    l.position.fromArray(p);
    indoors.add(l);
    roomlights.push(l);
  }
  key.shadow.autoUpdate = false;
  const refresh = () => {
    key.shadow.needsUpdate = true;
  };
  function lighting(late, plan) {
    dusk = late;
    fog.color.setHex(late ? 0x91696c : 0xcde6e8);
    key.position.set(-5, 11, -7);
    key.intensity = plan ? 1.35 : late ? 0.56 : 1.92;
    key.color.setHex(late ? 0xffa182 : 0xffeac3);
    hemi.color.setHex(late ? 0x9bbbf7 : 0xfffcf8);
    hemi.groundColor.setHex(late ? 0x927686 : 0xc7c5ba);
    hemi.intensity = plan ? 1.91 : late ? 1.13 : 1.56;
    rim.intensity = late ? 1.051 : 1.35;
    rim.color.setHex(late ? 0xff9655 : 0xffefd3);
    for (const l of roomlights) l.intensity = plan ? 2.6 : late ? 17 : 9.5;
  }
  const $ = (id) => root.getElementById(id),
    on = (id, fn) => ($(id).onclick = fn),
    set = (id, s) => {
      if ($(id).textContent !== s) $(id).textContent = s;
    };
  const press = (id, v) => $(id).setAttribute('aria-pressed', String(v)),
    clamp = T.MathUtils.clamp,
    PI = Math.PI;
  const canvas = $('scene'),
    dialog = $('dialog');
  let toastTimer;
  function toast(msg) {
    set('toast', msg);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => set('toast', ''), 2750);
  }
  const view = new T.PerspectiveCamera(44, 1, 0.067, 850),
    eyes = new T.PerspectiveCamera(74, 1, 0.034, 800);
  const top = new T.OrthographicCamera(-5, 5, 5, -5, 0.1, 39);
  top.position.set(0, 18, 0);
  top.up.set(0, 0, -1);
  top.lookAt(0, 0, 0);
  const orbit = new OrbitControls(view, canvas);
  Object.assign(orbit, {
    enableDamping: true,
    dampingFactor: 0.104,
    minDistance: 6.38,
    maxDistance: 63,
    minPolarAngle: 0.035,
    maxPolarAngle: 1.539,
    autoRotateSpeed: 0.81,
    rotateSpeed: 0.8,
    zoomSpeed: 1.1,
    screenSpacePanning: false
  });
  const props = new T.Group(),
    guide = new T.Group(),
    marker = new T.Group();
  indoors.add(props, guide, marker);
  const mat = new T.MeshBasicMaterial({
    transparent: true,
    opacity: 0.38,
    depthTest: false,
    depthWrite: false
  });
  const pad = new T.Mesh(new T.PlaneGeometry(), mat);
  pad.rotation.x = -PI / 2;
  pad.renderOrder = 30;
  const line = new T.LineSegments(
    new T.EdgesGeometry(pad.geometry),
    new T.LineBasicMaterial({ transparent: true, depthTest: false, depthWrite: false })
  );
  line.rotation.x = -PI / 2;
  line.renderOrder = 31;
  marker.add(pad, line);
  marker.visible = false;
  const grid = new T.GridHelper(9.5, 38, 0xffedc5, 0xffedc5);
  grid.scale.z = 0.824;
  grid.material.transparent = true;
  grid.material.opacity = 0.14;
  grid.material.depthWrite = false;
  guide.add(grid);
  const area = zones.map(([x, z, w, d, label, f]) => {
    const g = new T.Mesh(
      new T.PlaneGeometry(w, d),
      new T.MeshBasicMaterial({ color: 0x7ed9cd, transparent: true, opacity: 0.18, depthWrite: false })
    );
    g.rotation.x = -PI / 2;
    g.position.set(x, 0.009, z);
    guide.add(g);
    return [g, f];
  });
  const storage = 'CWW.lodge.layout.v1';
  let placed = check(initial),
    saved = null,
    ready = false,
    place = 'yard',
    cam = view,
    focus = 'focus',
    swap = false;
  let floor = 0,
    person = { x: 0, y: 0, z: 3, level: 0, stairs: false },
    yaw = 0.35,
    pitch = -0.11,
    scope = false,
    selected = null,
    ghost = null,
    reason = '',
    category = '全部';
  let history = [],
    future = [],
    buttons = {},
    stick = { x: 0, z: 0 },
    touch = null,
    drag = null;
  function readLayout(scope) {
    history = [];
    future = [];
    saved = null;
    placed = check(initial);
    storageKey = storage + '.' + encodeURIComponent(scope);
    try {
      const local = localStorage.getItem(storageKey);
      if (local) {
        placed = check(JSON.parse(local));
        saved = true;
      }
    } catch {
      saved = false;
    }
    set('saved', saved === false ? '本地布局不可用，可导入或导出备份' : '布置保存在当前浏览器');
  }
  function save() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(placed));
      saved = true;
    } catch (e) {
      saved = false;
    }
    set('saved', saved ? '已自动保存在此浏览器' : '无法自动保存，请从存档导出布局');
  }
  function setupLight(late = dusk) {
    lighting(late, place === 'plan');
    $('sun')
      .querySelector('use')
      .setAttribute('href', late ? '#i-moon' : '#i-sun');
    $('sun').querySelector('span').textContent = late ? '黄昏' : '日光';
    refresh();
  }
  function auto(v) {
    orbit.autoRotate = v;
    press('spin', v);
  }
  function center(which = 'focus') {
    focus = which;
    orbit.enableDamping = false;
    orbit.update();
    orbit.enableDamping = true;
    const whole = which === 'all',
      ratio = Math.min(1, view.aspect * 1.047);
    const d = whole ? Math.max(16, extent.size * 1.84) / ratio : 14.72 / ratio;
    orbit.maxDistance = Math.max(65, d * 1.5);
    orbit.target.set(whole ? extent.x : site.x, whole ? 1.53 : 3.443, whole ? extent.z : site.z);
    view.position
      .copy(orbit.target)
      .addScaledVector(
        new T.Vector3(...(whole ? [0.31, 0.83, 0.575] : [0.394, 0.231, 0.918])).normalize(),
        d
      );
    orbit.update();
    press('focus', !whole);
    press('all', whole);
  }
  orbit.addEventListener('start', () => auto(false));
  on('focus', () => center());
  on('all', () => center('all'));
  on('spin', () => auto(!orbit.autoRotate));
  on('sun', () => setupLight(!dusk));
  function fitPlan() {
    const bar = root.querySelector('aside').getBoundingClientRect(),
      cmd = $('commands').getBoundingClientRect(),
      w = innerWidth,
      h = innerHeight;
    const slim = bar.width > w * 0.85;
    const x0 = slim ? 8 : bar.right + 11,
      x1 = w - 10,
      y0 = cmd.bottom + 4,
      y1 = (slim ? bar.top : h) - (h < 530 ? 81 : 110);
    const u = Math.max(10.38 / Math.max(1, x1 - x0), 8.58 / Math.max(1, y1 - y0)),
      cx = (x0 + x1) * 0.5,
      cy = (y0 + y1) * 0.5;
    Object.assign(top, { left: -cx * u, right: (w - cx) * u, top: cy * u, bottom: (cy - h) * u });
    top.updateProjectionMatrix();
    top.updateMatrixWorld();
  }
  function changeFov(v) {
    eyes.fov = v;
    eyes.updateProjectionMatrix();
  }
  function resize() {
    const w = innerWidth,
      h = innerHeight;
    if (!ready) return;
    view.aspect = eyes.aspect = w / h;
    view.updateProjectionMatrix();
    eyes.updateProjectionMatrix();
    if (place === 'plan') {
      if (innerWidth < 646 || (innerWidth <= 870 && innerHeight >= innerWidth)) {
        category = '全部';
        shelf();
      }
      fitPlan();
    }
    if (place === 'yard' && ready) center(focus);
  }
  addEventListener('resize', resize);
  function zoom(fov) {
    scope = fov <= 45;
    changeFov(fov);
    press('scope', scope);
    app.dataset.scope = scope ? 'yes' : 'no';
    $('scope').lastChild.textContent = scope ? '收起望远镜' : '望远镜';
  }
  function eye() {
    eyes.position.set(person.x, person.y + 1.53, person.z);
    if (place === 'balcony') {
      eyes.position.x += site.x;
      eyes.position.z += site.z;
    }
    eyes.rotation.set(pitch, yaw, 0, 'YXZ');
    eyes.updateMatrixWorld();
  }
  function home(f = 0, landing = false) {
    person = {
      level: f,
      stairs: false,
      x: landing ? 3.68 : 0,
      y: f * H,
      z: landing ? (f ? -2.87 : 2.845) : f ? 3.018 : 2.82
    };
    yaw = landing ? (f ? 1.981 : 1.08) : f ? 0.356 : 0.394;
    pitch = landing ? -0.158 : -0.121;
    changeFov(innerWidth < innerHeight ? 86 : 73);
    eye();
  }
  function rail() {
    person = { level: 1, stairs: false, x: 0, y: 3.088, z: 2.075 };
    pitch = -0.438;
    yaw = PI + 0.055;
    zoom(78);
    eye();
  }
  function door() {
    return Math.abs(person.x) < 1.08 && person.z > 2.44;
  }
  function describe() {
    const high = person.level === 1;
    if (place === 'walk') {
      set('title', person.stairs ? '舷梯' : high ? '船长室' : '会客厅');
      set('tag', high ? '2F' : '1F');
      $('stair').querySelector('span').textContent = high ? '下楼' : '上楼';
      set(
        'neartip',
        door() && Math.cos(yaw) < -0.25
          ? high
            ? 'E　推门去阳台'
            : 'E　出门回木筏'
          : person.stairs
            ? '沿楼梯直行'
            : ''
      );
    } else {
      set('title', place === 'balcony' ? '观景阳台' : '大本营');
      set('tag', place === 'balcony' ? '2F' : 'Lv. ' + site.level);
    }
  }
  function showLayer() {
    const plan = place === 'plan';
    guide.visible = plan;
    guide.position.y = floor * H + 0.038;
    area.forEach(([mesh, f]) => (mesh.visible = f === undefined || f === floor));
    for (const [name, obj] of Object.entries(groups)) {
      obj.visible =
        !plan ||
        name === 'Ground' + floor ||
        name === 'Walls' + floor ||
        name === 'Stair' ||
        (floor === 1 && name === 'Guard');
    }
    props.children.forEach((o, i) => {
      o.visible = !plan || (placed[i][0] === floor && i !== selected?.i);
    });
    root
      .querySelectorAll('[data-f]')
      .forEach((o) => o.setAttribute('aria-pressed', String(Number(o.dataset.f) === floor)));
    refresh();
  }
  function stop() {
    buttons = {};
    stick = { x: 0, z: 0 };
    touch = null;
    drag = null;
    $('joy').firstElementChild.style.transform = '';
  }
  function mode(next, action) {
    if (!ready || swap || dialog.open) return;
    swap = true;
    stop();
    auto(false);
    $('fade').classList.add('on');
    timer = setTimeout(() => {
      const from = place;
      if (from === 'plan') cancel();
      place = next;
      app.dataset.place = next;
      orbit.enabled = place === 'yard';
      cam = place === 'yard' ? view : place === 'plan' ? top : eyes;
      sea.visible = place !== 'plan';
      if (action) action();
      if (place === 'plan') {
        floor = person.level;
        category = '全部';
        shelf();
        fitPlan();
        defaultMessage();
      }
      if (from === 'plan' && place === 'walk') {
        if (person.level !== floor || person.stairs || collides(placed, floor, person.x, person.z, 0.308))
          home(floor);
      }
      if (cam === eyes) eye();
      describe();
      showLayer();
      setupLight();

      requestAnimationFrame(() => {
        $('fade').classList.remove('on');
        swap = false;
      });
    }, 155);
  }
  const enter = () => mode('walk', () => home(0)),
    back = () => mode('walk', () => home(1)),
    deck = () => mode('balcony', rail),
    yard = () => mode('yard');
  on('enter', enter);
  on('exit', yard);
  on('deck', deck);
  on('backHome', back);
  on('look', rail);
  on('stair', () => mode('walk', () => home(1 - person.level, true)));
  on('decorate', () => mode('plan'));
  on('done', () => {
    if (selected) {
      if (!commit()) return;
    }
    mode('walk');
  });
  let zoomFrom;
  on('scope', () => {
    if (scope) {
      if (zoomFrom && Math.abs(yaw - zoomFrom.aim) < 0.022 && Math.abs(pitch + 0.057) < 0.022) {
        yaw = zoomFrom.yaw;
        pitch = zoomFrom.pitch;
      }
      zoomFrom = null;
      zoom(78);
    } else {
      if (Math.abs(yaw - PI - 0.055) < 0.028 && Math.abs(pitch + 0.438) < 0.025) {
        zoomFrom = { yaw, pitch, aim: PI - Math.atan2(3.65 + person.x + site.x, 43 - person.z - site.z) };
        yaw = zoomFrom.aim;
        pitch = -0.057;
      }
      zoom(24);
    }
    eye();
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (place === 'balcony') {
        e.preventDefault();
        zoom(clamp(eyes.fov + e.deltaY * 0.047, 18, 89));
      }
    },
    { passive: false }
  );
  function interact() {
    if (place === 'yard') enter();
    else if (place === 'balcony') back();
    else if (place === 'walk') {
      if (door()) person.level ? deck() : yard();
      else toast('靠近房门，或点下方按钮直接前往');
    }
  }
  function move(dt) {
    const k = (c) => (buttons[c] ? 1 : 0);
    let r = k('KeyD') + k('ArrowRight') - k('KeyA') - k('ArrowLeft') + stick.x;
    let f = k('KeyW') + k('ArrowUp') - k('KeyS') - k('ArrowDown') - stick.z;
    const norm = Math.max(1, Math.hypot(r, f));
    const dist = (dt * (place === 'balcony' ? 1.55 : k('ShiftLeft') ? 3.7 : 2.38)) / norm;
    const dx = (r * Math.cos(yaw) - f * Math.sin(yaw)) * dist,
      dz = (-r * Math.sin(yaw) - f * Math.cos(yaw)) * dist;
    if (place === 'balcony') {
      person.x = clamp(person.x + dx, -2.08, 1.046);
      person.z = clamp(person.z + dz, 1.82, 2.45);
    } else if (dx || dz) {
      const n = Math.ceil(Math.hypot(dx, dz) / 0.046);
      for (let j = 0; j < n; j++) {
        if (dx) person = movement(person, person.x + dx / n, person.z, placed) || person;
        if (dz) person = movement(person, person.x, person.z + dz / n, placed) || person;
      }
      describe();
    }
    eye();
  }
  for (const [id, code] of [
    ['left', 'KeyA'],
    ['right', 'KeyD']
  ]) {
    const b = $(id);
    b.onpointerdown = (e) => {
      b.setPointerCapture(e.pointerId);
      buttons[code] = true;
    };
    b.onlostpointercapture = () => {
      delete buttons[code];
    };
  }
  const joy = $('joy');
  joy.onpointerdown = (e) => {
    touch = e.pointerId;
    joy.setPointerCapture(touch);
    joy.onpointermove(e);
  };
  joy.onpointermove = (e) => {
    if (e.pointerId !== touch) return;
    const b = joy.getBoundingClientRect(),
      r = b.width * 0.36,
      dx = e.clientX - b.x - b.width / 2,
      dz = e.clientY - b.y - b.height / 2;
    const n = Math.max(r, Math.hypot(dx, dz));
    stick = { x: dx / n, z: dz / n };
    joy.firstElementChild.style.transform = 'translate(' + stick.x * r + 'px,' + stick.z * r + 'px)';
  };
  joy.onlostpointercapture = () => {
    touch = null;
    stick = { x: 0, z: 0 };
    joy.firstElementChild.style.transform = '';
  };

  // Room editor. A preview never mutates the last saved layout.
  const icons = {};
  function makeIcons() {
    const scene = new T.Scene(),
      sun = new T.DirectionalLight(0xfff4dd, 2.65);
    sun.position.set(2, 4, 3);
    scene.add(sun, new T.HemisphereLight(0xfff7f0, 0xffffff, 2.14));
    const ortho = new T.OrthographicCamera(-1.25, 1.25, 1, -1, 0.01, 24);
    const w = 225,
      h = 180,
      img = document.createElement('canvas');
    img.width = w;
    img.height = h;
    const ctx = img.getContext('2d'),
      pixels = new Uint8Array(w * h * 4),
      data = ctx.createImageData(w, h);
    const target = new T.WebGLRenderTarget(w, h, { colorSpace: T.SRGBColorSpace });
    const prev = renderer.getRenderTarget(),
      alpha = renderer.getClearAlpha();
    try {
      renderer.setClearAlpha(0);
      renderer.setRenderTarget(target);

      for (const k of Object.keys(catalog)) {
        const obj = stock[k];
        scene.add(obj);
        const box = new T.Box3().setFromObject(obj),
          c = box.getCenter(new T.Vector3()),
          s = box.getSize(new T.Vector3());
        const size = Math.max(0.2, Math.max(s.y + 0.4 * s.z, (s.x * 0.94 + s.z * 0.46) / 1.24));
        ortho.position
          .copy(c)
          .add(new T.Vector3(0.42, k === 'Rug' ? 1.38 : 0.54, 1).normalize().multiplyScalar(7));
        ortho.zoom = 1.65 / size;
        ortho.lookAt(c);
        ortho.updateProjectionMatrix();
        renderer.render(scene, ortho);
        renderer.readRenderTargetPixels(target, 0, 0, w, h, pixels);
        for (let row = 0; row < h; row++)
          data.data.set(pixels.subarray(row * w * 4, (row + 1) * w * 4), (h - 1 - row) * w * 4);
        ctx.putImageData(data, 0, 0);
        icons[k] = img.toDataURL('image/png');
        scene.remove(obj);
      }
    } finally {
      renderer.setRenderTarget(prev);
      renderer.setClearAlpha(alpha);
      target.dispose();
    }
  }
  function onRug(a, list = placed) {
    if (a[1] === 'Rug') return false;
    const [x, z, w, d] = bounds(a);
    return list.some((b) => {
      if (a[0] !== b[0] || b[1] !== 'Rug') return false;
      const [u, v, bw, bd] = bounds(b);
      return Math.abs(u - x) < (w + bw) / 2 && Math.abs(v - z) < (d + bd) / 2;
    });
  }
  function position(o, a) {
    const [f, k, x, z, turn] = a;
    o.position.set(x, f * H + (onRug(a) ? 0.043 : 0), z);
    o.rotation.y = (turn * PI) / 2;
  }
  function rebuild() {
    props.clear();
    for (const a of placed) {
      const [, k] = a,
        [, w, d] = catalog[k];
      const obj = stock[k].clone(true);
      position(obj, a);
      if (k !== 'Rug') obj.add(shadow(w, d, 0.017));
      props.add(obj);
    }
    showLayer();
    $('undo').disabled = !history.length;
    $('redo').disabled = !future.length;
  }
  function defaultMessage() {
    set('message', '点选室内家具或从目录添加，拖动改变位置');
    $('message').className = 'tip';
    $('actions').hidden = true;
    for (const b of $('shelf').children) b.setAttribute('aria-pressed', 'false');
  }
  function cancel() {
    if (ghost) indoors.remove(ghost);
    ghost = null;
    selected = null;
    marker.visible = false;
    defaultMessage();
    showLayer();
  }
  function apply(list) {
    history.push(placed);
    if (history.length > 60) history.shift();
    future = [];
    cancel();
    placed = list;
    rebuild();
    save();
  }
  function travel(src, dest) {
    if (!src.length) return;
    dest.push(placed);
    cancel();
    placed = src.pop();
    rebuild();
    save();
  }
  on('undo', () => travel(history, future));
  on('redo', () => travel(future, history));
  on('resetFloor', () => {
    apply([...placed.filter((a) => a[0] !== floor), ...check(initial).filter((a) => a[0] === floor)]);
    toast('已恢复本层的初始布置，可撤销');
  });
  function adjust() {
    const { a, i } = selected,
      [x, z, w, d] = bounds(a);
    reason = obstruction(a, placed, i, true);
    const good = !reason;
    position(ghost, a);
    marker.position.set(x, H * floor + 0.078, z);
    marker.visible = true;
    pad.scale.set(w, d, 1);
    line.scale.copy(pad.scale);
    mat.color.setHex(good ? 0x33e4ac : 0xf84741);
    line.material.color.setHex(good ? 0xafffcf : 0xff8179);
    $('actions').hidden = false;
    $('storeIt').hidden = i < 0;
    $('put').disabled = !good;
    set('message', catalog[a[1]][0] + '　·　' + (reason || '点地面或拖动定位'));
    $('message').className = 'tip' + (good ? '' : ' bad');
    refresh();
  }
  function select(a, i = -1) {
    cancel();
    selected = { a: [...a], i };
    if (i >= 0) props.children[i].visible = false;
    ghost = stock[a[1]].clone(true);
    indoors.add(ghost);
    for (const b of $('shelf').children) b.setAttribute('aria-pressed', String(b.dataset.key === a[1]));
    adjust();
  }
  function add(k) {
    if (placed.length >= 64) {
      toast('房间最多布置 64 件物品');
      return;
    }
    let a = [floor, k, 0, 0, 0];
    outer: for (let r = 0; r <= 16; r++)
      for (let ix = -r; ix <= r; ix++)
        for (let iz = -r; iz <= r; iz++) {
          if (Math.max(Math.abs(ix), Math.abs(iz)) !== r) continue;
          const t = [floor, k, ix * 0.25 || 0, iz * 0.25 || 0, 0];
          if (!obstruction(t, placed, -1, true)) {
            a = t;
            break outer;
          }
        }
    select(a);
  }
  function shelf() {
    const list = $('shelf');
    list.replaceChildren();
    for (const [k, [title, w, d, cat]] of Object.entries(catalog)) {
      if (category !== '全部' && cat !== category) continue;
      const b = document.createElement('button'),
        img = document.createElement('img');
      img.src = icons[k];
      img.alt = '';
      img.draggable = false;
      b.append(img, title);
      b.dataset.key = k;
      b.title = title + ' · ' + w + ' × ' + d + ' m';
      b.onclick = () => add(k);
      b.setAttribute('aria-pressed', String(selected?.a[1] === k));
      list.append(b);
    }
    root
      .querySelectorAll('[data-cat]')
      .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cat === category)));
    list.scrollTop = list.scrollLeft = 0;
  }
  function rotate() {
    if (selected) {
      selected.a[4] = (selected.a[4] + 1) % 4;
      adjust();
    }
  }
  function commit() {
    if (!selected) return true;
    if (reason) {
      toast(reason);
      return false;
    }
    const { a, i } = selected,
      list = placed.slice();
    if (i === -1) list.push(a);
    else list[i] = a;
    apply(list);
    return true;
  }
  function remove() {
    if (selected?.i >= 0) apply(placed.filter((a, i) => i !== selected.i));
  }
  on('storeIt', remove);
  on('cancel', cancel);
  on('put', commit);
  on('rotate', rotate);
  root.querySelectorAll('[data-f]').forEach(
    (b) =>
      (b.onclick = () => {
        if (Number(b.dataset.f) === floor) return;
        cancel();
        floor = Number(b.dataset.f);
        showLayer();
      })
  );
  root.querySelectorAll('[data-cat]').forEach(
    (b) =>
      (b.onclick = () => {
        category = b.dataset.cat;
        shelf();
      })
  );
  const ray = new T.Raycaster(),
    point = new T.Vector2(),
    plane = new T.Plane(new T.Vector3(0, 1, 0), 0);
  ray.layers.enableAll();
  function cast(e) {
    point.set((2 * e.clientX) / innerWidth - 1, 1 - (2 * e.clientY) / innerHeight);
    ray.setFromCamera(point, cam);
  }
  function ground(e) {
    cast(e);
    plane.constant = -H * floor;
    return ray.ray.intersectPlane(plane, new T.Vector3());
  }
  function hit(x, z, a) {
    const [u, v, w, d] = bounds(a);
    return a[0] === floor && Math.abs(x - u) < w / 2 + 0.05 && Math.abs(z - v) < d / 2 + 0.05;
  }
  function shift(e) {
    if (!selected) return;
    const t = ground(e),
      a = selected.a;
    const x = Math.round((t.x - drag.ox) * 10) / 10 || 0,
      z = Math.round((t.z - drag.oz) * 10) / 10 || 0;
    if (a[2] !== x || a[3] !== z) {
      a[2] = x;
      a[3] = z;
      adjust();
    }
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (!ready || swap || dialog.open || e.button !== 0) return;
    if (drag) {
      drag.multi = true;
      return;
    }
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, ox: 0, oz: 0 };
    if (place === 'yard') return;
    canvas.setPointerCapture(e.pointerId);
    if (place === 'plan') {
      const { x, z } = ground(e);
      if (!selected) {
        const i = placed.findIndex((a) => a[1] !== 'Rug' && hit(x, z, a));
        const j = i < 0 ? placed.findIndex((a) => hit(x, z, a)) : i;
        if (j >= 0) select(placed[j], j);
      }
      if (selected) {
        if (hit(x, z, selected.a)) {
          drag.ox = x - selected.a[2];
          drag.oz = z - selected.a[3];
        } else shift(e);
      }
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || drag.id !== e.pointerId || swap || dialog.open) return;
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (place === 'plan') {
      shift(e);
      return;
    }
    if (cam === eyes) {
      const f = ((0.00424 * eyes.fov) / 74) * (e.pointerType === 'touch' ? 1.36 : 1);
      yaw -= dx * f;
      pitch = clamp(pitch - dy * f, -1.498, 1.452);
      eye();
      describe();
    }
  });
  addEventListener('pointerup', (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const click = place === 'yard' && !drag.multi && !drag.moved && !swap && !dialog.open;
    drag = null;
    if (click) {
      cast(e);
      if (ray.intersectObject(site.building, true).some((hit) => hit.object.name !== 'contact')) enter();
    }
  });
  addEventListener('pointercancel', (e) => {
    if (drag?.id === e.pointerId) drag = null;
  });
  addEventListener('blur', stop);
  addEventListener('keyup', (e) => delete buttons[e.code]);
  addEventListener('keydown', (e) => {
    if (!ready || dialog.open || swap || e.altKey) return;
    const c = e.code;
    if (e.ctrlKey || e.metaKey) {
      if (place === 'plan' && c === 'KeyZ') {
        e.preventDefault();
        $(e.shiftKey ? 'redo' : 'undo').click();
      }
      return;
    }
    if (c.startsWith('Arrow')) e.preventDefault();
    buttons[c] = true;
    if (e.repeat) return;
    if (c === 'Escape') {
      if (place === 'yard') {
        leave();
        return;
      }
      if (place === 'balcony') back();
      if (place === 'walk') yard();
      if (place === 'plan') {
        if (selected) cancel();
        else mode('walk');
      }
    }
    if (c === 'KeyE') interact();
    if (c === 'KeyB' && place === 'walk') mode('plan');
    if (place === 'plan') {
      if (c === 'KeyR') rotate();
      if (c === 'Enter' && selected) {
        e.preventDefault();
        commit();
      }
      if (c === 'Delete') remove();
    }
  });

  function modal(manage) {
    stop();
    set('dialogTitle', manage ? '存档与布局' : '操作说明');
    $('manage').hidden = !manage;
    $('helptext').hidden = manage;
    set(
      'saveState',
      placed.length +
        ' 件家具和装饰。' +
        (saved === false
          ? '当前浏览器无法自动保存，请导出布局文件。'
          : '布置自动保存在此浏览器。换设备或移动页面前，可导出布局文件。')
    );
    dialog.showModal();
  }
  on('dismiss', () => dialog.close());
  on('help', () => modal(false));
  on('saves', () => modal(true));
  on('export', () => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify({ schema: storage, items: placed }, null, 1)], { type: 'application/json' })
    );
    const a = document.createElement('a');
    a.download = 'CWW-大本营布局.json';
    a.href = url;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 3500);
  });
  on('import', () => {
    $('file').value = '';
    $('file').click();
  });
  $('file').onchange = async () => {
    const f = $('file').files[0];
    if (!f) return;
    try {
      if (f.size > 20000000) throw Error('存档体积过大');
      const blob = JSON.parse((await f.text()).replace(/^\uFEFF/, ''));
      if (!ready || !dialog.open) return;
      if (blob?.schema !== storage) throw Error('请选择导出的房间布局文件');
      const list = check(blob.items);
      apply(list);
      if (place === 'walk') home(person.level);
      dialog.close();
      toast('已导入房间布局');
    } catch (e) {
      dialog.close();
      toast(e instanceof SyntaxError ? '无法读取文件，请选择 JSON 存档' : e.message);
    }
  };
  on('returnGame', () => leave());
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  makeIcons();
  document.body.appendChild(host);

  function frame(dt) {
    if (!dialog.open && !swap) {
      if (place === 'yard') {
        orbit.update(dt);
        const limit = extent.size * 0.74;
        orbit.target.x = clamp(orbit.target.x, extent.x - limit, extent.x + limit);
        orbit.target.z = clamp(orbit.target.z, extent.z - limit, extent.z + limit);
      } else if (cam === eyes) move(dt);
    }
    return cam;
  }
  return {
    get active() {
      return ready;
    },
    get inside() {
      return ready && (place === 'walk' || place === 'plan');
    },
    get place() {
      return place;
    },
    get dusk() {
      return dusk;
    },
    open(target, scope, multiplayer) {
      site = target;
      extent = site.extent;
      readLayout(scope);
      set(
        'outerHint',
        matchMedia('(pointer:coarse)').matches
          ? '拖动环视　·　双指缩放或平移　·　点主楼进门'
          : '左键环视　·　长按右键平移　·　滚轮缩放'
      );
      ready = true;
      host.hidden = false;
      app.dataset.place = place = 'yard';
      cam = view;
      floor = 0;
      orbit.enabled = true;
      auto(false);
      focus = 'focus';
      resize();
      rebuild();
      describe();
      setupLight(false);
      document.body.classList.add('lodge-active');
      canvas.focus({ preventScroll: true });
      if (multiplayer) toast('联机基地继续运行，房间布置仅保存在本机');
    },
    update(target) {
      const dx = target.x - site.x,
        dz = target.z - site.z;
      site = target;
      extent = site.extent;
      if (dx || dz) {
        orbit.target.x += dx;
        orbit.target.z += dz;
        view.position.x += dx;
        view.position.z += dz;
        if (place === 'balcony') eye();
      }
    },
    close() {
      ready = false;
      swap = false;
      clearTimeout(timer);
      clearTimeout(toastTimer);
      stop();
      auto(false);
      cancel();
      dialog.close();
      set('toast', '');
      $('fade').classList.remove('on');
      document.body.classList.remove('lodge-active');
      host.hidden = true;
      orbit.enabled = false;
      site = null;
    },
    frame,
    drawRoom(dt) {
      const camera = frame(dt);
      skyDome.position.set(person.x, 0, person.z);
      const tone = renderer.toneMapping;
      try {
        renderer.toneMapping = T.ACESFilmicToneMapping;
        renderer.render(world, camera);
      } finally {
        renderer.toneMapping = tone;
      }
    }
  };
}
