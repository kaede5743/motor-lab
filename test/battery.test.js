// バッテリーラボの計算のテスト。node --test test/battery.test.js
// 本体 test/battery_cell_math_test.cpp と同じ考え方(25±10℃・直近5回の最小・傾きは 0〜3)
const test = require('node:test');
const assert = require('node:assert/strict');
const { irAt25, tempSlope, summarize, pairs, recordSig, yearOfMemo, SLOPE_DEF } = require('../battery.js');

const r = (no, day, ir, tc = null, mah = 300) => ({ no, dt: `2026-11-${String(day).padStart(2, '0')} 10:00:00`, mah, ir, tc, why: 'PEAK' });

test('irAt25: 温度のある回は 25℃に直し、25±10℃ の外・測れなかった回は null', () => {
  assert.equal(irAt25(r(1, 1, 117.6, 29.9), 0.5), 117.6 + 0.5 * 4.9);
  assert.equal(irAt25(r(1, 1, 40), 0.5), 40);
  assert.equal(irAt25(r(1, 1, 40, 36), 0.5), null);
  assert.equal(irAt25(r(1, 1, null, 25), 0.5), null);
});

test('tempSlope: 記録が足りなければ決まった値、たまれば電池ごとのずれから求める', () => {
  assert.deepEqual(tempSlope([r(1, 1, 40, 20), r(1, 2, 38, 30)]), { slope: SLOPE_DEF, used: 0 });
  // 1℃上がると 1mΩ 下がる電池 2本(高さは違う)
  const recs = [];
  for (const [no, base] of [[1, 40], [2, 60]]) for (const t of [18, 22, 26, 30]) recs.push(r(no, t, base - (t - 25), t));
  const s = tempSlope(recs);
  assert.equal(s.used, 8);
  assert.ok(Math.abs(s.slope - 1) < 1e-9);
});

test('tempSlope: 0〜3 に収める', () => {
  const recs = [];
  for (const no of [1, 2]) for (const t of [18, 22, 26, 30]) recs.push(r(no, t, 50 + (t - 25), t));   // 上がる向き → 0
  assert.equal(tempSlope(recs).slope, 0);
});

test('summarize: 直近5回の最小・最初の5回の最小・変化(6回以上のときだけ)', () => {
  const recs = [r(1, 1, 40), r(1, 2, 41), r(1, 3, 42), r(1, 4, 43), r(1, 5, 44), r(1, 6, 45), r(1, 7, 46), r(2, 1, 50)];
  const [a, b] = summarize(recs, 0.5);
  assert.equal(a.no, 1);
  assert.equal(a.count, 7);
  assert.equal(a.best, 42);
  assert.equal(a.first, 40);
  assert.equal(a.change, 2);
  assert.equal(a.lastDt, '2026-11-07 10:00:00');
  assert.equal(b.change, null);
});

test('summarize: 使えない回は値に使わないが回数には数える', () => {
  const [a] = summarize([r(1, 1, 40, 25), r(1, 2, 30, 40), r(1, 3, null)], 0.5);
  assert.equal(a.count, 3);
  assert.equal(a.best, 40);
});

test('pairs: 2回以上の電池を値で並べ、差の小さい組から取る', () => {
  const sums = [
    { no: 1, count: 3, best: 40.2 }, { no: 2, count: 2, best: 55 }, { no: 3, count: 4, best: 42.1 },
    { no: 7, count: 1, best: 42.5 }, { no: 8, count: 2, best: 56 },
  ];
  const p = pairs(sums);
  assert.deepEqual(p.map((x) => [x.a, x.b]), [[2, 8], [1, 3]]);
  assert.ok(Math.abs(p[0].diff - 1) < 1e-9);
});

test('recordSig: 受け口と同じ印', () => {
  assert.equal(recordSig(r(1, 28, 117.6)), '2026-11-28 10:00:00|300|117.6');
  assert.equal(recordSig(r(1, 28, null)), '2026-11-28 10:00:00|300|');
});

test('summarize・tempSlope: ピーク以外で止まった回は値に使わないが回数には数える', () => {
  const v = (no, day, ir, why, tc = null) => ({ ...r(no, day, ir, tc), why });
  const [a] = summarize([v(6, 1, 50, 'PEAK'), v(6, 2, 30, 'VMAX'), v(6, 3, 35, 'FLAT'), v(6, 4, 48, 'PEAK')], 0.5);
  assert.equal(a.count, 4);
  assert.equal(a.best, 48);
  const [b] = summarize([v(8, 1, 40, 'VMAX')], 0.5);
  assert.equal(b.best, null);
  const recs = [];
  for (const [no, base] of [[1, 40], [2, 60]]) for (const t of [18, 22, 26, 30]) recs.push(v(no, t, base - (t - 25), no === 1 ? 'VMAX' : 'PEAK', t));
  assert.deepEqual(tempSlope(recs), { slope: SLOPE_DEF, used: 0 });
});

test('yearOfMemo・pairs(年あり): 同じ生産年どうしだけ、年なしは出さない(本体 test_pairs_year と同じ見本)', () => {
  assert.equal(yearOfMemo('26-050C'), 26);
  assert.equal(yearOfMemo('2026-050'), null);
  const sums = [{ no: 1, count: 2, best: 40 }, { no: 2, count: 2, best: 41 }, { no: 3, count: 2, best: 42 },
    { no: 4, count: 2, best: 43 }, { no: 5, count: 2, best: 50 }, { no: 6, count: 2, best: 40.5 }];
  const p = pairs(sums, { 1: 26, 3: 26, 5: 26, 2: 25, 4: 25 });
  assert.deepEqual(p.map((x) => [x.a, x.b]), [[2, 4], [1, 3]]);
  assert.equal(pairs(sums).length, 3);
});
