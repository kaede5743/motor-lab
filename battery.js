// バッテリーラボの計算。KaedeSystem 本体の battery_cell_math.h と同じ式・同じ閾値
// (25℃に直した内部抵抗・直しの傾き・直近5回の最小・ペアの候補)。
// 記録 r = {no, dt:"YYYY-MM-DD HH:MM:SS", mah, ir(mΩ|null), tc(℃|null), why}
(function (root) {
  const T_REF = 25;
  const T_WIN = 10;          // 25±10℃ の外の回は値に使わない
  const SLOPE_DEF = 0.5;     // mΩ/℃(記録が足りないときの決まった値)
  const SLOPE_MAX = 3;
  const SLOPE_MIN_N = 6;
  const SLOPE_MIN_SXX = 20;
  const IR_RECENT = 5;       // 直近 5 回の最小をその電池の値にする
  const PAIR_MIN_COUNT = 2;

  const hasIr = (r) => typeof r.ir === 'number' && r.ir > 0;
  const hasTemp = (r) => typeof r.tc === 'number' && Number.isFinite(r.tc);
  // ペア・劣化の値に使う回: ピークで止まった回だけ(電圧上限・伸びなくなったで止まった回は満充電になりきっていないことがある)
  const peakStop = (r) => r.why === 'PEAK';
  const tempUsable = (r) => hasTemp(r) && hasIr(r) && Math.abs(r.tc - T_REF) <= T_WIN;

  // 記録 1つの 25℃の値。測れなかった回・25±10℃ の外は null。温度のない記録はそのままの値
  function irAt25(r, slope) {
    if (!hasIr(r)) return null;
    if (!hasTemp(r)) return r.ir;
    if (!tempUsable(r)) return null;
    return r.ir + slope * (r.tc - T_REF);
  }

  // 傾き: 電池ごとの平均からのずれでまとめて直線を当てる。足りなければ決まった値(used 0)。0〜3 に収める
  function tempSlope(recs) {
    const by = new Map();
    for (const r of recs) {
      if (!peakStop(r) || !tempUsable(r)) continue;
      if (!by.has(r.no)) by.set(r.no, []);
      by.get(r.no).push(r);
    }
    let sxy = 0, sxx = 0, cnt = 0;
    for (const list of by.values()) {
      if (list.length < 2) continue;
      const mt = list.reduce((s, r) => s + r.tc, 0) / list.length;
      const mi = list.reduce((s, r) => s + r.ir, 0) / list.length;
      for (const r of list) { const d = r.tc - mt; sxy += d * (r.ir - mi); sxx += d * d; }
      cnt += list.length;
    }
    if (cnt < SLOPE_MIN_N || sxx < SLOPE_MIN_SXX) return { slope: SLOPE_DEF, used: 0 };
    const s = -sxy / sxx;
    return { slope: Math.min(SLOPE_MAX, Math.max(0, s)), used: cnt };
  }

  // 新しい方から数えて、使える回(ピークで止まり、25℃の値がある回)のうち直近 IR_RECENT 回の最小
  function bestOf(listNewestFirst, slope) {
    let best = null, k = 0;
    for (const r of listNewestFirst) {
      if (k >= IR_RECENT) break;
      if (!peakStop(r)) continue;
      const v = irAt25(r, slope);
      if (v === null) continue;
      if (best === null || v < best) best = v;
      k++;
    }
    return best;
  }

  // 電池ごとのまとめ(番号順)。first = 最初の 5 回の最小(劣化を見るための比べもと)
  function summarize(recs, slope) {
    const by = new Map();
    for (const r of recs) { if (!by.has(r.no)) by.set(r.no, []); by.get(r.no).push(r); }
    const out = [];
    for (const [no, list] of by) {
      const old = [...list].sort((a, b) => (a.dt < b.dt ? -1 : a.dt > b.dt ? 1 : 0));
      const neu = [...old].reverse();
      const best = bestOf(neu, slope);
      const first = bestOf(old, slope);
      const last = neu[0];
      out.push({
        no, count: list.length, lastDt: last.dt, lastMah: last.mah,
        best, first, change: best !== null && first !== null && list.length > IR_RECENT ? best - first : null,
      });
    }
    return out.sort((a, b) => a.no - b.no);
  }

  // ペアの候補: 2回以上・値のある電池を値で並べ、隣どうしで差の小さい組から取る(本体と同じ)
  // メモの先頭「数字2桁-」を生産年として読む(例 "26-050C" → 26)。読めなければ null(受け口と同じ)
  function yearOfMemo(memo) {
    if (typeof memo !== 'string') return null;
    const m = /^\s*(\d{2})-/.exec(memo);
    return m ? Number(m[1]) : null;
  }

  // years = {番号: 年} を渡すと、年なしの電池を外し、同じ年どうしだけを組む(本体と同じ: 年 → 値の順に並べる)
  function pairs(sums, years = null) {
    const yr = (s) => (years ? (Number.isInteger(years[s.no]) ? years[s.no] : null) : 0);
    const v = sums.filter((s) => s.count >= PAIR_MIN_COUNT && s.best !== null && yr(s) !== null)
      .sort((a, b) => (yr(a) - yr(b)) || (a.best - b.best));
    const used = new Array(v.length).fill(false);
    const out = [];
    for (;;) {
      let bi = -1, bd = Infinity;
      for (let i = 0; i + 1 < v.length; i++) {
        if (used[i] || used[i + 1]) continue;
        if (yr(v[i]) !== yr(v[i + 1])) continue;
        const d = v[i + 1].best - v[i].best;
        if (d < bd) { bd = d; bi = i; }
      }
      if (bi < 0) break;
      used[bi] = used[bi + 1] = true;
      out.push({ a: v[bi].no, b: v[bi + 1].no, diff: bd });
    }
    return out;
  }

  // 記録の印(受け口と同じ: 日時|mAh|内部抵抗を 0.1 に丸めたもの)
  function recordSig(r) {
    const ir = typeof r.ir === 'number' ? (Math.round(r.ir * 10) / 10).toFixed(1) : '';
    return `${r.dt}|${r.mah}|${ir}`;
  }

  const api = { yearOfMemo, peakStop, T_REF, T_WIN, SLOPE_DEF, IR_RECENT, irAt25, tempSlope, summarize, pairs, recordSig };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BatteryLab = api;
})(typeof window !== 'undefined' ? window : this);
