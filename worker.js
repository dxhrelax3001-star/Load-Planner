import { plan, palletize } from './packer.js';

const PAL_COLOR = '#b08350';

self.onmessage = e => {
  const { items, container, fleet, opt, fixed } = e.data;
  try {
    self.postMessage(solve(items, container, fleet, opt, fixed || []));
  } catch (err) {
    self.postMessage({ ok: false, error: String(err && err.stack || err) });
  }
};

/** Một lần xếp với danh sách kiện `its` (có / không pallet) → kết quả gửi về giao diện */
function runOnce(its, container, fleet, opt, fixed) {
  if (opt.pallet && !(fixed && fixed.length)) return planWithPallets(its, fleet || container, opt);
  const r = plan(its, fleet || container, opt, fixed || []);
  // Bỏ tham chiếu vòng / dữ liệu thừa trước khi gửi về
  const containers = r.containers.map(c => ({
    spec: c.spec,
    boxes: c.boxes.map(b => ({ x: b.x, y: b.y, z: b.z, l: b.l, w: b.w, h: b.h, step: b.step, t: b.unit.typeIndex, loadOn: b.loadOn })),
  }));
  const unplaced = {};
  r.unplaced.forEach(u => { unplaced[u.typeIndex] = (unplaced[u.typeIndex] || 0) + 1; });
  return { ok: true, strategy: r.strategy, containers, unplaced, totalUnits: r.totalUnits };
}

/** Kiện theo set (cùng tên set, mỗi loại có SL/set = `per`): chỉ xếp TRỌN SET, tức số kiện từng loại trong cont luôn theo đúng tỉ lệ SL/set.
 *  Xếp thử → đếm số set trọn vẹn xếp được → xếp lại chỉ với số set đó (phần kiện lẻ bị bỏ lại) → thử tăng thêm set nếu còn chỗ. */
function solve(items, container, fleet, opt, fixed) {
  const groups = new Map();
  items.forEach((it, t) => { const k = String(it.set || '').trim(); if (k && (+it.qty || 0) > 0) { if (!groups.has(k)) groups.set(k, []); groups.get(k).push(t); } });
  const per = t => Math.max(1, Math.floor(+items[t].per || 1));
  if (!groups.size) return runOnce(items, container, fleet, opt, fixed);

  const placedOf = r => { const c = {}; r.containers.forEach(ct => ct.boxes.forEach(b => { if (b.t < items.length) c[b.t] = (c[b.t] || 0) + 1; })); return c; };
  const fullSets = (c, ts) => Math.min(...ts.map(t => Math.floor((c[t] || 0) / per(t))));
  const want = new Map([...groups].map(([k, ts]) => [k, Math.min(...ts.map(t => Math.floor(items[t].qty / per(t))))]));
  const build = tgt => items.map((it, t) => {
    const k = String(it.set || '').trim();
    return k && tgt.has(k) ? { ...it, qty: per(t) * tgt.get(k) } : it;
  });
  const ok = (r, tgt) => [...groups].every(([k, ts]) => fullSets(placedOf(r), ts) >= tgt.get(k));
  let tgt = new Map(want), r = runOnce(items, container, fleet, opt, fixed), guard = 0;
  // 1) hạ số set xuống mức xếp trọn được
  while (!ok(r, tgt) && guard++ < 30) {
    const c = placedOf(r);
    for (const [k, ts] of groups) tgt.set(k, Math.min(tgt.get(k), fullSets(c, ts)));
    r = runOnce(build(tgt), container, fleet, opt, fixed);
    if (!ok(r, tgt)) for (const [k, ts] of groups) if (fullSets(placedOf(r), ts) < tgt.get(k)) tgt.set(k, Math.max(0, tgt.get(k) - 1));
  }
  // 2) còn chỗ thì tăng số set bằng tìm nhị phân giữa mức đã xếp được và số set yêu cầu
  for (const [k] of groups) {
    let lo = tgt.get(k), hi = want.get(k);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2), t2 = new Map(tgt); t2.set(k, mid);
      const r2 = runOnce(build(t2), container, fleet, opt, fixed);
      if (ok(r2, t2)) { lo = mid; tgt = t2; r = r2; } else hi = mid - 1;
    }
  }
  // Kiện đã đặt đúng theo set; phần SL lẻ / set không xếp trọn được tính là chưa xếp
  const c = placedOf(r), unplaced = { ...r.unplaced };
  for (const ts of groups.values()) ts.forEach(t => { const u = Math.max(0, items[t].qty - (c[t] || 0)); if (u) unplaced[t] = u; else delete unplaced[t]; });
  const runQty = build(tgt).reduce((s, it) => s + (+it.qty || 0), 0), allQty = items.reduce((s, it) => s + (+it.qty || 0), 0);
  return { ...r, unplaced, totalUnits: r.totalUnits + (allQty - runQty),
    setInfo: [...groups.keys()].map(k => ({ set: k, got: tgt.get(k), want: want.get(k) })) };
}

/** Giai đoạn 1: gom kiện lên pallet · Giai đoạn 2: xếp pallet (coi như 1 khối) + kiện rời vào cont,
 *  rồi bung từng pallet thành tấm pallet + các kiện trên nó để hiển thị / xếp tay / xuất báo cáo như bình thường. */
function planWithPallets(items, fleet, opt) {
  const P = opt.pallet;
  // Gom theo nhóm pallet (A, B, C…): kiện khác nhóm không bao giờ chung 1 pallet; noPallet = xếp rời
  const grpOf = it => String(it.palGroup || 'A');
  const keys = [...new Set(items.filter(it => !it.noPallet && it.qty > 0).map(grpOf))].sort();
  const pallets = [], palGrp = [], loose = [];
  for (const g of keys) {
    const r = palletize(items.map(it => (!it.noPallet && grpOf(it) === g) ? it : { ...it, qty: 0 }), P, opt);
    for (const bx of r.pallets) { pallets.push(bx); palGrp.push(g); }
    loose.push(...r.loose);
  }
  items.forEach((it, t) => { if (it.noPallet) for (let i = 0; i < Math.max(0, Math.floor(it.qty || 0)); i++) loose.push({ ...it, typeIndex: t, seq: i + 1 }); });
  const pt = items.length; // chỉ số loại "Pallet" thêm vào cuối danh sách kiện
  const looseN = items.map(() => 0); loose.forEach(u => looseN[u.typeIndex]++);
  const V = [
    ...pallets.map((bx, i) => {
      const top = bx.reduce((m, b) => Math.max(m, b.z + b.h), 0);
      return { name: 'Pallet ' + (i + 1) + ' (' + palGrp[i] + ')', l: +P.l, w: +P.w, h: +P.h + top, qty: 1, rotate: 'upright',
        weight: +P.weight + bx.reduce((s, b) => s + b.unit.weight, 0),
        stackable: !!P.stack && bx.every(b => b.unit.stackable), maxLoad: 0, floorOnly: !P.stack,
        priority: Math.min(...bx.map(b => b.unit.priority || 1)), _pal: i };
    }),
    ...items.map((it, t) => ({ ...it, qty: looseN[t], _t: t })),
  ];
  const r = plan(V, fleet, opt, []);
  const containers = r.containers.map(c => {
    const out = [];
    for (const b of c.boxes) {
      const u = b.unit;
      if (u._pal == null) { out.push({ x: b.x, y: b.y, z: b.z, l: b.l, w: b.w, h: b.h, t: u._t }); continue; }
      const rot = Math.abs(b.l - +P.l) > 0.5; // pallet bị xoay 90° trong cont
      out.push({ x: b.x, y: b.y, z: b.z, l: b.l, w: b.w, h: +P.h, t: pt, pal: u._pal + 1 });
      for (const q of pallets[u._pal]) {
        const lx = rot ? q.y : q.x, ly = rot ? +P.l - (q.x + q.l) : q.y;
        out.push({ x: b.x + lx, y: b.y + ly, z: b.z + +P.h + q.z, l: rot ? q.w : q.l, w: rot ? q.l : q.w, h: q.h, t: q.unit.typeIndex, pal: u._pal + 1 });
      }
    }
    out.forEach((b, i) => { b.step = i + 1; b.loadOn = 0; });
    return { spec: c.spec, boxes: out };
  });
  const unplaced = {};
  for (const u of r.unplaced) {
    if (u._pal == null) unplaced[u._t] = (unplaced[u._t] || 0) + 1;
    else { unplaced[pt] = (unplaced[pt] || 0) + 1; for (const q of pallets[u._pal]) unplaced[q.unit.typeIndex] = (unplaced[q.unit.typeIndex] || 0) + 1; }
  }
  const palItem = { name: `Pallet ${P.l}×${P.w}`, l: +P.l, w: +P.w, h: +P.h, weight: +P.weight, qty: pallets.length, rotate: 'upright',
    stackable: true, maxLoad: 0, floorOnly: false, priority: 1, color: PAL_COLOR, pallet: true };
  const palInfo = pallets.map((bx, i) => ({ no: i + 1, grp: palGrp[i], n: bx.length, h: +P.h + bx.reduce((m, b) => Math.max(m, b.z + b.h), 0),
    kg: +P.weight + bx.reduce((s, b) => s + b.unit.weight, 0), vol: bx.reduce((s, b) => s + b.l * b.w * b.h, 0) }));
  const totalUnits = items.reduce((s, it) => s + (it.qty || 0), 0) + pallets.length;
  return { ok: true, strategy: r.strategy, containers, unplaced, totalUnits, extraItems: pallets.length ? [palItem] : [], palInfo, looseCount: loose.length,
    looseChosen: loose.filter(u => u.noPallet).length };
}
