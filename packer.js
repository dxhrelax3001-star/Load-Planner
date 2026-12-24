// Thuật toán xếp hàng 3D (Extreme Points + nhiều chiến lược sắp xếp)
// Hệ toạ độ: x = chiều dài container (từ vách trong ra cửa), y = chiều rộng, z = chiều cao. Đơn vị mm, kg.

const EPS = 0.5;

/** Vật cản cố định trong container — kiện không được chiếm chỗ:
 *  - 2 gù 110×110×110 ở 2 góc trên, sát vách trong (x = 0)
 *  - thanh ngang trên khung cửa 100×100, chạy hết chiều rộng (x = L - 100)
 *  Chỉ container mới có; xe tải, sơ mi rơ moóc, pallet, kích thước tuỳ chỉnh thì không. */
export const CORNER = 110, DOOR_BEAM = 100;
const CONT_PRESETS = ['20gp', '40gp', '40hc', '45hc', '20rf', '40rf'];
/** C (dòng phương tiện / spec) có phải container không. C.cont = true: container đã sửa số đo tay (preset thành 'custom').
 *  Phương án lưu từ bản cũ không ghi preset → coi là container. */
export const isCont = C => !!C.cont || !C.preset || CONT_PRESETS.includes(C.preset);
export function cornerBlocks(C) {
  if (C.noCorners || !isCont(C)) return [];
  const s = CORNER, z = C.h - s, d = DOOR_BEAM;
  return [
    { x: 0, y: 0, z, l: s, w: s, h: s },
    { x: 0, y: C.w - s, z, l: s, w: s, h: s },
    { x: C.l - d, y: 0, z: C.h - d, l: d, w: C.w, h: d },
  ];
}

/** Khoảng chừa trống trong cont (mm): front = vách trong cùng, side = mỗi vách bên, door = phía cửa, top = dưới nóc. null nếu không chừa */
export function gapOf(C) {
  const g = C && C.gap; if (!g) return null;
  const r = { front: +g.front || 0, side: +g.side || 0, door: +g.door || 0, top: +g.top || 0 };
  return r.front || r.side || r.door || r.top ? r : null;
}

/** Các hướng đặt cho phép của một kiện */
export function orientations(item) {
  const { l, w, h } = item;
  // Hướng đặt [dài theo X, rộng theo Y, cao theo Z]. Mặt đáy: Cao-lên = đáy D×R; Rộng-lên = nằm nghiêng; Dài-lên = dựng đứng
  const UP_H = [[l, w, h], [w, l, h]], UP_W = [[l, h, w], [h, l, w]], UP_L = [[w, h, l], [h, w, l]];
  const MODES = {
    none: [[l, w, h]],
    upright: UP_H,
    no_end: [...UP_H, ...UP_W],
    side: UP_W,
    end: UP_L,
    along: [[l, w, h], [l, h, w]],
    all: [...UP_H, ...UP_W, ...UP_L],
  };
  const list = MODES[item.rotate] || MODES.all;
  const seen = new Set();
  return list.filter(o => { const k = o.join('x'); if (seen.has(k)) return false; seen.add(k); return true; });
}

function overlap1(a0, a1, b0, b1) { return a0 < b1 - EPS && b0 < a1 - EPS; }

function collides(b, boxes) {
  for (let i = 0; i < boxes.length; i++) {
    const o = boxes[i];
    if (overlap1(b.x, b.x + b.l, o.x, o.x + o.l) &&
        overlap1(b.y, b.y + b.w, o.y, o.y + o.w) &&
        overlap1(b.z, b.z + b.h, o.z, o.z + o.h)) return true;
  }
  return false;
}

/** Kiểm tra đỡ bên dưới: trả về danh sách {box, area} hoặc null nếu không đủ đỡ */
/** Quy tắc "kiện nhỏ ở trên" (unit.smallOnTop): kiện trên không được to hơn (thể tích) hoặc nặng hơn kiện đỡ nó quá 20% */
const SOT_TOL = 1.2;
export function bigOnSmall(unit, o) {
  if (!unit.smallOnTop || unit.pallet || o.pallet) return false;
  return unit.weight > o.weight * SOT_TOL + 0.5 || unit.l * unit.w * unit.h > o.l * o.w * o.h * SOT_TOL;
}
function supportOf(b, boxes, minSupport, unit) {
  if (b.z < EPS) return [];
  if (unit.floorOnly) return null;
  const base = b.l * b.w;
  let area = 0;
  const sup = [];
  for (const o of boxes) {
    if (Math.abs(o.z + o.h - b.z) > EPS) continue;
    const dx = Math.min(b.x + b.l, o.x + o.l) - Math.max(b.x, o.x);
    const dy = Math.min(b.y + b.w, o.y + o.w) - Math.max(b.y, o.y);
    if (dx <= EPS || dy <= EPS) continue;
    if (!o.unit.stackable) return null; // không được đè lên kiện cấm xếp chồng
    if (o.unit.acceptOnly != null && unit.stackGroup !== o.unit.acceptOnly) return null; // pallet "chỉ cho chồng cùng nhóm"
    if (bigOnSmall(unit, o.unit)) return null; // kiện to / nặng hơn không đè lên kiện nhỏ / nhẹ hơn
    const a = dx * dy;
    area += a;
    sup.push({ box: o, area: a });
  }
  if (area / base < minSupport) return null;
  // Kiểm tra tải trọng cho phép trên từng kiện đỡ
  for (const s of sup) {
    const share = unit.weight * s.area / area;
    const max = s.box.unit.maxLoad;
    if (max > 0 && s.box.loadOn + share > max + 1e-6) return null;
  }
  return sup.map(s => ({ ...s, share: unit.weight * s.area / area }));
}

/** Chiếu điểm theo chiều âm của trục cho tới khi chạm vật cản/vách */
function project(p, axis, boxes) {
  const q = { ...p };
  let best = 0;
  for (const o of boxes) {
    if (axis === 'x') {
      if (o.x + o.l <= p.x + EPS && p.y >= o.y - EPS && p.y < o.y + o.w - EPS && p.z >= o.z - EPS && p.z < o.z + o.h - EPS)
        best = Math.max(best, o.x + o.l);
    } else if (axis === 'y') {
      if (o.y + o.w <= p.y + EPS && p.x >= o.x - EPS && p.x < o.x + o.l - EPS && p.z >= o.z - EPS && p.z < o.z + o.h - EPS)
        best = Math.max(best, o.y + o.w);
    } else {
      if (o.z + o.h <= p.z + EPS && p.x >= o.x - EPS && p.x < o.x + o.l - EPS && p.y >= o.y - EPS && p.y < o.y + o.w - EPS)
        best = Math.max(best, o.z + o.h);
    }
  }
  q[axis] = best;
  return q;
}

/** Xếp danh sách kiện (units) vào 1 container. Trả về {boxes, left} */
function packOne(units, C, opt, initial = []) {
  // Chừa khoảng trống: xếp trong lòng cont đã thu nhỏ rồi dời kiện về toạ độ cont thật
  const gp = gapOf(C);
  if (gp) {
    const C2 = { ...C, l: Math.max(1, C.l - gp.front - gp.door), w: Math.max(1, C.w - 2 * gp.side), h: Math.max(1, C.h - gp.top), gap: null };
    const r = packOne(units, C2, gp.top >= Math.max(CORNER, DOOR_BEAM) ? { ...opt, corners: false } : opt, initial.map(b => ({ ...b, x: b.x - gp.front, y: b.y - gp.side })));
    r.boxes.forEach(b => { b.x += gp.front; b.y += gp.side; });
    return r;
  }
  const boxes = initial.map(b => ({ ...b }));
  const blocks = opt.corners ? cornerBlocks(C) : [], nBlocks = blocks.length;
  for (const g of blocks) boxes.push({ ...g, corner: true, unit: { weight: 0, stackable: false, maxLoad: 0 }, loadOn: 0 });
  computeLoads(boxes);
  let eps = [{ x: 0, y: 0, z: 0 }];
  let weight = boxes.reduce((s, b) => s + b.unit.weight, 0);
  for (let i = 0; i < boxes.length; i++) eps = updateEPs(eps, boxes[i], boxes.slice(0, i + 1), C);
  eps = eps.filter(p => !boxes.some(o =>
    p.x >= o.x - EPS && p.x < o.x + o.l - EPS && p.y >= o.y - EPS && p.y < o.y + o.w - EPS && p.z >= o.z - EPS && p.z < o.z + o.h - EPS));
  const left = [];
  const usableL = C.l, usableW = C.w, usableH = C.h;
  // opt.perCap (xếp lên pallet): mỗi pallet tối đa u.perPal kiện loại đó (cột SL/pallet)
  const cnt = {};
  if (opt.perCap) for (const b of boxes) if (b.unit?.typeIndex != null) cnt[b.unit.typeIndex] = (cnt[b.unit.typeIndex] || 0) + 1;

  for (const u of units) {
    if (weight + u.weight > C.maxWeight + 1e-6) { left.push(u); continue; }
    if (opt.perCap && u.perPal > 0 && (cnt[u.typeIndex] || 0) >= u.perPal) { left.push(u); continue; }
    let best = null;
    const oris = orientations(u);
    for (const p of eps) {
      for (const [l, w, h] of oris) {
        if (p.x + l > usableL + EPS || p.y + w > usableW + EPS || p.z + h > usableH + EPS) continue;
        // Điểm số: ưu tiên lấp sâu vào trong (x nhỏ), thấp, sát vách trái.
        // opt.layer (xếp lên pallet): xếp theo lớp từ đáy lên — đỉnh kiện thấp nhất trước, phủ kín lớp dưới rồi mới lên lớp trên
        // opt.score (Tìm kỹ): 1 = theo điểm bắt đầu sâu nhất (x), 2 = lấp kín từng lớp từ sàn lên (z trước)
        const score = opt.layer ? (p.z + h) * 1e9 + p.z * 1e6 + (p.x + l) * 1e3 + p.y
          : opt.score === 1 ? p.x * 1e6 + p.z * 1e3 + p.y + l * 1e-3
          : opt.score === 2 ? p.z * 1e9 + (p.x + l) * 1e3 + p.y
          : (p.x + l) * 1e6 + p.z * 1e3 + p.y;
        if (best && score >= best.score) continue;
        const b = { x: p.x, y: p.y, z: p.z, l, w, h };
        if (collides(b, boxes)) continue;
        const sup = supportOf(b, boxes, opt.minSupport, u);
        if (!sup) continue;
        best = { score, b, sup };
      }
    }
    if (!best) { left.push(u); if (opt.stopOnFail) break; continue; } // stopOnFail: các kiện giống hệt nhau → 1 kiện không vừa thì kiện sau cũng không
    const b = Object.assign(best.b, { unit: u, loadOn: 0, step: boxes.length + 1 - nBlocks });
    for (const s of best.sup) s.box.loadOn += s.share;
    boxes.push(b);
    weight += u.weight;
    if (opt.perCap) cnt[u.typeIndex] = (cnt[u.typeIndex] || 0) + 1;
    eps = updateEPs(eps, b, boxes, C);
  }
  return { boxes: nBlocks ? boxes.filter(b => !b.corner) : boxes, left, weight };
}

/** Dồn kiện như khi đóng hàng thật: lặp đẩy từng kiện xuống dưới (-z), vào trong (-x), sát vách trái (-y) tới khi chạm kiện / vách.
 *  Chỉ dịch khi kiện vẫn đủ đỡ, các kiện đang đè lên nó vẫn đủ đỡ, không vướng gù / thanh cửa / khoảng chừa trống.
 *  boxes (có .unit) bị sửa trực tiếp. Trả về số lần dịch. */
const DIM = { x: 'l', y: 'w', z: 'h' }, OTHER = { x: ['y', 'z'], y: ['x', 'z'], z: ['x', 'y'] };
export function compact(boxes, C, opt = {}) {
  const minSupport = opt.minSupport ?? 0.75;
  const gp = gapOf(C) || { front: 0, side: 0 };
  const low = { x: gp.front, y: gp.side, z: 0 };
  const blocks = opt.corners === false ? [] : cornerBlocks(C);
  const on = (a, b) => Math.abs(a.z - (b.z + b.h)) <= EPS && overlap1(a.x, a.x + a.l, b.x, b.x + b.l) && overlap1(a.y, a.y + a.w, b.y, b.y + b.w);
  const useLoad = boxes.some(b => b.unit.maxLoad > 0);
  if (!useLoad) boxes.forEach(b => { b.loadOn = 0; });
  let moves = 0;
  for (let pass = 0; pass < 10; pass++) {
    let moved = 0;
    for (const ax of ['z', 'x', 'y']) {
      const d = DIM[ax], [p, q] = OTHER[ax];
      const order = [...boxes].sort((a, b) => a[ax] - b[ax]);
      for (const b of order) {
        if (b[ax] - low[ax] < 1) continue;
        const above = boxes.filter(a => a !== b && on(a, b));
        if (ax === 'z' && above.length) continue; // -z: không rút kiện đang đỡ chồng phía trên
        // Nhóm thử dịch (-x / -y), lần lượt: cả chồng (kiện + mọi kiện nằm trên, bắc cầu) → phần chồng chỉ tựa trên nó → riêng kiện đó
        const cands = [];
        if (ax !== 'z' && above.length) {
          const all = [b], dep = [b];
          for (let i = 0; i < all.length; i++) for (const a of boxes) if (!all.includes(a) && on(a, all[i])) all.push(a);
          for (let i = 0; i < dep.length; i++) for (const a of boxes) if (!dep.includes(a) && on(a, dep[i]) && boxes.every(o => o === a || !on(a, o) || dep.includes(o))) dep.push(a);
          if (all.length <= 60) cands.push(all);
          if (dep.length < all.length && dep.length > 1) cands.push(dep);
        }
        cands.push([b]);
        for (const grp of cands) {
          // khoảng dịch = tới vật cản gần nhất (kiện ngoài nhóm + gù / thanh cửa) của bất kỳ kiện nào trong nhóm
          let s = Infinity;
          for (const g of grp) {
            let t = low[ax];
            for (const o of boxes.concat(blocks)) {
              if (grp.includes(o) || o[ax] + o[d] > g[ax] + EPS) continue;
              if (overlap1(g[p], g[p] + g[DIM[p]], o[p], o[p] + o[DIM[p]]) && overlap1(g[q], g[q] + g[DIM[q]], o[q], o[q] + o[DIM[q]])) t = Math.max(t, o[ax] + o[d]);
            }
            s = Math.min(s, g[ax] - t);
          }
          if (!(s >= 1)) continue;
          // kiện trong nhóm + kiện đang đè lên nhóm (không dịch theo) đều phải còn đủ đỡ sau khi dịch
          const chk = grp.concat(boxes.filter(a => !grp.includes(a) && grp.some(g => on(a, g))));
          grp.forEach(g => { g[ax] -= s; });
          if (useLoad) computeLoads(boxes.filter(o => o !== b)); // tải đè cho phép chỉ cần khi có kiện giới hạn tải
          let ok = true;
          for (const g of chk) if (ok) ok = !!supportOf(g, boxes.filter(o => o !== g), minSupport, g.unit);
          if (!ok) { grp.forEach(g => { g[ax] += s; }); continue; }
          moved++;
          break;
        }
      }
    }
    // Kiện (cả chồng) còn hở phía sau mà không lùi được (lùi thì thiếu đỡ) → đẩy tới cho sát kiện kế bên phía trước / bên phải
    if (!moved && pass < 9) moved = pushForward();
    moves += moved;
    if (!moved) break;
  }
  computeLoads(boxes);
  return moves;

  function pushForward() {
    let n = 0;
    for (const ax of ['x', 'y']) {
      const d = DIM[ax], [p, q] = OTHER[ax];
      const hit = (g, o) => overlap1(g[p], g[p] + g[DIM[p]], o[p], o[p] + o[DIM[p]]) && overlap1(g[q], g[q] + g[DIM[q]], o[q], o[q] + o[DIM[q]]);
      for (const b of [...boxes].sort((a, c) => (c[ax] + c[d]) - (a[ax] + a[d]))) {
        // phía sau b phải đang hở (không tựa vào kiện / vách nào)
        let back = low[ax];
        for (const o of boxes.concat(blocks)) if (o !== b && o[ax] + o[d] <= b[ax] + EPS && hit(b, o)) back = Math.max(back, o[ax] + o[d]);
        if (b[ax] - back < 1) continue;
        const grp = [b];
        for (let i = 0; i < grp.length; i++) for (const a of boxes) if (!grp.includes(a) && on(a, grp[i])) grp.push(a);
        if (grp.length > 60) continue;
        // khoảng tới kiện gần nhất phía trước (chỉ đẩy khi có kiện để tựa vào, không đẩy ra sát cửa / vách)
        let s = Infinity, touch = false;
        for (const g of grp) for (const o of boxes.concat(blocks)) {
          if (grp.includes(o) || o[ax] < g[ax] + g[d] - EPS || !hit(g, o)) continue;
          const gap = o[ax] - (g[ax] + g[d]);
          if (gap < s) { s = gap; touch = !o.corner && !blocks.includes(o); }
        }
        if (!touch || !(s >= 1) || s === Infinity) continue;
        grp.forEach(g => { g[ax] += s; });
        if (useLoad) computeLoads(boxes.filter(o => o !== b));
        let ok = true;
        for (const g of grp) if (ok) ok = !!supportOf(g, boxes.filter(o => o !== g), minSupport, g.unit);
        if (!ok) { grp.forEach(g => { g[ax] -= s; }); continue; }
        n++;
      }
    }
    return n;
  }
}

/** Nhấc kiện đặt lại vào hốc: kiện không có gì đè lên (xét từ phía cửa vào) được thử đặt lại — đủ các hướng xoay cho phép —
 *  vào chỗ trống sâu hơn bên trong / thấp hơn, sát kiện bên cạnh và đủ đỡ. Chỗ cũ (gần cửa) trống ra để xếp thêm hàng. Trả về số kiện đã dời. */
export function reinsert(boxes, C, opt = {}) {
  const minSupport = opt.minSupport ?? 0.75;
  const gp = gapOf(C) || { front: 0, side: 0, door: 0, top: 0 };
  const X0 = gp.front, Y0 = gp.side, X1 = C.l - gp.door, Y1 = C.w - gp.side, Z1 = C.h - gp.top;
  const blocks = opt.corners === false ? [] : cornerBlocks(C);
  const useLoad = boxes.some(b => b.unit.maxLoad > 0);
  const on = (a, b) => Math.abs(a.z - (b.z + b.h)) <= EPS && overlap1(a.x, a.x + a.l, b.x, b.x + b.l) && overlap1(a.y, a.y + a.w, b.y, b.y + b.w);
  const score = (x, y, z, l) => (x + l) * 1e6 + z * 1e3 + y;
  let n = 0;
  for (const b of [...boxes].sort((a, c) => (c.x + c.l) - (a.x + a.l) || c.z - a.z)) {
    if (boxes.some(a => a !== b && on(a, b))) continue;
    const rest = boxes.filter(o => o !== b), obst = rest.concat(blocks);
    if (useLoad) computeLoads(rest);
    const cur = score(b.x, b.y, b.z, b.l);
    // điểm thử: góc trong cùng + sát mặt trước / phải / trên của từng kiện khác, và bản "rơi" xuống cho chạm đỡ
    const pts = [{ x: X0, y: Y0, z: 0 }];
    for (const o of rest) pts.push({ x: o.x + o.l, y: o.y, z: o.z }, { x: o.x, y: o.y + o.w, z: o.z }, { x: o.x, y: o.y, z: o.z + o.h },
      { x: o.x + o.l, y: Y0, z: o.z }, { x: X0, y: o.y + o.w, z: o.z }, { x: o.x, y: Y0, z: o.z + o.h });
    // bỏ điểm trùng / không sâu hơn chỗ đang có, xét từ trong cùng ra → gặp chỗ đặt được đầu tiên gần như là tốt nhất
    const seen = new Set(), P = [];
    for (const p of pts) { if (p.x >= b.x + b.l - EPS) continue; const k = `${Math.round(p.x)}|${Math.round(p.y)}|${Math.round(p.z)}`; if (!seen.has(k)) { seen.add(k); P.push(p); } }
    P.sort((a, c) => a.x - c.x || a.z - c.z || a.y - c.y);
    let best = null;
    for (const [l, w, h] of orientations(b.unit)) {
      for (const p0 of P) {
        if ((p0.x + l) * 1e6 >= (best ? best.s : cur)) break; // các điểm sau còn nông hơn
        if (score(p0.x, p0.y, 0, l) >= (best ? best.s : cur)) continue;
        {
          const p = { x: p0.x, y: p0.y, z: 0 };
          if (p.x < X0 - EPS || p.y < Y0 - EPS || p.x + l > X1 + EPS || p.y + w > Y1 + EPS) continue;
          // rơi xuống từ độ cao điểm thử: chạm mặt trên cao nhất bên dưới vùng đáy (hoặc sàn)
          for (const o of rest) if (o.z + o.h <= p0.z + EPS && overlap1(p.x, p.x + l, o.x, o.x + o.l) && overlap1(p.y, p.y + w, o.y, o.y + o.w)) p.z = Math.max(p.z, o.z + o.h);
          if (p.z + h > Z1 + EPS) continue;
          const s = score(p.x, p.y, p.z, l);
          if (s >= (best ? best.s : cur)) continue;
          const nb = { x: p.x, y: p.y, z: p.z, l, w, h };
          if (collides(nb, obst)) continue;
          if (!supportOf(nb, rest, minSupport, b.unit)) continue;
          best = { s, nb };
        }
      }
    }
    if (!best) continue;
    Object.assign(b, best.nb);
    n++;
  }
  computeLoads(boxes);
  return n;
}

/** Hạ kiện xuống hốc: kiện trên cùng (không có gì đè) được chuyển xuống chỗ trống THẤP HƠN — đủ các hướng xoay cho phép,
 *  đủ đỡ, không làm khối hàng dài thêm về phía cửa. Lấp rãnh / hốc giữa các chồng; chỗ trống dồn lên trên cùng. Trả về số kiện đã dời. */
export function dropDown(boxes, C, opt = {}) {
  const minSupport = opt.minSupport ?? 0.75;
  const gp = gapOf(C) || { front: 0, side: 0, door: 0, top: 0 };
  const X0 = gp.front, Y0 = gp.side, X1 = C.l - gp.door, Y1 = C.w - gp.side, Z1 = C.h - gp.top;
  const blocks = opt.corners === false ? [] : cornerBlocks(C);
  const useLoad = boxes.some(b => b.unit.maxLoad > 0);
  const on = (a, b) => Math.abs(a.z - (b.z + b.h)) <= EPS && overlap1(a.x, a.x + a.l, b.x, b.x + b.l) && overlap1(a.y, a.y + a.w, b.y, b.y + b.w);
  const end = Math.max(0, ...boxes.map(b => b.x + b.l)); // không kéo dài khối hàng
  let n = 0;
  for (const b of [...boxes].sort((a, c) => c.z - a.z)) {
    if (b.z < 1 || boxes.some(a => a !== b && on(a, b))) continue;
    const rest = boxes.filter(o => o !== b), obst = rest.concat(blocks);
    if (useLoad) computeLoads(rest);
    const seen = new Set(), P = [];
    const add = p => { if (p.z >= b.z - 1) return; const k = `${Math.round(p.x)}|${Math.round(p.y)}|${Math.round(p.z)}`; if (!seen.has(k)) { seen.add(k); P.push(p); } };
    for (const o of rest) { add({ x: o.x + o.l, y: o.y, z: o.z }); add({ x: o.x, y: o.y + o.w, z: o.z }); add({ x: o.x, y: o.y, z: o.z + o.h });
      add({ x: o.x + o.l, y: Y0, z: o.z }); add({ x: o.x, y: Y0, z: o.z + o.h }); add({ x: o.x + o.l - b.l, y: o.y + o.w, z: o.z }); add({ x: o.x, y: o.y - b.w, z: o.z + o.h }); }
    P.sort((a, c) => a.z - c.z || a.x - c.x || a.y - c.y);
    let best = null;
    for (const p0 of P) {
      if (best && p0.z > best.nb.z + EPS) break; // điểm sau cao hơn chỗ đã tìm được
      for (const [l, w, h] of orientations(b.unit)) {
        const p = { x: p0.x, y: p0.y, z: 0 };
        if (p.x < X0 - EPS || p.y < Y0 - EPS || p.x + l > Math.min(X1, end) + EPS || p.y + w > Y1 + EPS) continue;
        for (const o of rest) if (o.z + o.h <= p0.z + EPS && overlap1(p.x, p.x + l, o.x, o.x + o.l) && overlap1(p.y, p.y + w, o.y, o.y + o.w)) p.z = Math.max(p.z, o.z + o.h);
        if (p.z >= b.z - 1 || p.z + h > Z1 + EPS) continue;
        const s = p.z * 1e6 + (p.x + l) * 1e-3 + p.y * 1e-9;
        if (best && s >= best.s) continue;
        const nb = { x: p.x, y: p.y, z: p.z, l, w, h };
        if (collides(nb, obst)) continue;
        if (!supportOf(nb, rest, minSupport, b.unit)) continue;
        best = { s, nb };
      }
    }
    if (!best) continue;
    Object.assign(b, best.nb);
    n++;
  }
  computeLoads(boxes);
  return n;
}

/** Thứ tự đóng hàng: kiện đỡ luôn trước kiện nằm trên; còn lại ưu tiên trong cùng (x nhỏ), thấp, sát vách trái. Trả về mảng mới, đánh lại step */
export function sequence(boxes) {
  const sup = boxes.map(b => boxes.filter(o => o !== b && Math.abs(o.z + o.h - b.z) <= EPS &&
    overlap1(b.x, b.x + b.l, o.x, o.x + o.l) && overlap1(b.y, b.y + b.w, o.y, o.y + o.w)));
  const done = new Set(), out = [];
  while (out.length < boxes.length) {
    let best = -1;
    boxes.forEach((b, i) => {
      if (done.has(b) || !sup[i].every(s => done.has(s))) return;
      const k = boxes[best];
      if (best < 0 || b.x - k.x < -1 || (Math.abs(b.x - k.x) <= 1 && (b.z - k.z < -1 || (Math.abs(b.z - k.z) <= 1 && b.y < k.y)))) best = i;
    });
    if (best < 0) { boxes.forEach(b => { if (!done.has(b)) { done.add(b); out.push(b); } }); break; }
    done.add(boxes[best]); out.push(boxes[best]);
  }
  out.forEach((b, i) => { b.step = i + 1; });
  return out;
}

/** Sinh điểm cực mới sau khi đặt kiện b */
function updateEPs(eps, b, boxes, C) {
    const usableL = C.l, usableW = C.w, usableH = C.h;
    const cand = [
      { x: b.x + b.l, y: b.y, z: b.z },
      { x: b.x, y: b.y + b.w, z: b.z },
      { x: b.x, y: b.y, z: b.z + b.h },
    ];
    const add = [];
    for (const c of cand) {
      add.push(c);
      for (const ax of ['x', 'y', 'z']) {
        if (c[ax] > EPS) add.push(project(c, ax, boxes));
      }
    }
    // Loại điểm nằm trong kiện đã xếp và trùng lặp
    const key = p => `${Math.round(p.x)}|${Math.round(p.y)}|${Math.round(p.z)}`;
    const map = new Map(eps.map(p => [key(p), p]));
    for (const p of add) {
      if (p.x >= usableL - EPS || p.y >= usableW - EPS || p.z >= usableH - EPS) continue;
      map.set(key(p), p);
    }
    const out = [...map.values()].filter(p => !boxes.some(o =>
      p.x >= o.x - EPS && p.x < o.x + o.l - EPS &&
      p.y >= o.y - EPS && p.y < o.y + o.w - EPS &&
      p.z >= o.z - EPS && p.z < o.z + o.h - EPS));
    out.sort((a, b2) => a.x - b2.x || a.z - b2.z || a.y - b2.y);
    return out;
}

/** Tính lại tải đè lên từng kiện (chỉ tính tải trực tiếp từ kiện nằm ngay trên) */
export function computeLoads(boxes) {
  boxes.forEach(b => { b.loadOn = 0; });
  for (const b of boxes) {
    if (b.z < EPS) continue;
    const sup = [];
    let area = 0;
    for (const o of boxes) {
      if (o === b || Math.abs(o.z + o.h - b.z) > EPS) continue;
      const dx = Math.min(b.x + b.l, o.x + o.l) - Math.max(b.x, o.x);
      const dy = Math.min(b.y + b.w, o.y + o.w) - Math.max(b.y, o.y);
      if (dx > EPS && dy > EPS) { sup.push([o, dx * dy]); area += dx * dy; }
    }
    for (const [o, a] of sup) o.loadOn += b.unit.weight * a / area;
  }
  return boxes;
}

/** Kiểm tra một vị trí đặt kiện (dùng cho xếp tay). Trả về null nếu hợp lệ, hoặc lý do không hợp lệ */
export function canPlace(b, unit, boxes, C, minSupport) {
  if (b.x < -EPS || b.y < -EPS || b.z < -EPS || b.x + b.l > C.l + EPS || b.y + b.w > C.w + EPS || b.z + b.h > C.h + EPS)
    return 'Vượt ra ngoài container';
  const gp = gapOf(C);
  if (gp && (b.x < gp.front - EPS || b.x + b.l > C.l - gp.door + EPS || b.y < gp.side - EPS || b.y + b.w > C.w - gp.side + EPS || b.z + b.h > C.h - gp.top + EPS))
    return 'Nằm trong khoảng chừa trống của cont';
  if (collides(b, cornerBlocks(C))) return 'Vướng gù / thanh cửa container';
  if (collides(b, boxes)) return 'Chồng lấn kiện khác';
  if (b.z > EPS && unit.floorOnly) return 'Kiện này chỉ được đặt trên sàn';
  if (b.z > EPS && unit.smallOnTop) for (const o of boxes)
    if (Math.abs(o.z + o.h - b.z) <= EPS && Math.min(b.x + b.l, o.x + o.l) - Math.max(b.x, o.x) > EPS && Math.min(b.y + b.w, o.y + o.w) - Math.max(b.y, o.y) > EPS && bigOnSmall(unit, o.unit))
      return `Kiện to / nặng hơn đè lên kiện nhỏ / nhẹ hơn (${o.unit.name || 'kiện dưới'})`;
  if (!supportOf(b, boxes, minSupport, unit)) return 'Không đủ đỡ bên dưới, hoặc kiện dưới không cho xếp chồng / quá tải';
  return null;
}

const STRATEGIES = {
  volume: (a, b) => b.l * b.w * b.h - a.l * a.w * a.h,
  base: (a, b) => b.l * b.w - a.l * a.w || b.h - a.h,
  height: (a, b) => b.h - a.h || b.l * b.w - a.l * a.w,
  longest: (a, b) => Math.max(b.l, b.w, b.h) - Math.max(a.l, a.w, a.h),
  weight: (a, b) => b.weight - a.weight,
};

function expand(items) {
  const units = [];
  items.forEach((it, idx) => {
    const q = Math.max(0, Math.floor(it.qty || 0));
    for (let i = 0; i < q; i++) units.push({ ...it, typeIndex: idx, seq: i + 1 });
  });
  return units;
}

function sortUnits(units, cmp) {
  return [...units].sort((a, b) =>
    (a.dropFirst ? 1 : 0) - (b.dropFirst ? 1 : 0) ||  // kiện đánh dấu "rớt" xếp sau cùng → hết chỗ thì bị bỏ lại trước
    (a.priority || 1) - (b.priority || 1) ||        // ưu tiên nhỏ xếp trước (vào sâu bên trong)
    (b.floorOnly ? 1 : 0) - (a.floorOnly ? 1 : 0) || // kiện chỉ đặt sàn xếp trước
    (b.stackable ? 1 : 0) - (a.stackable ? 1 : 0) ||   // kiện không chịu chồng xếp sau (nằm trên cùng)
    cmp(a, b) || a.typeIndex - b.typeIndex);
}

/** Bộ sinh số ngẫu nhiên có hạt giống (mulberry32) */
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** Một cách thử của Tìm kỹ: thứ tự mặt hàng ngẫu nhiên / gần theo 1 chiến lược / xen kẽ từng nhóm kiện + cách chấm điểm chỗ đặt */
function deepVariant(rnd, types, units) {
  const names = Object.keys(STRATEGIES), kind = Math.floor(rnd() * 3);
  const rank = {};
  if (kind === 0) types.forEach(t => { rank[t] = rnd(); }); // thứ tự mặt hàng ngẫu nhiên
  else { // gần theo 1 chiến lược, xáo nhẹ
    const sc = STRATEGIES[names[Math.floor(rnd() * names.length)]], one = {};
    for (const u of units) if (!one[u.typeIndex]) one[u.typeIndex] = u;
    [...types].sort((a, b) => sc(one[a], one[b])).forEach((t, i) => { rank[t] = i + (rnd() - 0.5) * 2.5; });
  }
  let cmp = (a, b) => rank[a.typeIndex] - rank[b.typeIndex] || a.seq - b.seq;
  if (kind === 2) { // xen kẽ: chia mỗi mặt hàng thành từng nhóm nhỏ rồi trộn các nhóm
    const chunk = 1 + Math.floor(rnd() * 12), key = new Map();
    for (const u of units) key.set(u, Math.floor((u.seq - 1) / chunk) + rank[u.typeIndex] / 100 + rnd() * 0.5);
    cmp = (a, b) => key.get(a) - key.get(b);
  }
  const r = rnd();
  return { cmp, score: r < 0.55 ? 0 : r < 0.8 ? 1 : 2 };
}
/** Số khe hở > 2 cm giữa 2 kiện kề nhau (theo chiều dài / ngang cont) — để so 2 phương án chứa gần bằng nhau */
export function gapCount(B) {
  let n = 0;
  for (const [ax, d, p, q] of [['x', 'l', 'y', 'z'], ['y', 'w', 'x', 'z']]) for (const b of B) {
    let g = Infinity;
    for (const o of B) if (o !== b && o[ax] >= b[ax] + b[d] - EPS && overlap1(b[p], b[p] + b[DIM[p]], o[p], o[p] + o[DIM[p]]) && overlap1(b[q], b[q] + b[DIM[q]], o[q], o[q] + o[DIM[q]])) g = Math.min(g, o[ax] - b[ax] - b[d]);
    if (g > 20 && g < Infinity) n++;
  }
  return n;
}

/**
 * Xếp toàn bộ hàng vào các container.
 * fleet: 1 container (dùng bao nhiêu cũng được) hoặc danh sách [{ spec, qty }] — xếp lần lượt theo thứ tự,
 *        qty = null/0 nghĩa là không giới hạn số lượng loại đó.
 * fixed: các container đang có (xếp tay) [{ spec, boxes }] hoặc [boxes] — giữ nguyên kiện, xếp thêm vào trước.
 */
/**
 * Thứ tự mục tiêu khi chọn giữa các phương án của cả lô hàng:
 *   1. đủ hàng — ít kiện chưa xếp nhất (đủ set: worker.solve lo riêng);  2. ít container nhất;
 *   3. chở nhiều m³ hơn;  4. ít khe hở hơn.
 * Trả về true nếu phương án a tốt hơn b.
 */
export function betterPlan(a, b) {
  if (a.unplaced.length !== b.unplaced.length) return a.unplaced.length < b.unplaced.length;
  if (a.containers.length !== b.containers.length) return a.containers.length < b.containers.length;
  const vol = r => r.containers.reduce((s, c) => s + c.boxes.reduce((t, x) => t + x.l * x.w * x.h, 0), 0);
  const va = vol(a), vb = vol(b);
  if (Math.abs(va - vb) > 1e6) return va > vb; // chênh > 0,001 m³
  const g = r => r.gaps ??= r.containers.reduce((s, c) => s + gapCount(c.boxes), 0);
  return g(a) < g(b);
}
/** Hết số container cho phép (số lượng từng loại cont / số cont tối đa) */
function atLimit(r, fleet, opt) {
  const rows = Array.isArray(fleet) ? fleet : [{ spec: fleet, qty: null }];
  if (r.containers.length >= (opt.maxContainers || 50)) return true;
  return rows.every(x => x.qty > 0) && r.containers.length >= rows.reduce((s, x) => s + x.qty, 0);
}
export function plan(items, fleet, opt = {}, fixed = []) {
  let best;
  if (!opt.deep) best = planCore(items, fleet, opt, fixed);
  else {
    // 🔍 Tìm kỹ: so cả lô hàng giữa phương án thường và phương án tìm kỹ theo thứ tự mục tiêu (betterPlan)
    opt.onProgress?.('Tìm kỹ — đang tính phương án thường để so sánh…');
    const a = planCore(items, fleet, { ...opt, deep: false }, fixed);
    const b = planCore(items, fleet, opt, fixed);
    best = betterPlan(b, a) ? b : a;
    if (best === a) a.strategy = (a.strategy ? a.strategy + ', ' : '') + 'tìm kỹ: phương án thường vẫn tốt nhất';
  }
  // Còn kiện chưa xếp vì đã hết số cont cho phép → thử cách chọn "mỗi cont xếp được nhiều kiện nhất" (mục tiêu 1: đủ hàng)
  if (best.unplaced.length && !opt.stopOnFail && atLimit(best, fleet, opt)) {
    opt.onProgress?.('Còn kiện chưa xếp — thử phương án ưu tiên đủ số kiện…');
    const c = planCore(items, fleet, { ...opt, deep: false, pick: 'count' }, fixed);
    if (betterPlan(c, best)) { c.strategy = (c.strategy ? c.strategy + ', ' : '') + 'ưu tiên đủ số kiện'; best = c; }
  }
  return best;
}
function planCore(items, fleet, opt = {}, fixed = []) {
  const o = { minSupport: 0.75, maxContainers: 50, strategy: 'auto', corners: true, ...opt };
  const rows = Array.isArray(fleet) ? fleet : [{ spec: fleet, qty: null }];
  const usedQty = rows.map(() => 0);
  const nextSpec = () => {
    for (let k = 0; k < rows.length; k++) if (!(rows[k].qty > 0) || usedQty[k] < rows[k].qty) { usedQty[k]++; return rows[k].spec; }
    return null;
  };
  // Kiện đã xếp tay (giữ nguyên vị trí) — trừ khỏi danh sách cần xếp; container đang có tính vào số lượng của loại tương ứng
  const placed = {};
  const fixedConts = fixed.map(f => {
    const list = Array.isArray(f) ? f : f.boxes;
    let spec = Array.isArray(f) ? null : f.spec;
    if (spec) { const k = rows.findIndex((r, i) => r.spec.id === spec.id && (!(r.qty > 0) || usedQty[i] < r.qty)); if (k >= 0) usedQty[k]++; }
    else spec = nextSpec() || rows[0].spec;
    return { spec, boxes: list.map(b => {
      placed[b.t] = (placed[b.t] || 0) + 1;
      return { x: b.x, y: b.y, z: b.z, l: b.l, w: b.w, h: b.h, step: b.step, unit: { ...items[b.t], typeIndex: b.t }, loadOn: 0 };
    }) };
  });
  const all = expand(items).filter(u => !(placed[u.typeIndex] > 0 && placed[u.typeIndex]--));
  const names = o.strategy === 'auto' ? Object.keys(STRATEGIES) : [o.strategy];
  const volOf = r => r.boxes.reduce((t, b) => t + b.l * b.w * b.h, 0);
  // pick 'count': mỗi cont chọn phương án nhiều kiện nhất (rồi mới tới m³); mặc định: nhiều m³ nhất (đầy cont → ít cont)
  const keyOf = o.pick === 'count' ? r => r.boxes.length * 1e12 + volOf(r) : volOf;
  const maxC = Math.max(o.maxContainers, fixedConts.length);
  // Mỗi container: thử mọi chiến lược trên phần hàng còn lại, chọn phương án xếp được nhiều thể tích nhất
  let remaining = all;
  const containers = [];
  const used = [];
  let emptyStreak = 0;
  const deepStart = Date.now(); let deepUsed = 0;
  const deepLeft = () => (o.deepTotal || 30000) - (Date.now() - deepStart);
  for (let idx = 0; (remaining.length || idx < fixedConts.length) && containers.length < maxC; idx++) {
    const fx = fixedConts[idx];
    const spec = fx ? fx.spec : nextSpec();
    if (!spec) break; // hết số lượng cont cho phép
    const init = fx ? fx.boxes : [];
    if (!remaining.length) { containers.push({ boxes: init, left: [], spec }); continue; }
    let best = null, bestName = null;
    // Dồn kiện sát lại (như khi đóng hàng thật) rồi xếp tiếp phần hàng còn lại vào chỗ vừa trống ra.
    // Không dồn container có kiện xếp tay (giữ nguyên vị trí người dùng đã đặt).
    const doCompact = !init.length && o.compact !== false;
    const tighten = (r, cmp, oo = o) => {
      let moved = 0;
      for (let k = 0; k < 4 && r.boxes.length; k++) {
        let moves = compact(r.boxes, spec, oo);
        const re = reinsert(r.boxes, spec, oo); // nhấc kiện trên cùng đặt vào hốc sâu hơn → dồn lại lần nữa
        if (re) moves += re + compact(r.boxes, spec, oo);
        // hạ kiện trên cùng xuống hốc thấp hơn → dồn lại; nhiều khe hở hơn thì hoàn lại vị trí cũ
        const g0 = gapCount(r.boxes), snap = r.boxes.map(b => [b.x, b.y, b.z, b.l, b.w, b.h]);
        const dn = dropDown(r.boxes, spec, oo);
        if (dn) {
          const m2 = compact(r.boxes, spec, oo);
          if (gapCount(r.boxes) > g0) { r.boxes.forEach((b, i) => { [b.x, b.y, b.z, b.l, b.w, b.h] = snap[i]; }); computeLoads(r.boxes); }
          else moves += dn + m2;
        }
        moved += moves;
        if (!r.left.length || !moves) break;
        const r2 = packOne(sortUnits(r.left, cmp), spec, oo, r.boxes);
        if (r2.boxes.length <= r.boxes.length) break;
        r = r2;
      }
      if (moved) r.boxes = sequence(r.boxes);
      return r;
    };
    const cands = [];
    for (const name of names) {
      const r = packOne(sortUnits(remaining, STRATEGIES[name]), spec, o, init);
      cands.push({ r, cmp: STRATEGIES[name], oo: o, name });
    }
    // 🔍 Tìm kỹ: trong thời gian cho phép, thử thêm nhiều thứ tự kiện / cách chấm điểm chỗ đặt (ngẫu nhiên có hạt giống cố định
    // → cùng dữ liệu cho cùng kết quả), giữ vài phương án chứa nhiều nhất để dồn kiện rồi chọn
    // cont đã chứa hết phần hàng còn lại thì không cần tìm thêm
    if (o.deep && !init.length && deepLeft() > 0 && cands.every(c => c.r.left.length)) {
      const rnd = rng(9173 + idx * 7919), types = [...new Set(remaining.map(u => u.typeIndex))];
      const until = Date.now() + Math.min(o.deepMs || 8000, deepLeft());
      let tries = 0;
      while (Date.now() < until && tries < (o.deepMax || 2000)) {
        tries++;
        const v = deepVariant(rnd, types, remaining);
        const oo = v.score ? { ...o, score: v.score } : o;
        cands.push({ r: packOne(sortUnits(remaining, v.cmp), spec, oo, init), cmp: v.cmp, oo, name: 'tìm kỹ' });
        if (o.onProgress && tries % 10 === 0) o.onProgress(`Tìm kỹ — cont #${containers.length + 1}: đã thử ${tries + names.length} phương án`);
      }
      deepUsed += tries;
    }
    // phương án tốt nhất của cách thường (5 chiến lược) luôn được đem dồn + so → Tìm kỹ không bao giờ kém hơn cách thường
    const base = cands.slice(0, names.length).reduce((m, c) => keyOf(c.r) > keyOf(m.r) ? c : m);
    cands.sort((a, b) => keyOf(b.r) - keyOf(a.r));
    if (doCompact) {
      // dồn kiện cho vài phương án đứng đầu (khác nhau), chọn chứa nhiều nhất; gần bằng nhau (±0,5%) thì chọn ít khe hở hơn
      const top = [base];
      for (const c of cands) { if (top.length >= (o.deep ? 4 : 1)) break; if (!top.some(t => Math.abs(volOf(t.r) - volOf(c.r)) < 1 && t.r.boxes.length === c.r.boxes.length)) top.push(c); }
      let pick = null;
      for (const c of top) {
        if (o.onProgress && o.deep) o.onProgress(`Tìm kỹ — cont #${containers.length + 1}: dồn kiện phương án ${top.indexOf(c) + 1}/${top.length}`);
        const r = tighten(c.r, c.cmp, c.oo), v = volOf(r);
        const tol = o.deep ? 0.005 : 0.002;
        if (o.pick === 'count' && pick && r.boxes.length !== pick.r.boxes.length) { if (r.boxes.length > pick.r.boxes.length) pick = { r, v, name: c.name }; continue; }
        if (!pick || v > pick.v * (1 + tol) || (v > pick.v * (1 - tol) && (pick.g ??= gapCount(pick.r.boxes)) > gapCount(r.boxes))) pick = { r, v, name: c.name };
      }
      best = pick.r; bestName = pick.name;
    } else { best = cands[0].r; bestName = cands[0].name; }
    best.spec = spec;
    if (!best.boxes.length) {
      // loại cont này không chứa được kiện nào còn lại — thử loại kế tiếp (tối đa vài lần để tránh lặp vô hạn)
      if (++emptyStreak > rows.length + 1) break;
      continue;
    }
    emptyStreak = 0;
    containers.push(best);
    if (best.boxes.length > init.length) used.push(bestName);
    remaining = best.left;
  }
  if (deepUsed) used.push(`đã thử ${deepUsed + names.length * containers.length} phương án`);
  return { strategy: [...new Set(used)].join(', '), containers, unplaced: remaining, container: rows[0].spec, totalUnits: expand(items).length };
}

/**
 * Gom kiện lên pallet (giai đoạn 1 của "xếp pallet rồi vào cont").
 * P = { l, w, h (dày pallet), weight (kg pallet), maxH (cao tối đa cả pallet), kg (tải tối đa trên pallet) }
 * Trả về { pallets: [boxes đã xếp trên từng pallet (toạ độ trên mặt pallet)], loose: [kiện không vừa pallet → xếp rời] }
 */
export function palletize(items, P, opt = {}) {
  const o = { minSupport: 0.75, ...opt, layer: true, perCap: true };
  const spec = { l: +P.l, w: +P.w, h: Math.max(1, +P.maxH - +P.h), maxWeight: +P.kg > 0 ? +P.kg : Infinity };
  const fits = u => u.weight <= spec.maxWeight && orientations(u).some(([l, w, h]) => l <= spec.l + EPS && w <= spec.w + EPS && h <= spec.h + EPS);
  const loose = [];
  let rem = expand(items).filter(u => fits(u) || (loose.push(u), false));
  const volOf = r => r.boxes.reduce((t, b) => t + b.l * b.w * b.h, 0);
  const pallets = [];
  const topOf = bx => bx.reduce((m, b) => Math.max(m, b.z + b.h), 0);
  // Số pallet cố định (cột "Số pallet" của nhóm): chia đều kiện cho đúng N pallet; không đủ chỗ → xếp rời (đánh dấu over)
  const N = Math.floor(+P.count || 0);
  if (N > 0 && rem.length) {
    const all = rem.slice().sort((a, b) => a.typeIndex - b.typeIndex || a.seq - b.seq);
    const buckets = Array.from({ length: N }, () => []);
    all.forEach((u, i) => buckets[i % N].push(u));
    let left = [];
    for (const bk of buckets) {
      let best = null;
      for (const name of Object.keys(STRATEGIES)) {
        const r = packOne(sortUnits(bk, STRATEGIES[name]), spec, o, []);
        if (!best || r.left.length < best.left.length || (r.left.length === best.left.length && topOf(r.boxes) < topOf(best.boxes))) best = r;
      }
      pallets.push(best.boxes); left.push(...best.left);
    }
    // phần chưa vừa: thử nhét thêm vào các pallet còn chỗ
    for (let i = 0; i < N && left.length; i++) {
      let best = null;
      for (const name of Object.keys(STRATEGIES)) {
        const r = packOne(sortUnits(left, STRATEGIES[name]), spec, o, pallets[i]);
        if (!best || r.left.length < best.left.length) best = r;
      }
      pallets[i] = best.boxes; left = best.left;
    }
    loose.push(...left.map(u => ({ ...u, over: true })));
    return { pallets: pallets.filter(p => p.length), loose };
  }
  while (rem.length && pallets.length < 2000) {
    let best = null;
    for (const name of Object.keys(STRATEGIES)) {
      const r = packOne(sortUnits(rem, STRATEGIES[name]), spec, o, []);
      if (!best || volOf(r) > volOf(best)) best = r;
    }
    if (!best.boxes.length) { loose.push(...rem); break; }
    pallets.push(best.boxes);
    rem = best.left;
  }
  // Chia đều: giữ nguyên số pallet, chia lại kiện xoay vòng (theo từng loại) để các pallet nhận số kiện gần bằng nhau.
  // Pallet nào không xếp vừa phần được chia → giữ cách gom ban đầu (đầy pallet trước).
  if (P.even !== false && pallets.length > 1) {
    const n = pallets.length, all = pallets.flat().map(b => b.unit).sort((a, b) => a.typeIndex - b.typeIndex || a.seq - b.seq);
    const buckets = Array.from({ length: n }, () => []);
    all.forEach((u, i) => buckets[i % n].push(u));
    const even = [];
    for (const bk of buckets) {
      let ok = null;
      for (const name of Object.keys(STRATEGIES)) {
        const r = packOne(sortUnits(bk, STRATEGIES[name]), spec, o, []);
        if (!r.left.length && (!ok || r.boxes.reduce((m, b) => Math.max(m, b.z + b.h), 0) < ok.reduce((m, b) => Math.max(m, b.z + b.h), 0))) ok = r.boxes;
      }
      if (!ok) break;
      even.push(ok);
    }
    if (even.length === n) return { pallets: even, loose };
  }
  return { pallets, loose };
}

/** Thống kê cho 1 container */
export function stats(c, C) {
  const vol = c.boxes.reduce((t, b) => t + b.l * b.w * b.h, 0);
  const weight = c.boxes.reduce((t, b) => t + b.unit.weight, 0);
  let cx = 0, cy = 0, cz = 0;
  for (const b of c.boxes) {
    cx += (b.x + b.l / 2) * b.unit.weight;
    cy += (b.y + b.w / 2) * b.unit.weight;
    cz += (b.z + b.h / 2) * b.unit.weight;
  }
  const len = c.boxes.reduce((m, b) => Math.max(m, b.x + b.l), 0);
  return {
    count: c.boxes.length,
    volume: vol / 1e9,
    volPct: vol / (C.l * C.w * C.h) * 100,
    weight,
    wPct: C.maxWeight ? weight / C.maxWeight * 100 : 0,
    cog: weight ? { x: cx / weight, y: cy / weight, z: cz / weight } : null,
    usedLength: len,
  };
}
