// 目安の欄: 今いるモーターと引退したモーターを合わせて、機種ごとに「だいたいこれぐらい」を出す。点数には使わない。
// 1台の値は、その台の計測のうち負荷時回転数が一番高い回(一番調子の良かった回)。引退した台の最新は寿命の値なので使わない。
// 負荷L・H と落ち率は ver 2 の回だけの値なので、一番良かった回が手入力(ver なし)でも、
// 一番良かった ver 2 の回があればそちらから出す(後日の手入力で目安から消えない)。
// 項目ごとに 平均・だいたいの範囲(真ん中の半分 = 25%〜75%、PERCENTILE.INC)・台数。値が 1台も無い項目は null。
// 入力 motors = [{entries: [古い→新しい], retired: true/false}]。ブラウザでは window.MotorGuide、node では module.exports
(function (root) {
  const num = (s) => { const n = parseFloat(s); return Number.isFinite(n) && n > 0 ? n : 0; };
  // ver 2 の判定は combo_math.js・balance.js と同じ(数 2 と文字 "2" の両方)
  const isVer2 = (e) => !!e && (e.ver === 2 || e.ver === '2');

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
      const p2 = peakOf(list.filter(isVer2));   // 一番良かった ver 2 の回(負荷L・H・落ち率はこちら)
      const l = p2 ? num(p2.rpmL) : 0, h = p2 ? num(p2.rpmH) : 0;
      if (l > 0) v.rpmL.push(l);
      if (h > 0) v.rpmH.push(h);
      if (l > 0 && h > 0) v.drop.push(h / l * 100);
      if (num(p.rpmNl) > 0) v.rpmNl.push(num(p.rpmNl));
      if (num(p.w) > 0) v.w.push(num(p.w));
      if (list.length >= 2) v.growth.push((num(p.rpm) - num(list[0].rpm)) / num(list[0].rpm) * 100);
      if (mo.retired && list.length >= 2) v.retireDrop.push((num(p.rpm) - num(list[list.length - 1].rpm)) / num(p.rpm) * 100);
    });
    const out = {};
    Object.keys(v).forEach((k) => { out[k] = summarize(v[k]); });
    return out;
  }

  // 寿命の見張り。線 = 引退した台(計測 2回以上)の「引退時の落ち」の平均。LIFE_MIN_RETIRED 台に満たないうちは仮の LIFE_DEFAULT %
  const LIFE_DEFAULT = 5, LIFE_MIN_RETIRED = 3;
  function lifeLine(motors) {
    const st = guideStats((motors || []).filter((mo) => mo && mo.retired)).retireDrop;
    const n = st ? st.n : 0;
    return n >= LIFE_MIN_RETIRED ? { line: st.avg, n, provisional: false } : { line: LIFE_DEFAULT, n, provisional: true };
  }
  // 1台の落ち(一番良かった回 → 最新、%)。計測 1回以下なら null。line 以上落ちていれば over
  function lifeCheck(entries, line) {
    const list = (entries || []).filter((e) => e && num(e.rpm) > 0);
    if (list.length < 2) return null;
    const p = peakOf(list), last = list[list.length - 1];
    const drop = (num(p.rpm) - num(last.rpm)) / num(p.rpm) * 100;
    return { drop, peak: num(p.rpm), latest: num(last.rpm), over: drop >= line - 1e-9 };   // ちょうど線の上も印(割り算の誤差で落とさない)
  }

  const api = { guideStats, quantile, peakOf, lifeLine, lifeCheck };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MotorGuide = api;
})(typeof window !== 'undefined' ? window : this);
