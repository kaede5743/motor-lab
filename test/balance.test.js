// 総合点(トータルバランス)のテスト。node --test test/balance.test.js
// 基準に対する個体ごとの点。見本は KaedeSystem 本体の test/motor_meas_math_test.cpp(test_balance)と同じ:
// 基準 速さ 14000〜18000 rpm・効率 2000〜3000 rpm/W で A 54・B 31・C 95・D 0 点
const test = require('node:test');
const assert = require('node:assert/strict');
const { balOf, balanceScores, refOk, autoRef } = require('../balance.js');

// 負荷時回転数 rpm・粘り drop(H÷L)・効率 eff(rpm/W)・ばらつき cv から ver 2 の行を作る。
// 値は受け口が保存する形と同じ文字(回転数は整数、電圧 1.00V・電流は小数2桁、ばらつきは小数4桁)。
// 本体の test の balRow と同じ値になる(電流 = rpm ÷ eff を小数2桁に)
function entry(no, rpm, drop, eff, cv, over = {}) {
  const l = (2 * rpm) / (1 + drop);
  const i = eff > 0 ? (rpm / eff).toFixed(2) : '';
  return {
    no, ver: 2, rpm: String(rpm), rpmL: String(Math.round(l)), rpmH: String(Math.round(l * drop)),
    vL: i ? '1.00' : '', iL: i, vH: i ? '1.00' : '', iH: i, wL: i, wH: i, w: '',
    cvL: cv ? cv.toFixed(4) : '', cvH: cv ? (cv / 2).toFixed(4) : '', ...over,
  };
}

const REF = { rpmLo: 14000, rpmHi: 18000, effLo: 2000, effHi: 3000 };
const A = entry('001', 16000, 0.95, 2400, 0.008);
const B = entry('002', 16000, 0.85, 2250, 0.0285);
const C = entry('003', 19000, 1.00, 3500, 0);
const D = entry('004', 13000, 0.80, 1500, 0.05);

test('見本: A 54・B 31(ちょうど 30.5 → 切り上げ)・C 95・D 0、項目ごとの点', () => {
  const m = balanceScores([A, B, C, D], REF);
  assert.deepEqual([m.get('001').score, m.get('002').score, m.get('003').score, m.get('004').score], [54, 31, 95, 0]);
  const p = m.get('001').parts;
  assert.equal(p.speed, 0.5);
  assert.ok(Math.abs(p.drop - 2 / 3) < 1e-9 && Math.abs(p.eff - 0.399) < 1e-9 && Math.abs(p.stab - 220 / 300) < 1e-9);
  assert.deepEqual(m.get('003').parts, { speed: 1, drop: 1, eff: 1, stab: 0.5 });   // 満点で止まる・ばらつき無し=50
  assert.deepEqual(m.get('004').parts, { speed: 0, drop: 0, eff: 0, stab: 0 });     // 0 で止まる
});

test('順位は点の高い順(C・A・B・D)、同点は負荷時回転数の高い方', () => {
  const m = balanceScores([A, B, C, D], REF);
  assert.deepEqual(['003', '001', '002', '004'].map((no) => m.get(no).rank), [1, 2, 3, 4]);
  assert.equal(m.get('001').total, 4);
  const m2 = balanceScores([C, { ...C, no: '009', rpm: '19500' }], REF);
  assert.equal(m2.get('009').rank, 1);
  assert.equal(m2.get('003').rank, 2);
});

test('点はほかの個体に左右されない', () => {
  assert.equal(balanceScores([A], REF).get('001').score, 54);
  assert.equal(balanceScores([A, C, D], REF).get('001').score, 54);
});

test('基準が無い・不正なら点を出さない', () => {
  assert.equal(balanceScores([A, B], null).size, 0);
  assert.equal(balanceScores([A, B], { ...REF, rpmLo: 18000 }).size, 0);
  assert.equal(refOk(REF), true);
  assert.equal(refOk({ ...REF, effHi: 70000 }), false);
  assert.equal(refOk({ ...REF, rpmLo: '14000' }), false);
});

test('負荷1点の頃の行(ver なし)・回転数の無い行は入れない。効率が無い行は効率だけ 50', () => {
  const old = { no: '005', rpm: '17000', rpmNl: '40000', w: '6.00' };
  const m = balanceScores([A, old, { ...A, no: '006', rpm: '' }], REF);
  assert.equal(m.has('005'), false);
  assert.equal(m.has('006'), false);
  const noW = entry('007', 16000, 0.95, 0, 0.008);
  assert.equal(balOf(noW).eff, 0);
  assert.equal(balanceScores([noW], REF).get('007').parts.eff, 0.5);
});

test('基準の幅が大きくても(分母の積が 2^53 を超えても)点が正しい', () => {
  const wide = { rpmLo: 1, rpmHi: 200000, effLo: 1, effHi: 65535 };
  // 速さ (16000−1)/199999、粘り 1000/1500、効率 (2399−1)/65534、安定 220/300(本体の test と同じ)
  const s = balanceScores([A], wide).get('001').score;
  const exact = 50 * (15999 / 199999) + 20 * (1000 / 1500) + 20 * (2398 / 65534) + 10 * (220 / 300);
  assert.equal(s, Math.floor(exact + 0.5));
});

test('実際に近い値でも本体と同じ点(本体の test の「実際に近い値」と同じ見本: 62 点)', () => {
  // 本体の生の値 L 16410.3rpm 2.7949V 1.8549A / H 15589.7rpm 2.7612V 2.2349A を、受け口が保存する形にしたもの
  const real = { no: '007', ver: 2, rpm: '16000', rpmL: '16410', rpmH: '15590', vL: '2.79', iL: '1.85', vH: '2.76', iH: '2.23',
    wL: '5.16', wH: '6.15', w: '5.66', cvL: '0.0083', cvH: '0.0061' };
  const b = balOf(real);
  assert.equal(b.eff, 2828);
  assert.equal(Math.round(b.drop * 10000), 9500);
  assert.equal(balanceScores([real], REF).get('007').score, 62);
});

test('消費電力は電圧・電流から(L・H の平均、片方だけならその値)。電圧・電流が無い行は wL・wH・w', () => {
  const lh = { ver: 2, rpm: '15820', rpmL: '16340', rpmH: '15300', vL: '2.56', iL: '2.30', vH: '2.49', iH: '2.95' };
  assert.equal(balOf(lh).eff, 2391);                          // 本体の test と同じ
  assert.equal(balOf({ ...lh, iH: '' }).eff, 2687);
  const b = balOf({ ver: 2, rpm: '15820', rpmL: '16340', rpmH: '15300', wL: '5.88', wH: '7.35', w: '', cvL: '0.0080', cvH: '0.0110' });
  assert.ok(Math.abs(b.eff - Math.round(15820 / 6.615)) < 1e-9);
  assert.ok(Math.abs(b.cv - 0.011) < 1e-9);
  const c = balOf({ ver: 2, rpm: '15820', rpmL: '16340', rpmH: '15300', w: '6.00' });
  assert.ok(Math.abs(c.eff - Math.round(15820 / 6)) < 1e-9);
});

test('基準の自動設定: 速さ・粘り・効率それぞれ最低を 0 点・最高を満点に', () => {
  const r = autoRef([A, B, C, D]);
  assert.deepEqual(r, {
    rpmLo: 13000, rpmHi: 19000, effLo: balOf(D).eff, effHi: balOf(C).eff,
    dropLo: Math.round(balOf(D).drop * 10000), dropHi: Math.round(balOf(C).drop * 10000),
  });
  assert.ok(refOk(r));
  const m = balanceScores([A, B, C, D], r);
  assert.equal(m.get('003').rank, 1);
  assert.equal(m.get('004').score, 0);
});

test('基準の自動設定: 計測が 2 本未満・値が同じなら null', () => {
  assert.equal(autoRef([A]), null);
  assert.equal(autoRef([A, { ...A, no: '009' }]), null);
  assert.equal(autoRef([]), null);
  assert.equal(autoRef([A, { no: '010', ver: 1, rpm: '20000' }]), null);
});

test('粘りの基準: 83〜86% に固まっていても点に差が出る(固定の 85%〜100% ならほぼ 0 点)', () => {
  const xs = [entry('001', 21661, 0.836, 2320, 0.01), entry('002', 22183, 0.847, 2330, 0.01),
    entry('003', 21122, 0.858, 2326, 0.01), entry('004', 21358, 0.836, 2130, 0.01)];
  const r = autoRef(xs);
  assert.ok(r.dropLo < r.dropHi);
  const m = balanceScores(xs, r);
  assert.ok(m.get('003').parts.drop === 1);
  assert.ok(m.get('002').parts.drop > 0.4 && m.get('002').parts.drop < 0.6);
  // 粘りの基準が無ければ今までどおり 85%〜100%
  const fixed = balanceScores(xs, { rpmLo: r.rpmLo, rpmHi: r.rpmHi, effLo: r.effLo, effHi: r.effHi });
  assert.equal(fixed.get('002').parts.drop, 0);
});

test('粘りの基準: 値が全部同じなら付けない・片方だけは不正', () => {
  const xs = [entry('001', 16000, 0.9, 2400, 0.01), entry('002', 17000, 0.9, 2600, 0.01)];
  const r = autoRef(xs);
  assert.equal(r.dropLo, undefined);
  assert.equal(refOk({ ...REF, dropLo: 8000 }), false);
  assert.equal(refOk({ ...REF, dropLo: 9000, dropHi: 8000 }), false);
  assert.equal(refOk({ ...REF, dropLo: 8000, dropHi: 9000 }), true);
});

// ===== 新総合(試し): 平均から振る。負荷L・H は平均 = 半分・平均±3% で満点/0、消費電力は平均 = 満点・±10% で 0、安定性 5 =====
// 見本 A〜D: 負荷L 16410・17297・19000・14444(平均 16787.75)、負荷H 15590・14703・19000・11556(平均 15212.25)、
// 電力(1e-4 W)66700・71100・54300・86700(平均 69700)、ばらつき 0.0080・0.0285・無し・0.0500
const { newRefOf, newScores, newPowerPart } = require('../balance.js');

test('新総合: 見本 A 54・B 52・C 83(ちょうど 82.5 → 切り上げ)・D 0、順位 C・A・B・D', () => {
  assert.deepEqual(newRefOf([A, B, C, D]), { l: 16787.75, h: 15212.25, p: 69700 });
  const m = newScores([A, B, C, D]);
  assert.deepEqual(['001', '002', '003', '004'].map((no) => m.get(no).score), [54, 52, 83, 0]);
  assert.deepEqual(['003', '001', '002', '004'].map((no) => m.get(no).rank), [1, 2, 3, 4]);
  assert.equal(m.get('001').total, 4);
  assert.deepEqual(m.get('003').parts, { l: 1, h: 1, power: 0, stab: 0.5 });   // 平均の +3% を超えて満点、電力は平均から 22% 低く 0
  assert.deepEqual(m.get('002').parts.h, 0);                                     // 負荷H は平均の −3% より下
  // 負荷L: (16410 − 0.97×16787.75) ÷ (0.06×16787.75)
  assert.ok(Math.abs(m.get('001').parts.l - (16410 - 0.97 * 16787.75) / (0.06 * 16787.75)) < 1e-12);
  assert.ok(Math.abs(m.get('001').parts.power - (1 - 3000 / 6970)) < 1e-12);
});

test('新総合: 電力は平均ちょうどで満点、上でも下でも平均の 10% 離れて 0', () => {
  assert.equal(newPowerPart(69700, 69700), 1);
  assert.equal(newPowerPart(73185, 69700), 0.5);   // +5%
  assert.equal(newPowerPart(66215, 69700), 0.5);   // −5%
  assert.equal(newPowerPart(62730, 69700), 0);     // −10%
  assert.equal(newPowerPart(90000, 69700), 0);
});

test('新総合: 値の無い項目は半分、値のある計測が 2本未満の項目も半分、顔ぶれが 2本未満なら出さない', () => {
  const noPower = { ...A, no: '005', vL: '', iL: '', vH: '', iH: '', wL: '', wH: '', w: '' };
  const m = newScores([A, B, C, D, noPower]);
  assert.equal(m.get('005').parts.power, 0.5);
  assert.equal(newRefOf([A, B, C, D, noPower]).p, 69700);   // 電力の無い行は平均に入れない
  const noLH = { ...A, no: '006', rpmL: '', rpmH: '' };
  assert.equal(newScores([A, B, noLH]).get('006').parts.l, 0.5);
  const onlyOneL = newScores([A, noLH]);                      // 負荷L のある計測が 1本だけ
  assert.equal(onlyOneL.get('001').parts.l, 0.5);
  assert.equal(newRefOf([A, noLH]).l, null);
  assert.equal(newScores([A]).size, 0);
  assert.equal(newRefOf([A]), null);
  const same = newScores([A, { ...A, no: '009' }]);           // 全部同じ = 平均ちょうど
  assert.deepEqual(same.get('001').parts, { l: 0.5, h: 0.5, power: 1, stab: (300 - 80) / 300 });
});

test('新総合: 同点は負荷時回転数の高い方が上', () => {
  const m = newScores([A, { ...A, no: '009', rpm: '16500' }]);
  assert.equal(m.get('009').rank, 1);
});

test('後日の手入力(ver なし)で過去の ver 2 計測の点が消えない。ver は文字 "2" でもよい', () => {
  const hand = { no: '001', rpm: '15000', date: '2027-01-01' };
  const a2 = { ...A, ver: '2', date: '2026-12-01' };
  assert.ok(balOf(a2));
  assert.equal(balanceScores([a2, hand, B], REF).get('001').score, 54);
  assert.equal(balanceScores([hand, a2, B], REF).get('001').score, 54);
  // 同じ番号の ver 2 が複数あれば一番新しい回(古い回は基準・平均にも二重に入らない)
  const newer = { ...C, no: '001', date: '2026-12-20' };
  assert.equal(balanceScores([a2, newer], REF).get('001').score, 95);
  assert.equal(balanceScores([newer, a2], REF).get('001').score, 95);
  assert.deepEqual(autoRef([A, hand, B, C, D]), autoRef([A, B, C, D]));
  assert.deepEqual(newRefOf([A, hand, B, C, D]), newRefOf([A, B, C, D]));
  assert.equal(newScores([A, hand, B, C, D]).get('001').score, 54);
  assert.equal(newScores([A, hand, B, C, D]).get('001').total, 4);
});
