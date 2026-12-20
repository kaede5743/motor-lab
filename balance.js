// 総合点(トータルバランス): 速さ 50・粘り 20・効率 20・安定性 10。基準に対する個体ごとの点(ほかの個体に左右されない)。
// KaedeSystem 本体の motor_meas_math.h(measBalOf / measAbsScore / measAbsRank)と同じ式・同じ丸め。
//   速さ = 負荷時回転数(L と H の平均)を、機種ごとの基準 rpmLo(0 点)〜rpmHi(満点)で
//   粘り = 負荷H ÷ 負荷L を、機種ごとの基準 dropLo(0 点)〜dropHi(満点)で(×10000。基準に無ければ 85%〜100%)
//   効率 = 負荷時回転数 ÷ 消費電力(wL・wH の平均。無ければ w)を、機種ごとの基準 effLo〜effHi で
//   安定性 = ばらつき(cvL・cvH の大きい方)を 3%(0 点)〜0%(満点)で
// 基準(速さ・粘り・効率)は登録されている個体の最低〜最高から自動で決める(autoRef)。
// 基準を超えれば満点・下回れば 0 点で止める。値が無い項目は 50 点。基準が無い機種は点を出さない。
// 点は分数のまま正確に足して四捨五入(ちょうど .5 は切り上げ)。分母の積が大きいので BigInt で計算する。
// 入れるのは負荷L・H の形(ver 2)の行だけ。同じ番号の計測が複数あれば、一番新しい ver 2 の回を使う
// (後日に手入力(ver なし)を足しても、過去の ver 2 計測で点が出るままにする)。
// ブラウザでは window.MotorBalance、node では module.exports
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

  // ver 2 の判定は combo_math.js・guide.js と同じ(数 2 と文字 "2" の両方)
  const isVer2 = (e) => !!e && (e.ver === 2 || e.ver === '2');

  // 行の4項目(本体の measBalOf と同じ: 回転数は整数、電流・電圧は小数2桁にそろえて整数だけで出す。
  // 値が無い項目は 0)。ver 2 でない・回転数の無い行は null
  function balOf(e) {
    if (!isVer2(e)) return null;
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

  // 番号ごとに一番新しい、点の出せる ver 2 の計測だけに絞る(同日なら後ろの行)。
  // 番号の無い行はそのまま。手入力(ver なし)や回転数の無い ver 2 は、過去の ver 2 を消さない
  function latestVer2(entries) {
    const by = new Map();
    const noNo = [];
    (entries || []).forEach((e, idx) => {
      if (!balOf(e)) return;
      if (!e.no) { noNo.push(e); return; }
      const cur = by.get(e.no);
      const later = !cur || (e.date || '') > (cur.e.date || '')
        || ((e.date || '') === (cur.e.date || '') && idx > cur.idx);
      if (later) by.set(e.no, { e, idx });
    });
    return [...noNo, ...[...by.values()].map((x) => x.e)];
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

  // entries = 計測の一覧(同じ番号が複数あれば一番新しい ver 2 の回)、ref = その種類の基準。
  // 返り値 Map(no → {score, rank, total, parts})。基準が無い・不正なら空の Map
  function balanceScores(entries, ref) {
    const map = new Map();
    if (!refOk(ref)) return map;
    const out = latestVer2(entries)
      .map((e) => ({ no: e.no, b: balOf(e) }))
      .map((x) => ({ no: x.no, rpm: x.b.rpm, ...scoreOne(x.b, ref) }));
    for (const r of out) {
      const better = out.filter((o) => o !== r && (o.score > r.score || (o.score === r.score && o.rpm > r.rpm))).length;
      map.set(r.no, { score: r.score, rank: better + 1, total: out.length, parts: r.parts });
    }
    return map;
  }

  // 登録されている計測から基準を自動で決める: 速さ・粘り・効率それぞれ、いちばん低い個体を 0 点、いちばん高い個体を満点。
  // entries = 計測の一覧(同じ番号が複数あれば一番新しい ver 2 の回)。
  // 速さ・効率の値の違う負荷L・H の計測が 2 本以上ないときは null。
  // 粘りだけ値がそろわない(2 本未満・全部同じ)ときは粘りの基準を付けない(85%〜100% になる)
  function autoRef(entries) {
    const bals = latestVer2(entries).map(balOf);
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

  // ===== 新総合(試し): 顔ぶれの平均から振る =====
  // 負荷L・負荷H: 平均ちょうど = 半分、平均より NEW_SPEED_PCT% 速ければ満点・同じだけ遅ければ 0(間はまっすぐ)。
  // 消費電力: 平均ちょうど = 満点、上でも下でも平均の NEW_POWER_PCT% 離れたら 0。安定性は今の総合と同じ。
  // 平均は値のある計測だけで出し、値のある計測が 2本未満の項目・値の無い項目は半分。
  // 平均 = 合計 ÷ 本数 のまま式に入れて、分数のまま足して四捨五入(.5 は切り上げ)
  const NEW_W = [40n, 40n, 15n, 5n];   // 負荷L・負荷H・電力・安定性(合計 100)
  const NEW_SPEED_PCT = 3;             // 負荷L・H: 平均からこの % で満点/0
  const NEW_POWER_PCT = 10;            // 電力: 平均からこの % 離れて 0

  // 行の消費電力 [1e-4 W] の 2 倍(L・H の平均が 1/2 刻みになるので整数にそろえる)。無ければ 0
  function power2Of(e) {
    const { pl, ph } = powersOf(e);
    if (pl > 0 && ph > 0) return pl + ph;
    if (pl + ph > 0) return 2 * (pl + ph);
    return 2 * Math.round(num(e.w) * 10000);
  }
  const rpmLOf = (e) => Math.round(num(e.rpmL));
  const rpmHOf = (e) => Math.round(num(e.rpmH));
  // 値の合計と本数(値のある計測が 2 本未満なら null)
  function sumOf(rows, f) {
    const xs = rows.map(f).filter((x) => x > 0);
    return xs.length >= 2 ? { s: xs.reduce((a, b) => a + b, 0), n: xs.length } : null;
  }
  function newStats(entries) {
    const rows = latestVer2(entries);
    if (rows.length < 2) return null;
    return { rows, l: sumOf(rows, rpmLOf), h: sumOf(rows, rpmHOf), p: sumOf(rows, power2Of) };
  }
  // 新総合の平均(負荷L・負荷H は rpm、電力は 1e-4 W)。顔ぶれが 2 本未満なら null、項目ごとに無ければ null
  function newRefOf(entries) {
    const st = newStats(entries);
    if (!st) return null;
    const avg = (x, k = 1) => (x ? x.s / x.n / k : null);
    return { l: avg(st.l), h: avg(st.h), p: avg(st.p, 2) };
  }
  const clampFrac = (n, d) => [Math.min(Math.max(n, 0), d), d];
  // 負荷L・H の分数: (v − 平均×(1−a)) ÷ (平均×2a)、平均 = s/n、a = PCT/100 → (100·n·v − (100−PCT)·s) ÷ (2·PCT·s)
  function speedFrac(v, x) {
    if (!(v > 0) || !x) return [1, 2];
    return clampFrac(100 * x.n * v - (100 - NEW_SPEED_PCT) * x.s, 2 * NEW_SPEED_PCT * x.s);
  }
  // 電力の分数: 1 − |v − 平均| ÷ (平均×b) → (PCT·s − 100·|n·v − s|) ÷ (PCT·s)
  function powerFrac(v, x) {
    if (!(v > 0) || !x) return [1, 2];
    return clampFrac(NEW_POWER_PCT * x.s - 100 * Math.abs(x.n * v - x.s), NEW_POWER_PCT * x.s);
  }
  // 電力の点 0〜1(テスト・画面用)。p と平均 avg は同じ単位
  function newPowerPart(p, avg) {
    const [n, d] = powerFrac(p, { s: avg, n: 1 });
    return n / d;
  }
  // entries = 計測の一覧(同じ番号が複数あれば一番新しい ver 2 の回)。Map(no → {score, rank, total, parts: {l, h, power, stab}})
  function newScores(entries) {
    const map = new Map();
    const st = newStats(entries);
    if (!st) return map;
    const out = st.rows.map((e) => {
      const cv = Math.round(Math.max(num(e.cvL), num(e.cvH)) * Q);
      const fr = [
        speedFrac(rpmLOf(e), st.l),
        speedFrac(rpmHOf(e), st.h),
        powerFrac(power2Of(e), st.p),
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
