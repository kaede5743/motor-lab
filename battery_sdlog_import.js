// バッテリーラボ: KaedeSystem 本体の SD の充電ごとのログ(/kaede/<日時>.csv)を読み、
// 1本の満充電の回を、バッテリーラボの記録と結びつけて「充電の形」にする。
// 設計 KaedeSystem docs/superpowers/specs/2026-12-13-cell-deep-record-design.md の 3-3。
//
// ログの形(本体 battery_sdlog.ino):
//   datetime,elapsed_s,state,state_sub,mode,preset_v,v_out,i_out,vin,temp_c,mah[,bat_temp_c]
//   bat_temp_c(電池の温度、NCIR)は 0fd897e からの列。temp_c は PPS 自身の温度なので使わない。
//   値は 1秒ごとのその時の読み値(止める判定に入れた 1秒平均ではない)。
(function (root) {
  const CELL_V_MAX = 2.2;        // 1本の充電中の電圧はこれ未満(2本は 2.4V より上)
  const MATCH_SEC = 90;          // 記録の日時(止めた時刻)とログの最後の行の差
  const MATCH_MAH = 15;          // 記録の量とログの最後の量の差
  const IR_LOW_A = 1.2;          // 内部抵抗を測っている所: 0.5A の段の電流はこれ未満
  const IR_HI_SEC = 4;           // 内部抵抗の 1回目の 2A の段(本体 CELL_IR_HI_MS)
  const IR_LOOK_ROWS = 40;       // 内部抵抗の所を探す、最後からの行数(3回 × 7秒 = 21秒 + 余り)

  const DT_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;

  // "YYYY-MM-DD HH:MM:SS" → 秒(時計の時刻をそのまま数える。時差は気にしない: 同じ時計どうしの比べだけに使う)
  function dtSec(dt) {
    const m = DT_RE.exec(dt || '');
    if (!m) return null;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000;
  }

  // ログの名前 "20261129_140312.csv" → "2026-11-29 14:03:12"(読めなければ null)
  function nameDt(name) {
    const m = /(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})\.csv$/i.exec(name || '');
    return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}` : null;
  }

  // 記録の日時 "2026-11-29 14:03:12" → 文書の名前に使う "20261129140312"
  function dtKey(dt) {
    return typeof dt === 'string' ? dt.replace(/[^0-9]/g, '').slice(0, 14) : '';
  }

  const num = (s) => {
    if (s === undefined || s === null || String(s).trim() === '') return null;
    const v = Number(s);
    return Number.isFinite(v) ? v : null;
  };

  // ログ 1つを読む。返す: {ok, reason, kind, rows, hasTemp, startDt, endDt, endMah, irFrom, file}
  //   reason: 'clock'(時計なし) / 'empty'(満充電の行がない) / 'pack'(2本) / 'format'(形が違う)
  //   rows: [{t: 始めからの秒, v: V, i: A, mah, bt: 電池の温度 ℃ | null}](満充電の行だけ)
  //   irFrom: 内部抵抗を測っている所の始まりの行の番号(なければ rows.length)
  function parseLog(text, file = '') {
    const out = { ok: false, reason: '', kind: '', rows: [], hasTemp: false, startDt: null, endDt: null, endMah: 0, irFrom: 0, file };
    if (/^cycle_\d+\.csv$/i.test(file.split('/').pop() || '')) { out.reason = 'clock'; return out; }
    const lines = String(text || '').split(/\r?\n/);
    const head = (lines[0] || '').trim().split(',');
    const col = (name) => head.indexOf(name);
    const cDt = col('datetime'), cMode = col('mode'), cV = col('v_out'), cI = col('i_out'), cMah = col('mah'), cBt = col('bat_temp_c'), cEl = col('elapsed_s');
    if (cDt < 0 || cMode < 0 || cV < 0 || cI < 0 || cMah < 0) { out.reason = 'format'; return out; }
    let t0 = null, vmax = 0, sawClockless = false;
    for (let k = 1; k < lines.length; k++) {
      const f = lines[k].split(',');
      if (f.length < head.length - 1) continue;
      if (f[cMode] !== 'FULL') continue;
      const dt = f[cDt];
      const s = dtSec(dt);
      if (s === null || +dt.slice(0, 4) < 2020) { sawClockless = true; continue; }
      const v = num(f[cV]), i = num(f[cI]), mah = num(f[cMah]);
      if (v === null || i === null || mah === null) continue;
      if (t0 === null) { t0 = s; out.startDt = dt; }
      const bt = cBt >= 0 ? num(f[cBt]) : null;
      if (bt !== null) out.hasTemp = true;
      out.rows.push({ t: s - t0, v, i, mah, bt, el: cEl >= 0 ? num(f[cEl]) : null });
      out.endDt = dt;
      out.endMah = mah;
      if (v > vmax) vmax = v;
    }
    if (!out.rows.length) { out.reason = sawClockless ? 'clock' : 'empty'; return out; }
    if (vmax >= CELL_V_MAX) { out.reason = 'pack'; out.kind = 'pack'; return out; }
    out.kind = 'cell';
    out.irFrom = irStart(out.rows);
    out.ok = true;
    return out;
  }

  // 内部抵抗を測っている所(最後の 2A/0.5A のくり返し)の始まり。最後の IR_LOOK_ROWS 行の中で、
  // はじめて電流が IR_LOW_A 未満になった行から、1回目の 2A の段(4秒)だけ前。なければ rows.length
  function irStart(rows) {
    const from = Math.max(0, rows.length - IR_LOOK_ROWS);
    for (let k = from; k < rows.length; k++) {
      if (rows[k].i < IR_LOW_A) {
        const tLow = rows[k].t;
        let j = k;
        while (j > 0 && rows[j - 1].t >= tLow - IR_HI_SEC) j--;
        return j;
      }
    }
    return rows.length;
  }

  // ログを記録と結びつける。recs = バッテリーラボの記録(消した記録はもう入っていない)
  // 返す: {status: 'match' | 'none' | 'multi', rec, cands}
  function matchLog(log, recs) {
    const end = dtSec(log.endDt);
    const startName = nameDt(log.file);
    const nameS = startName ? dtSec(startName) : null;
    const cands = [];
    for (const r of recs) {
      const rs = dtSec(r.dt);
      if (rs === null || end === null) continue;
      if (r.dt.slice(0, 10) !== log.endDt.slice(0, 10)) continue;
      if (Math.abs(rs - end) > MATCH_SEC) continue;
      if (typeof r.mah !== 'number' || Math.abs(r.mah - log.endMah) > MATCH_MAH) continue;
      // ログの名前(始めた日時)と「記録の日時 − 記録の秒数」も合うか(記録に秒数がないときは見ない)
      if (nameS !== null && typeof r.sec === 'number' && Math.abs(rs - r.sec - nameS) > MATCH_SEC) continue;
      cands.push(r);
    }
    if (cands.length === 1) return { status: 'match', rec: cands[0], cands };
    if (cands.length > 1) return { status: 'multi', rec: null, cands };
    return { status: 'none', rec: null, cands };
  }

  // 結びつけたログを、置く形にする(本体から届く形の C 行と同じ並び: [秒, mV, mA, 0.1mAh, 0.1℃ | null])
  function toCurve(log, rec) {
    return {
      schema: 1,
      dt: rec.dt,
      src: 'sd',
      cv: 0,
      file: log.file,
      irFrom: log.irFrom,
      rows: log.rows.map((r) => [
        Math.round(r.t),
        Math.round(r.v * 1000),
        Math.round(r.i * 1000),
        Math.round(r.mah * 10),
        r.bt === null ? null : Math.round(r.bt * 10),
      ]),
    };
  }

  const api = { parseLog, irStart, matchLog, toCurve, dtSec, nameDt, dtKey, CELL_V_MAX, MATCH_SEC, MATCH_MAH };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BatterySdImport = api;
})(typeof window !== 'undefined' ? window : this);
