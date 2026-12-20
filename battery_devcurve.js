// バッテリーラボ: 本体の充電の形のファイル(KaedeSystem /kaede/cellcv/<日時>.csv、2026-12-13 から)を読む。
// 行の形は KaedeSystem battery_cell_curve_math.h と設計メモ cell-deep-record 1-2a。値は整数
// (電圧 0.1mV・電流 mA・量 0.1mAh・温度 0.1℃、読めないときは空)。
// 読んだ形は SD のログの形と同じ rows(battery_feat.js の features がそのまま使える)に、
// 内部抵抗の 0.1秒ごと(ir)・休ませた電圧(rest)・上がり方(jump)・止めた条件(stop)を足したもの。
(function (root) {
  const num = (s) => {
    if (s === undefined || s === null || String(s).trim() === '') return null;
    const v = Number(s);
    return Number.isFinite(v) ? v : null;
  };
  const mv = (tenth) => (tenth === null ? null : Math.round(tenth) / 10);   // 0.1mV → mV(小数 1桁)

  // curve = {lines:[...], ...} → {..., rows, irFrom, head, jump, stop, ir, rest, end}
  function fromLines(curve) {
    const src = curve && typeof curve === 'object' && !Array.isArray(curve) ? curve : {};
    const out = { ...src, rows: [], ir: [], rest: [], head: null, jump: null, stop: null, end: '' };
    for (const line of Array.isArray(curve && curve.lines) ? curve.lines : []) {
      if (typeof line !== 'string') continue;
      const f = line.split(',');
      switch (f[0]) {
        case 'H':
          out.head = { no: num(f[1]), start: f[2] || '', ma: num(f[3]), vmaxMv: mv(num(f[4])), dropMv: num(f[5]) === null ? null : num(f[5]) / 10 };
          break;
        case 'C': {
          const t = num(f[1]), avg = num(f[2]), ma = num(f[5]), q = num(f[6]);
          if (t === null || avg === null || ma === null || q === null) break;
          out.rows.push([t, mv(avg), ma, q, num(f[7])]);
          break;
        }
        case 'J':
          out.jump = { v0Mv: mv(num(f[1])), v2aMv: mv(num(f[2])), vmaxMv: mv(num(f[3])) };
          break;
        case 'S':
          out.stop = { t: num(f[1]), why: f[2] || '', avgMv: mv(num(f[3])), peakMv: mv(num(f[4])), dropMv: num(f[5]) === null ? null : num(f[5]) / 10 };
          break;
        case 'I': {
          const ms = num(f[1]), v = num(f[2]), ma = num(f[3]), k = num(f[4]), hi = num(f[5]);
          if ([ms, v, ma, k, hi].some((x) => x === null)) break;
          out.ir.push([ms, mv(v), ma, k, hi]);
          break;
        }
        case 'R': {
          const s = num(f[1]), v = num(f[2]);
          if (s === null || v === null) break;
          out.rest.push([s, mv(v), num(f[3])]);
          break;
        }
        case 'E':
          out.end = f[1] || '';
          break;
        default:
      }
    }
    out.irFrom = out.rows.length;   // 内部抵抗の所は C に入っていない(I に分けてある)
    delete out.lines;
    return out;
  }

  const r1 = (v, d = 1) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
  const median = (a) => {
    if (!a.length) return null;
    const s = [...a].sort((x, y) => x - y);
    return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  };

  // 内部抵抗のすぐの分・遅れの分 [mΩ]。各回の 2A → 0.5A の切りかえで、
  //   すぐの分 = 2A の最後の電圧 − 0.5A の最初の電圧、遅れの分 = 0.5A の最初 − 0.5A の最後(を電流の差で割る)
  function irSplit(ir) {
    const fast = [], slow = [];
    const all = (Array.isArray(ir) ? ir : []).filter((r) => Array.isArray(r) && r.slice(0, 5).every((x) => Number.isFinite(x)));
    for (const k of [0, 1, 2]) {
      const rows = all.filter((r) => r[3] === k);
      const at = rows.findIndex((r, i) => i > 0 && r[4] === 0 && rows[i - 1][4] === 1);
      if (at < 0) continue;
      const hi = rows[at - 1];
      const lo = rows.slice(at).filter((r) => r[4] === 0);
      if (lo.length < 3) continue;
      const dI = hi[2] - median(lo.slice(1).map((r) => r[2]));
      if (!(dI > 500)) continue;
      fast.push(((hi[1] - lo[0][1]) / dI) * 1000);
      slow.push(((lo[0][1] - lo[lo.length - 1][1]) / dI) * 1000);
    }
    return { irFastMohm: r1(median(fast)), irSlowMohm: r1(median(slow)), irRounds: fast.length };
  }

  // 本体の形だけから出せる指標(休ませた電圧・内部抵抗の分け方・上がり方)
  function devFeatures(dev) {
    const f = {};
    if (!dev || typeof dev !== 'object') return f;
    // 壊れた形(rest / ir がない・行が配列でない)でも画面全体を落とさない
    const rest = (Array.isArray(dev.rest) ? dev.rest : []).filter((x) => Array.isArray(x) && Number.isFinite(x[0]) && Number.isFinite(x[1]));
    const at = (s) => { const r = rest.find((x) => x[0] === s); return r ? r[1] : null; };
    const r0 = at(0), r60 = at(60), r120 = at(120);
    if (r0 !== null) f.rest0Mv = r1(r0);
    if (r0 !== null && r60 !== null) f.restDrop60Mv = r1(r0 - r60);
    if (r0 !== null && r120 !== null) f.restDrop120Mv = r1(r0 - r120);
    if (typeof dev.end === 'string' && dev.end) f.restEnd = dev.end;
    if (Array.isArray(dev.ir) && dev.ir.length) Object.assign(f, irSplit(dev.ir));
    if (dev.jump && Number.isFinite(dev.jump.v0Mv) && Number.isFinite(dev.jump.v2aMv)) f.jumpMv = r1(dev.jump.v2aMv - dev.jump.v0Mv, 0);
    return f;
  }

  const api = { fromLines, irSplit, devFeatures };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BatteryDevCurve = api;
})(typeof window !== 'undefined' ? window : this);
