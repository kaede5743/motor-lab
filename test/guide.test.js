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
