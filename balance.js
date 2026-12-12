// 総合点(トータルバランス): 速さ 50・粘り 20・効率 20・安定性 10。基準に対する個体ごとの点(ほかの個体に左右されない)。
// KaedeSystem 本体の motor_meas_math.h(measBalOf / measAbsScore / measAbsRank)と同じ式・同じ丸め。
//   速さ = 負荷時回転数(L と H の平均)を、機種ごとの基準 rpmLo(0 点)〜rpmHi(満点)で
//   粘り = 負荷H ÷ 負荷L を、機種ごとの基準 dropLo(0 点)〜dropHi(満点)で(×10000。基準に無ければ 85%〜100%)
//   効率 = 負荷時回転数 ÷ 消費電力(wL・wH の平均。無ければ w)を、機種ごとの基準 effLo〜effHi で
//   安定性 = ばらつき(cvL・cvH の大きい方)を 3%(0 点)〜0%(満点)で
// 基準(速さ・粘り・効率)は登録されている個体の最低〜最高から自動で決める(autoRef)。
// 基準を超えれば満点・下回れば 0 点で止める。値が無い項目は 50 点。基準が無い機種は点を出さない。
// 点は分数のまま正確に足して四捨五入(ちょうど .5 は切り上げ)。分母の積が大きいので BigInt で計算する。
// 入れるのは負荷L・H の形(ver 2)の行だけ。ブラウザでは window.MotorBalance、node では module.exports
(function (root) {
  const WI = [50n, 20n, 20n, 10n];   // 重み(合計 100)
  const Q = 10000;                   // 粘り・ばらつきの細かさ(本体の表と同じ ×10000)
  const DROP_LO = 8500, DROP_HI = 10000, CV_ZERO = 300;
  const pos = (x) => Number.isFinite(x) && x > 0;
  const num = (s) => { const n = parseFloat(s); return pos(n) ? n : 0; };

  // 基準 {rpmLo, rpmHi, effLo, effHi}(本体の measRefOk と同じ範囲)。
  // 粘りの基準 dropLo・dropHi(×10000)は任意(無ければ 85%〜100%)。あるときは 2 つそろって lo < hi
  const okInt = (v, max) => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max;
  function refOk(r) {
    if (!r || typeof r !== 'object') return false;
    if (!(okInt(r.rpmLo, 200000) && okInt(r.rpmHi, 200000) && okInt(r.effLo, 65535) && okInt(r.effHi, 65535)
      && r.rpmLo < r.rpmHi && r.effLo < r.effHi)) return false;
    if (r.dropLo === undefined && r.dropHi === undefined) return true;
    return okInt(r.dropLo, 65535) && okInt(r.dropHi, 65535) && r.dropLo < r.dropHi;
  }
  const dropRange = (ref) => (ref.dropLo !== undefined ? [ref.dropLo, ref.dropHi] : [DROP_LO, DROP_HI]);

  // a/b を四捨五入(a, b は正の整数。.5 は切り上げ)。本体の measDivRound と同じ
  const divRound = (a, b) => Math.floor((2 * a + b) / (2 * b));

  // 消費電力 [1e-4 W] = 電圧(小数2桁)×電流(小数2桁)。電圧・電流が無い行(手入力など)は wL・wH から
  function powersOf(e) {
    const p = (v, i, w) => (num(v) && num(i) ? Math.round(num(v) * 100) * Math.round(num(i) * 100) : Math.round(num(w) * 10000));
    return { pl: p(e.vL, e.iL, e.wL), ph: p(e.vH, e.iH, e.wH) };
  }

  // 行の4項目(本体の measBalOf と同じ: 回転数は整数、電流・電圧は小数2桁にそろえて整数だけで出す。
  // 値が無い項目は 0)。ver 2 でない・回転数の無い行は null
  function balOf(e) {
    if (!e || e.ver !== 2) return null;
    const rpm = Math.round(num(e.rpm));
    if (!rpm) return null;
    const l = Math.round(num(e.rpmL)), h = Math.round(num(e.rpmH));
    const { pl, ph } = powersOf(e);
    let eff = 0;
    if (pl > 0 && ph > 0) eff = divRound(rpm * 20000, pl + ph);
    else if (pl + ph > 0) eff = divRound(rpm * 10000, pl + ph);
    else if (num(e.w)) eff = divRound(rpm * 10000, Math.round(num(e.w) * 10000));
    const drop = l > 0 && h > 0 ? divRound(h * 10000, l) : 0;
    const cv = Math.round(Math.max(num(e.cvL), num(e.cvH)) * Q);
    return { rpm, drop: Math.min(drop, 65535) / Q, eff: Math.min(eff, 65535), cv: cv / Q };
  }

  // 値 v を lo〜hi で 分子/分母 に(値が無ければ 1/2)
  function frac(v, lo, hi, has) {
    if (!has) return [1, 2];
    return [Math.min(Math.max(v - lo, 0), hi - lo), hi - lo];
  }

  // 1 本の総合点と項目ごとの点(基準は refOk を満たすもの)
  function scoreOne(b, ref) {
    const rpm = Math.round(b.rpm);
    const drop = Math.round(b.drop * Q), eff = Math.round(b.eff), cv = Math.round(b.cv * Q);
    const fr = [
      frac(rpm, ref.rpmLo, ref.rpmHi, rpm > 0),
      frac(drop, ...dropRange(ref), drop > 0),
      frac(eff, ref.effLo, ref.effHi, eff > 0),
      frac(CV_ZERO - cv, 0, CV_ZERO, cv > 0),   // 小さいほど良い
    ];
    const D = fr.reduce((p, [, d]) => p * BigInt(d), 1n);
    const N = fr.reduce((s, [n, d], i) => s + WI[i] * BigInt(n) * (D / BigInt(d)), 0n);
    const score = Number((2n * N + D) / (2n * D));
    const [s, d, e, t] = fr.map(([n, dd]) => n / dd);
    return { score, parts: { speed: s, drop: d, eff: e, stab: t } };
  }

  // entries = 番号ごとの最後の計測、ref = その種類の基準。返り値 Map(no → {score, rank, total, parts})。
  // 基準が無い・不正なら空の Map
  function balanceScores(entries, ref) {
    const map = new Map();
    if (!refOk(ref)) return map;
    const out = (entries || [])
      .map((e) => ({ no: e && e.no, b: balOf(e) }))
      .filter((x) => x.b)
      .map((x) => ({ no: x.no, rpm: x.b.rpm, ...scoreOne(x.b, ref) }));
    for (const r of out) {
      const better = out.filter((o) => o !== r && (o.score > r.score || (o.score === r.score && o.rpm > r.rpm))).length;
      map.set(r.no, { score: r.score, rank: better + 1, total: out.length, parts: r.parts });
    }
    return map;
  }

  // 登録されている計測から基準を自動で決める: 速さ・粘り・効率それぞれ、いちばん低い個体を 0 点、いちばん高い個体を満点。
  // entries = 番号ごとの最後の計測。速さ・効率の値の違う負荷L・H の計測が 2 本以上ないときは null。
  // 粘りだけ値がそろわない(2 本未満・全部同じ)ときは粘りの基準を付けない(85%〜100% になる)
  function autoRef(entries) {
    const bals = (entries || []).map(balOf).filter(Boolean);
    const rpms = bals.map((b) => Math.round(b.rpm)).filter((v) => v > 0);
    const effs = bals.map((b) => Math.round(b.eff)).filter((v) => v > 0);
    if (rpms.length < 2 || effs.length < 2) return null;
    const r = { rpmLo: Math.min(...rpms), rpmHi: Math.max(...rpms), effLo: Math.min(...effs), effHi: Math.max(...effs) };
    if (!refOk(r)) return null;
    const drops = bals.map((b) => Math.round(b.drop * Q)).filter((v) => v > 0);
    if (drops.length >= 2) {
      const dr = { ...r, dropLo: Math.min(...drops), dropHi: Math.max(...drops) };
      if (refOk(dr)) return dr;
    }
    return r;
  }

  // ===== 新総合(試し): 負荷L・負荷H の回転数、消費電力は真ん中の半分で満点、安定性 =====
  // 顔ぶれ(番号ごとの最新)の一番低い = 0・一番高い = 満点。電力は下から NEW_Q の間で満点、一番低い・一番高いで 0。
  // 値の無い項目・顔ぶれが全部同じ項目は満点の半分。分数のまま足して四捨五入(.5 は切り上げ)
  const NEW_W = [40n, 40n, 15n, 5n];   // 負荷L・負荷H・電力・安定性(合計 100)
  const NEW_Q = [0.25, 0.75];          // 電力の満点の範囲(下から)
  const P8 = 8;                         // 電力は平均(1/2 刻み)と 25%・75%(さらに 1/4 刻み)なので 8 倍して整数で比べる

  // 行の消費電力 [1e-4 W](L・H の平均、片方だけならその値、無ければ w)。無ければ 0
  function powerOf(e) {
    const { pl, ph } = powersOf(e);
    if (pl > 0 && ph > 0) return (pl + ph) / 2;
    if (pl + ph > 0) return pl + ph;
    return Math.round(num(e.w) * 10000);
  }
  // 低い順の値 v の q の点(間はまっすぐ)
  function quantile(v, q) {
    const k = (v.length - 1) * q, i = Math.floor(k);
    return i + 1 < v.length ? v[i] + (k - i) * (v[i + 1] - v[i]) : v[i];
  }
  // 新総合の基準。balOf が null でない行が 2 本未満なら null
  function newRefOf(entries) {
    const rows = (entries || []).filter((e) => balOf(e));
    if (rows.length < 2) return null;
    const span = (xs) => (xs.length ? [Math.min(...xs), Math.max(...xs)] : null);
    const ls = rows.map((e) => Math.round(num(e.rpmL))).filter((x) => x > 0);
    const hs = rows.map((e) => Math.round(num(e.rpmH))).filter((x) => x > 0);
    const ps = rows.map(powerOf).filter((x) => x > 0).sort((a, b) => a - b);
    const p = ps.length ? [ps[0], quantile(ps, NEW_Q[0]), quantile(ps, NEW_Q[1]), ps[ps.length - 1]] : null;
    return { l: span(ls), h: span(hs), p };
  }
  // 値 v の [lo, hi] での分数(無い・lo = hi なら 1/2)
  function spanFrac(v, r) {
    if (!(v > 0) || !r || r[0] === r[1]) return [1, 2];
    return [Math.min(Math.max(v - r[0], 0), r[1] - r[0]), r[1] - r[0]];
  }
  // 電力の分数(整数 ×P8 で計算)
  function powerFrac(p, r) {
    if (!(p > 0) || !r) return [1, 2];
    const [x, mn, q1, q3, mx] = [p, ...r].map((v) => Math.round(v * P8));
    if (mn === mx) return [1, 2];
    if (x >= q1 && x <= q3) return [1, 1];
    if (x < q1) return [Math.max(x - mn, 0), q1 - mn];
    return [Math.max(mx - x, 0), mx - q3];
  }
  // 電力の点 0〜1(テスト・画面用)
  function newPowerPart(p, r) {
    const [n, d] = powerFrac(p, r);
    return n / d;
  }
  // entries = 番号ごとの最新の計測。Map(no → {score, rank, total, parts: {l, h, power, stab}})
  function newScores(entries) {
    const map = new Map();
    const ref = newRefOf(entries);
    if (!ref) return map;
    const out = (entries || []).filter((e) => balOf(e)).map((e) => {
      const cv = Math.round(Math.max(num(e.cvL), num(e.cvH)) * Q);
      const fr = [
        spanFrac(Math.round(num(e.rpmL)), ref.l),
        spanFrac(Math.round(num(e.rpmH)), ref.h),
        powerFrac(powerOf(e), ref.p),
        frac(CV_ZERO - cv, 0, CV_ZERO, cv > 0),
      ];
      const D = fr.reduce((s, [, d]) => s * BigInt(d), 1n);
      const N = fr.reduce((s, [n, d], i) => s + NEW_W[i] * BigInt(n) * (D / BigInt(d)), 0n);
      const [l, h, power, stab] = fr.map(([n, d]) => n / d);
      return { no: e.no, rpm: balOf(e).rpm, score: Number((2n * N + D) / (2n * D)), parts: { l, h, power, stab } };
    });
    for (const r of out) {
      const better = out.filter((o) => o !== r && (o.score > r.score || (o.score === r.score && o.rpm > r.rpm))).length;
      map.set(r.no, { score: r.score, rank: better + 1, total: out.length, parts: r.parts });
    }
    return map;
  }

  const api = { balOf, balanceScores, refOk, autoRef, newRefOf, newScores, newPowerPart };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MotorBalance = api;
})(typeof window !== 'undefined' ? window : this);
