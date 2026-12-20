// 目安の欄の計算(guide.js)。1台ごとに「負荷時回転数が一番高い回」を選び、平均・真ん中の半分・台数を出す
const test = require('node:test');
const assert = require('node:assert/strict');
const { guideStats, quantile } = require('../guide.js');

const m = (rpm, extra = {}) => ({ ver: 2, rpm: String(rpm), rpmL: '', rpmH: '', rpmNl: '', w: '', ...extra });

test('目安: 真ん中の半分は PERCENTILE.INC と同じ', () => {
  assert.equal(quantile([10, 20, 30, 40], 0.25), 17.5);
  assert.equal(quantile([10, 20, 30, 40], 0.75), 32.5);
  assert.equal(quantile([5], 0.25), 5);
});

test('目安: 1台ごとに一番良かった回(負荷時回転数が一番高い回)の値で集計する', () => {
  const a = [m(15000, { rpmL: '15500', rpmH: '14500', rpmNl: '27000', w: '6.00' }),
             m(16000, { rpmL: '16600', rpmH: '15400', rpmNl: '28000', w: '6.50' }),   // 一番良かった回
             m(15200, { rpmL: '15800', rpmH: '14600', rpmNl: '27500', w: '6.20' })];
  const b = [m(17000, { rpmL: '17400', rpmH: '16600', rpmNl: '29000', w: '7.00' })];
  const g = guideStats([{ entries: a }, { entries: b }]);
  assert.deepEqual(g.rpmL, { avg: 17000, lo: 16800, hi: 17200, n: 2 });
  assert.deepEqual(g.rpmNl, { avg: 28500, lo: 28250, hi: 28750, n: 2 });
  assert.deepEqual(g.w, { avg: 6.75, lo: 6.625, hi: 6.875, n: 2 });
  assert.ok(Math.abs(g.drop.avg - (15400 / 16600 + 16600 / 17400) / 2 * 100) < 1e-9);
  assert.equal(g.drop.n, 2);
});

test('目安: 慣らしの伸びは 初回 → 一番良かった回(計測 2回以上の台だけ)', () => {
  const g = guideStats([{ entries: [m(15000), m(16500), m(16000)] }, { entries: [m(20000)] }]);
  assert.deepEqual(g.growth, { avg: 10, lo: 10, hi: 10, n: 1 });
});

test('目安: 引退時の落ちは 一番良かった回 → 最後の回(引退した台で計測 2回以上だけ)', () => {
  const g = guideStats([
    { entries: [m(15000), m(16000), m(14400)], retired: true },   // 16000 → 14400 で 10% 落ち
    { entries: [m(15000), m(16000), m(14400)] },                  // 今いる台は入れない
    { entries: [m(18000)], retired: true },                       // 1回だけは入れない
  ]);
  assert.deepEqual(g.retireDrop, { avg: 10, lo: 10, hi: 10, n: 1 });
  assert.equal(g.rpmNl, null);
});

test('目安: 負荷L・H と落ち率は ver 2 の回だけ、値の無い項目は null', () => {
  const old = { entries: [{ rpm: '15000', rpmL: '15500', rpmH: '14500', rpmNl: '27000', w: '6.00' }] };
  const g = guideStats([old]);
  assert.equal(g.rpmL, null);
  assert.equal(g.drop, null);
  assert.equal(g.rpmNl.n, 1);
  assert.deepEqual(guideStats([]).w, null);
});

// ===== 寿命の見張り: 一番良かった回から寿命の線以上落ちたら印。線は引退した台が 3台以上なら「引退時の落ち」の平均、それまでは仮に 5% =====
const { lifeLine, lifeCheck } = require('../guide.js');

test('寿命の線: 引退した台(計測 2回以上)が 3台未満なら仮の 5%、3台以上ならその平均', () => {
  const r = (peak, last) => ({ entries: [m(peak - 500), m(peak), m(last)], retired: true });
  assert.deepEqual(lifeLine([r(16000, 15200), r(16000, 15000)]), { line: 5, n: 2, provisional: true });
  const ln = lifeLine([r(16000, 15200), r(16000, 15000), r(20000, 18400), { entries: [m(15000)] }]);
  assert.equal(ln.provisional, false);
  assert.equal(ln.n, 3);
  assert.ok(Math.abs(ln.line - (5 + 6.25 + 8) / 3) < 1e-9);
});

test('寿命の見張り: 一番良かった回 → 最新の落ちが線以上なら over', () => {
  assert.deepEqual(lifeCheck([m(15000), m(16000), m(15200)], 5), { drop: 5, peak: 16000, latest: 15200, over: true });
  assert.equal(lifeCheck([m(15000), m(16000), m(15300)], 5).over, false);
  assert.equal(lifeCheck([m(15000), m(16000)], 5).drop, 0);     // 最新が一番良い回
  assert.equal(lifeCheck([m(15000)], 5), null);                 // 1回だけは見ない
  assert.equal(lifeCheck([], 5), null);
});

test('目安: 一番良かった回が手入力でも、負荷L・H と落ち率は一番良かった ver 2 の回から出す', () => {
  const g = guideStats([{ entries: [
    m(16000, { rpmL: '16600', rpmH: '15400' }),                              // ver 2
    { rpm: '17000', rpmL: '99999', rpmH: '99999', rpmNl: '29000', w: '7.00' },   // 後日の手入力(ver なし)が一番高い
  ] }]);
  assert.equal(g.rpmL.avg, 16600);
  assert.equal(g.rpmH.avg, 15400);
  assert.ok(Math.abs(g.drop.avg - 15400 / 16600 * 100) < 1e-9);
  assert.equal(g.rpmNl.avg, 29000);   // 無負荷・電力は一番良かった回のまま
  // ver は文字 "2" でもよい(combo_math.js・balance.js と同じ)
  const g2 = guideStats([{ entries: [{ ver: '2', rpm: '16000', rpmL: '16600', rpmH: '15400' }] }]);
  assert.equal(g2.rpmL.avg, 16600);
});
