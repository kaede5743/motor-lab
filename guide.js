// 目安の欄: 今いるモーターと引退したモーターを合わせて、機種ごとに「だいたいこれぐらい」を出す。点数には使わない。
// 1台の値は、その台の計測のうち負荷時回転数が一番高い回(一番調子の良かった回)。引退した台の最新は寿命の値なので使わない。
// 項目ごとに 平均・だいたいの範囲(真ん中の半分 = 25%〜75%、PERCENTILE.INC)・台数。値が 1台も無い項目は null。
// 入力 motors = [{entries: [古い→新しい], retired: true/false}]。ブラウザでは window.MotorGuide、node では module.exports
(function (root) {
  const num = (s) => { const n = parseFloat(s); return Number.isFinite(n) && n > 0 ? n : 0; };

  function quantile(sorted, q) {
    const pos = (sorted.length - 1) * q, i = Math.floor(pos), f = pos - i;
    return i + 1 < sorted.length ? sorted[i] + (sorted[i + 1] - sorted[i]) * f : sorted[i];
  }
  function summarize(xs) {
    if (!xs.length) return null;
    const s = xs.slice().sort((a, b) => a - b);
    return { avg: s.reduce((a, b) => a + b, 0) / s.length, lo: quantile(s, 0.25), hi: quantile(s, 0.75), n: s.length };
  }
  // 負荷時回転数が一番高い回(同じなら新しい方)
  function peakOf(entries) {
    let best = null;
    entries.forEach((e) => { if (num(e.rpm) > 0 && (!best || num(e.rpm) >= num(best.rpm))) best = e; });
    return best;
  }

  function guideStats(motors) {
    const v = { rpmL: [], rpmH: [], rpmNl: [], w: [], drop: [], growth: [], retireDrop: [] };
    (motors || []).forEach((mo) => {
      const list = (mo && Array.isArray(mo.entries) ? mo.entries : []).filter((e) => e && num(e.rpm) > 0);
      const p = peakOf(list);
      if (!p) return;
      const l = num(p.rpmL), h = num(p.rpmH);
      if (p.ver === 2 && l > 0) v.rpmL.push(l);
      if (p.ver === 2 && h > 0) v.rpmH.push(h);
      if (p.ver === 2 && l > 0 && h > 0) v.drop.push(h / l * 100);
      if (num(p.rpmNl) > 0) v.rpmNl.push(num(p.rpmNl));
      if (num(p.w) > 0) v.w.push(num(p.w));
      if (list.length >= 2) v.growth.push((num(p.rpm) - num(list[0].rpm)) / num(list[0].rpm) * 100);
      if (mo.retired && list.length >= 2) v.retireDrop.push((num(p.rpm) - num(list[list.length - 1].rpm)) / num(p.rpm) * 100);
    });
    const out = {};
    Object.keys(v).forEach((k) => { out[k] = summarize(v[k]); });
    return out;
  }

  const api = { guideStats, quantile, peakOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MotorGuide = api;
})(typeof window !== 'undefined' ? window : this);
