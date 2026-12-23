// バッテリーラボの計算のテスト。node --test test/battery.test.js
// 本体 test/battery_cell_math_test.cpp と同じ考え方(10〜35℃・直近5回の最小・傾きは 0〜3)
const test = require('node:test');
const assert = require('node:assert/strict');
const { irAt25, tempSlope, summarize, pairs, recordSig, recordSigOld, yearOfMemo, SLOPE_DEF } = require('../battery.js');

const r = (no, day, ir, tc = null, mah = 300) => ({ no, dt: `2026-11-${String(day).padStart(2, '0')} 10:00:00`, mah, ir, tc, why: 'PEAK' });

test('範囲: 10℃ から 35℃ まで使う(冬の部屋の 14.6℃ も入る)', () => {
  assert.ok(Math.abs(irAt25(r(1, 1, 84.1, 14.6), 0.5) - 78.9) < 1e-9);
  assert.equal(irAt25(r(1, 1, 80, 10), 0.5), 72.5);
  assert.equal(irAt25(r(1, 1, 80, 35), 0.5), 85);
  assert.equal(irAt25(r(1, 1, 80, 9.9), 0.5), null);
  assert.equal(irAt25(r(1, 1, 80, 35.1), 0.5), null);
});

test('summarize: 最新の回が寒すぎ・暑すぎで使えないときは、その温度を skip に出す', () => {
  const [s] = summarize([r(1, 1, 80, 20), r(1, 2, 84, 8)], 0.5);
  assert.equal(s.val, 77.5);
  assert.deepEqual(s.skip, { tc: 8, cold: true });
  assert.deepEqual(summarize([r(1, 1, 80, 20), r(1, 2, 84, 40)], 0.5)[0].skip, { tc: 40, cold: false });
  assert.equal(summarize([r(1, 1, 84, 8), r(1, 2, 80, 20)], 0.5)[0].skip, null);   // 新しい回が使えていれば出さない
  assert.equal(summarize([r(1, 1, 80, 20), r(1, 2, 84)], 0.5)[0].skip, null);       // 温度なしは使える
});

test('irAt25: 温度のある回は 25℃に直し、10〜35℃ の外・測れなかった回は null', () => {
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

test('summarize: 比べる値は比べられる最新の回、劣化は最初の比べられる回との差(2回以上)', () => {
  const recs = [r(1, 1, 40), r(1, 2, 41), r(1, 3, 42), r(1, 4, 43), r(1, 5, 44), r(1, 6, 45), r(1, 7, 46), r(2, 1, 50)];
  const [a, b] = summarize(recs, 0.5);
  assert.equal(a.no, 1);
  assert.equal(a.count, 7);
  assert.equal(a.val, 46);
  assert.equal(a.first, 40);
  assert.equal(a.change, 6);
  assert.equal(a.valDt, '2026-11-07 10:00:00');
  assert.equal(b.change, null);   // 比べられる回が 1回
});

test('summarize: 怪しい回(sus)は飛ばし、測るだけ(RE)は使う、比べられる回が無ければ val は null', () => {
  const s = (o) => ({ ...r(3, 1, 50), ...o });
  let [a] = summarize([s({ dt: '2026-11-01 10:00:00' }), s({ dt: '2026-11-02 10:00:00', ir: 90, sus: 1 })], 0.5);
  assert.equal(a.val, 50); assert.equal(a.count, 2);
  [a] = summarize([s({ dt: '2026-11-01 10:00:00' }), s({ dt: '2026-11-02 10:00:00', ir: 47, why: 'RE' })], 0.5);
  assert.equal(a.val, 47);
  [a] = summarize([s({ sus: 2 }), s({ dt: '2026-11-02 10:00:00', sus: 4 })], 0.5);
  assert.equal(a.val, null);
  assert.equal(pairs([a, { no: 4, count: 1, val: 50 }]).length, 0);
});

test('tempSlope: 怪しい回と、電池の中央値より 15mΩ 以上高い回は外す(本体 test_slope_skips_outliers と同じ見本)', () => {
  const recs = [];
  for (const [no, base] of [[1, 40], [2, 60]]) for (const t of [18, 22, 26, 30]) recs.push(r(no, t, base - 1.2 * (t - 25), t));
  recs.push(r(1, 29, 70, 30));                    // 接触の悪かった回
  recs.push({ ...r(2, 28, 20, 30), sus: 1 });     // 怪しい印の回
  const s = tempSlope(recs);
  assert.equal(s.used, 8);
  assert.ok(Math.abs(s.slope - 1.2) < 0.01);
});

test('summarize: 使えない回は値に使わないが回数には数える', () => {
  const [a] = summarize([r(1, 1, 40, 25), r(1, 2, 30, 40), r(1, 3, null)], 0.5);
  assert.equal(a.count, 3);
  assert.equal(a.val, 40);
});

test('pairs: 比べられる回のある電池を値で並べ、差の小さい組から取る', () => {
  const sums = [
    { no: 1, count: 3, val: 40.2 }, { no: 2, count: 2, val: 55 }, { no: 3, count: 4, val: 42.1 },
    { no: 7, count: 1, val: 42.5 }, { no: 8, count: 2, val: 56 },
  ];
  const p = pairs(sums);
  assert.deepEqual(p.map((x) => [x.a, x.b]), [[3, 7], [2, 8]]);   // 1回だけの No.7 も組む(本体と同じ)
  assert.ok(Math.abs(p[1].diff - 1) < 1e-9);
});

test('recordSig: 番号入りの印(同じ秒・同じ量・同じ抵抗の別の電池と区別する)、旧い印も残す', () => {
  assert.equal(recordSig(r(1, 28, 117.6)), '1|2026-11-28 10:00:00|300|117.6');
  assert.equal(recordSig(r(1, 28, null)), '1|2026-11-28 10:00:00|300|');
  // 同じ日時・量・抵抗でも番号が違えば別の印(片方を消してももう片方は消えない)
  assert.notEqual(recordSig(r(1, 28, 117.6)), recordSig(r(2, 28, 117.6)));
  // 旧い受け口が照合する番号なしの印
  assert.equal(recordSigOld(r(1, 28, 117.6)), '2026-11-28 10:00:00|300|117.6');
  assert.equal(recordSigOld(r(2, 28, null)), '2026-11-28 10:00:00|300|');
});

test('summarize・tempSlope: ピーク以外で止まった回は値に使わないが回数には数える', () => {
  const v = (no, day, ir, why, tc = null) => ({ ...r(no, day, ir, tc), why });
  const [a] = summarize([v(6, 1, 50, 'PEAK'), v(6, 2, 30, 'VMAX'), v(6, 3, 35, 'FLAT'), v(6, 4, 48, 'PEAK')], 0.5);
  assert.equal(a.count, 4);
  assert.equal(a.val, 48);
  const [b] = summarize([v(8, 1, 40, 'VMAX')], 0.5);
  assert.equal(b.val, null);
  const recs = [];
  for (const [no, base] of [[1, 40], [2, 60]]) for (const t of [18, 22, 26, 30]) recs.push(v(no, t, base - (t - 25), no === 1 ? 'VMAX' : 'PEAK', t));
  assert.deepEqual(tempSlope(recs), { slope: SLOPE_DEF, used: 0 });
});

test('yearOfMemo・pairs(年あり): 同じ生産年どうしだけ、年なしは出さない(本体 test_pairs_year と同じ見本)', () => {
  assert.equal(yearOfMemo('26-050C'), 26);
  assert.equal(yearOfMemo('2026-050'), null);
  const sums = [{ no: 1, count: 2, val: 40 }, { no: 2, count: 2, val: 41 }, { no: 3, count: 2, val: 42 },
    { no: 4, count: 2, val: 43 }, { no: 5, count: 2, val: 50 }, { no: 6, count: 2, val: 40.5 }];
  const p = pairs(sums, { 1: 26, 3: 26, 5: 26, 2: 25, 4: 25 });
  assert.deepEqual(p.map((x) => [x.a, x.b]), [[2, 4], [1, 3]]);
  assert.equal(pairs(sums).length, 3);
});

test('pairs: 余りが一番少なくなる組み合わせを取る(真ん中を取って両端を余らせない)', () => {
  // 差の小さい隣(42,43)から取ると 40 と 45 が余って 1組だけ。最適は 2組
  const sums = [40, 42, 43, 45].map((val, i) => ({ no: i + 1, count: 1, val }));
  const p = pairs(sums);
  assert.deepEqual(p.map((x) => [x.a, x.b]), [[1, 2], [3, 4]]);
  // 奇数本: 余らせるのは差の合計が一番小さくなる電池
  const odd = [40, 41, 42, 60, 61].map((val, i) => ({ no: i + 1, count: 1, val }));
  assert.deepEqual(pairs(odd).map((x) => [x.a, x.b]), [[1, 2], [4, 5]]);   // 42 が余る
  const odd2 = [0, 100, 101].map((val, i) => ({ no: i + 1, count: 1, val }));
  assert.deepEqual(pairs(odd2).map((x) => [x.a, x.b]), [[2, 3]]);          // 0 が余る
  // 年が違えば余りが出ても組まない(26年の 3本では差の小さい 42,43 を組んで 40 が余る)
  const years = { 1: 26, 2: 26, 3: 26, 4: 25 };
  assert.deepEqual(pairs(sums, years).map((x) => [x.a, x.b]), [[2, 3]]);
});

test('pairs・summarize・tempSlope: 壊れたデータが混ざっても落ちない', () => {
  assert.deepEqual(pairs(null), []);
  assert.deepEqual(pairs([null, { no: 1, count: 1, val: NaN }, { no: 2, count: 1, val: '40' }]), []);
  assert.deepEqual(summarize(null, 0.5), []);
  assert.equal(summarize([null, r(1, 1, 40), { dt: '2026-11-01 10:00:00' }], 0.5).length, 1);
  assert.deepEqual(tempSlope([null, undefined, 42]), { slope: SLOPE_DEF, used: 0 });
  assert.equal(irAt25(null, 0.5), null);
});
