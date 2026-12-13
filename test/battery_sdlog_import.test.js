// SD のログの読み込み(battery_sdlog_import.js)のテスト。node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseLog, matchLog, toCurve, nameDt, dtKey } = require('../battery_sdlog_import.js');

const HEAD12 = 'datetime,elapsed_s,state,state_sub,mode,preset_v,v_out,i_out,vin,temp_c,mah,bat_temp_c';
const HEAD11 = 'datetime,elapsed_s,state,state_sub,mode,preset_v,v_out,i_out,vin,temp_c,mah';
const pad = (n) => String(n).padStart(2, '0');
// 2026-11-29 14:00:00 から n 秒の 1本の満充電のログ。最後の 21秒は内部抵抗(2A 4秒 / 0.5A 3秒 × 3)
function cellLog({ n = 600, v0 = 1.45, head = HEAD12, date = '2026-11-29', irTail = true, vScale = 1 } = {}) {
  const lines = [head];
  for (let s = 0; s < n; s++) {
    const t = 14 * 3600 + s;
    const dt = `${date} ${pad(Math.floor(t / 3600))}:${pad(Math.floor(t / 60) % 60)}:${pad(t % 60)}`;
    let i = 2.0;
    if (irTail && s >= n - 21) { const k = (s - (n - 21)) % 7; i = k < 4 ? 2.0 : 0.5; }
    const v = (v0 + 0.0003 * s) * vScale;
    const mah = (2000 * s) / 3600;
    const row = [dt, s, 'FULL', '', 'FULL', '0.00', v.toFixed(3), i.toFixed(3), '12.0', '30.0', mah.toFixed(1)];
    if (head === HEAD12) row.push((25 + s / 100).toFixed(1));
    lines.push(row.join(','));
  }
  return lines.join('\n');
}

test('parseLog: 1本のログを読み、最後の内部抵抗の所を見分ける', () => {
  const log = parseLog(cellLog(), '/kaede/20261129_140000.csv');
  assert.equal(log.ok, true);
  assert.equal(log.kind, 'cell');
  assert.equal(log.rows.length, 600);
  assert.equal(log.hasTemp, true);
  assert.equal(log.startDt, '2026-11-29 14:00:00');
  assert.equal(log.endDt, '2026-11-29 14:09:59');
  assert.equal(log.irFrom, 600 - 21);   // 0.5A になる 4秒前 = 1回目の 2A の始まり
});

test('parseLog: 11列(温度なし)のログも読む', () => {
  const log = parseLog(cellLog({ head: HEAD11 }), 'a.csv');
  assert.equal(log.ok, true);
  assert.equal(log.hasTemp, false);
  assert.equal(log.rows[0].bt, null);
});

test('parseLog: 2本・時計なし・形の違うファイル・満充電の行がないファイルは外す', () => {
  assert.equal(parseLog(cellLog({ vScale: 2.1 }), 'a.csv').reason, 'pack');
  assert.equal(parseLog(cellLog(), '/kaede/cycle_12345.csv').reason, 'clock');
  assert.equal(parseLog(cellLog({ date: '2000-01-01' }), 'a.csv').reason, 'clock');
  assert.equal(parseLog('a,b,c\n1,2,3', 'a.csv').reason, 'format');
  assert.equal(parseLog(cellLog().replace(/,FULL,0\.00,/g, ',NORMAL,1.50,'), 'a.csv').reason, 'empty');
});

test('parseLog: 内部抵抗の所がなければ、最後まで充電の行', () => {
  const log = parseLog(cellLog({ irTail: false }), 'a.csv');
  assert.equal(log.irFrom, log.rows.length);
});

test('matchLog: 日時(90秒)と量(15mAh)が合う記録がちょうど 1つなら結びつける', () => {
  const log = parseLog(cellLog(), '/kaede/20261129_140000.csv');   // 最後 14:09:59、量 332.8mAh
  const rec = { no: 6, dt: '2026-11-29 14:10:00', mah: 332, ir: 40, why: 'PEAK' };
  const far = { no: 7, dt: '2026-11-29 14:20:00', mah: 332, ir: 41, why: 'PEAK' };
  const other = { no: 8, dt: '2026-11-29 14:10:05', mah: 200, ir: 41, why: 'PEAK' };
  const m = matchLog(log, [far, rec, other]);
  assert.equal(m.status, 'match');
  assert.equal(m.rec.no, 6);
  assert.equal(matchLog(log, [far, other]).status, 'none');
  assert.equal(matchLog(log, [rec, { ...rec, no: 9 }]).status, 'multi');
});

test('matchLog: 記録に秒数があれば、ログの名前(始めた日時)とも突き合わせる', () => {
  const log = parseLog(cellLog(), '/kaede/20261129_140000.csv');
  const rec = { no: 6, dt: '2026-11-29 14:10:00', mah: 332, sec: 600 };
  assert.equal(matchLog(log, [rec]).status, 'match');
  assert.equal(matchLog(log, [{ ...rec, sec: 3000 }]).status, 'none');
});

test('toCurve: 本体から届く形と同じ並び [秒, mV, mA, 0.1mAh, 0.1℃]', () => {
  const log = parseLog(cellLog(), '/kaede/20261129_140000.csv');
  const c = toCurve(log, { dt: '2026-11-29 14:10:00' });
  assert.equal(c.src, 'sd');
  assert.equal(c.cv, 0);
  assert.equal(c.irFrom, 579);
  assert.deepEqual(c.rows[0], [0, 1450, 2000, 0, 250]);
  assert.deepEqual(c.rows[1], [1, 1450, 2000, 6, 250]);
});

test('名前の読み取り', () => {
  assert.equal(nameDt('/kaede/20261129_140312.csv'), '2026-11-29 14:03:12');
  assert.equal(nameDt('cycle_1.csv'), null);
  assert.equal(dtKey('2026-11-29 14:03:12'), '20261129140312');
});
