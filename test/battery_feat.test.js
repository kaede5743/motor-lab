// 充電の形の指標(battery_feat.js)のテスト。node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const { features, judgeFull, reasonByIr, FEAT_VER } = require('../battery_feat.js');

// 作り物の形: 1秒ごと、2A(= 1秒 0.556mAh)。電圧は 1400mV から 1秒 0.1mV ずつ上がり、最後の 30秒で 6mV 下がる。
// 温度は 25℃ のまま、最後の 180秒で 3℃ 上がる
function curve({ n = 900, temp = true, tail = 0 } = {}) {
  const rows = [];
  for (let s = 0; s < n; s++) {
    let mv = 1400 + 0.1 * s;
    if (s >= n - 30) mv -= (6 * (s - (n - 30))) / 29;
    const t = s >= n - 180 ? 25 + (3 * (s - (n - 180))) / 179 : 25;
    rows.push([s, Math.round(mv * 10) / 10, 2000, Math.round((2000 * s) / 360), temp ? Math.round(t * 10) : null]);
  }
  for (let k = 0; k < tail; k++) rows.push([n + k, 1300, 500, Math.round((2000 * n) / 360), 300]);   // 内部抵抗の所(外す)
  return { rows, irFrom: n };
}

test('features: 下がり・平らな部分・温度の上がり', () => {
  const f = features(curve(), 'PEAK');
  assert.equal(f.ver, FEAT_VER);
  assert.equal(f.n, 900);
  assert.equal(f.sec, 899);
  assert.equal(f.mah, 499);   // 899秒 × 2A
  // 10秒平均の最大は下がり始める手前(870秒前後、約 1486.5mV)。下がる 30秒のあいだも元の上がり(1秒 0.1mV)が続くので、
  // 最後の 10秒平均(約 1484.2mV)までの正味の下がりは約 2.4mV
  assert.equal(f.peakMv, 1487);
  assert.ok(f.dropMv > 2 && f.dropMv < 2.8, `drop ${f.dropMv}`);
  // 量の 30〜70% = 270〜630秒 → 電圧 1427〜1463、平均 1445
  assert.ok(Math.abs(f.platMv - 1445) <= 1, `plat ${f.platMv}`);
  assert.ok(Math.abs(f.platRiseMv - 36) <= 1, `rise ${f.platRiseMv}`);
  assert.equal(f.t0, 25);
  assert.equal(f.tEnd, 28);
  assert.equal(f.tRise, 3);
  assert.ok(f.tLast3 >= 2.9, `last3 ${f.tLast3}`);
  assert.ok(Math.abs(f.tRateMax - 1.0) < 0.05, `rate ${f.tRateMax}`);   // 3℃ / 3分
  assert.equal(f.full, 'A');
});

test('features: 内部抵抗の所(irFrom から後ろ)は使わない', () => {
  const a = features(curve(), 'PEAK');
  const b = features(curve({ tail: 21 }), 'PEAK');
  assert.deepEqual(b, a);
});

test('features: 温度のない形は温度の指標を出さず、判定は止めた理由だけで決める', () => {
  const f = features(curve({ temp: false }), 'VMAX');
  assert.equal(f.tRise, undefined);
  assert.equal(f.tRateMax, undefined);
  assert.equal(f.full, 'C');
  assert.ok(f.platMv > 0);
});

test('features: 行が足りなければ数だけ', () => {
  assert.deepEqual(features({ rows: [[0, 1400, 2000, 0, 250]] }, 'PEAK'), { ver: FEAT_VER, n: 1 });
  assert.deepEqual(features(null), { ver: FEAT_VER, n: 0 });
});

test('judgeFull: 止めた理由と最後の 3分の温度の上がり', () => {
  assert.equal(judgeFull('PEAK', 2), 'A');
  assert.equal(judgeFull('PEAK', 0.2), 'B');
  assert.equal(judgeFull('PEAK', undefined), 'B');
  assert.equal(judgeFull('VMAX', 0.3), 'C');
  assert.equal(judgeFull('FLAT', 1.5), 'D');
  assert.equal(judgeFull('RE', 2), '');
});

test('reasonByIr: 内部抵抗で 3つに分け、止めた理由の数と量の平均を出す', () => {
  const items = [
    { ir: 30, why: 'VMAX', mah: 250 }, { ir: 31, why: 'VMAX', mah: 260 }, { ir: 32, why: 'PEAK', mah: 300 },
    { ir: 40, why: 'PEAK', mah: 310 }, { ir: 41, why: 'PEAK', mah: 320 }, { ir: 42, why: 'FLAT', mah: 280 },
    { ir: 50, why: 'PEAK', mah: 330 }, { ir: 51, why: 'PEAK', mah: 340 }, { ir: 52, why: 'PEAK', mah: 350 },
    { ir: 45, why: 'RE', mah: 0 }, { ir: null, why: 'PEAK', mah: 300 },
  ];
  const t = reasonByIr(items);
  assert.equal(t.length, 3);
  assert.deepEqual([t[0].lo, t[0].hi, t[0].n, t[0].vmax, t[0].peak], [30, 32, 3, 2, 1]);
  assert.equal(t[0].notPeakPct, 67);
  assert.equal(t[0].mahPeak, 300);
  assert.equal(t[0].mahAll, 270);
  assert.equal(t[1].flat, 1);
  assert.equal(t[2].notPeakPct, 0);
  assert.deepEqual(reasonByIr(items.slice(0, 2)), []);
});

test('features: 最後の 3分の温度は欠測の間を跨いで出さない', () => {
  // 温度が最後の 10秒だけ戻ってきた形。3分前の温度はないので tLast3 は出さない
  // (以前は欠測の前の温度と比べて「3分の上がり」が大きく出て、入りきり判定を誤った)
  const c = curve();
  for (let s = 600; s < 890; s++) c.rows[s][4] = null;
  const f = features(c, 'VMAX');
  assert.equal(f.tLast3, undefined);
  assert.equal(f.full, 'C');
  // 3分前の温度はあるが、そのあと長く欠測して最後だけ戻った形も出さない
  const c2 = curve();
  for (let s = 730; s < 890; s++) c2.rows[s][4] = null;
  assert.equal(features(c2, 'PEAK').tLast3, undefined);
  // 短い欠測(10秒)なら今までどおり出る
  const c3 = curve();
  for (let s = 800; s < 810; s++) c3.rows[s][4] = null;
  assert.ok(features(c3, 'PEAK').tLast3 >= 2.9);
});

test('features・reasonByIr: 壊れたデータでも落ちない', () => {
  assert.deepEqual(features({ rows: 'x' }), { ver: FEAT_VER, n: 0 });
  assert.deepEqual(features({}), { ver: FEAT_VER, n: 0 });
  const f = features({ rows: Array.from({ length: 20 }, (_, s) => [s, 1400, 2000, null, 'x']), irFrom: -5 });
  assert.equal(f.mah, null);
  assert.deepEqual(reasonByIr(null), []);
  assert.deepEqual(reasonByIr([null, { ir: '40', why: 'PEAK', mah: 300 }]), []);
  const t = reasonByIr([
    { ir: 30, why: 'PEAK', mah: '300' }, { ir: 31, why: 'PEAK', mah: 310 }, { ir: 32, why: 'PEAK', mah: null },
  ]);
  assert.equal(t[0].mahAll, null);  // 量が数でない群は平均を出さない
  assert.equal(t[1].mahAll, 310);
});
