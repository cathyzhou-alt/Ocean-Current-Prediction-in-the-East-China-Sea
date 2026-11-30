/* ==========================================================================
   澜图 · 海流智能预报与作业决策平台  —— 交互层
   ========================================================================== */
(function () {
  'use strict';

  const E = window.FlowEngine;
  const Ch = window.Charts;
  const D = window.FLOW_DATA;
  const M = D.meta.model;

  const S = {
    view: 'overview',
    station: '46694A',
    anchor: null,
    horizon: 72,
    opType: 'dive',
    opThr: 0.5,
    opMin: 2,
    opDir: 'any',
    opLead: 168,
    log: [],
    live: null,        // 实时接入层状态（null 表示未接入/失败）
    followLive: true,  // 是否让起报时刻自动跟随最新观测
    liveBusy: false,
  };

  const OP_TYPES = [
    { id: 'dive', name: '潜水作业', desc: '潜水员下潜 / 水下检查', thr: 0.5 },
    { id: 'rov', name: 'ROV 巡检', desc: '遥控潜器海底管线巡检', thr: 0.8 },
    { id: 'pile', name: '打桩吊装', desc: '海上平台基础施工', thr: 0.6 },
    { id: 'berth', name: '船舶靠泊', desc: '补给船 / 作业船靠离泊', thr: 1.0 },
    { id: 'buoy', name: '浮标布放', desc: '锚系浮标投放与回收', thr: 0.7 },
  ];

  const VIEW_META = {
    overview: ['态势总览', '东海及周边海域 · 14 个海洋观测站 · 海流智能预报与作业决策'],
    forecast: ['智能预报', '潮汐先验 + 余流学习 · 24/72/168 h 多预见期 · 逐时流速与流向'],
    ops: ['作业窗口', '把预报翻译成可执行的施工时间窗 · 阈值可调 · 一键生成简报'],
    model: ['模型中心', 'PooledResidualLSTM 结构、指标与消融实验'],
    about: ['系统说明', '技术路线 · 数据来源 · 应用场景 · 局限与改进'],
  };

  /* ---------------- 小工具 ---------------- */
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const f2 = (v, d) => {
    if (v == null || isNaN(v)) return '—';
    const s = Number(v).toFixed(d == null ? 2 : d);
    return /^-0\.?0*$/.test(s) ? s.slice(1) : s;
  };
  const f3 = (v) => f2(v, 3);
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  function card(title, body, opt) {
    opt = opt || {};
    return `<div class="card${opt.cls ? ' ' + opt.cls : ''}">
      <div class="card-h"><h3>${title}</h3>${opt.hint ? `<span class="hint">${opt.hint}</span>` : ''}
        ${opt.right ? `<div class="right">${opt.right}</div>` : ''}</div>
      ${body}</div>`;
  }
  const chip = (txt, cls) => `<span class="chip ${cls || ''}"><i class="dot"></i>${txt}</span>`;

  function toast(msg) {
    let t = $('#toast');
    if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; document.body.appendChild(t); }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._h);
    t._h = setTimeout(() => t.classList.remove('show'), 2400);
  }

  /* ---------------- 实时数据接入层 ---------------- */
  let liveTimer = null;

  /** 线上可能是 /?sharecode=xxx 形式，相对路径会丢查询串，这里显式带上 */
  function apiUrl(path) {
    const q = location.search || '';
    if (!q) return path;
    return path + (path.indexOf('?') >= 0 ? '&' : '?') + q.slice(1);
  }

  function liveChipHTML() {
    const L = S.live;
    if (!L) return chip('数据源 · 冻结演示', '');
    const isReal = L.mode === 'real';
    const t = L.updatedAt ? new Date(L.updatedAt) : null;
    const hm = t ? `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}` : '—';
    const tail = S.followLive ? '跟随中' : '已暂停';
    return `<span class="chip ${isReal ? 'ok' : 'loading'} live" data-act="toggle-live" title="${L.source || ''}｜${L.message || '点击切换是否跟随最新观测'}">`
      + `<i class="dot"></i>${isReal ? '实时数据' : '模拟数据流'} · ${hm} 更新 · ${tail}</span>`;
  }

  /** 拉一次实时状态；真实模式下同时把观测注入推理引擎 */
  async function probeLive() {
    if (liveTimer) { clearTimeout(liveTimer); liveTimer = null; }
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 3000);
    let st = null;
    try {
      const res = await fetch(apiUrl('api/live/status'), { cache: 'no-store', signal: ctrl.signal });
      if (res.ok) st = await res.json();
    } catch (e) { st = null; }
    clearTimeout(to);

    const prevTime = S.live ? S.live.dataTime : null;
    S.live = st && st.mode && st.mode !== 'replay' ? st : null;

    if (S.live && S.live.mode === 'real' && S.live.dataTime && !S.liveBusy) {
      S.liveBusy = true;
      try {
        const r = await fetch(apiUrl(`api/live/series?station=${encodeURIComponent(S.station)}&hours=240`), { cache: 'no-store' });
        if (r.ok) {
          const body = await r.json();
          if (body && body.rows && body.rows.length > 80) {
            E.injectLive(S.station, body.rows);
            S.liveStation = S.station;
          }
        }
      } catch (e) { /* 注入失败则保持原有数据 */ }
      S.liveBusy = false;
    }

    let changed = false;
    if (S.live && S.followLive && S.live.dataTime) {
      const na = E.nearestAnchor(S.station, new Date(S.live.dataTime).toISOString());
      if (na && na.offset != null && na.offset !== S.anchor) { S.anchor = na.offset; changed = true; }
    }
    if (changed) render();
    else if (prevTime !== (S.live && S.live.dataTime)) render();
    else paintTopbar();
    liveTimer = setTimeout(probeLive, 20000);
  }

  function bindLiveChip() {
    const el = document.querySelector('[data-act="toggle-live"]');
    if (!el || el._b) return;
    el._b = true;
    el.style.cursor = 'pointer';
    el.addEventListener('click', () => {
      S.followLive = !S.followLive;
      toast(S.followLive ? '已恢复跟随最新观测' : '已暂停跟随，可手动拖动起报时刻');
      paintTopbar();
    });
  }

  /* ---------------- 顶栏 ---------------- */
  function paintTopbar() {
    const [title, sub] = VIEW_META[S.view];
    $('#page-title').textContent = title;
    $('#page-sub').textContent = sub;
    const t = E.timeOf(S.anchor);
    const online = E.stations().filter((s) => E.stationStatus(s.id, S.anchor).online).length;
    $('#topbar-right').innerHTML = `
      ${chip(`数据时次 ${Ch.fmtMD(t)} ${Ch.fmtHM(t)}（北京时间）`)}
      ${chip(`在线站位 ${online} / ${E.stations().length}`)}
      ${liveChipHTML()}
      ${chip('模型已加载 · 浏览器内推理', 'ok')}`;
    bindLiveChip();
  }

  /* ======================================================================
     1. 态势总览
     ====================================================================== */
  function viewOverview() {
    const offset = S.anchor;
    const list = E.stations().map((s) => E.stationStatus(s.id, offset));
    const online = list.filter((s) => s.online && s.speed != null);
    const avg = mean(online.map((s) => s.speed));
    const prev = mean(online.map((s) => {
      const p = E.snapshot(s.id, offset - 6);
      return p ? p.speed : s.speed;
    }));
    const top = online.slice().sort((a, b) => b.speed - a.speed)[0] || {};
    const cov = mean(list.map((s) => s.coverage || 0));
    const tideAvg = mean(online.map((s) => s.tideSpeed));
    const resAvg = mean(online.map((s) => s.resSpeed));

    const kpis = `<div class="grid g-4">
      <div class="card kpi"><div class="k">在线观测站</div>
        <div class="v num">${online.length}<small>/ ${list.length} 站</small></div>
        <div class="d">窗口内数据完整率 <b>${(cov * 100).toFixed(1)}%</b></div></div>
      <div class="card kpi"><div class="k">海域平均流速</div>
        <div class="v num">${f2(avg)}<small>m/s</small></div>
        <div class="d">较 6 h 前 <b class="${avg >= prev ? 'trend-up' : 'trend-down'}">${avg >= prev ? '+' : ''}${f2(avg - prev)} m/s</b></div></div>
      <div class="card kpi"><div class="k">当前最大流速</div>
        <div class="v num">${f2(top.speed)}<small>m/s</small></div>
        <div class="d">${top.name || '—'} · 流向 ${top.dir != null ? top.dir.toFixed(0) + '°' : '—'}</div></div>
      <div class="card kpi"><div class="k">最长预报时效</div>
        <div class="v num">168<small>h</small></div>
        <div class="d">24 / 72 / 168 h 三模型 · 平均 RMSE <b>0.19 m/s</b></div></div>
    </div>`;

    const rows = list.slice().sort((a, b) => (b.speed || 0) - (a.speed || 0)).map((s) => {
      const st = s.online ? (s.speed > 0.6 ? ['偏大', 'var(--bad)'] : s.speed > 0.35 ? ['较大', 'var(--warn)'] : ['正常', 'var(--ok)']) : ['缺测', 'var(--muted)'];
      return `<div class="st-row ${s.id === S.station ? 'active' : ''} ${s.online ? '' : 'off'}" data-station="${s.id}">
        <div class="nm">${s.name}<span>${s.id} · ${s.region}</span></div>
        <div class="sp num" style="color:${st[1]}">${s.online ? f2(s.speed) : '—'}<span style="font-size:9px;color:#93a5b8"> m/s</span></div>
        <div class="dir num">${s.online ? s.dir.toFixed(0) + '°' : '离线'}</div>
      </div>`;
    }).join('');

    const sel = list.find((s) => s.id === S.station) || list[0];
    const map = `<div class="card">
      <div class="card-h"><h3>站位分布与实时流速</h3>
        <span class="hint">点选站点可切换分析对象</span>
        <div class="right legend">
          <span><i style="background:#16956a"></i>≤0.35</span>
          <span><i style="background:#d98515"></i>0.35–0.6</span>
          <span><i style="background:#cf4b45"></i>&gt;0.6</span>
          <span><i style="background:#a9b8c6"></i>缺测</span>
        </div></div>
      <div class="map-layout">
        <div class="map-wrap"><div id="map"></div></div>
        <div class="map-side">
          <div>
            <div class="ms-title">${sel.name}</div>
            <div class="ms-sub">${sel.id} · ${sel.region} · 水深 ${sel.depth} m</div>
          </div>
          <div style="display:flex;justify-content:center;margin:-4px 0 0">
            <div id="ov-compass" style="width:142px"></div>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:8px">
            <div>
              <div style="font-size:10.5px;color:var(--muted)">实测流速</div>
              <div class="ms-big num">${sel.online ? f2(sel.speed) : '—'}<small>m/s</small></div>
            </div>
            <div style="text-align:right">
              <div style="font-size:10.5px;color:var(--muted)">流向</div>
              <div class="ms-big num" style="font-size:22px">${sel.online ? sel.dir.toFixed(0) + '°' : '—'}</div>
              <div class="ms-sub" style="text-align:right">${sel.online ? E.dirName(sel.dir) + '向' : ''}</div>
            </div>
          </div>
          <div class="ms-grid">
            <div class="ms-cell"><div class="l">潮汐分量</div><div class="n num">${sel.online ? f2(sel.tideSpeed) : '—'}</div></div>
            <div class="ms-cell"><div class="l">余流分量</div><div class="n num">${sel.online ? f2(sel.resSpeed) : '—'}</div></div>
            <div class="ms-cell"><div class="l">数据完整率</div><div class="n num">${((sel.coverage || 0) * 100).toFixed(0)}%</div></div>
            <div class="ms-cell"><div class="l">可选起报时刻</div><div class="n num">${sel.online ? E.anchorsOf(sel.id).length : 0}</div></div>
          </div>
          <div class="ms-comp">
            <div class="bar-row"><span>潮汐</span>
              <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, (sel.tideSpeed || 0) / 0.45 * 100).toFixed(0)}%;background:#0f9f9f"></div></div>
              <span class="num">${f2(sel.tideSpeed)}</span></div>
            <div class="bar-row" style="margin-top:4px"><span>余流</span>
              <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, (sel.resSpeed || 0) / 0.45 * 100).toFixed(0)}%;background:#6b5bd2"></div></div>
              <span class="num">${f2(sel.resSpeed)}</span></div>
          </div>
          <div class="foot-note" style="margin-top:0">绿色站位流速低于 0.35 m/s，常规水上作业基本不受限；红色站位已超过 0.6 m/s，潜水与吊装需暂停。</div>
        </div>
      </div>
      <div class="foot-note">* 流速单位 m/s；颜色按当前时刻实测流速分级。数据经质量控制与 1 h 重采样。底图为示意图，仅示观测站相对位置，不作为标准地图使用。</div>
    </div>`;

    const side = `<div class="card">
      <div class="card-h"><h3>站点状态</h3><span class="hint">按流速降序</span></div>
      <div class="st-list">${rows}</div>
    </div>`;

    const share = tideAvg / (tideAvg + resAvg || 1);
    const struct = `<div class="card">
      <div class="card-h"><h3>潮流结构</h3><span class="hint">全网平均</span></div>
      <div style="display:flex;align-items:center;gap:14px">
        <div id="ring"></div>
        <div style="flex:1">
          <div class="bar-row" style="grid-template-columns:58px 1fr 46px"><span>潮汐</span>
            <div class="bar-track"><div class="bar-fill" style="width:${(tideAvg / 0.4 * 100).toFixed(0)}%;background:#0f9f9f"></div></div>
            <span class="num">${f3(tideAvg)}</span></div>
          <div class="bar-row" style="grid-template-columns:58px 1fr 46px;margin-top:6px"><span>余流</span>
            <div class="bar-track"><div class="bar-fill" style="width:${(resAvg / 0.4 * 100).toFixed(0)}%;background:#6b5bd2"></div></div>
            <span class="num">${f3(resAvg)}</span></div>
          <div class="foot-note" style="margin-top:8px">潮汐分量由 9 个分潮（M2/S2/K1/O1…）调和分析给出，余流由 LSTM 学习，二者矢量相加得到总海流。</div>
        </div>
      </div>
    </div>`;

    const rank = online.slice().sort((a, b) => b.speed - a.speed).slice(0, 6).map((s) =>
      `<div class="bar-row"><span>${s.name.replace('資料', '').replace('浮標', '')}</span>
        <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, s.speed / 0.9 * 100).toFixed(0)}%;background:linear-gradient(90deg,#1286b8,#0f9f9f)"></div></div>
        <span class="num">${f2(s.speed)}</span></div>`).join('');

    const rankCard = `<div class="card">
      <div class="card-h"><h3>流速排行</h3><span class="hint">当前时刻 · m/s</span></div>
      <div class="bars">${rank}</div>
      <div class="foot-note">超过 0.6 m/s 时，潜水与精密吊装作业通常需暂停。</div>
    </div>`;

    const modelCard = `<div class="card">
      <div class="card-h"><h3>模型与数据</h3></div>
      <div class="kv" style="grid-template-columns:74px 1fr">
        <dt>架构</dt><dd>PooledResidualLSTM</dd>
        <dt>组成</dt><dd>LSTM(64) + 站码/预见期嵌入</dd>
        <dt>参数量</dt><dd class="num">25,022</dd>
        <dt>输入</dt><dd>72 h × 11 维特征</dd>
        <dt>训练样本</dt><dd class="num">39,544</dd>
        <dt>验证 MSE</dt><dd class="num">0.0384</dd>
        <dt>单帧推理</dt><dd class="num">≈ 2 ms（浏览器）</dd>
      </div>
    </div>`;

    const banner = `<div class="card" style="border-left:3px solid var(--warn);background:linear-gradient(90deg,#fffdf8,#fff)">
      <div style="display:flex;gap:12px;align-items:flex-start">
        <div style="font-size:20px;line-height:1">🌊</div>
        <div>
          <h3 style="font-size:13px;margin-bottom:3px">过程提示：台风“格美”过境（2024-07-24 — 07-26）</h3>
          <div style="font-size:12px;color:var(--ink-2)">
          台风过境期间余流分量显著增强：龍洞站平均余流由 0.10 m/s 升至 0.22 m/s，彭佳屿站逐时余流峰值达 1.67 m/s，
          同期潮汐分量占总流的比重下降。系统在 <b>智能预报</b> 页提供该过程的多预见期回溯，可用于极端海况下的作业窗口校核。
          </div>
        </div>
        <button class="btn ghost" style="margin-left:auto;white-space:nowrap" data-act="goto-gaemi">查看该过程 →</button>
      </div></div>`;

    return `${kpis}
      <div class="grid g-main" style="margin-top:14px">${map}${side}</div>
      <div class="grid g-3" style="margin-top:14px">${struct}${rankCard}${modelCard}</div>
      <div style="margin-top:14px">${banner}</div>`;
  }

  function paintOverview() {
    const list = E.stations().map((s) => E.stationStatus(s.id, S.anchor));
    const online = list.filter((s) => s.online && s.speed != null);
    Ch.mapChart($('#map'), { stations: list, selected: S.station, onSelect: (id) => { S.station = id; S.anchor = E.nearestAnchor(id, E.timeOf(S.anchor).toISOString()).offset; render(); } });
    const sel = list.find((s) => s.id === S.station);
    if (sel && sel.online) {
      const hist = [];
      for (let k = 6; k >= 0; k--) {
        const sn = E.snapshot(sel.id, S.anchor - k * 3);
        if (sn) hist.push(sn.dir);
      }
      Ch.compass($('#ov-compass'), { dir: sel.dir, speed: sel.speed, history: hist, plain: true });
    }
    const tideAvg = mean(online.map((s) => s.tideSpeed));
    const resAvg = mean(online.map((s) => s.resSpeed));
    const share = tideAvg / (tideAvg + resAvg || 1);
    Ch.ring($('#ring'), { ratio: share, label: (share * 100).toFixed(0) + '%', color: '#0f9f9f' });
    $$('.st-row').forEach((r) => r.addEventListener('click', () => {
      S.station = r.dataset.station;
      S.anchor = E.nearestAnchor(S.station, E.timeOf(S.anchor).toISOString()).offset;
      render();
    }));
    const g = $('[data-act="goto-gaemi"]');
    if (g) g.addEventListener('click', () => {
      S.station = 'C6B01';
      S.anchor = E.nearestAnchor('C6B01', D.meta.presets[0].time).offset;
      S.view = 'forecast'; S.horizon = 72;
      syncNav(); render();
    });
  }

  /* ======================================================================
     2. 智能预报
     ====================================================================== */
  function anchorSliderHtml(station) {
    const anchors = E.anchorsOf(station);
    const idx = Math.max(0, anchors.indexOf(S.anchor));
    const t0 = E.timeOf(anchors[0]), t1 = E.timeOf(anchors[anchors.length - 1]);
    return `<div class="field" style="min-width:290px;flex:1">
      <label>起报时刻（可选 ${anchors.length} 个有效窗口 · ${Ch.fmtMD(t0)} 至 ${Ch.fmtMD(t1)}）</label>
      <div style="display:flex;align-items:center;gap:10px">
        <input type="range" id="anchor-slider" min="0" max="${anchors.length - 1}" step="1" value="${idx}" style="flex:1;accent-color:#0b5c8a" />
        <b class="num" id="anchor-label" style="font-size:12px;min-width:96px">${Ch.fmtMD(E.timeOf(S.anchor))} ${Ch.fmtHM(E.timeOf(S.anchor))}</b>
      </div>
    </div>`;
  }

  function viewForecast() {
    const st = E.stationMeta(S.station);
    const opts = E.stations().filter((s) => E.anchorsOf(s.id).length).map((s) =>
      `<option value="${s.id}" ${s.id === S.station ? 'selected' : ''}>${s.name}（${s.id}）</option>`).join('');
    const presets = D.meta.presets.map((p) => `<button class="preset" data-preset="${p.id}">${p.label}</button>`).join('');

    const toolbar = `<div class="toolbar">
      <div class="field"><label>分析站点</label>
        <select class="ctl" id="sel-station">${opts}</select></div>
      ${anchorSliderHtml(S.station)}
      <div class="field"><label>预见期</label>
        <div class="seg" id="seg-horizon">
          ${[24, 72, 168].map((h) => `<button data-h="${h}" class="${S.horizon === h ? 'active' : ''}">${h} h</button>`).join('')}
        </div></div>
      <div class="field"><label>典型过程</label><div class="presets">${presets}</div></div>
    </div>`;

    const chartCard = card('逐时流速预报', `<div id="fc-chart"></div>
      <div class="legend" style="margin-top:6px">
        <span><i style="background:#0b5c8a"></i>预报流速</span>
        <span><i style="background:#1286b8;opacity:.35"></i>不确定带（±RMSE）</span>
        <span><i style="background:#8fa3b8"></i>实测流速（回溯检验）</span>
        <span><i style="background:#d98515"></i>模型输出节点</span>
      </div>`, { hint: '单位 m/s · 悬停查看逐时数值' });

    const side = `<div class="card">
        <div class="card-h"><h3>终点流向</h3><span class="hint" id="end-lead">+${S.horizon} h</span></div>
        <div style="display:flex;justify-content:center"><div id="compass"></div></div>
        <div id="fc-end" class="stat-row" style="margin-top:6px"></div>
      </div>
      <div class="card" style="margin-top:14px">
        <div class="card-h"><h3>推理链路</h3><span class="hint">浏览器内实时计算</span></div>
        <div class="log" id="fc-log" style="height:132px"></div>
      </div>`;

    const metricsCard = card('回溯检验精度', `<div id="fc-metrics"></div>`,
      { hint: `${st.name} · 2024 年 7–9 月窗口` });

    const tableCard = card('逐 3 小时预报单', `<div id="fc-table" style="max-height:268px;overflow:auto"></div>`,
      { right: `<button class="btn ghost" data-act="csv">导出 CSV</button>` });

    const compCard = card('分量分解：潮汐先验 vs 余流学习', `<div id="fc-comp"></div>`,
      { hint: '两条分量曲线的矢量合成即为总海流' });

    const roseCard = `<div class="card">
        <div class="card-h"><h3>预报—实测散点</h3><span class="hint">越靠近对角线越准</span></div>
        <div id="scatter"></div>
        <div class="foot-note" id="scatter-note"></div>
      </div>`;

    return `${toolbar}
      <div class="grid g-main">${chartCard}${side}</div>
      <div class="grid g-3" style="margin-top:14px">${metricsCard}${roseCard}${compCard}</div>
      <div style="margin-top:14px">${tableCard}</div>`;
  }

  function paintForecast() {
    const st = E.stationMeta(S.station);
    const fc = E.forecast(S.station, S.anchor, S.horizon);
    const end = fc.points[fc.points.length - 1];
    const head = fc.heads.find((h) => h.horizon === S.horizon) || fc.heads[0];

    Ch.forecastChart($('#fc-chart'), fc, { height: 300, dayStep: S.horizon <= 24 ? 4 : S.horizon <= 72 ? 12 : 24 });
    const hist = [];
    for (let k = 6; k >= 0; k--) {
      const s = E.snapshot(S.station, S.anchor - k * 3);
      if (s) hist.push(s.dir);
    }
    Ch.compass($('#compass'), { dir: end.dir, speed: end.speed, history: hist });

    const peak = fc.points.reduce((a, b) => (b.speed > a.speed ? b : a), fc.points[0]);
    $('#end-lead').textContent = `+${S.horizon} h`;
    $('#fc-end').innerHTML = `
      <div class="stat"><div class="l">流速</div><div class="n num">${f2(end.speed)}<small> m/s</small></div></div>
      <div class="stat"><div class="l">流向</div><div class="n num">${end.dir.toFixed(0)}<small>°</small></div></div>
      <div class="stat"><div class="l">过程峰值</div><div class="n num">${f2(peak.speed)}<small> m/s</small></div></div>
      <div class="stat"><div class="l">峰值时刻</div><div class="n num" style="font-size:13px;padding-top:5px">${Ch.fmtMD(peak.time)} ${Ch.fmtHM(peak.time)}</div></div>`;

    const m = E.metrics.find((x) => x.station === S.station && x.horizon === S.horizon);
    if (m) {
      const imp = (a, b) => (a > 0 ? ((a - b) / a * 100) : 0);
      const baseU = (m.per_u[0] + m.per_v[0]) / 2;
      const lstmU = (m.lstm_u[0] + m.lstm_v[0]) / 2;
      const tideU = (m.tide_u[0] + m.tide_v[0]) / 2;
      const impTxt = (base, v, name) => (v < base
        ? `相对${name}降低 <b style="color:var(--ok)">${imp(base, v).toFixed(0)}%</b>`
        : `与${name}基本相当（${(v / base * 100 - 100).toFixed(0)}%）`);
      $('#fc-metrics').innerHTML = `
        <div class="stat-row">
          <div class="stat"><div class="l">RMSE（u/v 平均）</div><div class="n num">${f3(lstmU)}<small> m/s</small></div></div>
          <div class="stat"><div class="l">R²（u 分量）</div><div class="n num">${f2(m.lstm_u[2])}</div></div>
        </div>
        <div class="bars" style="margin-top:10px">
          <div class="bar-row"><span>本模型</span><div class="bar-track"><div class="bar-fill" style="width:${(lstmU / 0.5 * 100).toFixed(0)}%;background:#0b5c8a"></div></div><span class="num">${f3(lstmU)}</span></div>
          <div class="bar-row"><span>持续性</span><div class="bar-track"><div class="bar-fill" style="width:${(baseU / 0.5 * 100).toFixed(0)}%;background:#8fa3b8"></div></div><span class="num">${f3(baseU)}</span></div>
          <div class="bar-row"><span>纯潮汐</span><div class="bar-track"><div class="bar-fill" style="width:${(tideU / 0.5 * 100).toFixed(0)}%;background:#0f9f9f"></div></div><span class="num">${f3(tideU)}</span></div>
        </div>
        <div class="foot-note">${impTxt(baseU, lstmU, '持续性预报')}；${impTxt(tideU, lstmU, '纯潮汐')}（n=${m.n}）。</div>`;
    }

    const pairs = fc.points.filter((p) => p.obs && p.lead > 0).map((p) => ({ x: p.obs.speed, y: p.speed, lead: p.lead }));
    const maxV = Math.max(0.2, ...pairs.map((d) => Math.max(d.x, d.y))) * 1.08;
    const sc = Ch.niceScale(maxV);
    Ch.scatter($('#scatter'), { pairs, max: sc.top, ticks: sc.arr });
    const mx = mean(pairs.map((d) => d.x)), my = mean(pairs.map((d) => d.y));
    let sxy = 0, sxx = 0, syy = 0;
    pairs.forEach((d) => { sxy += (d.x - mx) * (d.y - my); sxx += (d.x - mx) ** 2; syy += (d.y - my) ** 2; });
    const corr = sxy / Math.sqrt(sxx * syy || 1);
    $('#scatter-note').innerHTML = `横轴实测、纵轴预报（m/s）；散点 ${pairs.length} 个（预见 1–${S.horizon} h）· 相关系数 <b>${corr.toFixed(2)}</b> · 拟合斜率 ${(sxy / (sxx || 1)).toFixed(2)}`;
    Ch.componentChart($('#fc-comp'), { points: fc.points });

    const step = S.horizon <= 24 ? 1 : S.horizon <= 72 ? 3 : 6;
    let rows = '';
    fc.points.filter((p) => p.lead > 0 && (p.lead % step === 0 || p.lead === 1)).forEach((p) => {
      const flag = p.obs ? (Math.abs(p.obs.speed - p.speed) < 0.1 ? '<span style="color:var(--ok)">贴合</span>' : Math.abs(p.obs.speed - p.speed) < 0.2 ? '<span style="color:var(--warn)">偏差</span>' : '<span style="color:var(--bad)">偏离</span>') : '—';
      rows += `<tr>
        <td class="num">+${p.lead}h</td>
        <td class="num">${Ch.fmtMD(p.time)} ${Ch.fmtHM(p.time)}</td>
        <td class="r num"><b>${f3(p.speed)}</b></td>
        <td class="r num">${p.dir.toFixed(0)}°</td>
        <td class="r num" style="color:#0f9f9f">${f3(p.tideSpeed)}</td>
        <td class="r num" style="color:#6b5bd2">${f3(p.resSpeed)}</td>
        <td class="r num">${p.obs ? f3(p.obs.speed) : '—'}</td>
        <td class="r">${flag}</td></tr>`;
    });
    $('#fc-table').innerHTML = `<table class="tbl">
      <thead><tr><th>预见</th><th>时刻</th><th class="r">预报流速</th><th class="r">流向</th>
      <th class="r">潮汐分量</th><th class="r">余流分量</th><th class="r">实测</th><th class="r">状态</th></tr></thead>
      <tbody>${rows}</tbody></table>`;

    if (!S.log.length) S.log = buildLog(fc, head);
    paintLog();

    const cbtn = $('[data-act="csv"]');
    if (cbtn) cbtn.onclick = () => exportCsv(fc, st);
  }

  function buildLog(fc, head) {
    return [
      `载入站点 <b>${S.station}</b> · 起报 ${Ch.fmtMD(fc.anchorTime)} ${Ch.fmtHM(fc.anchorTime)}`,
      `构造输入窗口 72 h × 11 维 → 标准化`,
      `LSTM 前向 72 步（hidden=64，4 门控）`,
      `拼接 [h72 | 站码嵌入 8 | 预见期嵌入 4 | 目标潮汐 2]`,
      `输出目标时刻余流 (${f3(head.resU)}, ${f3(head.resV)}) m/s`,
      `重构总海流 = 余流 + 目标潮汐 → ${f3(head.speed)} m/s`,
      `三预见期推理完成，用时 <b>${fc.ms.toFixed(1)} ms</b>`,
    ];
  }

  function paintLog() {
    const el = $('#fc-log');
    if (!el) return;
    el.innerHTML = S.log.map((l) => `<div>› ${l}</div>`).join('');
    el.scrollTop = el.scrollHeight;
  }

  function exportCsv(fc, st) {
    const head = '时刻,预见(h),预报流速(m/s),预报流向(deg),潮汐分量(m/s),余流分量(m/s),实测流速(m/s)\n';
    const body = fc.points.map((p) => [
      Ch.fmtMD(p.time) + ' ' + Ch.fmtHM(p.time), p.lead,
      p.speed.toFixed(3), p.dir.toFixed(0),
      p.tideSpeed.toFixed(3), p.resSpeed.toFixed(3),
      p.obs ? p.obs.speed.toFixed(3) : '',
    ].join(',')).join('\n');
    const blob = new Blob(['\ufeff' + head + body], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `海流预报_${st.id}_${Ch.fmtMD(fc.anchorTime)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast('已导出逐时预报 CSV');
  }

  /* ======================================================================
     3. 作业窗口
     ====================================================================== */
  function analyseWindows(fc, thr, minHours, dirMode) {
    const dirOk = (d) => {
      if (dirMode === 'any') return true;
      const center = Number(dirMode);
      let diff = Math.abs(((d - center + 540) % 360) - 180);
      return diff <= 45;
    };
    const cells = fc.points.filter((p) => p.lead > 0).map((p) => {
      const ok = p.speed <= thr && dirOk(p.dir);
      let status = 'ok';
      if (!ok) status = 'bad';
      else if (p.speed > thr * 0.85) status = 'edge';
      return { p, status, ok };
    });
    const windows = [];
    let cur = null;
    cells.forEach((c) => {
      if (c.ok) {
        if (!cur) cur = { start: c.p, end: c.p, pts: [c.p] };
        else { cur.end = c.p; cur.pts.push(c.p); }
      } else if (cur) { windows.push(cur); cur = null; }
    });
    if (cur) windows.push(cur);
    const good = windows.filter((w) => w.pts.length >= minHours).map((w) => {
      const maxS = Math.max(...w.pts.map((p) => p.speed));
      const avgS = mean(w.pts.map((p) => p.speed));
      return {
        start: w.start, end: w.end, hours: w.pts.length,
        maxSpeed: maxS, avgSpeed: avgS,
        avgDir: mean(w.pts.map((p) => p.dir)),
        grade: maxS <= thr * 0.75 ? 'A' : maxS <= thr * 0.9 ? 'B' : 'C',
      };
    });
    const okHours = cells.filter((c) => c.ok).length;
    return { cells, windows: good, okHours, total: cells.length };
  }

  function groupDays(cells) {
    const days = [];
    cells.forEach((c) => {
      const key = c.p.time.toDateString();
      let d = days.find((x) => x.key === key);
      if (!d) {
        d = { key, label: Ch.fmtMD(c.p.time) + ' ' + Ch.WK[c.p.time.getDay()], cells: [] };
        days.push(d);
      }
      const h = c.p.time.getHours();
      while (d.cells.length < h) d.cells.push({ status: 'none', speed: 0, hour: d.cells.length });
      d.cells.push({ status: c.status, speed: c.p.speed, hour: h });
    });
    days.forEach((d) => { while (d.cells.length < 24) d.cells.push({ status: 'none', speed: 0, hour: d.cells.length }); });
    return days;
  }

  function viewOps() {
    const types = OP_TYPES.map((t) => `<button class="optype ${t.id === S.opType ? 'active' : ''}" data-op="${t.id}">
      <b>${t.name}</b><span>${t.desc}</span></button>`).join('');
    const st = E.stationMeta(S.station);
    const opts = E.stations().filter((s) => E.anchorsOf(s.id).length).map((s) =>
      `<option value="${s.id}" ${s.id === S.station ? 'selected' : ''}>${s.name}（${s.id}）</option>`).join('');

    const toolbar = `<div class="toolbar">
      <div class="field"><label>作业海域站点</label><select class="ctl" id="sel-station">${opts}</select></div>
      ${anchorSliderHtml(S.station)}
      <div class="field"><label>预报时长</label><div class="seg">
        ${[72, 168].map((h) => `<button data-lead="${h}" class="${(h === S.opLead ? 'active' : '')}">${h} h</button>`).join('')}
      </div></div>
    </div>`;

    const params = `<div class="card">
      <div class="card-h"><h3>作业类型与判据</h3><span class="hint">阈值可现场调整</span></div>
      <div class="optypes">${types}</div>
      <div class="grid g-3" style="margin-top:14px;gap:12px">
        <div class="field"><label>流速上限 <b class="num" id="thr-val">${S.opThr.toFixed(2)}</b> m/s</label>
          <input type="range" id="thr" min="0.2" max="1.2" step="0.05" value="${S.opThr}" style="accent-color:#0b5c8a"></div>
        <div class="field"><label>最短连续时长</label>
          <div class="seg">${[1, 2, 4, 6].map((h) => `<button data-min="${h}" class="${S.opMin === h ? 'active' : ''}">${h} h</button>`).join('')}</div></div>
        <div class="field"><label>允许流向扇区</label>
          <select class="ctl" id="sel-dir" style="min-width:100%">
            <option value="any" ${S.opDir === 'any' ? 'selected' : ''}>不限</option>
            <option value="0" ${S.opDir === '0' ? 'selected' : ''}>北向 ±45°</option>
            <option value="90" ${S.opDir === '90' ? 'selected' : ''}>东向 ±45°</option>
            <option value="180" ${S.opDir === '180' ? 'selected' : ''}>南向 ±45°</option>
            <option value="270" ${S.opDir === '270' ? 'selected' : ''}>西向 ±45°</option>
          </select></div>
      </div>
    </div>`;

    const summary = `<div class="card">
      <div class="card-h"><h3>窗口评价</h3><span class="hint">${st.name}</span></div>
      <div id="op-summary"></div>
    </div>`;

    const timeline = card(`未来 ${Math.round(S.opLead / 24)} 天作业适宜性时间轴`, `<div id="op-timeline"></div>
      <div class="legend" style="margin-top:8px">
        <span><i style="background:#16956a"></i>可作业</span>
        <span><i style="background:#c9a227"></i>临界（接近阈值）</span>
        <span><i style="background:#cf4b45"></i>超限</span>
      </div>`, { hint: '颜色由预报流速与阈值比较得到' });

    const listCard = card('推荐作业窗口', `<div id="op-list" class="win-list"></div>`,
      { right: `<button class="btn" data-act="brief">生成简报</button>` });

    return `${toolbar}
      <div class="grid g-main">${params}${summary}</div>
      <div style="margin-top:14px">${timeline}</div>
      <div style="margin-top:14px">${listCard}</div>`;
  }

  function paintOps() {
    const fc = E.forecast(S.station, S.anchor, S.opLead);
    const res = analyseWindows(fc, S.opThr, S.opMin, S.opDir);
    const op = OP_TYPES.find((t) => t.id === S.opType);

    const ratio = res.okHours / res.total;
    $('#op-summary').innerHTML = `
      <div style="display:flex;align-items:center;gap:12px">
        <div id="op-ring"></div>
        <div>
          <div style="font-size:12px;color:var(--muted)">未来 ${S.opLead} h 内可作业时长</div>
          <div style="font-size:20px;font-weight:600" class="num">${res.okHours} h <span style="font-size:11px;color:var(--muted);font-weight:400">/ ${S.opLead} h</span></div>
          <div style="font-size:11px;color:var(--muted)">判据：${op.name} · 流速 ≤ ${S.opThr.toFixed(2)} m/s${S.opDir !== 'any' ? ' · 流向受限' : ''} · 连续 ≥ ${S.opMin} h</div>
        </div>
      </div>
      <div class="stat-row" style="margin-top:12px">
        <div class="stat"><div class="l">可用窗口数</div><div class="n num">${res.windows.length}<small> 段</small></div></div>
        <div class="stat"><div class="l">最长窗口</div><div class="n num">${res.windows.length ? Math.max(...res.windows.map((w) => w.hours)) : 0}<small> h</small></div></div>
      </div>`;
    Ch.ring($('#op-ring'), { ratio, label: (ratio * 100).toFixed(0) + '%', color: ratio > 0.5 ? '#16956a' : ratio > 0.25 ? '#d98515' : '#cf4b45' });

    Ch.opsTimeline($('#op-timeline'), { days: groupDays(res.cells) });

    if (!res.windows.length) {
      $('#op-list').innerHTML = `<div class="win warn"><div><div class="t">未来 ${S.opLead} h 内无满足判据的连续窗口</div>
        <div class="s">建议：放宽流速上限、缩短连续时长要求，或改用受流影响更小的作业方案。</div></div></div>`;
    } else {
      $('#op-list').innerHTML = res.windows.slice(0, 8).map((w) => {
        const cls = w.grade === 'A' ? '' : w.grade === 'B' ? 'warn' : 'bad';
        const tag = w.grade === 'A' ? '推荐' : w.grade === 'B' ? '可用' : '极限';
        return `<div class="win ${cls}">
          <div>
            <div class="t">${Ch.fmtMD(w.start.time)} ${Ch.fmtHM(w.start.time)} → ${Ch.fmtMD(w.end.time)} ${Ch.fmtHM(w.end.time)}</div>
            <div class="s">持续 ${Math.max(1, w.hours - 1)} h · 平均流速 ${f3(w.avgSpeed)} m/s · 平均流向 ${w.avgDir.toFixed(0)}°</div>
          </div>
          <div class="sc"><b class="num">${f2(w.maxSpeed)}</b><span>峰值 m/s · ${tag}</span></div>
        </div>`;
      }).join('');
    }

    const brief = $('[data-act="brief"]');
    if (brief) brief.onclick = () => makeBrief(fc, res, op);

    $$('[data-op]').forEach((b) => b.onclick = () => {
      S.opType = b.dataset.op;
      S.opThr = OP_TYPES.find((t) => t.id === S.opType).thr;
      render();
    });
    $$('[data-min]').forEach((b) => b.onclick = () => { S.opMin = Number(b.dataset.min); render(); });
    const thr = $('#thr');
    if (thr) {
      thr.oninput = () => {
        S.opThr = Number(thr.value);
        $('#thr-val').textContent = S.opThr.toFixed(2);
        paintOpsOnly();
      };
    }
    const selDir = $('#sel-dir');
    if (selDir) selDir.onchange = () => { S.opDir = selDir.value; render(); };
  }

  // 阈值拖动时只刷新结果，不重建整个视图
  function paintOpsOnly() {
    const fc = E.forecast(S.station, S.anchor, S.opLead);
    const res = analyseWindows(fc, S.opThr, S.opMin, S.opDir);
    const ratio = res.okHours / res.total;
    const ringBox = $('#op-ring');
    if (ringBox) Ch.ring(ringBox, { ratio, label: (ratio * 100).toFixed(0) + '%', color: ratio > 0.5 ? '#16956a' : ratio > 0.25 ? '#d98515' : '#cf4b45' });
    const cnt = $('#op-summary .stat .num');
    if (cnt) cnt.innerHTML = `${res.windows.length}<small> 段</small>`;
    Ch.opsTimeline($('#op-timeline'), { days: groupDays(res.cells) });
    renderWindows(res);
  }

  function renderWindows(res) {
    if (!res.windows.length) {
      $('#op-list').innerHTML = `<div class="win warn"><div><div class="t">未来 ${S.opLead} h 内无满足判据的连续窗口</div>
        <div class="s">建议放宽阈值或缩短连续时长要求。</div></div></div>`;
      return;
    }
    $('#op-list').innerHTML = res.windows.slice(0, 8).map((w) => {
      const cls = w.grade === 'A' ? '' : w.grade === 'B' ? 'warn' : 'bad';
      const tag = w.grade === 'A' ? '推荐' : w.grade === 'B' ? '可用' : '极限';
      return `<div class="win ${cls}">
        <div><div class="t">${Ch.fmtMD(w.start.time)} ${Ch.fmtHM(w.start.time)} → ${Ch.fmtMD(w.end.time)} ${Ch.fmtHM(w.end.time)}</div>
        <div class="s">持续 ${Math.max(1, w.hours - 1)} h · 平均流速 ${f3(w.avgSpeed)} m/s · 平均流向 ${w.avgDir.toFixed(0)}°</div></div>
        <div class="sc"><b class="num">${f2(w.maxSpeed)}</b><span>峰值 m/s · ${tag}</span></div></div>`;
    }).join('');
  }

  function makeBrief(fc, res, op) {
    const st = E.stationMeta(S.station);
    const lines = [
      '【海流作业窗口简报】澜图 · SeaFlow Advisor',
      `站点：${st.name}（${st.id}，${st.region}）`,
      `作业类型：${op.name}（流速阈值 ${S.opThr.toFixed(2)} m/s，连续 ≥ ${S.opMin} h）`,
      `起报时刻：${fc.anchorTime.getFullYear()}-${Ch.fmtMD(fc.anchorTime)} ${Ch.fmtHM(fc.anchorTime)}（北京时间）`,
      `预报时效：${S.opLead} h；可作业时长 ${res.okHours} h（${(res.okHours / res.total * 100).toFixed(0)}%）`,
      '',
      res.windows.length ? '推荐窗口：' : '推荐窗口：无（建议调整判据或改期）',
      ...res.windows.slice(0, 4).map((w, i) =>
        `  ${i + 1}. ${Ch.fmtMD(w.start.time)} ${Ch.fmtHM(w.start.time)} → ${Ch.fmtMD(w.end.time)} ${Ch.fmtHM(w.end.time)}  ${w.hours} h  峰值 ${w.maxSpeed.toFixed(2)} m/s`),
      '',
      '模型：池化残差 LSTM（潮汐先验 + 余流学习），24/72/168 h 三预见期，浏览器端实时推理。',
      '提示：预报不确定度随预见期增大，超过 72 h 的窗口请结合现场观测二次确认。',
    ];
    const text = lines.join('\n');
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => toast('简报已复制到剪贴板')).catch(() => fallbackCopy(text));
    else fallbackCopy(text);
  }
  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('简报已复制到剪贴板'); } catch (e) { toast('复制失败，请手动选择文本'); }
    document.body.removeChild(ta);
  }

  /* ======================================================================
     4. 模型中心
     ====================================================================== */
  function viewModel() {
    const kpis = `<div class="grid g-4">
      <div class="card kpi"><div class="k">模型参数</div><div class="v num">25,022</div><div class="d">LSTM 64 隐单元 + 双层预测头</div></div>
      <div class="card kpi"><div class="k">输入窗口</div><div class="v num">72<small>h</small></div><div class="d">11 维特征 · 逐时输入</div></div>
      <div class="card kpi"><div class="k">验证 MSE</div><div class="v num">0.0384</div><div class="d">最优 epoch 7 / 共 12</div></div>
      <div class="card kpi"><div class="k">单帧推理</div><div class="v num">≈2<small>ms</small></div><div class="d">CPU · 浏览器内 Web 端计算</div></div>
    </div>`;

    const arch = `<div class="card">
      <div class="card-h"><h3>网络结构</h3><span class="hint">PooledResidualLSTM</span></div>
      <div class="arch">
        <div class="arch-row">
          <div class="arch-box hi"><b>输入 Input</b>72 h × 11 维<br>(u, v, speed, 时/日周期, 潮汐, 余流)</div>
        </div>
        <div style="text-align:center;color:#b7c7d6;font-size:11px">↓</div>
        <div class="arch-row">
          <div class="arch-box hi"><b>LSTM 层</b>hidden = 64 · 1 层 · 取末步隐状态 h₇₂</div>
        </div>
        <div style="text-align:center;color:#b7c7d6;font-size:11px">↓ 拼接 concat</div>
        <div class="arch-row">
          <div class="arch-box acc"><b>站码嵌入</b>14 × 8</div>
          <div class="arch-box acc"><b>预见期嵌入</b>3 × 4</div>
          <div class="arch-box acc"><b>目标潮汐</b>2 维</div>
        </div>
        <div style="text-align:center;color:#b7c7d6;font-size:11px">↓ 78 维</div>
        <div class="arch-row">
          <div class="arch-box"><b>全连接 64 + ReLU</b>Dropout 0.15</div>
          <div class="arch-box"><b>输出 2</b>目标时刻余流 (res_u, res_v)</div>
        </div>
        <div style="text-align:center;color:#b7c7d6;font-size:11px">↓ 与目标时刻潮汐相加</div>
        <div class="arch-row">
          <div class="arch-box hi" style="border-color:#a9e0da;background:#f0fbf9"><b>总海流重构</b>u = res_u + tide_u；v = res_v + tide_v</div>
        </div>
      </div>
      <div class="foot-note">模型只学习“潮汐解释不了的那部分”（余流），显著降低学习难度，也让物理先验始终保留在预测中。</div>
    </div>`;

    const comp = `<div class="card">
      <div class="card-h"><h3>与基线模型对比</h3><span class="hint">u/v 平均 RMSE · m/s</span></div>
      <div id="md-bars"></div>
      <div class="legend" style="margin-top:6px">
        <span><i style="background:#0b5c8a"></i>本模型</span>
        <span><i style="background:#0f9f9f"></i>纯潮汐</span>
        <span><i style="background:#8fa3b8"></i>持续性</span>
        <span><i style="background:#c9a227"></i>纯 ML</span>
        <span><i style="background:#6b5bd2"></i>物理+ML 融合</span>
      </div>
      <div class="foot-note">参考测试集指标（14 站平均）。持续性预报随预见期增长迅速劣化，本模型 168 h 仍保持稳定。</div>
    </div>`;

    const train = `<div class="card">
      <div class="card-h"><h3>训练收敛</h3><span class="hint">12 epoch · 早停 patience=5</span></div>
      <div id="md-train"></div>
      <div class="kv" style="grid-template-columns:70px 1fr;margin-top:8px;font-size:11.5px">
        <dt>优化器</dt><dd>AdamW · lr 1e-3 · weight decay 1e-5</dd>
        <dt>批大小</dt><dd>256 · 梯度裁剪 1.0</dd>
        <dt>样本划分</dt><dd>39,544 / 11,597 / 10,925（训练/验证/测试）</dd>
        <dt>训练成本</dt><dd>CPU 单机 61 s · 12 epoch 早停</dd>
      </div>
      <div class="foot-note">训练与验证 MSE 同步下降且未见发散，第 7 轮取得最优验证误差 0.0384。</div>
    </div>`;

    const heat = `<div class="card">
      <div class="card-h"><h3>站点 × 预见期误差</h3><span class="hint">2024 年 7–9 月回溯检验 · RMSE m/s</span></div>
      <div id="md-heat"></div>
    </div>`;

    const feats = `<div class="card">
      <div class="card-h"><h3>特征与设计要点</h3></div>
      <div class="kv" style="grid-template-columns:96px 1fr">
        <dt>输入特征</dt><dd>u, v, 流速, 小时正余弦, 年积日正余弦, 潮汐 u/v, 余流 u/v</dd>
        <dt>潮汐先验</dt><dd>9 个分潮（M2, S2, N2, K2, K1, O1, P1, Q1, M4）最小二乘调和分析，仅用训练期拟合，避免未来信息泄漏</dd>
        <dt>多预见期</dt><dd>同一网络通过预见期嵌入共享参数，一次训练覆盖 24 / 72 / 168 h</dd>
        <dt>站间共享</dt><dd>14 站合并训练（pooled），小样本站位可借用其他站的海流动力学</dd>
        <dt>空间增强</dt><dd>另做了三近邻站点门控实验，用于对比“是否需要显式空间信息”</dd>
      </div>
    </div>`;

    return `${kpis}
      <div class="grid g-main" style="margin-top:14px">${arch}${comp}</div>
      <div class="grid g-2" style="margin-top:14px">${heat}${train}</div>
      <div style="margin-top:14px">${feats}</div>`;
  }

  function paintModel() {
    const groups = [24, 72, 168].map((h) => {
      const rows = D.comparison.filter((c) => c.horizon === h);
      const get = (m) => (rows.find((r) => r.method === m) || {}).rmse;
      const lstm = rows.length ? rows[0].lstm : 0;
      return {
        label: `${h} h`,
        items: [
          { name: '本模型', value: lstm, color: '#0b5c8a', label: true },
          { name: '纯潮汐', value: get('tide'), color: '#0f9f9f', dim: true },
          { name: '持续性', value: get('persistence'), color: '#8fa3b8', dim: true },
          { name: '纯 ML', value: get('ml'), color: '#c9a227', dim: true },
          { name: '物理+ML', value: get('hybrid'), color: '#6b5bd2', dim: true },
        ],
      };
    });
    Ch.groupedBars($('#md-bars'), { groups, height: 236 });
    Ch.trainingCurve($('#md-train'), D.training);

    const stations = D.stations.filter((s) => s.online);
    const vals = [];
    stations.forEach((s) => [24, 72, 168].forEach((h) => {
      const m = E.metrics.find((x) => x.station === s.id && x.horizon === h);
      if (m) vals.push((m.lstm_u[0] + m.lstm_v[0]) / 2);
    }));
    const lo = Math.min(...vals), hi = Math.max(...vals);
    const color = (v) => {
      const t = (v - lo) / (hi - lo || 1);
      const r = Math.round(231 + t * 24), g = Math.round(246 - t * 132), b = Math.round(239 - t * 108);
      return `rgb(${r},${g},${b})`;
    };
    let rows = stations.map((s) => `<tr><td>${s.name}<span style="color:#93a5b8;font-size:10px"> ${s.id}</span></td>
      ${[24, 72, 168].map((h) => {
        const m = E.metrics.find((x) => x.station === s.id && x.horizon === h);
        if (!m) return `<td class="r"><span class="heat" style="background:#f3f6f9;color:#a9b8c6">—</span></td>`;
        const v = (m.lstm_u[0] + m.lstm_v[0]) / 2;
        return `<td class="r"><span class="heat" style="background:${color(v)};color:#20303f">${v.toFixed(3)}</span></td>`;
      }).join('')}</tr>`).join('');
    $('#md-heat').innerHTML = `<table class="tbl"><thead><tr><th>站点</th><th class="r">24 h</th><th class="r">72 h</th><th class="r">168 h</th></tr></thead>
      <tbody>${rows}</tbody></table>
      <div class="foot-note">绿色为误差较低站位（主要为潮汐主导的东北角、西部站），偏红站位以风生余流与地形扰动为主，预测难度更大。</div>`;
  }

  /* ======================================================================
     5. 系统说明
     ====================================================================== */
  function viewAbout() {
    const steps = `<div class="card">
      <div class="card-h"><h3>技术路线</h3><span class="hint">潮汐先验 + 余流学习 + 多预见期</span></div>
      <div class="grid g-4" style="gap:10px">
        ${[
          ['① 数据质控', '14 站浮标逐时海流（u, v）经异常剔除、缺测插值与 1 h 重采样，形成 2013–2024 连续序列。'],
          ['② 潮汐分解', '对每站做 9 分潮调和分析，得到潮汐分量 tide_u/tide_v，实测减潮汐即余流 res_u/res_v。'],
          ['③ 余流建模', '池化残差 LSTM 以 72 h 历史窗口 + 站码 + 预见期 + 目标潮汐为输入，预测目标时刻余流。'],
          ['④ 应用落地', '余流与预报潮汐相加重构总海流，输出逐时曲线、作业窗口与简报，形成可直接使用的决策工具。'],
        ].map((s) => `<div class="arch-box" style="min-height:112px"><b>${s[0]}</b><span style="font-size:11px;color:#5a6d85">${s[1]}</span></div>`).join('')}
      </div>
    </div>`;

    const dataCard = `<div class="card">
      <div class="card-h"><h3>数据与模型</h3></div>
      <div class="kv" style="grid-template-columns:78px 1fr">
        <dt>观测数据</dt><dd>14 个海洋资料浮标站，逐时表层流速（u/v），2013-01 — 2024-12，约 71.9 万条记录</dd>
        <dt>时空范围</dt><dd>118.9°E–124.1°E，21.1°N–26.4°N（东海—台湾海峡—巴士海峡一带）</dd>
        <dt>模型文件</dt><dd>pooled_lstm_cpu.pt（103 KB），权重已完整导出至前端，浏览器内直接前向计算</dd>
        <dt>评估口径</dt><dd>RMSE / MAE / R²，按站点与预见期分别统计；对比持续性、纯潮汐、纯 ML 与物理+ML 融合四类基线</dd>
      </div>
    </div>`;

    const scen = `<div class="card">
      <div class="card-h"><h3>应用场景</h3></div>
      <div class="prose" style="font-size:12px">
        <ul>
          <li><b>海上施工组织</b>：提前 7 天锁定吊装、打桩的低流速窗口，把“凭经验排期”变成“按预报排期”。</li>
          <li><b>潜水与 ROV 作业</b>：按 0.5 / 0.8 m/s 阈值自动筛选满足连续时长的时段，降低流致漂移风险。</li>
          <li><b>船舶靠离泊</b>：结合流向判断横流分量，为引航与拖轮配置提供依据。</li>
          <li><b>观测网运维</b>：浮标布放回收、仪器更换需窗口期内流速平稳，减少走锚与丢失概率。</li>
        </ul>
      </div>
    </div>`;

    const limit = `<div class="card">
      <div class="card-h"><h3>局限与改进方向</h3></div>
      <div class="prose" style="font-size:12px">
        <ul>
          <li>表层流速为主，未纳入风场、浪高、径流与温盐分层，台风极值段仍有偏差。</li>
          <li>三预见期模型通过插值形成逐时曲线，24 h 内首段精度依赖起报时刻实测质量。</li>
          <li>部分站位（如花莲、兰屿）以不规则流为主，R² 偏低，需要引入邻站门控或图神经网络。</li>
          <li>尚未开展在线学习：模型不随新观测自动更新，建议按月增量微调。</li>
        </ul>
        <p style="color:#71829a;font-size:11px;margin-top:6px">实时数据接口已实现（见下），尚未做告警推送与在线增量学习。</p>
      </div>
    </div>`;


    const liveCard = `<div class="card">
      <div class="card-h"><h3>数据时效与实时化</h3><span class="hint">当前版本已内置接入层</span></div>
      <div class="prose" style="font-size:12px">
        <p><b>演示数据是冻结的</b>：2024-07-15 — 09-15 的连续切片，可复现、断网可用，便于答辩时对得上指标。</p>
        <p><b>实时能力已实现</b>：<code>server.js</code> 定时向上游取数（中央氣象署 Open Data，需环境变量 <code>CWA_API_KEY</code>），
        观测到达后按 9 分潮调和常数在线分离潮汐与余流，模型在浏览器内重算预报。</p>
        <ul>
          <li><b>real</b>：配置密钥且上游含流速字段 → 真·实时，顶栏显示“实时数据”</li>
          <li><b>sim</b>：无密钥 → 用内置序列按 1 h/跳 回放，仅用于跑通链路与演示</li>
          <li><b>replay</b>：显式关闭实时 → 退回冻结数据</li>
        </ul>
        <p style="color:#71829a;font-size:11px;margin-top:6px">上游若只提供风、浪、海温而无流速，适配器会明确提示不可用，不会伪造数据；
        也可用 <code>POST /api/live/push</code> 接入任何自行采集的数据源。</p>
      </div>
    </div>`;

    const note = `<div class="card" style="background:linear-gradient(135deg,#f7fbfe,#eef7fb);border-color:#d5e6f1">
      <div class="card-h"><h3>关于本应用</h3></div>
      <div class="prose" style="font-size:12px">
        <p>「澜图」是《人工智能导论（理工）》课程大作业的应用成果，选题面向海洋工程与技术专业：
        把实验室里的海流预测模型，做成一个现场工程师真的会打开来查“明天能不能下水”的工具。</p>
        <p>应用有两种形态：<b>纯静态版</b>可直接双击打开，模型权重由 PyTorch 检查点导出、前向计算在浏览器内完成，单帧推理约 2 ms；
        <b>服务版</b>额外提供实时数据接入，断网或上游不可用时自动退回冻结数据，不影响使用。</p>
        <p style="color:#71829a;font-size:11px">地图为示意图，仅用于展示观测站相对位置，不作为标准地图使用；行政区域与边界以国家有关部门发布的标准地图为准。</p>
      </div>
    </div>`;

    return `<div class="grid g-main">${steps}${dataCard}</div>
      <div class="grid g-2" style="margin-top:14px">${scen}${limit}</div>
      <div style="margin-top:14px">${liveCard}</div>
      <div style="margin-top:14px">${note}</div>`;
  }

  /* ======================================================================
     渲染调度
     ====================================================================== */
  function render() {
    /* 切换站点后，真实模式下需要换成该站的实时观测 */
    if (S.live && S.live.mode === 'real' && S.liveStation !== S.station && !S.liveBusy) {
      S.liveStation = S.station;
      probeLive();
    }
    const root = $('#root');
    if (S.view === 'overview') root.innerHTML = viewOverview();
    else if (S.view === 'forecast') root.innerHTML = viewForecast();
    else if (S.view === 'ops') root.innerHTML = viewOps();
    else if (S.view === 'model') root.innerHTML = viewModel();
    else root.innerHTML = viewAbout();

    paintTopbar();

    if (S.view === 'overview') paintOverview();
    else if (S.view === 'forecast') { paintForecast(); bindForecast(); }
    else if (S.view === 'ops') { paintOps(); bindOpsCommon(); }
    else if (S.view === 'model') paintModel();
  }

  function bindForecast() {
    const sel = $('#sel-station');
    if (sel) sel.onchange = () => {
      S.station = sel.value;
      S.anchor = E.nearestAnchor(S.station, E.timeOf(S.anchor).toISOString()).offset;
      S.log = [];
      render();
    };
    const slider = $('#anchor-slider');
    if (slider) {
      const anchors = E.anchorsOf(S.station);
      slider.oninput = () => {
        S.anchor = anchors[Number(slider.value)];
        $('#anchor-label').textContent = `${Ch.fmtMD(E.timeOf(S.anchor))} ${Ch.fmtHM(E.timeOf(S.anchor))}`;
        S.log = [];
        paintForecast();
        paintTopbar();
      };
    }
    $$('#seg-horizon button').forEach((b) => b.onclick = () => {
      S.horizon = Number(b.dataset.h);
      $$('#seg-horizon button').forEach((x) => x.classList.toggle('active', x === b));
      S.log = [];
      paintForecast();
    });
    $$('[data-preset]').forEach((b) => b.onclick = () => {
      const p = D.meta.presets.find((x) => x.id === b.dataset.preset);
      const na = E.nearestAnchor(S.station, p.time);
      S.anchor = na.offset; S.log = [];
      render();
      toast(`已切换至「${p.label}」：${Ch.fmtMD(na.time)} ${Ch.fmtHM(na.time)}`);
    });
  }

  function bindOpsCommon() {
    const sel = $('#sel-station');
    if (sel) sel.onchange = () => {
      S.station = sel.value;
      S.anchor = E.nearestAnchor(S.station, E.timeOf(S.anchor).toISOString()).offset;
      render();
    };
    const slider = $('#anchor-slider');
    if (slider) {
      const anchors = E.anchorsOf(S.station);
      slider.oninput = () => {
        S.anchor = anchors[Number(slider.value)];
        $('#anchor-label').textContent = `${Ch.fmtMD(E.timeOf(S.anchor))} ${Ch.fmtHM(E.timeOf(S.anchor))}`;
        paintOpsOnly();
      };
    }
    $$('[data-lead]').forEach((b) => b.onclick = () => {
      S.opLead = Number(b.dataset.lead);
      render();
    });
  }

  function syncNav() {
    $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === S.view));
  }

  /* ---------------- 启动 ---------------- */
  function init() {
    S.station = '46694A';
    S.anchor = E.nearestAnchor(S.station, D.meta.presets[0].time).offset;
    const hash = (location.hash || '').replace('#', '');
    if (VIEW_META[hash]) { S.view = hash; syncNav(); }
    $$('.nav-item').forEach((b) => b.onclick = () => {
      S.view = b.dataset.view;
      history.replaceState(null, '', '#' + S.view);
      syncNav();
      S.log = [];
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    render();

    /* 探测实时接入层：纯静态部署时请求会 404，自动保持冻结数据，不影响使用 */
    if (location.protocol.startsWith('http')) probeLive();

    let rt = null;
    window.addEventListener('resize', () => {
      clearTimeout(rt);
      rt = setTimeout(() => {
        if (S.view === 'overview') paintOverview();
        else if (S.view === 'forecast') paintForecast();
        else if (S.view === 'ops') paintOpsOnly();
        else if (S.view === 'model') paintModel();
      }, 220);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
