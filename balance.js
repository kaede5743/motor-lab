// 総合点(統一式): 負荷L 30・負荷H 40・効率 20・安定性 10。粘り(H÷L)は入れない
// (L と H を別々に見るので、粘りは結果として含まれている)。
// 基準はその機種の登録個体の中央値。中央値ちょうどで各項目半分、負荷L・負荷H は中央値の
// +3% で満点・-3% で 0 点。効率は個体差の幅が回転数のおよそ倍あるため ±6% で満点/0 にする
// (±3% だと効率だけ満点/0 に張り付く個体が多くなる)。安定性は従来どおり ばらつき 0% 満点・3% 以上 0 点。
// 機種ごとに中央値を基準にするので、機種が違っても点の分布はそろう(絶対性能の比較にはならない)。
// 値が無い項目・値のある個体が 2 本未満の項目は半分。個体が 2 本未満の機種は点を出さない。
// 中央値は ×2 の整数で持つ(個数が偶数だと中央値が .5 刻みになるため)。本体へ渡す基準もこの形で、
// 本体 motor_meas_math.h(measBalOf / measAbsScore / measAbsRank)と同じ式・同じ丸めになる。
// 点は分数のまま正確に足して四捨五入(ちょうど .5 は切り上げ)。分母の積が大きいので BigInt で計算する。
// 入れるのは負荷L・H の形(ver 2)の行だけ。同じ番号の計測が複数あれば、一番新しい ver 2 の回を使う。
// ブラウザでは window.MotorBalance、node では module.exports
(function (root) {
  const WI = [30n, 40n, 20n, 10n];   // 負荷L・負荷H・効率・安定性(合計 100)
  const Q = 10000;                   // ばらつきの細かさ(本体の表と同じ ×10000)
  const CV_ZERO = 300;               // ばらつき 3%(×10000)で 0 点、0% で満点
  const PCT = 3, PCT_EFF = 6;        // 中央値からこの % で満点/0(効率は個体差が広いので倍)
  const pos = (x) => Number.isFinite(x) && x > 0;
  const num = (s) => { const n = parseFloat(s); return pos(n) ? n : 0; };

  // 基準 {medL2, medH2, medEff2} = 負荷L・負荷H・効率の中央値 ×2(本体の measRefOk と同じ範囲)。
  // 項目ごとに 0 なら「その項目の基準が無い」(半分)。全部 0 は基準が無い
  const okMed = (v, max) => v === 0 || (typeof v === 'number' && Number.isInteger(v) && v >= 2 && v <= max);
  function refOk(r) {
    if (!r || typeof r !== 'object') return false;
    if (!(okMed(r.medL2, 400000) && okMed(r.medH2, 400000) && okMed(r.medEff2, 131070))) return false;
    return r.medL2 > 0 || r.medH2 > 0 || r.medEff2 > 0;
  }

  // a/b を四捨五入(a, b は正の整数。.5 は切り上げ)。本体の measDivRound と同じ
  const divRound = (a, b) => Math.floor((2 * a + b) / (2 * b));

  // 消費電力 [1e-4 W] = 電圧(小数2桁)×電流(小数2桁)。電圧・電流が無い行(手入力など)は wL・wH から
  function powersOf(e) {
    const p = (v, i, w) => (num(v) && num(i) ? Math.round(num(v) * 100) * Math.round(num(i) * 100) : Math.round(num(w) * 10000));
    return { pl: p(e.vL, e.iL, e.wL), ph: p(e.vH, e.iH, e.wH) };
  }

  // ver 2 の判定は combo_math.js・guide.js と同じ(数 2 と文字 "2" の両方)
  const isVer2 = (e) => !!e && (e.ver === 2 || e.ver === '2');

  // 行の項目(本体の measBalOf と同じ: 回転数は整数、電流・電圧は小数2桁にそろえて整数だけで出す。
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
    return { rpm, l, h, drop: Math.min(drop, 65535) / Q, eff: Math.min(eff, 65535), cv: cv / Q };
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

  // 中央値 ×2(値のある個体が 2 本未満なら 0 = 基準が無い)
  function median2(vals) {
    const xs = vals.filter((v) => v > 0).sort((a, b) => a - b);
    if (xs.length < 2) return 0;
    const m = xs.length >> 1;
    return xs.length % 2 ? xs[m] * 2 : xs[m - 1] + xs[m];
  }

  // 登録されている計測から基準を決める: 負荷L・負荷H・効率それぞれの中央値 ×2。
  // 個体が 2 本未満なら null(中央値が自分自身になってしまうため)
  function medianRef(entries) {
    const bals = latestVer2(entries).map(balOf);
    if (bals.length < 2) return null;
    const r = {
      medL2: median2(bals.map((b) => b.l)),
      medH2: median2(bals.map((b) => b.h)),
      medEff2: median2(bals.map((b) => Math.round(b.eff))),
    };
    return refOk(r) ? r : null;
  }

  const clampFrac = (n, d) => [Math.min(Math.max(n, 0), d), d];
  // 値 v の分数: 中央値 m = med2/2 として (v − m×(1−a)) ÷ (m×2a)、a = PCT/100
  //   → (200·v − (100−PCT)·med2) ÷ (2·PCT·med2)。値・基準が無ければ半分
  function medFrac(v, med2, pct = PCT) {
    if (!(v > 0) || !(med2 > 0)) return [1, 2];
    return clampFrac(200 * v - (100 - pct) * med2, 2 * pct * med2);
  }
  // 安定性: ばらつき 0% 満点・3% 以上 0 点(値が無ければ半分)
  function stabFrac(cv) {
    if (!(cv > 0)) return [1, 2];
    return clampFrac(CV_ZERO - cv, CV_ZERO);
  }

  // 1 本の総合点と項目ごとの点(基準は refOk を満たすもの)
  function scoreOne(b, ref) {
    const fr = [
      medFrac(b.l, ref.medL2),
      medFrac(b.h, ref.medH2),
      medFrac(Math.round(b.eff), ref.medEff2, PCT_EFF),
      stabFrac(Math.round(b.cv * Q)),
    ];
    const D = fr.reduce((p, [, d]) => p * BigInt(d), 1n);
    const N = fr.reduce((s, [n, d], i) => s + WI[i] * BigInt(n) * (D / BigInt(d)), 0n);
    const score = Number((2n * N + D) / (2n * D));
    const [l, h, eff, stab] = fr.map(([n, d]) => n / d);
    return { score, parts: { l, h, eff, stab } };
  }

  // entries = 計測の一覧(同じ番号が複数あれば一番新しい ver 2 の回)。
  // ref を渡せばその基準で、渡さなければ顔ぶれの中央値で出す。個体が 2 本未満・基準が不正なら空の Map。
  // 返り値 Map(no → {score, rank, total, parts})
  function balanceScores(entries, ref) {
    const map = new Map();
    const rows = latestVer2(entries);
    if (rows.length < 2) return map;
    const r = ref === undefined ? medianRef(rows) : ref;
    if (!refOk(r)) return map;
    const out = rows
      .map((e) => ({ no: e.no, b: balOf(e) }))
      .map((x) => ({ no: x.no, rpm: x.b.rpm, ...scoreOne(x.b, r) }));
    for (const row of out) {
      const better = out.filter((o) => o !== row && (o.score > row.score || (o.score === row.score && o.rpm > row.rpm))).length;
      map.set(row.no, { score: row.score, rank: better + 1, total: out.length, parts: row.parts });
    }
    return map;
  }

  const api = { balOf, balanceScores, refOk, medianRef, autoRef: medianRef };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MotorBalance = api;
})(typeof window !== 'undefined' ? window : this);
