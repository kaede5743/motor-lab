// バッテリーラボ: 充電の形(1秒ごとの電圧・電流・量・温度)から指標を出す。
// 設計 KaedeSystem docs/superpowers/specs/2026-12-13-cell-deep-record-design.md の 3-1。
// 式を変えたら FEAT_VER を上げる(サイトが全部の形を読み直して計算し直す)。
// 形 curve = {rows: [[秒, mV, mA, 0.1mAh, 0.1℃ | null], ...], irFrom: 内部抵抗を測っている所の始まりの行}
(function (root) {
  const FEAT_VER = 2;   // 2: 最後の 3分の温度が欠測を跨いだら出さないようにした
  const AVG_SEC = 10;          // 下がりは 10秒平均で見る(本体の fcDetectStep と同じ)
  const HOLDOFF_S = 60;        // 始めの 60秒は下がり・温度の速さを見ない(本体 FC_PARAMS_CELL と同じ)
  const LAST_SEC = 180;        // 最後の 3分の温度の上がり
  const RATE_SEC = 60;         // 温度の上がる速さは 60秒の差で見る
  const PLAT_LO = 0.3, PLAT_HI = 0.7;   // 平らな部分 = 入った量の 30〜70%
  const TEMP_MIN_FRAC = 0.5;   // 温度が読めた行がこれ未満なら温度の指標は出さない
  const TEMP_GAP_MAX = 30;     // 最後の 3分の温度: これより長い欠測を跨いだら出さない(跨ぐと「3分の上がり」でなくなる)
  const RISE_FULL_C = 1.0;     // 最後の 3分でこれ以上上がったら「温度も満タンの形」(仮。記録を見て決める)

  const r1 = (v, d = 1) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);

  // 指標。why = 記録の止めた理由(PEAK / VMAX / FLAT / RE)
  function features(curve, why = '') {
    const all = Array.isArray(curve && curve.rows) ? curve.rows : [];
    const end = Number.isInteger(curve && curve.irFrom) ? Math.min(curve.irFrom, all.length) : all.length;
    const rows = all.slice(0, end).filter((r) => Array.isArray(r) && Number.isFinite(r[0]) && Number.isFinite(r[1]));
    const f = { ver: FEAT_VER, n: rows.length };
    if (rows.length < AVG_SEC) return f;
    const last = rows[rows.length - 1];
    f.sec = last[0];
    f.mah = Number.isFinite(last[3]) ? r1(last[3] / 10, 0) : null;

    // 下がり: 10秒平均の最大(始めの 60秒のあと)から、最後の 10秒平均までの下がり [mV]
    let peak = -Infinity, avg = null;
    for (let k = AVG_SEC - 1; k < rows.length; k++) {
      let s = 0;
      for (let j = k - AVG_SEC + 1; j <= k; j++) s += rows[j][1];
      avg = s / AVG_SEC;
      if (rows[k][0] >= HOLDOFF_S && avg > peak) peak = avg;
    }
    if (Number.isFinite(peak)) { f.peakMv = r1(peak, 0); f.dropMv = r1(peak - avg); }

    // 平らな部分: 入った量の 30〜70% の電圧の平均と、その間の上がり [mV]
    const q = last[3];
    if (Number.isFinite(q) && q > 0) {
      const mid = rows.filter((r) => Number.isFinite(r[3]) && r[3] >= q * PLAT_LO && r[3] <= q * PLAT_HI);
      if (mid.length >= 2) {
        f.platMv = r1(mid.reduce((s, r) => s + r[1], 0) / mid.length, 0);
        f.platRiseMv = r1(mid[mid.length - 1][1] - mid[0][1], 0);
      }
    }

    // 温度
    const temps = rows.filter((r) => Number.isFinite(r[4]));
    if (temps.length >= rows.length * TEMP_MIN_FRAC && temps.length >= 2) {
      const tc = (r) => r[4] / 10;
      const tEnd = temps[temps.length - 1];
      f.t0 = r1(tc(temps[0]));
      f.tEnd = r1(tc(tEnd));
      f.tRise = r1(tc(tEnd) - tc(temps[0]));
      // 最後の 3分の上がり: 3分前の温度が欠測でずっと前(3分+30秒より前)しかないときや、
      // その間に長い欠測があるときは出さない(欠測を跨ぐと 3分より長い間の上がりになって誤判定する)
      let bi = -1;
      for (let k = temps.length - 1; k >= 0; k--) if (temps[k][0] <= tEnd[0] - LAST_SEC) { bi = k; break; }
      if (bi >= 0 && tEnd[0] - temps[bi][0] <= LAST_SEC + TEMP_GAP_MAX) {
        let gap = false;
        for (let k = bi + 1; k < temps.length; k++) if (temps[k][0] - temps[k - 1][0] > TEMP_GAP_MAX) { gap = true; break; }
        if (!gap) f.tLast3 = r1(tc(tEnd) - tc(temps[bi]));
      }
      // 60秒の差の最大(℃/分)。始めの 60秒は見ない
      let best = null, j = 0;
      for (let k = 0; k < temps.length; k++) {
        if (temps[k][0] < HOLDOFF_S + RATE_SEC) continue;
        while (j < k && temps[j + 1][0] <= temps[k][0] - RATE_SEC) j++;
        const dt = temps[k][0] - temps[j][0];
        if (dt < RATE_SEC * 0.8 || dt > RATE_SEC * 1.5) continue;
        const rate = (tc(temps[k]) - tc(temps[j])) / (dt / 60);
        if (best === null || rate > best) best = rate;
      }
      if (best !== null) f.tRateMax = r1(best, 2);
    }

    f.full = judgeFull(why, f.tLast3);
    return f;
  }

  // 入りきりの判定: 'A' ◎ PEAK で温度も上がった / 'B' ○ PEAK / 'C' △ VMAX・FLAT で温度が上がっていない(入りきっていない疑い)
  // / 'D' VMAX・FLAT だが温度は上がった / '' 判定しない(測るだけなど)
  function judgeFull(why, tLast3) {
    const warm = typeof tLast3 === 'number' && tLast3 >= RISE_FULL_C;
    if (why === 'PEAK') return warm ? 'A' : 'B';
    if (why === 'VMAX' || why === 'FLAT') return warm ? 'D' : 'C';
    return '';
  }

  const FULL_TEXT = { A: '◎ ピーク+温度', B: '○ ピーク', C: '△ 入りきっていない疑い', D: '○ 上限/伸びない(温度は上がった)' };

  // 内部抵抗の低い・中・高の 3つに分けて、止めた理由の数と入った量の平均を出す(形がなくても記録だけで出せる)。
  // items = [{ir: 25℃に直した内部抵抗, why, mah}]。ir のない記録・測るだけ(RE)は数えない。分け目は内部抵抗の 1/3・2/3 の所
  function reasonByIr(items) {
    const v = (Array.isArray(items) ? items : [])
      .filter((x) => !!x && typeof x === 'object' && typeof x.ir === 'number' && Number.isFinite(x.ir) && x.why !== 'RE')
      .sort((a, b) => a.ir - b.ir);
    if (v.length < 3) return [];
    const cut = [0, Math.round(v.length / 3), Math.round((v.length * 2) / 3), v.length];
    // 量が数でない記録は平均から外す(文字列が混ざると平均が壊れる)
    const mean = (a) => { const w = a.filter((x) => typeof x === 'number' && Number.isFinite(x)); return w.length ? w.reduce((s, x) => s + x, 0) / w.length : null; };
    const out = [];
    for (let b = 0; b < 3; b++) {
      const g = v.slice(cut[b], cut[b + 1]);
      if (!g.length) continue;
      const cnt = (w) => g.filter((x) => x.why === w).length;
      const peak = g.filter((x) => x.why === 'PEAK');
      out.push({
        lo: g[0].ir, hi: g[g.length - 1].ir, n: g.length,
        peak: cnt('PEAK'), vmax: cnt('VMAX'), flat: cnt('FLAT'),
        notPeakPct: r1(((g.length - peak.length) / g.length) * 100, 0),
        mahPeak: r1(mean(peak.map((x) => x.mah)), 0),
        mahAll: r1(mean(g.map((x) => x.mah)), 0),
      });
    }
    return out;
  }

  const api = { FEAT_VER, features, judgeFull, reasonByIr, FULL_TEXT, RISE_FULL_C };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BatteryFeat = api;
})(typeof window !== 'undefined' ? window : this);
