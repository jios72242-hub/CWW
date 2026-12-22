export const catalog = {
  Sofa: ['双人沙发', 2.15, 0.98, '坐具'],
  Chair: ['扶手椅', 0.98, 0.98, '坐具'],
  Bed: ['船长床', 1.72, 2.25, '坐具'],
  Stool: ['圆凳', 0.61, 0.61, '坐具'],
  Chart: ['航图茶几', 1.53, 0.82, '桌柜'],
  Desk: ['写字台', 1.82, 0.9, '桌柜'],
  Chest: ['铜扣木箱', 1.22, 0.74, '桌柜'],
  Shelf: ['航海书柜', 1.56, 0.52, '桌柜'],
  Radio: ['收音机柜', 1.15, 0.59, '桌柜'],
  Lamp: ['黄铜落地灯', 0.56, 0.56, '装饰'],
  Globe: ['地球仪', 0.84, 0.75, '装饰'],
  Palm: ['阔叶盆栽', 0.77, 0.77, '装饰'],
  Bouquet: ['花桶', 0.62, 0.62, '装饰'],
  Fish: ['河豚摆件', 1.09, 0.67, '装饰'],
  Rug: ['罗盘地毯', 3.18, 2.25, '装饰']
};
export const initial = [
  [0, 'Rug', -2.35, -0.8, 0],
  [0, 'Sofa', -2.42, -2.3, 0],
  [0, 'Chair', -3.94, -0.66, 1],
  [0, 'Chart', -2.238, -0.73, 0],
  [0, 'Lamp', -3.98, -2.54, 0],
  [0, 'Palm', -4.02, 1.14, 0],
  [0, 'Chest', -2.86, 3.1, 2],
  [0, 'Radio', 0.95, -3.1, 0],
  [0, 'Globe', 2.1, -2.8, 0],
  [0, 'Shelf', 2.06, 3.44, 2],
  [0, 'Bouquet', -1.755, 2.326, 2],
  [0, 'Fish', -0.35, -3.09, 0],
  [1, 'Bed', -2.99, -2.178, 0],
  [1, 'Lamp', -4.26, -2.84, 0],
  [1, 'Palm', -1.41, -2.622, 0],
  [1, 'Rug', 0.265, 0.21, 1],
  [1, 'Desk', 0.725, -2.935, 0],
  [1, 'Stool', 0.63, -1.866, 0],
  [1, 'Shelf', -2.985, 3.42, 2],
  [1, 'Chair', -3.692, 0.846, 1],
  [1, 'Chest', 3.526, 3.15, 2],
  [1, 'Bouquet', 1.912, 3.16, 0],
  [1, 'Globe', -4.09, 2.189, 0]
];
export const stair = { left: 2.95, right: 4.43, top: -2.24, bottom: 1.91 };
export const floorY = 3.18;
export const zones = [
  [0, 3.027, 2.34, 1.76, '门前通道'],
  [3.708, -0.125, 1.594, 4.48, '楼梯通道'],
  [3.708, 2.675, 1.594, 1.35, '上楼通道', 0],
  [3.708, -2.858, 1.594, 1.35, '下楼通道', 1]
];
export function bounds(item) {
  const [f, key, x, z, a] = item;
  const [, w, d] = catalog[key];
  return [x, z, a % 2 === 0 ? w : d, a % 2 === 0 ? d : w];
}
function overlap(a, b, pad = 0) {
  return (
    Math.abs(a[0] - b[0]) < (a[2] + b[2]) / 2 + pad - 1e-6 &&
    Math.abs(a[1] - b[1]) < (a[3] + b[3]) / 2 + pad - 1e-6
  );
}
export function collides(placed, level, x, z, r = 0.214) {
  return placed.some(
    (item) => item[0] === level && item[1] !== 'Rug' && overlap([x, z, r * 2, r * 2], bounds(item))
  );
}
// The well opens to the south on the ground floor and to the north on the upper floor.
export function movement(p, x, z, placed) {
  if (Math.abs(x) > 4.57 || Math.abs(z) > 3.64) return null;
  const inside = x > 2.73 && x < 4.62 && z < 2.074 && z > -2.39;
  const lane = x > 3.197 && x < 4.168;
  if (inside) {
    if (p.level === 0 && z > stair.bottom + 0.003 && p.z >= stair.bottom + 0.003) {
      if (!lane && z < 2.068) return null;
    }
    if (!lane) return null;
    if (!p.stairs && (p.level === 0 ? p.z < 1.86 : p.z > -2.218)) return null;
    if (p.level === 1 && z > 1.8 && !p.stairs) return null;
    if (p.level === 0 && z < -2.218 && !p.stairs) return null;
    const h = Math.max(0, Math.min(1, (stair.bottom - z) / (stair.bottom - stair.top)));
    return { x, z, y: h * floorY, level: h > 0.5 ? 1 : 0, stairs: true };
  }
  if (p.stairs && Math.abs(p.z - z) < 0.001) return null;
  const level = p.stairs ? (z < 0 ? 1 : 0) : p.level;
  if (collides(placed, level, x, z)) return null;
  return { x, z, level, stairs: false, y: level * floorY };
}
export function connected(list, f) {
  const n = 46,
    m = 37,
    start = 33 * n + 23,
    goal = (f ? 4 : 32) * n + 41,
    seen = new Uint8Array(m * n),
    q = [start];
  function valid(i) {
    const x = (i % n) * 0.2 - 4.5,
      z = Math.floor(i / n) * 0.2 - 3.6;
    if (x > 2.7 && (f ? z > -2.4 : z < 2.1)) return false;
    return !collides(list, f, x, z, 0.224);
  }
  if (!valid(start) || !valid(goal)) return false;
  for (let j = 0; j < q.length; j++) {
    const v = q[j];
    if (v === goal) return true;
    for (const k of [v + n, v - n, v + 1, v - 1]) {
      if (k < 0 || k >= m * n || seen[k] || Math.abs((v % n) - (k % n)) > 1) continue;
      seen[k] = 1;
      if (valid(k)) q.push(k);
    }
  }
  return false;
}
export function obstruction(item, others, oldIndex = -1, route = false) {
  const [f, k, x, z, a] = item;
  if (
    !Object.hasOwn(catalog, k) ||
    ![0, 1].includes(f) ||
    ![0, 1, 2, 3].includes(a) ||
    !Number.isFinite(x) ||
    !Number.isFinite(z)
  )
    return '物件数据错误';
  const b = bounds(item);
  if (Math.abs(x) + b[2] / 2 > 4.655 || Math.abs(z) + b[3] / 2 > 3.77) return '请留在房间内';
  for (const r of zones) if ((r[5] === undefined || r[5] === f) && overlap(b, r)) return '请留出' + r[4];
  for (let j = 0; j < others.length; j++) {
    const o = others[j];
    if (j !== oldIndex && o[0] === f && (k === 'Rug') === (o[1] === 'Rug') && overlap(b, bounds(o), 0.027))
      return '这里已有' + catalog[o[1]][0];
  }
  if (route && k !== 'Rug' && !connected([...others.filter((_, i) => i !== oldIndex), item], f))
    return '请留出一条通往楼梯的路';
  return '';
}
export function check(raw) {
  if (!Array.isArray(raw) || raw.length > 64) throw Error('房间存档无效');
  const fresh = [];
  for (const a of raw) {
    if (!Array.isArray(a) || a.length !== 5 || typeof a[1] !== 'string' || obstruction(a, fresh))
      throw Error('存档中有无法布置的物件');
    fresh.push([...a]);
  }
  if (![0, 1].every((f) => connected(fresh, f))) throw Error('存档中的楼梯通道被堵住了');
  return fresh;
}
