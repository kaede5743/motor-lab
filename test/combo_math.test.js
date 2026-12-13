// 組み合わせラボの計算(combo_math.js)のテスト
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../combo_math.js');
const BL = require('../battery.js');

// 式 V = Rm×I + Ke×rpm にちょうど乗る作り物のモーター(Rm 0.6Ω、Ke 0.000135 V/rpm)
const RM = 0.6, KE = 0.000135;
const at = (i, rpm) => ({ v: RM * i + KE * rpm, i, rpm });
function motor() {
  const L23 = at(1.2, 12000), L = at(1.5, 15000), H = at(2.0, 14000), Nl = at(0.5, 19000);
  const s = (p) => ({ v: p.v.toFixed(6), i: String(p.i), rpm: String(p.rpm) });
  const e = { ver: 2, no: '007', rpm: '14500', date: '2026-12-01' };
  for (const [k, p] of [['L23', L23], ['L', L], ['H', H], ['Nl', Nl]]) { const q = s(p); e['v' + k] = q.v; e['i' + k] = q.i; e['rpm' + k] = q.rpm; }
  return e;
}

test('motorFit: 式にちょうど乗るモーターで Rm・Ke が戻る', () => {
  const m = C.motorFit(motor());
  assert.ok(Math.abs(m.rm - RM) < 1e-3);
  assert.ok(Math.abs(m.ke - KE) < 1e-7);
  assert.ok(Math.abs(m.b - 0.3 / 3000) < 1e-9);   // 負荷L 2.3V → 2.8V の電流の傾き
  assert.equal(m.rpm, 14500);
});

test('motorFit: ver 1・点が足りない・値がおかしいと null', () => {
  assert.equal(C.motorFit({ rpm: '15000' }), null);
  const e = motor();
  for (const k of ['L23', 'H', 'Nl']) { delete e['v' + k]; }
  assert.equal(C.motorFit(e), null);              // L の 1点だけ
  const bad = motor(); bad.vL = '0.1'; bad.vL23 = '0.1'; bad.vH = '0.1'; bad.vNl = '0.1';
  assert.equal(C.motorFit(bad), null);
  const noL = motor(); delete noL.rpmL;
  assert.equal(C.motorFit(noL), null);
});

test('predict: 計測と同じ電圧・電池の抵抗 0 なら計測の回転数に戻る', () => {
  const e = motor(); e.vH = e.vL = (RM * 1.5 + KE * 15000).toFixed(6);
  // H を L と同じ電圧にそろえ直す(H の点は式から外れるが、戻ることだけ見る)
  const m = C.motorFit(e);
  const v = C.predict(m, Number(e.vL), 0);
  assert.ok(Math.abs(v - (Number(e.rpmL) + Number(e.rpmH)) / 2) < 1e-6);
});

test('predict: 電池の抵抗を上げると下がり、電圧を上げると上がる', () => {
  const m = C.motorFit(motor());
  const base = C.predict(m, 2.8, 100);
  assert.ok(C.predict(m, 2.8, 150) < base);
  assert.ok(C.predict(m, 2.9, 100) > base);
});

const sums = (vals) => vals.map(([no, val]) => ({ no, val, count: 1 }));

test('cellFacts: 深い記録のない電池は出だし = 続けて', () => {
  const recs = [{ no: 1, dt: '2026-12-10 20:00:00', mah: 300, ir: 40, why: 'PEAK' }, { no: 2, dt: '2026-12-10 21:00:00', mah: 290, ir: 42, why: 'FLAT' }];
  const cells = C.cellFacts(sums([[1, 40], [2, 42]]), recs, {}, null, Date.UTC(2026, 11, 13, 3));
  assert.equal(cells[0].deep, false);
  assert.equal(cells[0].v0, C.V_CELL_DEF);
  assert.equal(cells[0].fast, 40);
  assert.equal(cells[0].days, 2);
  assert.equal(cells[1].full, false);
  const m = C.motorFit(motor());
  const p = C.rankPairs(m, cells)[0];
  assert.equal(p.punch, p.sustain);
  assert.equal(p.deep, false);
  assert.equal(p.full, false);
  assert.equal(p.type, null);
});

test('cellFacts: 深い記録(本体の形)の値を使う。計算前・SD の形は使わない', () => {
  const recs = [{ no: 1, dt: '2026-12-10 20:00:00', mah: 300, why: 'PEAK' }, { no: 1, dt: '2026-12-11 20:00:00', mah: 300, why: 'PEAK' }];
  const feat = {
    20261210200000: { src: 'dev', rest0Mv: 1450, restDrop120Mv: 20, irFastMohm: 30, irSlowMohm: 8 },
    20261211200000: { pending: true, src: 'dev', cv: 1 },
  };
  const c = C.cellFacts(sums([[1, 40]]), recs, feat, null, 0)[0];
  assert.equal(c.deep, true);
  assert.equal(c.v0, 1450);
  assert.equal(c.v120, 1430);
  assert.equal(c.fast, 30);
  assert.equal(c.slow, 8);
  const sd = C.cellFacts(sums([[1, 40]]), recs, { 20261210200000: { src: 'sd', rest0Mv: 1450, irFastMohm: 30 } }, null, 0)[0];
  assert.equal(sd.deep, false);
});

const cell = (no, o = {}) => ({ no, ir25: 40, mah: 300, year: null, full: true, days: 1, deep: true, v0: 1440, v120: 1420, fast: 30, slow: 10, ...o });

test('rankPairs: 同じ年どうしだけ組む・型を出す', () => {
  const m = C.motorFit(motor());
  const cells = [
    cell(1, { year: 26, v0: 1470, fast: 34, slow: 20 }),   // 電圧が高いが遅れの分が大きい → パンチ
    cell(2, { year: 26, v0: 1470, fast: 34, slow: 20 }),
    cell(3, { year: 26, v0: 1420, v120: 1415, fast: 28, slow: 2 }),   // 電圧は低いが遅れが小さい → 伸び
    cell(4, { year: 26, v0: 1420, v120: 1415, fast: 28, slow: 2 }),
    cell(5, { year: 25 }),
  ];
  const ps = C.rankPairs(m, cells);
  assert.ok(ps.every((p) => p.a !== 5 && p.b !== 5));
  assert.equal(ps.length, 6);
  const p12 = ps.find((p) => p.a === 1 && p.b === 2), p34 = ps.find((p) => p.a === 3 && p.b === 4);
  assert.ok(p12.punch > p34.punch);
  assert.ok(p34.sustain > p12.sustain);
  assert.equal(p12.type, 'punch');
  assert.equal(p34.type, 'sustain');
});

test('topDisjoint: 電池がかぶらない上位 3つ', () => {
  const m = C.motorFit(motor());
  const cells = [1, 2, 3, 4, 5, 6, 7].map((no) => cell(no, { fast: 20 + no * 3, ir25: 30 + no * 3 }));
  const ps = C.rankPairs(m, cells);
  const top = C.topDisjoint(ps, 'both');
  assert.equal(top.length, 3);
  assert.deepEqual(top.map((p) => [p.a, p.b]), [[1, 2], [3, 4], [5, 6]]);
  const seen = new Set(top.flatMap((p) => [p.a, p.b]));
  assert.equal(seen.size, 6);
  assert.ok(ps.find((p) => p.a === 1 && p.b === 7).bigDiff);
});

test('pickiness: 1位と真ん中の差', () => {
  const p = C.pickiness([{ both: 15000 }, { both: 14900 }, { both: 14800 }], 'both');
  assert.equal(p.gap, 100);
  assert.equal(p.picky, false);
  assert.equal(C.pickiness([{ both: 1 }], 'both'), null);
});

test('kmh: モーターラボの calcSpeedKmh と同じ', () => {
  const ref = (rpm, g, t) => (rpm / g) * (t * Math.PI) * 60 / 1000000;
  assert.equal(C.kmh(15000, 3.5, 23.5), ref(15000, 3.5, 23.5));
  assert.equal(C.kmh(0, 3.5, 23.5), null);
});

test('battery.js の summarize とつながる', () => {
  const recs = [{ no: 1, dt: '2026-12-10 20:00:00', mah: 300, ir: 40, tc: 25, why: 'PEAK' }, { no: 2, dt: '2026-12-10 21:00:00', mah: 300, ir: 44, tc: 25, why: 'PEAK' }];
  const s = BL.summarize(recs, 0.5);
  const cells = C.cellFacts(s, recs, {}, { 1: 26, 2: 26 }, 0);
  assert.equal(cells.length, 2);
  assert.equal(C.rankPairs(C.motorFit(motor()), cells).length, 1);
});
