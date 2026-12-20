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

test('parseLog: 充電の電流が小さいとき、充電中の行を内部抵抗の所と間違えない', () => {
  // 1A で充電して内部抵抗の所がないログ: 最後の充電を切り落とさない
  const log1 = parseLog(cellLog({ irTail: false }).replace(/,2\.000,/g, ',1.000,'), 'a.csv');
  assert.equal(log1.irFrom, log1.rows.length);
  // 0.5A で充電して内部抵抗の所(2A/0.5A)があるログ: 段の始まりを見分ける
  const lines = cellLog().split('\n');
  for (let k = 1; k <= 600 - 21; k++) lines[k] = lines[k].replace(',2.000,', ',0.500,');
  const log2 = parseLog(lines.join('\n'), 'a.csv');
  assert.equal(log2.irFrom, 600 - 21);
  // 1A で充電して内部抵抗の所があるログも見分ける
  const lines3 = cellLog().split('\n');
  for (let k = 1; k <= 600 - 21; k++) lines3[k] = lines3[k].replace(',2.000,', ',1.000,');
  assert.equal(parseLog(lines3.join('\n'), 'a.csv').irFrom, 600 - 21);
  // 充電の途中で電流が 1行だけ落ちても段とみなさない
  const lines4 = cellLog({ irTail: false }).split('\n');
  lines4[590] = lines4[590].replace(',2.000,', ',0.500,');
  const log4 = parseLog(lines4.join('\n'), 'a.csv');
  assert.equal(log4.irFrom, log4.rows.length);
});

test('matchLog: 深夜0時を跨いでも結びつける', () => {
  // ログの終わり 23:59:50、記録は翌日 00:00:30(40秒差)
  const log = { endDt: '2026-11-29 23:59:50', endMah: 330, file: '/kaede/20261129_235000.csv' };
  const rec = { no: 6, dt: '2026-11-30 00:00:30', mah: 331 };
  assert.equal(matchLog(log, [rec]).status, 'match');
  // 逆向き(記録が前日・ログの終わりが翌日)も
  const log2 = { endDt: '2026-11-30 00:00:20', endMah: 330, file: 'a.csv' };
  assert.equal(matchLog(log2, [{ no: 6, dt: '2026-11-29 23:59:50', mah: 330 }]).status, 'match');
  // 別の日の同じ時刻は 90秒条件で外れる
  assert.equal(matchLog(log, [{ no: 6, dt: '2026-11-28 23:59:50', mah: 330 }]).status, 'none');
});

test('matchLog・parseLog: 壊れたデータでも落ちない', () => {
  assert.equal(matchLog(null, null).status, 'none');
  assert.equal(matchLog({ endDt: 'x', endMah: 1, file: '' }, [null, { dt: 42, mah: '1' }]).status, 'none');
  assert.equal(parseLog(null, null).ok, false);
});
