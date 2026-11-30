/* ==========================================================================
   FlowEngine —— 浏览器端 PooledResidualLSTM 推理引擎
   权重由 models/pooled_lstm_cpu.pt 无损导出，前向计算与 PyTorch 一致：
     h_t = LSTM(x_t)  (72 步)
     z   = [h_72 ; station_emb ; horizon_emb ; target_tide]
     out = Linear(ReLU(Linear(z)))  ->  目标时刻余流 (res_u, res_v)
     总海流 = 余流 + 目标时刻潮汐
   ========================================================================== */
(function (global) {
  'use strict';

  const D = global.FLOW_DATA;
  const W = global.MODEL_WEIGHTS;

  function mat(name) {
    const d = W.weights[name];
    const [r, c] = d.shape;
    const m = new Float64Array(d.data.length);
    for (let i = 0; i < d.data.length; i++) m[i] = d.data[i];
    return { rows: r, cols: c, data: m };
  }

  const P = {
    Wih: mat('lstm.weight_ih_l0'),   // (256,11)
    Whh: mat('lstm.weight_hh_l0'),   // (256,64)
    bih: mat('lstm.bias_ih_l0'),     // (256,1)
    bhh: mat('lstm.bias_hh_l0'),
    embS: mat('station_embedding.weight'),  // (14,8)
    embH: mat('horizon_embedding.weight'),  // (3,4)
    h1: mat('head.0.weight'),        // (64,78)
    b1: mat('head.0.bias'),
    h2: mat('head.3.weight'),        // (2,64)
    b2: mat('head.3.bias'),
  };
  const HID = 64;
  const MEAN = W.meta.scaler_mean;
  const SCALE = W.meta.scaler_scale;
  const FEATURES = W.meta.feature_columns;
  const HORIZONS = D.meta.horizons;
  const STATIONS = D.meta.model ? W.meta.stations : W.meta.stations;
  const GRID_START = new Date(D.meta.grid.start);
  const GRID_HOURS = D.meta.grid.hours;
  const SERIES = D.series;
  const ANCHORS = D.anchors;
  const METRICS = D.metrics;

  const ST_META = {};
  D.stations.forEach((s) => { ST_META[s.id] = s; });

  const sigmoid = (x) => 1 / (1 + Math.exp(-x));

  function dot(row, v, n) {
    let s = 0;
    for (let i = 0; i < n; i++) s += row[i] * v[i];
    return s;
  }

  /** 单步 LSTM 门控：PyTorch 顺序为 i, f, g, o */
  function lstmStep(x, h, c, outH, outC) {
    const gates = new Float64Array(4 * HID);
    for (let j = 0; j < 4 * HID; j++) {
      let s = P.bih.data[j] + P.bhh.data[j];
      const rowI = j * P.Wih.cols;
      for (let k = 0; k < P.Wih.cols; k++) s += P.Wih.data[rowI + k] * x[k];
      const rowH = j * P.Whh.cols;
      for (let k = 0; k < HID; k++) s += P.Whh.data[rowH + k] * h[k];
      gates[j] = s;
    }
    for (let j = 0; j < HID; j++) {
      const i = sigmoid(gates[j]);
      const f = sigmoid(gates[HID + j]);
      const g = Math.tanh(gates[2 * HID + j]);
      const o = sigmoid(gates[3 * HID + j]);
      outC[j] = f * c[j] + i * g;
      outH[j] = o * Math.tanh(outC[j]);
    }
  }

  function timeOf(offset) {
    return new Date(GRID_START.getTime() + offset * 3600e3);
  }

  function rowAt(station, offset) {
    if (!Number.isFinite(offset)) return null;
    const live = liveRowAt(station, offset);
    if (live) return live;
    if (offset < 0 || offset >= GRID_HOURS) return null;
    const s = SERIES[station];
    if (!s) return null;
    return s[offset];
  }

  /** 构造模型输入的 11 维特征（与训练脚本 FEATURES 顺序一致） */
  function featureRow(station, offset) {
    const r = rowAt(station, offset);
    if (!r) return null;
    const [u, v, tu, tv] = r;
    const t = timeOf(offset);
    const hour = t.getHours();
    const start = new Date(t.getFullYear(), 0, 0);
    const doy = (t - start) / 86400e3;
    return [
      u, v, Math.hypot(u, v),
      Math.sin(2 * Math.PI * hour / 24), Math.cos(2 * Math.PI * hour / 24),
      Math.sin(2 * Math.PI * doy / 365.25), Math.cos(2 * Math.PI * doy / 365.25),
      tu, tv, u - tu, v - tv,
    ];
  }

  function windowReady(station, endOffset) {
    for (let k = endOffset - 71; k <= endOffset; k++) {
      if (!rowAt(station, k)) return false;
    }
    return true;
  }

  /**
   * 在 endOffset 结束的 72h 窗口上推理，输出 targetOffset = endOffset + horizon 的目标时刻余流
   */
  function predictAt(station, horizon, endOffset) {
    const target = endOffset + horizon;
    let tideRow = rowAt(station, target);
    if (!tideRow) {
      /* 目标时刻在未来、没有观测：用调和常数解析出目标潮汐即可（模型只补余流） */
      const td = tideOf(station, target);
      if (!td) return null;
      tideRow = [0, 0, td[0], td[1]];
    }
    const x = new Float64Array(11);
    let h = new Float64Array(HID);
    let c = new Float64Array(HID);
    let h2 = new Float64Array(HID);
    let c2 = new Float64Array(HID);
    const t0 = performance.now();
    for (let k = endOffset - 71; k <= endOffset; k++) {
      const f = featureRow(station, k);
      if (!f) return null;
      for (let i = 0; i < 11; i++) x[i] = (f[i] - MEAN[i]) / SCALE[i];
      lstmStep(x, h, c, h2, c2);
      let tmp = h; h = h2; h2 = tmp;
      tmp = c; c = c2; c2 = tmp;
    }
    const sid = STATIONS.indexOf(station);
    const hid = HORIZONS.indexOf(horizon);
    const joined = new Float64Array(HID + 8 + 4 + 2);
    joined.set(h, 0);
    for (let i = 0; i < 8; i++) joined[HID + i] = P.embS.data[sid * 8 + i];
    for (let i = 0; i < 4; i++) joined[HID + 8 + i] = P.embH.data[hid * 4 + i];
    joined[HID + 12] = tideRow[2];
    joined[HID + 13] = tideRow[3];

    const a = new Float64Array(64);
    for (let j = 0; j < 64; j++) {
      const s = dot(P.h1.data.subarray(j * P.h1.cols, j * P.h1.cols + P.h1.cols), joined, P.h1.cols) + P.b1.data[j];
      a[j] = s > 0 ? s : 0;
    }
    const out = [0, 0];
    for (let j = 0; j < 2; j++) {
      out[j] = dot(P.h2.data.subarray(j * P.h2.cols, j * P.h2.cols + P.h2.cols), a, P.h2.cols) + P.b2.data[j];
    }
    const ms = performance.now() - t0;
    const resU = out[0];
    const resV = out[1];
    const u = resU + tideRow[2];
    const v = resV + tideRow[3];
    return {
      station, horizon,
      issueOffset: endOffset,
      targetOffset: target,
      issueTime: timeOf(endOffset),
      targetTime: timeOf(target),
      resU, resV, tideU: tideRow[2], tideV: tideRow[3],
      u, v,
      speed: Math.hypot(u, v),
      dir: dirOf(u, v),
      obs: { u: tideRow[0], v: tideRow[1], speed: Math.hypot(tideRow[0], tideRow[1]), dir: dirOf(tideRow[0], tideRow[1]) },
      ms,
    };
  }

  function dirOf(u, v) {
    // 流向去向，度，自北顺时针
    let d = Math.atan2(u, v) * 180 / Math.PI;
    return (d + 360) % 360;
  }

  const COMPASS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  function dirName(dir) {
    return COMPASS[Math.round(((dir % 360) + 360) % 360 / 45) % 8];
  }
  function dirText(dir) {
    const d = ((dir % 360) + 360) % 360;
    return dirName(d) + (d < 10 || d > 350 ? '向' : '') + ' ' + d.toFixed(0) + '°';
  }

  function rmseOf(station, horizon) {
    const m = METRICS.find((x) => x.station === station && x.horizon === horizon);
    if (!m) return 0.12;
    return (m.lstm_u[0] + m.lstm_v[0]) / 2;
  }

  /**
   * 逐时预报曲线：
   * 1) 三个预见期模型（24/72/168h）在起报时刻各输出一个“目标时刻余流”；
   * 2) 对余流序列按预见期线性插值（余流是缓变量，插值误差小）；
   * 3) 逐时叠加预报潮汐，重构总海流 —— 高频的潮汐振荡由物理先验承担，
   *    模型只负责低频余流，与训练/重构口径完全一致。
   */
  function forecast(station, anchorOffset, maxLead) {
    maxLead = maxLead || 168;
    const t0 = performance.now();
    const heads = [];
    for (const hz of HORIZONS) {
      const p = predictAt(station, hz, anchorOffset);
      if (p) heads.push(p);
    }
    const obs0 = rowAt(station, anchorOffset);
    const nodes = [];
    if (obs0) {
      nodes.push({ lead: 0, resU: obs0[0] - obs0[2], resV: obs0[1] - obs0[3], rmse: 0, kind: 'obs' });
    }
    heads.forEach((p) => nodes.push({ lead: p.horizon, resU: p.resU, resV: p.resV, rmse: rmseOf(station, p.horizon), kind: 'model' }));
    if (!nodes.length) nodes.push({ lead: 0, resU: 0, resV: 0, rmse: 0, kind: 'obs' });

    const points = [];
    for (let lead = 0; lead <= maxLead; lead++) {
      let a = nodes[0], b = nodes[Math.min(1, nodes.length - 1)];
      for (let i = 0; i < nodes.length - 1; i++) {
        if (lead >= nodes[i].lead && lead <= nodes[i + 1].lead) { a = nodes[i]; b = nodes[i + 1]; break; }
      }
      if (lead >= nodes[nodes.length - 1].lead) { a = b = nodes[nodes.length - 1]; }
      const span = (b.lead - a.lead) || 1;
      const t = Math.min(1, Math.max(0, (lead - a.lead) / span));
      const resU = a.resU + (b.resU - a.resU) * t;
      const resV = a.resV + (b.resV - a.resV) * t;
      const rmse = a.rmse + ((b.rmse || a.rmse) - a.rmse) * t;
      const offset = anchorOffset + lead;
      const obsRow = rowAt(station, offset);
      const tideU = obsRow ? obsRow[2] : 0;
      const tideV = obsRow ? obsRow[3] : 0;
      const u = resU + tideU;
      const v = resV + tideV;
      points.push({
        lead, offset, time: timeOf(offset), u, v, resU, resV,
        speed: Math.hypot(u, v), dir: dirOf(u, v), rmse,
        tideU, tideV, tideSpeed: Math.hypot(tideU, tideV), resSpeed: Math.hypot(resU, resV),
        obs: obsRow ? { u: obsRow[0], v: obsRow[1], speed: Math.hypot(obsRow[0], obsRow[1]), dir: dirOf(obsRow[0], obsRow[1]) } : null,
      });
    }
    const ms = performance.now() - t0;
    return { station, anchorOffset, anchorTime: timeOf(anchorOffset), points, heads, ms };
  }

  function snapshot(station, offset) {
    const r = rowAt(station, offset);
    if (!r) return null;
    return {
      u: r[0], v: r[1], tideU: r[2], tideV: r[3],
      speed: Math.hypot(r[0], r[1]), dir: dirOf(r[0], r[1]),
      tideSpeed: Math.hypot(r[2], r[3]),
      resSpeed: Math.hypot(r[0] - r[2], r[1] - r[3]),
      time: timeOf(offset),
    };
  }

  /* ---------- 实时观测覆盖层 ----------
     实时数据的时间戳落在演示窗口之外，无法写进固定长度的 SERIES 数组，
     因此用 Map<offset, [u,v]> 覆盖；潮汐分量由调和常数按时刻解析计算。 */
  const LIVE = new Map();
  const LIVE_ANCHORS = new Map();

  function tideOf(station, offset) {
    const G = global.Tide;
    if (!G || !G.at) return null;
    const t = G.at(station, timeOf(offset));
    return t ? [t.u, t.v] : null;
  }

  function liveRowAt(station, offset) {
    const m = LIVE.get(station);
    if (!m) return null;
    const hit = m.get(offset);
    if (!hit) return null;
    const td = tideOf(station, offset);
    return [hit[0], hit[1], td ? td[0] : 0, td ? td[1] : 0];
  }

  function recomputeLiveAnchors(station) {
    const m = LIVE.get(station);
    const out = [];
    if (m) for (const k of m.keys()) if (windowReady(station, k)) out.push(k);
    out.sort((a, b) => a - b);
    LIVE_ANCHORS.set(station, out);
  }

  /** rows: [[iso, u, v], ...] */
  function injectLive(station, rows) {
    let m = LIVE.get(station);
    if (!m) { m = new Map(); LIVE.set(station, m); }
    for (const r of rows || []) {
      if (!r || r.length < 3 || r[1] == null || r[2] == null) continue;
      m.set(offsetOfTime(new Date(r[0])), [Number(r[1]), Number(r[2])]);
    }
    recomputeLiveAnchors(station);
    return m.size;
  }

  function clearLive(station) {
    if (station) { LIVE.delete(station); LIVE_ANCHORS.delete(station); }
    else { LIVE.clear(); LIVE_ANCHORS.clear(); }
  }

  function liveInfo(station) {
    const m = LIVE.get(station);
    const list = LIVE_ANCHORS.get(station) || [];
    if (!m || !m.size) return null;
    const keys = Array.from(m.keys()).sort((a, b) => a - b);
    return {
      rows: m.size, anchors: list.length,
      from: timeOf(keys[0]), to: timeOf(keys[keys.length - 1]),
      latestAnchor: list.length ? list[list.length - 1] : null,
    };
  }

  function anchorsOf(station) {
    const liveList = LIVE_ANCHORS.get(station);
    if (liveList && liveList.length) return liveList.slice();
    return (ANCHORS[station] || []).slice();
  }

  /** 选择最接近目标时刻的合法起报时刻 */
  function nearestAnchor(station, isoTime) {
    const list = anchorsOf(station);
    if (!list.length) return null;
    const target = new Date(isoTime).getTime();
    let best = list[0], bd = Infinity;
    for (const a of list) {
      const d = Math.abs(timeOf(a).getTime() - target);
      if (d < bd) { bd = d; best = a; }
    }
    return { offset: best, time: timeOf(best), driftHours: (bd / 3600e3) };
  }

  function offsetOfTime(d) {
    return Math.round((d.getTime() - GRID_START.getTime()) / 3600e3);
  }

  function gridTime(offset) { return timeOf(offset); }

  /** 站点当前统计（用于总览） */
  function stationStatus(station, offset) {
    const s = ST_META[station];
    const snap = snapshot(station, offset);
    if (!snap) return { ...s, online: false };
    const list = anchorsOf(station);
    return { ...s, online: list.length > 0, ...snap, anchors: list.length };
  }

  global.FlowEngine = {
    stations: () => D.stations,
    meta: D.meta,
    metrics: METRICS,
    stationMeta: (id) => ST_META[id],
    anchorsOf, nearestAnchor, offsetOfTime, gridTime, timeOf,
    injectLive, clearLive, liveInfo, tideAt: (st, off) => tideOf(st, off),
    predictAt, forecast, snapshot, stationStatus,
    rmseOf, dirOf, dirName, dirText, dirOfSpeed: null,
    featureNames: FEATURES,
    params: 25022,
    stats: () => ({ gridHours: GRID_HOURS, stationCount: D.stations.length }),
  };
})(typeof window !== 'undefined' ? window : globalThis);
