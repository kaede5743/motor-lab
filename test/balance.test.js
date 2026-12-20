// 総合点(統一式)のテスト。node --test test/balance.test.js
// 負荷L30・負荷H40・効率20・安定性10。基準は機種の登録個体の中央値(中央値ちょうどで半分、
// 負荷L・H は ±3%、効率は ±6% で満点/0)。本体 test/motor_meas_math_test.cpp の見本と同じ値。
const test = require('node:test');
const assert = require('node:assert/strict');
const { balOf, balanceScores, refOk, medianRef } = require('../balance.js');

// 負荷時回転数 rpm・粘り drop(H÷L)・効率 eff(rpm/W)・ばらつき cv から ver 2 の行を作る
function entry(no, rpm, drop, eff, cv, over = {}) {
  const l = (2 * rpm) / (1 + drop);
  const i = eff > 0 ? (rpm / eff).toFixed(2) : '';
  return {
    no, ver: 2, rpm: String(rpm), rpmL: String(Math.round(l)), rpmH: String(Math.round(l * drop)),
    vL: i ? '1.00' : '', iL: i, vH: i ? '1.00' : '', iH: i, wL: i, wH: i, w: '',
    cvL: cv ? cv.toFixed(4) : '', cvH: cv ? (cv / 2).toFixed(4) : '', ...over,
  };
}

// L 16410・17297・19000・14444 / H 15590・14703・19000・11556 / 効率 2399・2250・3499・1499
const A = entry('001', 16000, 0.95, 2400, 0.008);
const B = entry('002', 16000, 0.85, 2250, 0.0285);
const C = entry('003', 19000, 1.00, 3500, 0);
const D = entry('004', 13000, 0.80, 1500, 0.05);

test('中央値は ×2 の整数(偶数個は真ん中2つの平均、奇数個は真ん中)', () => {
  assert.deepEqual(medianRef([A, B, C, D]), { medL2: 16410 + 17297, medH2: 14703 + 15590, medEff2: 2250 + 2399 });
  assert.deepEqual(medianRef([A, B, C]), { medL2: 17297 * 2, medH2: 15590 * 2, medEff2: 2399 * 2 });
});

test('見本: A・B・C・D の点と順位、項目ごとの点', () => {
  const m = balanceScores([A, B, C, D]);
  assert.deepEqual(['003', '001', '002', '004'].map((no) => m.get(no).rank), [1, 2, 3, 4]);
  assert.equal(m.get('003').score, 95);   // L・H・効率満点、ばらつき無し=半分
  assert.equal(m.get('004').score, 0);
  assert.deepEqual(m.get('003').parts, { l: 1, h: 1, eff: 1, stab: 0.5 });
  // A: L は中央値(16853.5)の -2.6% でほぼ0、H は +3% 近くでほぼ満点、効率は中央値+3.2% で満点側
  const p = m.get('001').parts;
  assert.ok(p.l < 0.1 && p.h > 0.98 && p.eff > 0.7 && Math.abs(p.stab - 220 / 300) < 1e-9);
  assert.equal(m.get('001').total, 4);
});

test('中央値ちょうどで各項目半分、+3% で満点・-3% で 0(効率は ±6%)', () => {
  const ref = { medL2: 32000, medH2: 30000, medEff2: 4800 };   // 中央値 L16000・H15000・効率2400
  const mk = (no, l, h, eff) => entry(no, Math.round((l + h) / 2), h / l, eff, 0.015,
    { rpmL: String(l), rpmH: String(h) });
  const mid = mk('001', 16000, 15000, 2400);
  const hi = mk('002', 16480, 15450, 2544);    // L・H +3%、効率 +6%
  const lo = mk('003', 15520, 14550, 2256);    // L・H -3%、効率 -6%
  const m = balanceScores([mid, hi, lo], ref);
  // 効率は電流の小数2桁丸めで 2399・2542・2258 になるため、ちょうど半分/満点/0 からわずかにずれる
  assert.equal(m.get('001').parts.l, 0.5); assert.equal(m.get('001').parts.h, 0.5);
  assert.ok(Math.abs(m.get('001').parts.eff - 0.5) < 0.01);
  assert.equal(m.get('001').score, 50);
  assert.equal(m.get('002').parts.l, 1); assert.equal(m.get('002').parts.h, 1);
  assert.ok(m.get('002').parts.eff > 0.99);
  assert.equal(m.get('003').parts.l, 0); assert.equal(m.get('003').parts.h, 0);
  assert.ok(m.get('003').parts.eff < 0.01);
  // 効率 +3% は 3/4(±6% 換算)
  const e3 = mk('004', 16000, 15000, 2472);
  assert.ok(Math.abs(balanceScores([mid, e3], ref).get('004').parts.eff - 0.75) < 0.01);
});

test('個体が 2 本未満なら点を出さない。基準が不正でも出さない', () => {
  assert.equal(balanceScores([A]).size, 0);
  assert.equal(balanceScores([]).size, 0);
  assert.equal(medianRef([A]), null);
  assert.equal(balanceScores([A, B], { medL2: -1, medH2: 0, medEff2: 0 }).size, 0);
  assert.equal(balanceScores([A, B], { medL2: 0, medH2: 0, medEff2: 0 }).size, 0);
  assert.equal(refOk({ medL2: 32000, medH2: 0, medEff2: 0 }), true);   // 項目ごとに基準なしは可
  assert.equal(refOk({ medL2: '32000', medH2: 0, medEff2: 0 }), false);
  assert.equal(refOk(null), false);
});

test('値が無い項目は半分。値のある個体が 2 本未満の項目も半分', () => {
  const noW = entry('005', 16000, 0.95, 0, 0.008);
  assert.equal(balOf(noW).eff, 0);
  const m = balanceScores([A, B, noW]);
  assert.equal(m.get('005').parts.eff, 0.5);
  const noLH = { ...A, no: '006', rpmL: '', rpmH: '' };
  assert.equal(balanceScores([A, B, noLH]).get('006').parts.l, 0.5);
  const onlyOneL = balanceScores([A, noLH]);   // 負荷L のある個体が 1 本だけ
  assert.equal(onlyOneL.get('001').parts.l, 0.5);
  assert.equal(medianRef([A, noLH]).medL2, 0);
});

test('機種が違っても点の分布がそろう(絶対性能が倍でも同じ分布)', () => {
  // 同じ相対分布で、回転数・効率が約2倍の機種
  const mk = (scale) => [0.97, 0.99, 1.0, 1.01, 1.03].map((k, i) =>
    entry(String(i), Math.round(16000 * scale * k), 0.95, 2400 * scale * k, 0.01));
  const s1 = [...balanceScores(mk(1)).values()].map((v) => v.score);
  const s2 = [...balanceScores(mk(2)).values()].map((v) => v.score);
  assert.deepEqual(s1, s2);
  assert.equal(s1[2], 52);   // 中央値の個体: L・H・効率半分 + 安定 (300-100)/300
});

test('外れ値がいても中央値は動かない(最低〜最高基準と違い、ほかの個体の点が圧縮されない)', () => {
  const base = [A, B, C, D, entry('005', 15800, 0.94, 2350, 0.01), entry('006', 16200, 0.96, 2450, 0.01)];
  const withOutlier = [...base, entry('009', 30000, 1.0, 6000, 0)];
  // 外れ値を足しても中央値は真ん中2つの平均に少し動くだけで、A の点は大きく変わらない
  const d = Math.abs(balanceScores(base).get('001').score - balanceScores(withOutlier).get('001').score);
  assert.ok(d <= 10, `差 ${d}`);
});

test('同点は負荷時回転数の高い方が上', () => {
  const m = balanceScores([A, { ...A, no: '009', rpm: '16500' }]);
  assert.equal(m.get('009').rank, 1);
});

test('消費電力は電圧・電流から(L・H の平均、片方だけならその値)。電圧・電流が無い行は wL・wH・w', () => {
  const lh = { ver: 2, rpm: '15820', rpmL: '16340', rpmH: '15300', vL: '2.56', iL: '2.30', vH: '2.49', iH: '2.95' };
  assert.equal(balOf(lh).eff, 2391);
  assert.equal(balOf({ ...lh, iH: '' }).eff, 2687);
  const b = balOf({ ver: 2, rpm: '15820', rpmL: '16340', rpmH: '15300', wL: '5.88', wH: '7.35', w: '', cvL: '0.0080', cvH: '0.0110' });
  assert.ok(Math.abs(b.eff - Math.round(15820 / 6.615)) < 1e-9);
  assert.equal(b.l, 16340); assert.equal(b.h, 15300);
  const c = balOf({ ver: 2, rpm: '15820', rpmL: '16340', rpmH: '15300', w: '6.00' });
  assert.ok(Math.abs(c.eff - Math.round(15820 / 6)) < 1e-9);
});

test('後日の手入力(ver なし)で過去の ver 2 計測の点が消えない。ver は文字 "2" でもよい', () => {
  const hand = { no: '001', rpm: '15000', date: '2027-01-01' };
  const a2 = { ...A, ver: '2', date: '2026-12-01' };
  assert.ok(balOf(a2));
  assert.equal(balanceScores([a2, hand, B, C, D]).get('001').score, balanceScores([A, B, C, D]).get('001').score);
  const newer = { ...C, no: '001', date: '2026-12-20' };
  assert.equal(balanceScores([a2, newer, B]).get('001').total, 2);
  assert.deepEqual(medianRef([A, hand, B, C, D]), medianRef([A, B, C, D]));
});

test('負荷1点の頃の行(ver なし)・回転数の無い行は入れない', () => {
  const old = { no: '005', rpm: '17000', rpmNl: '40000', w: '6.00' };
  const m = balanceScores([A, B, old, { ...A, no: '006', rpm: '' }]);
  assert.equal(m.has('005'), false);
  assert.equal(m.has('006'), false);
});
