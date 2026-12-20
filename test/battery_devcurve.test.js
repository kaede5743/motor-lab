// 本体の充電の形のファイルを読む(battery_devcurve.js)のテスト
const test = require('node:test');
const assert = require('node:assert/strict');
const { fromLines, irSplit, devFeatures } = require('../battery_devcurve.js');
const { features } = require('../battery_feat.js');

// 作り物のファイル: 600秒の充電、内部抵抗 3回(2A 4秒 / 0.5A 3秒、0.1秒ごと)、休ませた電圧 13回
function file({ rest = 13, end = 'TIME' } = {}) {
  const L = ['H,7,2026-12-13 19:30:00,2000,17730,30', 'J,14020,15750,17730'];
  for (let t = 0; t < 600; t++) {
    const v = 14000 + t * 5;   // 0.1mV
    L.push(`C,${t},${v},${v - 5},${v + 5},2000,${Math.round((2000 * t) / 360)},${t < 300 ? 250 : ''},0`);
  }
  L.push('S,599,PEAK,16990,17000,35');
  // すぐの分 80mΩ(2A→0.5A で 120mV)、遅れの分 10mΩ(0.5A の 3秒で 15mV)
  let ms = 0;
  for (let k = 0; k < 3; k++) {
    for (let i = 0; i < 40; i++, ms += 100) L.push(`I,${ms},17000,2000,${k},1`);
    for (let i = 0; i < 30; i++, ms += 100) L.push(`I,${ms},${15800 - Math.round((150 * i) / 29)},500,${k},0`);
  }
  for (let i = 0; i < rest; i++) L.push(`R,${i * 10},${16000 - i * 20},${i < 5 ? 300 : ''}`);
  if (end) L.push(`E,${end}`);
  return { schema: 1, dt: '2026-12-13 20:00:00', src: 'dev', cv: 1, file: '/kaede/cellcv/20261213200000.csv', lines: L };
}

test('fromLines: C を SD のログと同じ rows に、ほかの行を分けて読む', () => {
  const d = fromLines(file());
  assert.equal(d.rows.length, 600);
  assert.deepEqual(d.rows[0], [0, 1400, 2000, 0, 250]);
  assert.deepEqual(d.rows[599], [599, 1699.5, 2000, 3328, null]);
  assert.equal(d.irFrom, 600);
  assert.equal(d.ir.length, 210);
  assert.equal(d.rest.length, 13);
  assert.deepEqual(d.head, { no: 7, start: '2026-12-13 19:30:00', ma: 2000, vmaxMv: 1773, dropMv: 3 });
  assert.deepEqual(d.jump, { v0Mv: 1402, v2aMv: 1575, vmaxMv: 1773 });
  assert.deepEqual(d.stop, { t: 599, why: 'PEAK', avgMv: 1699, peakMv: 1700, dropMv: 3.5 });
  assert.equal(d.end, 'TIME');
  assert.equal(d.lines, undefined);
  assert.equal(d.src, 'dev');
  // いつもの指標がそのまま出る
  const f = features(d, 'PEAK');
  assert.equal(f.n, 600);
  assert.equal(f.mah, 333);
});

test('irSplit: すぐの分と遅れの分', () => {
  const s = irSplit(fromLines(file()).ir);
  assert.equal(s.irRounds, 3);
  assert.equal(s.irFastMohm, 80);
  assert.equal(s.irSlowMohm, 10);
  assert.deepEqual(irSplit([]), { irFastMohm: null, irSlowMohm: null, irRounds: 0 });
});

test('devFeatures: 休ませた電圧の下がり・上がり方', () => {
  const f = devFeatures(fromLines(file()));
  assert.equal(f.rest0Mv, 1600);
  assert.equal(f.restDrop60Mv, 12);
  assert.equal(f.restDrop120Mv, 24);
  assert.equal(f.restEnd, 'TIME');
  assert.equal(f.jumpMv, 173);
  // 2分待たずに外した回: あるところまで
  const g = devFeatures(fromLines(file({ rest: 4, end: 'OUT' })));
  assert.equal(g.rest0Mv, 1600);
  assert.equal(g.restDrop60Mv, undefined);
  assert.equal(g.restEnd, 'OUT');
});

test('fromLines: 読めない行は飛ばす', () => {
  const d = fromLines({ lines: ['C,1,,,,2000,5,,0', 'C,x', 'I,1,2', 'R,', 'Z,1', 42, 'C,2,14000,1,1,2000,6,,0'] });
  assert.equal(d.rows.length, 1);
  assert.equal(d.ir.length, 0);
  assert.equal(d.rest.length, 0);
});

test('fromLines・devFeatures・irSplit: 壊れた形でも落ちない', () => {
  // rows だけあって rest / ir がない形(保存データが欠けたとき)
  assert.deepEqual(devFeatures({ src: 'dev', rows: [[0, 1400, 2000, 0, 250]] }), {});
  assert.deepEqual(devFeatures(null), {});
  assert.deepEqual(devFeatures({ rest: 'x', ir: [null, [1, 2]], jump: { v0Mv: 'a', v2aMv: 1500 }, end: 42 }),
    { irFastMohm: null, irSlowMohm: null, irRounds: 0 });
  assert.deepEqual(irSplit(null), { irFastMohm: null, irSlowMohm: null, irRounds: 0 });
  assert.deepEqual(irSplit([null, 'x', [0, 1700, 2000, 0, 1]]), { irFastMohm: null, irSlowMohm: null, irRounds: 0 });
  const d = fromLines(null);
  assert.deepEqual(d.rows, []);
  assert.equal(d.irFrom, 0);
  assert.deepEqual(fromLines({ lines: 'x' }).rows, []);
});
