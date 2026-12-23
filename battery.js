// バッテリーラボの計算。KaedeSystem 本体の battery_cell_math.h と同じ式・同じ閾値
// (25℃に直した内部抵抗・直しの傾き・直近5回の最小・ペアの候補)。
// 記録 r = {no, dt:"YYYY-MM-DD HH:MM:SS", mah, ir(mΩ|null), tc(℃|null), why}
(function (root) {
  const T_REF = 25;
  const T_MIN = 10, T_MAX = 35;   // 10〜35℃ の外の回は値に使わない(2026-12-23 下限 15 → 10。冬の部屋は 15℃ に届かない。本体の CELL_T_MIN / CELL_T_MAX と同じ)
  const SLOPE_DEF = 0.5;     // mΩ/℃(記録が足りないときの決まった値)
  const SLOPE_MAX = 3;
  const SLOPE_MIN_N = 6;
  const SLOPE_MIN_SXX = 20;
  const PAIR_MIN_COUNT = 1;   // 比べられる回が 1回あれば組む(本体と同じ。月 1回の測定でも最初の月から)
  const SLOPE_OUT = 15;        // 傾きを学ぶとき、その電池の中央値よりこれ以上高い回は外す(接触の悪い回)

  const isRec = (r) => !!r && typeof r === 'object';
  const hasIr = (r) => isRec(r) && typeof r.ir === 'number' && Number.isFinite(r.ir) && r.ir > 0;
  const hasTemp = (r) => isRec(r) && typeof r.tc === 'number' && Number.isFinite(r.tc);
  // ペア・劣化の値に使う回: ピークで止まった回だけ(電圧上限・伸びなくなったで止まった回は満充電になりきっていないことがある)
  const peakStop = (r) => isRec(r) && r.why === 'PEAK';
  // 比べられる回: ピークか測るだけ(RE)・怪しい印なし・測れた(本体の cellComparable と同じ)
  const comparable = (r) => isRec(r) && (r.why === 'PEAK' || r.why === 'RE') && !r.sus && hasIr(r);
  const tempUsable = (r) => hasTemp(r) && hasIr(r) && r.tc >= T_MIN && r.tc <= T_MAX;

  // 記録 1つの 25℃の値。測れなかった回・10〜35℃ の外は null。温度のない記録はそのままの値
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
    for (const r of Array.isArray(recs) ? recs : []) {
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
  // skip = 最新の回が温度だけの理由で使えないとき {tc, cold}(一覧に理由を出す)。使えていれば null
  function summarize(recs, slope) {
    const by = new Map();
    // 壊れた記録(null・番号なし)が混ざっても画面全体が落ちないように外す
    for (const r of Array.isArray(recs) ? recs : []) {
      if (!isRec(r) || !Number.isInteger(r.no)) continue;
      if (!by.has(r.no)) by.set(r.no, []);
      by.get(r.no).push(r);
    }
    const out = [];
    for (const [no, list] of by) {
      const old = [...list].sort((a, b) => { const x = String(a.dt ?? ''), y = String(b.dt ?? ''); return x < y ? -1 : x > y ? 1 : 0; });
      const ok = old.map((r) => ({ r, v: comparable(r) ? irAt25(r, slope) : null })).filter((x) => x.v !== null);
      const lastOk = ok.length ? ok[ok.length - 1] : null;
      const last = old[old.length - 1];
      out.push({
        no, count: list.length, lastDt: last.dt, lastMah: last.mah,
        val: lastOk ? lastOk.v : null, valDt: lastOk ? lastOk.r.dt : null,
        first: ok.length ? ok[0].v : null,
        change: ok.length >= 2 ? lastOk.v - ok[0].v : null,
        skip: comparable(last) && hasTemp(last) && !tempUsable(last) ? { tc: last.tc, cold: last.tc < T_MIN } : null,
      });
    }
    return out.sort((a, b) => a.no - b.no);
  }

  // ペアの候補: 比べられる回のある電池を値で並べ、余りが一番少なく、次に差の合計が一番小さい組み合わせを取る。
  // (以前は差の小さい隣どうしから取る決め方で、[40,42,43,45] のように真ん中を取って両端が余ることがあった。
  //  本体 battery_cell_math.h の cellPairs も同じ決め方)
  // メモの先頭「数字2桁-」を生産年として読む(例 "26-050C" → 26)。読めなければ null(受け口と同じ)
  function yearOfMemo(memo) {
    if (typeof memo !== 'string') return null;
    const m = /^\s*(\d{2})-/.exec(memo);
    return m ? Number(m[1]) : null;
  }

  // years = {番号: 年} を渡すと、年なしの電池を外し、同じ年どうしだけを組む(年 → 値の順に並べる)
  // 値の直線上では、最適な組み合わせは隣どうしの組だけで作れる(交差・入れ子を隣どうしに直しても差の合計は増えない)ので、
  // 年ごとに「余らせる / 隣と組む」を全部比べて一番よいものを選ぶ(電池が何本でも一瞬で終わる)。
  // 返す順は差の小さい順(先頭が「おすすめ」)。差が同じときは並びの早い順。
  function pairs(sums, years = null) {
    const yr = (s) => (years ? (Number.isInteger(years[s.no]) ? years[s.no] : null) : 0);
    const v = (Array.isArray(sums) ? sums : [])
      .filter((s) => isRec(s) && s.count >= PAIR_MIN_COUNT && Number.isFinite(s.val) && yr(s) !== null)
      .sort((a, b) => (yr(a) - yr(b)) || (a.val - b.val));
    const out = [];
    for (let start = 0; start < v.length;) {
      let end = start + 1;
      while (end < v.length && yr(v[end]) === yr(v[start])) end++;
      const g = v.slice(start, end);   // 同じ年の電池(値の順)
      // dp[i] = g[i] から後ろの最良 {組の数, 差の合計, 次に組む相手(i+1)か余らせるか}
      const dp = new Array(g.length + 1);
      dp[g.length] = { n: 0, total: 0, take: false };
      for (let i = g.length - 1; i >= 0; i--) {
        const skip = dp[i + 1];
        let best = { n: skip.n, total: skip.total, take: false };
        if (i + 1 < g.length) {
          const rest = dp[i + 2];
          const take = { n: rest.n + 1, total: rest.total + (g[i + 1].val - g[i].val), take: true };
          // 組の数が多い方、同じなら差の合計が小さい方。同点なら組む方(早い電池を余らせない)
          if (take.n > best.n || (take.n === best.n && take.total <= best.total + 1e-9)) best = take;
        }
        dp[i] = best;
      }
      for (let i = 0; i < g.length;) {
        if (dp[i].take) {
          out.push({ a: g[i].no, b: g[i + 1].no, diff: g[i + 1].val - g[i].val, pos: start + i });
          i += 2;
        } else i += 1;
      }
      start = end;
    }
    return out.sort((x, y) => (x.diff - y.diff) || (x.pos - y.pos)).map(({ a, b, diff }) => ({ a, b, diff }));
  }

  // 記録の印: 番号|日時|mAh|内部抵抗を 0.1 に丸めたもの。
  // 以前は番号がなく、同じ秒・同じ量・同じ抵抗の別の電池まで一緒に消えてしまった。
  // 受け口(スマホ側)が旧い印で「消した記録」を照合している間は、消すときに旧い印も一緒に残す(recordSigOld)。
  function recordSig(r) {
    const x = isRec(r) ? r : {};
    const ir = typeof x.ir === 'number' && Number.isFinite(x.ir) ? (Math.round(x.ir * 10) / 10).toFixed(1) : '';
    return `${x.no}|${x.dt}|${x.mah}|${ir}`;
  }
  // 旧い印(日時|mAh|内部抵抗)。既に残っている削除印・旧い受け口との互換のためだけに使う
  function recordSigOld(r) {
    const x = isRec(r) ? r : {};
    const ir = typeof x.ir === 'number' && Number.isFinite(x.ir) ? (Math.round(x.ir * 10) / 10).toFixed(1) : '';
    return `${x.dt}|${x.mah}|${ir}`;
  }

  const api = { comparable, yearOfMemo, peakStop, T_REF, T_MIN, T_MAX, SLOPE_DEF, irAt25, tempSlope, summarize, pairs, recordSig, recordSigOld };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BatteryLab = api;
})(typeof window !== 'undefined' ? window : this);
