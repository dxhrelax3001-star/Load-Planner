import { plan, palletize, orientations, gapOf } from './packer.js';

const PAL_COLOR = '#b08350';

self.onmessage = e => {
  const { items, container, fleet, opt, fixed, mode, pallets } = e.data;
  if (opt) opt.onProgress = msg => self.postMessage({ progress: msg }); // Tìm kỹ: báo tiến độ về giao diện
  try {
    if (mode === 'palApply') return self.postMessage(planFromPallets(items, fleet || container, opt, pallets));
    if (mode === 'palFill') return self.postMessage(fillPallets(items, opt, pallets));
    if (mode === 'capacity') return self.postMessage(capacity(items, opt, e.data.conts, e.data.cap));
    self.postMessage(solve(items, container, fleet, opt, fixed || []));
  } catch (err) {
    self.postMessage({ ok: false, error: String(err && err.stack || err) });
  }
};

/** Đã xếp hết hàng: với từng container, mỗi mặt hàng (tính riêng, không cộng dồn) còn xếp thêm được bao nhiêu kiện
 *  vào chỗ trống, giữ nguyên các kiện đang có. conts = [{ spec, boxes: [{ x, y, z, l, w, h, t }] }]
 *  Trả về { ok, caps: [[{ t, n, more }]] } — more = đạt giới hạn tính (cap) nên có thể còn nhiều hơn */
function capacity(items, opt, conts, cap = 999) {
  const types = items.map((it, t) => t).filter(t => !items[t].pallet && (+items[t].qty || 0) > 0 && items[t].l > 0 && items[t].w > 0 && items[t].h > 0);
  const caps = conts.map(c => {
    const C = c.spec, cnt = items.map(() => 0);
    let kg = 0, vol = 0;
    for (const b of c.boxes) { cnt[b.t]++; kg += +items[b.t]?.weight || 0; vol += b.l * b.w * b.h; }
    const gp = gapOf(C) || { front: 0, side: 0, door: 0, top: 0 };
    const freeVol = (C.l - gp.front - gp.door) * (C.w - 2 * gp.side) * (C.h - gp.top) - vol;
    const freeKg = (C.maxWeight || C.kg || Infinity) - kg;
    const out = [];
    for (const t of types) {
      const it = items[t], wt = +it.weight || 0;
      const ub = Math.min(cap, Math.floor(freeVol / (it.l * it.w * it.h) + 1e-9), wt > 0 ? Math.floor(freeKg / wt + 1e-9) : cap);
      if (!(ub >= 1)) continue;
      const its = items.map((x, k) => ({ ...x, qty: cnt[k] + (k === t ? ub : 0) }));
      const r = plan(its, [{ spec: C, qty: null }], { ...opt, pallet: null, strategy: 'volume', maxContainers: 1, stopOnFail: true }, [{ spec: C, boxes: c.boxes }]);
      const n = (r.containers[0]?.boxes || []).filter(b => b.unit.typeIndex === t).length - cnt[t];
      if (n > 0) out.push({ t, n, more: n >= cap });
    }
    return out.sort((a, b) => b.n - a.n);
  });
  return { ok: true, caps };
}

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
  const opt0 = opt; opt = { ...opt, compact: false, deep: false }; // dò số set: chưa dồn kiện / chưa tìm kỹ (nhanh); làm ở lần xếp cuối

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
  if (opt0.compact !== false || opt0.deep) { const rc = runOnce(build(tgt), container, fleet, opt0, fixed); if (ok(rc, tgt)) r = rc; }
  // Kiện đã đặt đúng theo set; phần SL lẻ / set không xếp trọn được tính là chưa xếp
  const c = placedOf(r), unplaced = { ...r.unplaced };
  for (const ts of groups.values()) ts.forEach(t => { const u = Math.max(0, items[t].qty - (c[t] || 0)); if (u) unplaced[t] = u; else delete unplaced[t]; });
  const runQty = build(tgt).reduce((s, it) => s + (+it.qty || 0), 0), allQty = items.reduce((s, it) => s + (+it.qty || 0), 0);
  return { ...r, unplaced, totalUnits: r.totalUnits + (allQty - runQty),
    setInfo: [...groups.keys()].map(k => ({ set: k, got: tgt.get(k), want: want.get(k) })) };
}

/** Cỡ pallet của nhóm g: thông số chung, ô nào của nhóm có nhập (> 0) thì dùng giá trị riêng */
const specG = (P, g) => { const o = (P.groups || {})[g] || {}, r = { ...P, count: 0 }; for (const k of ['l', 'w', 'h', 'weight', 'maxH', 'count']) if (+o[k] > 0) r[k] = +o[k]; return r; };
const grpOf = it => String(it.palGroup || 'A');

/** Giai đoạn 1: gom kiện lên pallet · Giai đoạn 2: xếp pallet (coi như 1 khối) + kiện rời vào cont,
 *  rồi bung từng pallet thành tấm pallet + các kiện trên nó để hiển thị / xếp tay / xuất báo cáo như bình thường. */
function planWithPallets(items, fleet, opt) {
  const P = opt.pallet;
  // Gom theo nhóm pallet (A, B, C…): kiện khác nhóm không bao giờ chung 1 pallet; noPallet = xếp rời
  const keys = [...new Set(items.filter(it => !it.noPallet && it.qty > 0).map(grpOf))].sort();
  const pallets = [], palGrp = [], palSpec = [], loose = [];
  for (const g of keys) {
    let S = specG(P, g);
    if (P.auto !== false) S = growSpec(S, items.filter(it => !it.noPallet && grpOf(it) === g), fleet);
    const r = palletize(items.map(it => (!it.noPallet && grpOf(it) === g) ? it : { ...it, qty: 0 }), S, opt);
    for (const bx of r.pallets) { pallets.push(bx); palGrp.push(g); palSpec.push(S); }
    loose.push(...r.loose);
  }
  items.forEach((it, t) => { if (it.noPallet) for (let i = 0; i < Math.max(0, Math.floor(it.qty || 0)); i++) loose.push({ ...it, typeIndex: t, seq: i + 1 }); });
  return loadPallets(items, fleet, opt, pallets, palGrp, palSpec, loose);
}

/** Pallet xếp tay (giao diện "Xếp tay pallet") → xếp các pallet + kiện còn lại (xếp rời) vào cont.
 *  pals = [{ grp, spec: { l, w, h, weight, maxH, kg }, boxes: [{ x, y, z, l, w, h, t }] }] */
function planFromPallets(items, fleet, opt, pals) {
  const on = items.map(() => 0), pallets = [], palGrp = [], palSpec = [];
  for (const p of pals) {
    if (!p.boxes.length) continue;
    pallets.push(p.boxes.map(b => { on[b.t]++; return { x: b.x, y: b.y, z: b.z, l: b.l, w: b.w, h: b.h, unit: { ...items[b.t], typeIndex: b.t } }; }));
    palGrp.push(p.grp || 'A'); palSpec.push({ ...opt.pallet, ...p.spec });
  }
  const loose = [];
  items.forEach((it, t) => { for (let i = on[t]; i < Math.max(0, Math.floor(it.qty || 0)); i++) loose.push({ ...it, typeIndex: t, seq: i + 1 }); });
  return loadPallets(items, fleet, opt, pallets, palGrp, palSpec, loose);
}

/** Xếp tay pallet: máy gom phần kiện còn lại lên các pallet đang có (lấp chỗ trống, đúng nhóm) rồi thêm pallet mới nếu cần.
 *  pals như planFromPallets; trả về { ok, pallets: [{ grp, boxes }] } */
function fillPallets(items, opt, pals) {
  const P = opt.pallet, on = items.map(() => 0);
  pals.forEach(p => p.boxes.forEach(b => on[b.t]++));
  const rem = items.map((it, t) => Math.max(0, Math.floor(it.qty || 0)) - on[t]);
  const keys = [...new Set([...pals.map(p => p.grp || 'A'), ...items.filter((it, t) => !it.noPallet && rem[t] > 0).map(grpOf)])].sort();
  const out = pals.map(p => ({ grp: p.grp || 'A', boxes: p.boxes }));
  for (const g of keys) {
    const idx = pals.map((p, i) => (p.grp || 'A') === g ? i : -1).filter(i => i >= 0);
    const fixed = idx.map(i => pals[i]);
    const cnt = items.map(() => 0); fixed.forEach(p => p.boxes.forEach(b => cnt[b.t]++));
    const its = items.map((it, t) => ({ ...it, qty: cnt[t] + (!it.noPallet && grpOf(it) === g ? Math.max(0, rem[t]) : 0) }));
    if (!its.some((it, t) => it.qty > cnt[t])) continue;
    const S = specG(P, g), spec = { id: 'pal:' + g, l: +S.l, w: +S.w, h: Math.max(1, +S.maxH - +S.h), maxWeight: +S.kg > 0 ? +S.kg : Infinity, kg: +S.kg || 0 };
    const r = plan(its, [{ spec, qty: null }], { ...opt, corners: false, layer: true, perCap: true, maxContainers: 2000 }, fixed.map(p => ({ spec, boxes: p.boxes })));
    r.containers.forEach((c, k) => {
      const boxes = c.boxes.map(b => ({ x: b.x, y: b.y, z: b.z, l: b.l, w: b.w, h: b.h, t: b.unit.typeIndex }));
      if (k < idx.length) out[idx[k]].boxes = boxes; else if (boxes.length) out.push({ grp: g, boxes });
    });
  }
  return { ok: true, pallets: out };
}

/** Tự chỉnh cỡ pallet — bước 1: kiện to hơn mặt pallet → nới pallet cho vừa kiện (không vượt lòng cont) thay vì xếp rời */
function growSpec(S, its, fleet) {
  const fl = (Array.isArray(fleet) ? fleet : [fleet]).map(f => f && (f.spec || f)).filter(Boolean);
  const maxL = Math.max(...fl.map(c => +c.l || 0)), maxW = Math.max(...fl.map(c => +c.w || 0));
  const hMax = +S.maxH - +S.h, kg = +S.kg > 0 ? +S.kg : Infinity;
  let L = +S.l, W = +S.w;
  for (const it of its) {
    if (!(+it.qty > 0) || +it.weight > kg) continue;
    let best = null;
    for (const [a, b, h] of orientations(it)) {
      if (h > hMax + 0.5) continue;
      for (const [x, y] of [[a, b], [b, a]]) {
        const nl = Math.max(L, x), nw = Math.max(W, y);
        if (Math.max(nl, nw) > maxL || Math.min(nl, nw) > maxW) continue;
        if (!best || nl * nw < best[0] * best[1]) best = [nl, nw];
      }
    }
    if (best) [L, W] = best;
  }
  return L === +S.l && W === +S.w ? S : { ...S, l: L, w: W };
}

/** Tự chỉnh cỡ pallet — bước 2: thu mặt pallet vừa khít phần hàng (làm tròn lên 10 mm), các pallet cùng nhóm cùng cỡ.
 *  Đưa hàng về góc (0,0), xoay sao cho chiều dài ≥ chiều rộng. Trả về palSpec mới + danh sách thay đổi để báo người dùng. */
function trimPallets(pallets, palGrp, palSpec, orig) {
  const ceil10 = v => Math.ceil(v / 10 - 1e-6) * 10;
  const dims = pallets.map((bx, i) => {
    const x0 = Math.min(...bx.map(b => b.x)), y0 = Math.min(...bx.map(b => b.y));
    let nb = bx.map(b => ({ ...b, x: b.x - x0, y: b.y - y0 }));
    let L = Math.max(...nb.map(b => b.x + b.l)), W = Math.max(...nb.map(b => b.y + b.w));
    if (W > L + 0.5) { nb = nb.map(b => ({ ...b, x: b.y, y: b.x, l: b.w, w: b.l })); [L, W] = [W, L]; }
    pallets[i] = nb;
    return [L, W];
  });
  const key = i => palGrp[i] + '|' + palSpec[i].l + '×' + palSpec[i].w;
  const size = {};
  dims.forEach(([L, W], i) => { const k = key(i), s = size[k] || (size[k] = [0, 0]); s[0] = Math.max(s[0], L); s[1] = Math.max(s[1], W); });
  const changes = new Map();
  const out = palSpec.map((S, i) => {
    const [L, W] = size[key(i)], l = Math.max(ceil10(L), ceil10(W)), w = Math.min(ceil10(L), ceil10(W));
    const o = orig ? orig[i] : S;
    if (l !== +o.l || w !== +o.w) changes.set(palGrp[i] + o.l + o.w, { grp: palGrp[i], from: `${+o.l}×${+o.w}`, to: `${l}×${w}` });
    return { ...S, l, w };
  });
  return { palSpec: out, changes: [...changes.values()] };
}

function loadPallets(items, fleet, opt, pallets, palGrp, palSpec, loose) {
  const P = opt.pallet;
  let palAuto = null;
  if (P.auto !== false && pallets.length) {
    const t = trimPallets(pallets, palGrp, palSpec, palGrp.map((g, i) => palSpec[i]._orig || specG(P, g)));
    palSpec = t.palSpec; palAuto = t.changes;
  }
  // Cho chồng theo nhóm: 'all' = mọi pallet / kiện rời được đặt lên · 'same' = chỉ pallet cùng nhóm · 'no' = không · trống = theo ô chung
  const stk = g => { const v = (P.groups || {})[g]?.stack; return v === 'all' || v === 'same' || v === 'no' ? v : (P.stack ? 'all' : 'no'); };
  const grps = [...new Set(palGrp)];
  const canTop = g => grps.some(h => stk(h) === 'all' || (stk(h) === 'same' && h === g));
  // Mỗi cỡ pallet khác nhau = 1 dòng "Pallet …" thêm vào cuối danh sách kiện
  const sizeKey = S => `${+S.l}×${+S.w}×${+S.h}×${+S.weight}`;
  const palTypes = [], palT = palSpec.map(S => {
    const k = sizeKey(S); let t = palTypes.findIndex(p => p.k === k);
    if (t < 0) { t = palTypes.length; palTypes.push({ k, S, qty: 0, grps: new Set() }); }
    palTypes[t].qty++; return t;
  });
  palGrp.forEach((g, i) => palTypes[palT[i]].grps.add(g));
  const looseN = items.map(() => 0); loose.forEach(u => looseN[u.typeIndex]++);
  const V = [
    ...pallets.map((bx, i) => {
      const S = palSpec[i], top = bx.reduce((m, b) => Math.max(m, b.z + b.h), 0);
      return { name: 'Pallet ' + (i + 1) + ' (' + palGrp[i] + ')', l: +S.l, w: +S.w, h: +S.h + top, qty: 1, rotate: 'upright',
        weight: +S.weight + bx.reduce((s, b) => s + b.unit.weight, 0),
        stackable: stk(palGrp[i]) !== 'no' && bx.every(b => b.unit.stackable), maxLoad: 0, floorOnly: !canTop(palGrp[i]),
        stackGroup: palGrp[i], acceptOnly: stk(palGrp[i]) === 'same' ? palGrp[i] : null,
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
      const S = palSpec[u._pal], rot = Math.abs(b.l - +S.l) > 0.5; // pallet bị xoay 90° trong cont
      out.push({ x: b.x, y: b.y, z: b.z, l: b.l, w: b.w, h: +S.h, t: items.length + palT[u._pal], pal: u._pal + 1 });
      for (const q of pallets[u._pal]) {
        const lx = rot ? q.y : q.x, ly = rot ? +S.l - (q.x + q.l) : q.y;
        out.push({ x: b.x + lx, y: b.y + ly, z: b.z + +S.h + q.z, l: rot ? q.w : q.l, w: rot ? q.l : q.w, h: q.h, t: q.unit.typeIndex, pal: u._pal + 1 });
      }
    }
    out.forEach((b, i) => { b.step = i + 1; b.loadOn = 0; });
    return { spec: c.spec, boxes: out };
  });
  const unplaced = {};
  for (const u of r.unplaced) {
    if (u._pal == null) { unplaced[u._t] = (unplaced[u._t] || 0) + 1; continue; }
    const pt = items.length + palT[u._pal];
    unplaced[pt] = (unplaced[pt] || 0) + 1;
    for (const q of pallets[u._pal]) unplaced[q.unit.typeIndex] = (unplaced[q.unit.typeIndex] || 0) + 1;
  }
  // Chiều cao cả pallet + hàng của các pallet cùng cỡ → ghi vào tên dòng pallet (packing list, PDF, Excel)
  const fullH = t => { const hs = pallets.map((bx, i) => palT[i] === t ? Math.round(+palSpec[i].h + bx.reduce((m, b) => Math.max(m, b.z + b.h), 0)) : null).filter(v => v != null);
    const a = Math.min(...hs), b = Math.max(...hs); return a === b ? `${a}` : `${a}–${b}`; };
  const extraItems = palTypes.map((p, t) => ({ name: `Pallet ${+p.S.l}×${+p.S.w}` + (palTypes.length > 1 ? ` (nhóm ${[...p.grps].join(', ')})` : '') + ` · cao cả hàng ${fullH(t)} mm`,
    l: +p.S.l, w: +p.S.w, h: +p.S.h, weight: +p.S.weight, qty: p.qty, rotate: 'upright',
    stackable: true, maxLoad: 0, floorOnly: false, priority: 1, color: PAL_COLOR, pallet: true }));
  const palInfo = pallets.map((bx, i) => ({ no: i + 1, grp: palGrp[i], l: +palSpec[i].l, w: +palSpec[i].w, base: +palSpec[i].h, maxH: +palSpec[i].maxH, n: bx.length,
    h: +palSpec[i].h + bx.reduce((m, b) => Math.max(m, b.z + b.h), 0),
    kg: +palSpec[i].weight + bx.reduce((s, b) => s + b.unit.weight, 0), vol: bx.reduce((s, b) => s + b.l * b.w * b.h, 0) }));
  const totalUnits = items.reduce((s, it) => s + (it.qty || 0), 0) + pallets.length;
  return { ok: true, strategy: r.strategy, containers, unplaced, totalUnits, extraItems, palInfo, palAuto, looseCount: loose.length,
    looseChosen: loose.filter(u => u.noPallet).length, looseOver: loose.filter(u => u.over).length };
}
