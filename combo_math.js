// 組み合わせラボの計算(DOM・Firestore を触らない)。
// 設計 KaedeSystem docs/superpowers/specs/2026-12-13-motor-battery-combo-design.md。
// モーターを 1個選ぶと、電池ペアごとに「出だし(パンチ)」「続けて(伸び)」の負荷時回転数を予想し、
// 上位 3ペア(電池がかぶらない)とギヤ比ごとの km/h を出す。
// 深い記録のない電池を 1400mV・総抵抗で予想すると、実測の休止電圧・すぐの分で予想する
// 深い記録のある電池より系統的に低くなる。深い記録のある電池がいる間は、その真ん中の
// 休止電圧と「すぐの分の割合」を深い記録のない電池に仮置きして、条件をそろえる。
(function (root) {
  const V_CELL_DEF = 1400;      // 深い記録が 1本もないときの電圧 mV/本(2本で 2.8V = モーター計測と同じ)
  const FEAT_VER = 1;           // battery_feat.js の FEAT_VER と合わせる(合わない古い指標は使わない)
  const DEV_CV = 1;             // 本体の充電の形の版(cv)。合わない形から出した指標は使わない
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

  // ver 2 の判定は balance.js・guide.js と同じ(数 2 と文字 "2" の両方)
  const isVer2 = (e) => !!e && (e.ver === 2 || e.ver === '2');

  // モーターラボの計測 1件 → {rm Ω, ke V/rpm, b A/rpm, L, H, rpm(計測の負荷時回転数), date}。式に乗らなければ null
  function motorFit(e) {
    if (!isVer2(e)) return null;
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

  // 機種の計測一覧 → 番号ごとに 1つ。式に乗る ver 2 の計測があれば、その一番新しい回を使う
  // (後日に手入力(ver なし)を足しても、過去の ver 2 計測で選べるままにする)。
  // ver 2 が 1回も式に乗らなければ一番新しい計測を fit なしで返す(番号は一覧に出す)
  function pickMotors(entries) {
    const by = new Map();
    (Array.isArray(entries) ? entries : []).forEach((e, idx) => {
      if (!e || !e.no) return;
      if (!by.has(e.no)) by.set(e.no, []);
      by.get(e.no).push({ e, idx, fit: motorFit(e) });
    });
    const later = (x, y) => (x.e.date || '') > (y.e.date || '')
      || ((x.e.date || '') === (y.e.date || '') && x.idx > y.idx);
    return [...by.entries()].map(([no, list]) => {
      const fits = list.filter((x) => x.fit);
      const chosen = (fits.length ? fits : list).reduce((best, x) => (later(x, best) ? x : best));
      return { no, e: chosen.e, fit: chosen.fit };
    }).sort((a, b) => String(a.no).localeCompare(String(b.no)));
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
  // 本体の深い記録の指標として使えるか。計算前・形なし・SD の形・式や形の版が古いものは使わない
  const devReady = (f) => !!f && !f.pending && !f.none && f.src === 'dev'
    && f.ver === FEAT_VER && f.cv === DEV_CV
    && num(f.rest0Mv) > 0 && num(f.irFastMohm) !== null && num(f.irFastMohm) >= 0;
  const median = (xs) => {
    const v = [...xs].sort((a, b) => a - b), m = v.length;
    return m % 2 ? v[(m - 1) / 2] : (v[m / 2 - 1] + v[m / 2]) / 2;
  };

  // 電池ごとの値。sums = BatteryLab.summarize の結果、recs = 記録、feat = {14桁: 指標}、years = {番号: 年}。
  // 深い記録は、一番新しい満充電の回(mAh・入りきり・日数と同じ回)のものだけを使う。
  // それより古い回・接触の疑い(sus)の回・測るだけ(RE)の回の深い記録は使わない。
  // 深い記録のない電池は、深い記録のある電池の真ん中の休止電圧と「すぐの分の割合」を仮置きする
  // (assumed。深い記録が 1本もなければ 1400mV・総抵抗で、出だし = 続けて)
  function cellFacts(sums, recs, feat, years, nowMs) {
    const out = [];
    for (const s of sums) {
      if (s.val === null || s.val === undefined) continue;
      const mine = recs.filter((r) => r.no === s.no).sort((a, b) => (a.dt < b.dt ? 1 : a.dt > b.dt ? -1 : 0));   // 新しい順
      const charged = mine.find((r) => r.why !== 'RE');
      const dev = charged && !charged.sus && devReady(feat[dtKey(charged.dt)]) ? feat[dtKey(charged.dt)] : null;
      const c = { no: s.no, ir25: s.val, mah: charged ? charged.mah : null, year: years && Number.isInteger(years[s.no]) ? years[s.no] : null };
      c.full = charged ? charged.why === 'PEAK' : null;
      const t = charged ? dtMs(charged.dt) : null;
      c.days = t !== null && nowMs ? Math.max(0, Math.floor((nowMs - t) / DAY_MS)) : null;
      if (dev) {
        c.deep = true;
        c.assumed = false;
        c.v0 = num(dev.rest0Mv);
        const d120 = num(dev.restDrop120Mv);
        c.v120 = d120 !== null ? Math.min(c.v0, c.v0 - d120) : c.v0;
        c.fast = num(dev.irFastMohm);
        c.slow = Math.max(0, num(dev.irSlowMohm) || 0);
      } else {
        c.deep = false;
        c.assumed = false;
        c.v0 = c.v120 = V_CELL_DEF;
        c.fast = s.val;
        c.slow = 0;
      }
      out.push(c);
    }
    const deep = out.filter((c) => c.deep);
    if (deep.length) {
      const v0 = median(deep.map((c) => c.v0));
      const v120 = Math.min(v0, median(deep.map((c) => c.v120)));
      const share = Math.min(1, Math.max(0, median(deep.map((c) => (c.fast + c.slow > 0 ? c.fast / (c.fast + c.slow) : 1)))));
      for (const c of out) {
        if (c.deep) continue;
        c.assumed = true;
        c.v0 = v0;
        c.v120 = v120;
        c.fast = c.ir25 * share;          // 総抵抗(25℃の値)を、真ん中の割合で すぐ/遅れ に分ける
        c.slow = c.ir25 - c.fast;
      }
    }
    return out;
  }

  // 百分位(0〜100、上が 100)。同じ値は同じ。並べ替えて数える(ペアが数千組でも二乗にならない)
  function pctOf(list, key) {
    const n = list.length;
    const m = new Map();
    if (n < 2) { for (const x of list) m.set(x, 50); return m; }
    const sorted = list.map((x) => x[key]).sort((a, b) => a - b);
    const less = new Map();   // 値 → それより小さいものの数
    sorted.forEach((v, i) => { if (!less.has(v)) less.set(v, i); });
    for (const x of list) m.set(x, (less.get(x[key]) / (n - 1)) * 100);
    return m;
  }

  // 全部のペア。cells = cellFacts、rx = 電池以外の抵抗 mΩ。
  // ペアは同じ生産年どうしだけ(バッテリーラボの pairs と同じ。年を書いていない電池は組まない)
  function rankPairs(m, cells, rx = 0) {
    const out = [];
    for (let i = 0; i < cells.length; i++) {
      for (let j = i + 1; j < cells.length; j++) {
        const a = cells[i], b = cells[j];
        if (a.year === null || a.year === undefined || a.year !== b.year) continue;
        const punch = predict(m, (a.v0 + b.v0) / 1000, a.fast + b.fast + rx);
        const sustain = predict(m, (a.v120 + b.v120) / 1000, a.fast + a.slow + b.fast + b.slow + rx);
        if (punch === null || sustain === null) continue;
        const odd = [punch, sustain].some((v) => Math.abs(v - m.rpm) / m.rpm >= ODD_FRAC);
        out.push({
          a: a.no, b: b.no, punch, sustain, both: (punch + sustain) / 2,
          irDiff: Math.abs(a.ir25 - b.ir25),
          mahDiff: a.mah !== null && b.mah !== null ? Math.abs(a.mah - b.mah) : null,
          deep: a.deep && b.deep, assumed: !!(a.assumed || b.assumed), full: a.full !== false && b.full !== false,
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

  const api = { motorFit, pickMotors, predict, cellFacts, rankPairs, topDisjoint, pickiness, kmh, dtKey, devReady,
    V_CELL_DEF, FEAT_VER, DEV_CV, TYPE_GAP, DIFF_BIG, PICKY_RPM, ODD_FRAC };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ComboMath = api;
})(typeof window !== 'undefined' ? window : this);
