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
  const PAIR_MIN_COUNT = 1;   // 比べられる回が 1回あれば組む(本体と同じ。月 1回の測定でも最初の月から)
  const SLOPE_OUT = 15;        // 傾きを学ぶとき、その電池の中央値よりこれ以上高い回は外す(接触の悪い回)

  const hasIr = (r) => typeof r.ir === 'number' && r.ir > 0;
  const hasTemp = (r) => typeof r.tc === 'number' && Number.isFinite(r.tc);
  // ペア・劣化の値に使う回: ピークで止まった回だけ(電圧上限・伸びなくなったで止まった回は満充電になりきっていないことがある)
  const peakStop = (r) => r.why === 'PEAK';
  // 比べられる回: ピークか測るだけ(RE)・怪しい印なし・測れた(本体の cellComparable と同じ)
  const comparable = (r) => (r.why === 'PEAK' || r.why === 'RE') && !r.sus && hasIr(r);
  const tempUsable = (r) => hasTemp(r) && hasIr(r) && Math.abs(r.tc - T_REF) <= T_WIN;

  // 記録 1つの 25℃の値。測れなかった回・25±10℃ の外は null。温度のない記録はそのままの値
  function irAt25(r, slope) {
    if (!hasIr(r)) return null;
    if (!hasTemp(r)) return r.ir;
    if (!tempUsable(r)) return null;
    return r.ir + slope * (r.tc - T_REF);
  }

  // 傾き: 電池ごとの平均からのずれでまとめて直線を当てる。足りなければ決まった値(used 0)。0〜3 に収める
  const median = (a) => { const v = [...a].sort((x, y) => x - y); const m = v.length; return m % 2 ? v[(m - 1) / 2] : (v[m / 2 - 1] + v[m / 2]) / 2; };
  function tempSlope(recs) {
    const by = new Map();
    for (const r of recs) {
      if (!comparable(r) || !tempUsable(r)) continue;
      if (!by.has(r.no)) by.set(r.no, []);
      by.get(r.no).push(r);
    }
    let sxy = 0, sxx = 0, cnt = 0;
    for (const all of by.values()) {
      const med = median(all.map((r) => r.ir));
      const list = all.filter((r) => r.ir < med + SLOPE_OUT);   // 接触の悪かった回は外す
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

  // 電池ごとのまとめ(番号順)。val = 比べられる最新の回の 25℃の値、first = 比べられる最初の回、
  // change = val − first(比べられる回が 2回以上のとき)。valDt = val の回の日時
  function summarize(recs, slope) {
    const by = new Map();
    for (const r of recs) { if (!by.has(r.no)) by.set(r.no, []); by.get(r.no).push(r); }
    const out = [];
    for (const [no, list] of by) {
      const old = [...list].sort((a, b) => (a.dt < b.dt ? -1 : a.dt > b.dt ? 1 : 0));
      const ok = old.map((r) => ({ r, v: comparable(r) ? irAt25(r, slope) : null })).filter((x) => x.v !== null);
      const lastOk = ok.length ? ok[ok.length - 1] : null;
      const last = old[old.length - 1];
      out.push({
        no, count: list.length, lastDt: last.dt, lastMah: last.mah,
        val: lastOk ? lastOk.v : null, valDt: lastOk ? lastOk.r.dt : null,
        first: ok.length ? ok[0].v : null,
        change: ok.length >= 2 ? lastOk.v - ok[0].v : null,
      });
    }
    return out.sort((a, b) => a.no - b.no);
  }

  // ペアの候補: 比べられる回のある電池を値で並べ、隣どうしで差の小さい組から取る(本体と同じ)
  // メモの先頭「数字2桁-」を生産年として読む(例 "26-050C" → 26)。読めなければ null(受け口と同じ)
  function yearOfMemo(memo) {
    if (typeof memo !== 'string') return null;
    const m = /^\s*(\d{2})-/.exec(memo);
    return m ? Number(m[1]) : null;
  }

  // years = {番号: 年} を渡すと、年なしの電池を外し、同じ年どうしだけを組む(本体と同じ: 年 → 値の順に並べる)
  function pairs(sums, years = null) {
    const yr = (s) => (years ? (Number.isInteger(years[s.no]) ? years[s.no] : null) : 0);
    const v = sums.filter((s) => s.count >= PAIR_MIN_COUNT && s.val !== null && s.val !== undefined && yr(s) !== null)
      .sort((a, b) => (yr(a) - yr(b)) || (a.val - b.val));
    const used = new Array(v.length).fill(false);
    const out = [];
    for (;;) {
      let bi = -1, bd = Infinity;
      for (let i = 0; i + 1 < v.length; i++) {
        if (used[i] || used[i + 1]) continue;
        if (yr(v[i]) !== yr(v[i + 1])) continue;
        const d = v[i + 1].val - v[i].val;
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

  const api = { comparable, yearOfMemo, peakStop, T_REF, T_WIN, SLOPE_DEF, irAt25, tempSlope, summarize, pairs, recordSig };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BatteryLab = api;
})(typeof window !== 'undefined' ? window : this);
