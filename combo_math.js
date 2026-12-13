// 組み合わせラボの計算(DOM・Firestore を触らない)。
// 設計 KaedeSystem docs/superpowers/specs/2026-12-13-motor-battery-combo-design.md。
// モーターを 1個選ぶと、電池ペアごとに「出だし(パンチ)」「続けて(伸び)」の負荷時回転数を予想し、
// 上位 3ペア(電池がかぶらない)とギヤ比ごとの km/h を出す。
(function (root) {
  const V_CELL_DEF = 1400;      // 深い記録のない電池の電圧 mV/本(2本で 2.8V = モーター計測と同じ)
  const RM_MAX = 2;             // Ω。これより大きい・0 以下は式に乗らない個体
  const KE_MIN = 2e-5, KE_MAX = 1e-3;   // V/rpm。3V で 3000〜150000rpm の外は式に乗らない個体
  const ODD_FRAC = 0.3;         // 予想が計測の負荷時回転数からこれ以上ずれたら「?」
  const TYPE_GAP = 30;          // 型: 出だしと続けての百分位の差(仮)
  const DIFF_BIG = 10;          // ペアの 25℃の値の差がこれ以上なら「差が大きい」(mΩ、仮)
  const PICKY_RPM = 150;        // 1位と真ん中のペアの差がこれ未満なら「電池を選ばない」(仮)
  const DAY_MS = 86400000;

  const num = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const pt = (e, s) => {
    const v = num(e['v' + s]), i = num(e['i' + s]), rpm = num(e['rpm' + s]);
    return v > 0 && i > 0 && rpm > 0 ? { v, i, rpm } : null;
  };

  // モーターラボの計測 1件 → {rm Ω, ke V/rpm, b A/rpm, L, H, rpm(計測の負荷時回転数), date}。式に乗らなければ null
  function motorFit(e) {
    if (!e || num(e.ver) !== 2) return null;
    const L23 = pt(e, 'L23'), L = pt(e, 'L'), H = pt(e, 'H'), Nl = pt(e, 'Nl');
    if (!L) return null;
    const pts = [L23, L, H, Nl].filter(Boolean);
    if (pts.length < 2) return null;
    let sii = 0, sir = 0, srr = 0, siv = 0, srv = 0;
    for (const p of pts) { sii += p.i * p.i; sir += p.i * p.rpm; srr += p.rpm * p.rpm; siv += p.i * p.v; srv += p.rpm * p.v; }
    const det = sii * srr - sir * sir;
    if (!(Math.abs(det) > 1e-9 * sii * srr)) return null;
    const rm = (siv * srr - srv * sir) / det;
    const ke = (sii * srv - sir * siv) / det;
    if (!(rm > 0 && rm <= RM_MAX && ke >= KE_MIN && ke <= KE_MAX)) return null;
    let b = 0;
    if (L23 && L.rpm !== L23.rpm) b = Math.max(0, (L.i - L23.i) / (L.rpm - L23.rpm));
    const rpm = num(e.rpm) || (H ? (L.rpm + H.rpm) / 2 : L.rpm);
    return { rm, ke, b, L, H, rpm, date: e.date || '', no: e.no };
  }

  // 計測点 p に合わせた予想: E [V]・Rb [Ω] のときの回転数
  const rpmAt = (m, p, E, Rb) => p.rpm + (E - p.v - Rb * p.i) / (m.ke + (m.rm + Rb) * m.b);

  // ペアの予想。e = {E V, rb mΩ} → 負荷時回転数(L・H の平均)
  function predict(m, E, rbMohm) {
    const Rb = rbMohm / 1000;
    const l = rpmAt(m, m.L, E, Rb);
    const v = m.H ? (l + rpmAt(m, m.H, E, Rb)) / 2 : l;
    return v > 0 ? v : null;
  }

  const dtMs = (dt) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(dt || '');
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - 9 * 3600000 : null;   // 本体の時計は日本時間
  };
  const dtKey = (dt) => (typeof dt === 'string' ? dt.replace(/[^0-9]/g, '').slice(0, 14) : '');
  const devReady = (f) => !!f && !f.pending && !f.none && f.src === 'dev' && num(f.rest0Mv) !== null && num(f.irFastMohm) !== null;

  // 電池ごとの値。sums = BatteryLab.summarize の結果、recs = 記録、feat = {14桁: 指標}、years = {番号: 年}
  function cellFacts(sums, recs, feat, years, nowMs) {
    const out = [];
    for (const s of sums) {
      if (s.val === null || s.val === undefined) continue;
      const mine = recs.filter((r) => r.no === s.no).sort((a, b) => (a.dt < b.dt ? 1 : a.dt > b.dt ? -1 : 0));   // 新しい順
      const charged = mine.find((r) => r.why !== 'RE');
      const dev = mine.map((r) => feat[dtKey(r.dt)]).find(devReady) || null;
      const c = { no: s.no, ir25: s.val, mah: charged ? charged.mah : null, year: years && Number.isInteger(years[s.no]) ? years[s.no] : null };
      c.full = charged ? charged.why === 'PEAK' : null;
      const t = charged ? dtMs(charged.dt) : null;
      c.days = t !== null && nowMs ? Math.max(0, Math.floor((nowMs - t) / DAY_MS)) : null;
      if (dev) {
        c.deep = true;
        c.v0 = num(dev.rest0Mv);
        const d120 = num(dev.restDrop120Mv);
        c.v120 = d120 !== null ? c.v0 - d120 : c.v0;
        c.fast = num(dev.irFastMohm);
        c.slow = Math.max(0, num(dev.irSlowMohm) || 0);
      } else {
        c.deep = false;
        c.v0 = c.v120 = V_CELL_DEF;
        c.fast = s.val;
        c.slow = 0;
      }
      out.push(c);
    }
    return out;
  }

  // 百分位(0〜100、上が 100)。同じ値は同じ
  function pctOf(list, key) {
    const n = list.length;
    const m = new Map();
    for (const x of list) m.set(x, n < 2 ? 50 : (list.filter((y) => y[key] < x[key]).length / (n - 1)) * 100);
    return m;
  }

  // 全部のペア。cells = cellFacts、rx = 電池以外の抵抗 mΩ
  function rankPairs(m, cells, rx = 0) {
    const anyYear = cells.some((c) => c.year !== null);
    const out = [];
    for (let i = 0; i < cells.length; i++) {
      for (let j = i + 1; j < cells.length; j++) {
        const a = cells[i], b = cells[j];
        if (anyYear && (a.year === null || a.year !== b.year)) continue;
        const punch = predict(m, (a.v0 + b.v0) / 1000, a.fast + b.fast + rx);
        const sustain = predict(m, (a.v120 + b.v120) / 1000, a.fast + a.slow + b.fast + b.slow + rx);
        if (punch === null || sustain === null) continue;
        const odd = [punch, sustain].some((v) => Math.abs(v - m.rpm) / m.rpm >= ODD_FRAC);
        out.push({
          a: a.no, b: b.no, punch, sustain, both: (punch + sustain) / 2,
          irDiff: Math.abs(a.ir25 - b.ir25),
          mahDiff: a.mah !== null && b.mah !== null ? Math.abs(a.mah - b.mah) : null,
          deep: a.deep && b.deep, full: a.full !== false && b.full !== false,
          days: a.days !== null && b.days !== null ? Math.max(a.days, b.days) : null,
          odd, bigDiff: Math.abs(a.ir25 - b.ir25) >= DIFF_BIG,
        });
      }
    }
    // 型: 深い記録のあるペアどうしで、出だしと続けての順位(百分位)の差
    const deep = out.filter((p) => p.deep);
    const pp = pctOf(deep, 'punch'), ps = pctOf(deep, 'sustain');
    for (const p of out) {
      if (!p.deep || deep.length < 3) { p.type = null; continue; }
      const g = pp.get(p) - ps.get(p);
      p.type = g >= TYPE_GAP ? 'punch' : g <= -TYPE_GAP ? 'sustain' : 'balance';
    }
    return out;
  }

  // 見方 key('punch' | 'sustain' | 'both')の高い順に、電池がかぶらないように n組
  function topDisjoint(pairs, key, n = 3) {
    const used = new Set();
    const out = [];
    for (const p of [...pairs].sort((x, y) => y[key] - x[key])) {
      if (used.has(p.a) || used.has(p.b)) continue;
      used.add(p.a); used.add(p.b);
      out.push(p);
      if (out.length >= n) break;
    }
    return out;
  }

  // 電池を選ぶモーターか: 1位と真ん中のペアの差 [rpm]
  function pickiness(pairs, key) {
    if (pairs.length < 2) return null;
    const v = pairs.map((p) => p[key]).sort((x, y) => y - x);
    const k = v.length;
    const med = k % 2 ? v[(k - 1) / 2] : (v[k / 2 - 1] + v[k / 2]) / 2;
    const gap = v[0] - med;
    return { gap, picky: gap >= PICKY_RPM };
  }

  // モーターラボの calcSpeedKmh・本体 spSpeedKmh と同じ式
  function kmh(rpm, gear, tireMm) {
    if (!rpm || !gear || !tireMm) return null;
    return (rpm / gear) * (tireMm * Math.PI) * 60 / 1000000;
  }

  const api = { motorFit, predict, cellFacts, rankPairs, topDisjoint, pickiness, kmh, dtKey, devReady,
    V_CELL_DEF, TYPE_GAP, DIFF_BIG, PICKY_RPM, ODD_FRAC };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ComboMath = api;
})(typeof window !== 'undefined' ? window : this);
