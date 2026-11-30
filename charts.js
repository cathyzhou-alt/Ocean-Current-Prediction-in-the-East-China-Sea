/* ==========================================================================
   Charts —— 纯 SVG 图表组件（无第三方依赖，离线可用）
   ========================================================================== */
(function (global) {
  'use strict';

  const C = {
    ink: '#13233b', ink2: '#3d5170', muted: '#71829a',
    line: '#dde6f0', grid: '#eef3f8',
    brand: '#0b5c8a', brand2: '#1286b8', teal: '#0f9f9f',
    obs: '#8fa3b8', ok: '#16956a', warn: '#d98515', bad: '#cf4b45', violet: '#6b5bd2',
  };

  const PAD = { t: 14, r: 16, b: 26, l: 44 };

  function esc(s) { return String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }

  function fmtMD(d) {
    const p = (n) => String(n).padStart(2, '0');
    return (d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function fmtHM(d) { return String(d.getHours()).padStart(2, '0') + ':00'; }
  function fmtDateTime(d) { return fmtMD(d) + ' ' + fmtHM(d); }
  const WK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  function niceMax(v) {
    if (v <= 0.2) return 0.2;
    const step = v <= 0.5 ? 0.1 : v <= 1 ? 0.2 : 0.5;
    return Math.ceil(v / step) * step;
  }

  function niceScale(maxV) {
    const steps = [0.02, 0.05, 0.1, 0.15, 0.2, 0.25, 0.5, 1, 2];
    const raw = maxV / 4;
    const step = steps.find((x) => x >= raw) || 1;
    const top = Math.ceil(maxV / step - 1e-9) * step;
    const arr = [];
    for (let v = 0; v <= top + 1e-9; v += step) arr.push(Math.round(v * 1000) / 1000);
    return { top, arr };
  }

  function ticks(max, n) {
    const out = [];
    for (let i = 0; i <= n; i++) out.push(max * i / n);
    return out;
  }

  // 全局 tooltip
  let tipEl = null;
  function tip() {
    if (!tipEl) {
      tipEl = document.createElement('div');
      tipEl.className = 'tip';
      document.body.appendChild(tipEl);
    }
    return tipEl;
  }
  function showTip(ev, html) {
    const t = tip();
    t.innerHTML = html;
    t.classList.add('show');
    const pad = 14;
    let x = ev.clientX + pad, y = ev.clientY + pad;
    const r = t.getBoundingClientRect();
    if (x + r.width > window.innerWidth - 8) x = ev.clientX - r.width - pad;
    if (y + r.height > window.innerHeight - 8) y = ev.clientY - r.height - pad;
    t.style.left = x + 'px';
    t.style.top = y + 'px';
  }
  function hideTip() { if (tipEl) tipEl.classList.remove('show'); }

  /* ---------------- 主预报曲线 ---------------- */
  function forecastChart(el, data, opts) {
    opts = opts || {};
    const W = Math.max(360, el.clientWidth || 620);
    const H = opts.height || 300;
    const pts = data.points;
    const sc = niceScale(Math.max(...pts.map((p) => Math.max(p.speed, (p.obs ? p.obs.speed : 0)))) * 1.05);
    const maxSpeed = sc.top;
    const n = pts.length;
    const iw = W - PAD.l - PAD.r;
    const ih = H - PAD.t - PAD.b;
    const x = (i) => PAD.l + iw * (i / Math.max(1, n - 1));
    const y = (v) => PAD.t + ih * (1 - Math.min(1, v / maxSpeed));

    const linePath = (key) => pts.map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p[key]).toFixed(1)).join(' ');
    const bandUp = pts.map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.speed + p.rmse).toFixed(1)).join(' ');
    const bandDn = pts.slice().reverse().map((p, k) => {
      const i = n - 1 - k;
      return 'L' + x(i).toFixed(1) + ' ' + y(Math.max(0, p.speed - p.rmse)).toFixed(1);
    }).join(' ');
    const areaPath = pts.map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.speed).toFixed(1)).join(' ')
      + ' L' + x(n - 1).toFixed(1) + ' ' + y(0).toFixed(1) + ' L' + x(0).toFixed(1) + ' ' + y(0).toFixed(1) + ' Z';

    const hasObs = pts.some((p) => p.obs);
    let obsPath = '';
    if (hasObs) {
      let started = false;
      obsPath = pts.map((p, i) => {
        if (!p.obs) { started = false; return ''; }
        const s = (started ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.obs.speed).toFixed(1);
        started = true;
        return s;
      }).join(' ');
    }

    let grid = '';
    sc.arr.forEach((v) => {
      grid += `<line x1="${PAD.l}" y1="${y(v).toFixed(1)}" x2="${W - PAD.r}" y2="${y(v).toFixed(1)}" stroke="${C.grid}" stroke-width="1"/>`;
      grid += `<text x="${PAD.l - 7}" y="${(y(v) + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="${C.muted}">${v.toFixed(2)}</text>`;
    });

    const dayStep = opts.dayStep || 24;
    let xlab = '';
    let lastDay = '';
    for (let i = 0; i < n; i += dayStep) {
      const p = pts[i];
      xlab += `<line x1="${x(i).toFixed(1)}" y1="${PAD.t}" x2="${x(i).toFixed(1)}" y2="${PAD.t + ih}" stroke="${C.grid}" stroke-width="1" stroke-dasharray="2 3"/>`;
      const dayKey = fmtMD(p.time);
      let lab;
      if (dayStep >= 24) lab = dayKey;
      else if (dayKey !== lastDay) lab = dayKey;
      else lab = String(p.time.getHours()).padStart(2, '0') + '时';
      lastDay = dayKey;
      xlab += `<text x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="${C.muted}">${lab}</text>`;
    }

    let markers = '';
    data.heads.forEach((h) => {
      const i = pts.findIndex((p) => p.lead === h.horizon);
      if (i < 0) return;
      const px = x(i), py = y(pts[i].speed);
      markers += `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="3.6" fill="#fff" stroke="${C.brand2}" stroke-width="2"/>`;
      const lx = Math.max(PAD.l + 12, Math.min(W - PAD.r - 14, px));
      markers += `<text x="${lx.toFixed(1)}" y="${(py - 11).toFixed(1)}" text-anchor="middle" font-size="9.5" fill="${C.brand}">${h.horizon}h</text>`;
    });

    const nowX = x(0);
    const nowMark = `<line x1="${nowX}" y1="${PAD.t}" x2="${nowX}" y2="${PAD.t + ih}" stroke="${C.warn}" stroke-width="1.2" stroke-dasharray="4 3"/>
      <text x="${nowX + 4}" y="${PAD.t + 10}" font-size="9.5" fill="${C.warn}">起报</text>`;

    const svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" style="display:block">
      <defs>
        <linearGradient id="gArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${C.brand2}" stop-opacity=".22"/>
          <stop offset="100%" stop-color="${C.brand2}" stop-opacity=".02"/>
        </linearGradient>
      </defs>
      ${grid}${xlab}
      <path d="${bandUp} ${bandDn} Z" fill="${C.brand2}" opacity=".10"/>
      <path d="${areaPath}" fill="url(#gArea)"/>
      ${hasObs ? `<path d="${obsPath}" fill="none" stroke="${C.obs}" stroke-width="1.6" stroke-dasharray="5 4"/>` : ''}
      <path d="${linePath('speed')}" fill="none" stroke="${C.brand}" stroke-width="2.2" stroke-linejoin="round"/>
      ${markers}${nowMark}
      <g class="hover-layer"></g>
      <line class="cross" x1="0" y1="${PAD.t}" x2="0" y2="${PAD.t + ih}" stroke="${C.ink2}" stroke-width="1" opacity="0" />
      <circle class="dot" r="4" fill="${C.brand}" stroke="#fff" stroke-width="2" opacity="0"/>
      <rect class="hit" x="${PAD.l}" y="${PAD.t}" width="${iw}" height="${ih}" fill="transparent"/>
    </svg>`;

    el.innerHTML = svg;
    const svgEl = el.querySelector('svg');
    const cross = svgEl.querySelector('.cross');
    const dot = svgEl.querySelector('.dot');
    svgEl.querySelector('.hit').addEventListener('mousemove', (ev) => {
      const r = svgEl.getBoundingClientRect();
      const sx = (ev.clientX - r.left) * (W / r.width);
      const i = Math.max(0, Math.min(n - 1, Math.round((sx - PAD.l) / iw * (n - 1))));
      const p = pts[i];
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('opacity', '.35');
      dot.setAttribute('cx', x(i)); dot.setAttribute('cy', y(p.speed)); dot.setAttribute('opacity', '1');
      const obsTxt = p.obs ? `实测 <b>${p.obs.speed.toFixed(3)}</b> m/s · ${p.obs.dir.toFixed(0)}°` : '实测未入库';
      showTip(ev, `${fmtMD(p.time)} ${fmtHM(p.time)} · 预见 ${p.lead}h<br>
        预测 <b>${p.speed.toFixed(3)}</b> m/s · 流向 ${p.dir.toFixed(0)}°<br>${obsTxt}`);
    });
    svgEl.querySelector('.hit').addEventListener('mouseleave', () => {
      cross.setAttribute('opacity', '0'); dot.setAttribute('opacity', '0'); hideTip();
    });
  }

  /* ---------------- 分量分解（潮汐 / 余流） ---------------- */
  function componentChart(el, data) {
    const W = Math.max(320, el.clientWidth || 420), H = 168;
    const pts = data.points;
    const n = pts.length;
    const scC = niceScale(Math.max(0.1, ...pts.map((p) => Math.max(p.tideSpeed || 0, p.resSpeed || 0))) * 1.15);
    const maxV = scC.top;
    const iw = W - PAD.l - PAD.r, ih = H - PAD.t - PAD.b;
    const x = (i) => PAD.l + iw * (i / Math.max(1, n - 1));
    const y = (v) => PAD.t + ih * (1 - Math.min(1, Math.max(0, v) / maxV));
    const mk = (key) => pts.map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p[key]).toFixed(1)).join(' ');
    const area = (key, color) => `<path d="${mk(key)} L${x(n - 1).toFixed(1)} ${y(0).toFixed(1)} L${x(0).toFixed(1)} ${y(0).toFixed(1)} Z" fill="${color}" opacity=".14"/>
      <path d="${mk(key)}" fill="none" stroke="${color}" stroke-width="1.8"/>`;
    let grid = '';
    scC.arr.forEach((v) => {
      grid += `<line x1="${PAD.l}" y1="${y(v).toFixed(1)}" x2="${W - PAD.r}" y2="${y(v).toFixed(1)}" stroke="${C.grid}"/>`;
      grid += `<text x="${PAD.l - 6}" y="${(y(v) + 3.5).toFixed(1)}" text-anchor="end" font-size="9.5" fill="${C.muted}">${v.toFixed(2)}</text>`;
    });
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}">
      ${grid}
      ${area('tideSpeed', C.teal)}
      ${area('resSpeed', C.violet)}
      <g>
        <line x1="${W - 132}" y1="${PAD.t + 6}" x2="${W - 118}" y2="${PAD.t + 6}" stroke="${C.teal}" stroke-width="2"/>
        <text x="${W - 114}" y="${PAD.t + 9.5}" font-size="9.5" fill="${C.muted}">潮汐</text>
        <line x1="${W - 66}" y1="${PAD.t + 6}" x2="${W - 52}" y2="${PAD.t + 6}" stroke="${C.violet}" stroke-width="2"/>
        <text x="${W - 48}" y="${PAD.t + 9.5}" font-size="9.5" fill="${C.muted}">余流</text>
      </g>
    </svg>`;
  }

  /* ---------------- 罗盘 ---------------- */
  function compass(el, data) {
    const S = 190;
    const cx = S / 2, cy = S / 2, R = 74;
    const deg = data.dir;
    const rad = (deg - 90) * Math.PI / 180;
    const ax = cx + Math.cos(rad) * (R - 16), ay = cy + Math.sin(rad) * (R - 16);
    const bx = cx - Math.cos(rad) * 18, by = cy - Math.sin(rad) * 18;
    let ticks = '';
    for (let d = 0; d < 360; d += 15) {
      const a = (d - 90) * Math.PI / 180;
      const r1 = d % 90 === 0 ? R - 12 : R - 7;
      ticks += `<line x1="${(cx + Math.cos(a) * r1).toFixed(1)}" y1="${(cy + Math.sin(a) * r1).toFixed(1)}"
        x2="${(cx + Math.cos(a) * (R - 2)).toFixed(1)}" y2="${(cy + Math.sin(a) * (R - 2)).toFixed(1)}"
        stroke="${d % 90 === 0 ? C.ink2 : '#c9d6e2'}" stroke-width="${d % 90 === 0 ? 1.6 : 1}"/>`;
    }
    let past = '';
    (data.history || []).forEach((h, i) => {
      const a = (h - 90) * Math.PI / 180;
      const r = R - 26 - i * 3;
      past += `<circle cx="${(cx + Math.cos(a) * r).toFixed(1)}" cy="${(cy + Math.sin(a) * r).toFixed(1)}" r="2.2" fill="${C.obs}" opacity="${0.28 + i * 0.06}"/>`;
    });
    el.innerHTML = `<svg viewBox="0 0 ${S} ${S}" width="${S}" height="${S}">
      <circle cx="${cx}" cy="${cy}" r="${R}" fill="#f8fbfe" stroke="${C.line}"/>
      <circle cx="${cx}" cy="${cy}" r="${R - 20}" fill="none" stroke="${C.grid}" stroke-dasharray="2 4"/>
      ${ticks}
      <text x="${cx}" y="${cy - R + 12}" text-anchor="middle" font-size="10" fill="${C.ink2}" font-weight="600">N</text>
      <text x="${cx + R - 8}" y="${cy + 3.5}" text-anchor="middle" font-size="9" fill="${C.muted}">E</text>
      <text x="${cx}" y="${cy + R - 2}" text-anchor="middle" font-size="9" fill="${C.muted}">S</text>
      <text x="${cx - R + 8}" y="${cy + 3.5}" text-anchor="middle" font-size="9" fill="${C.muted}">W</text>
      ${past}
      <line x1="${bx.toFixed(1)}" y1="${by.toFixed(1)}" x2="${ax.toFixed(1)}" y2="${ay.toFixed(1)}" stroke="${C.brand}" stroke-width="2.6" stroke-linecap="round"/>
      <circle cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="3.4" fill="${C.brand}"/>
      <circle cx="${cx}" cy="${cy}" r="3" fill="${C.ink2}"/>
      ${data.plain ? '' : `<text x="${cx}" y="${cy + 30}" text-anchor="middle" font-size="17" font-weight="600" fill="${C.ink}">${data.speed.toFixed(2)}</text>
      <text x="${cx}" y="${cy + 44}" text-anchor="middle" font-size="9" fill="${C.muted}">m/s</text>`}
    </svg>`;
  }

  /* ---------------- 流玫瑰 ---------------- */
  function rose(el, opts) {
    const S = 190, cx = S / 2, cy = S / 2, R = 68;
    const bins = 16;
    const obs = opts.obs || new Array(bins).fill(0);
    const pred = opts.pred || new Array(bins).fill(0);
    const max = Math.max(0.001, ...obs, ...pred);
    const path = (arr, ratio) => {
      const pts = [];
      for (let i = 0; i < bins; i++) {
        const a = (i * 360 / bins - 90) * Math.PI / 180;
        const r = ratio * (arr[i] / max) * (R - 6);
        pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
      }
      return pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ') + ' Z';
    };
    let grid = '';
    [0.25, 0.5, 0.75, 1].forEach((k) => {
      grid += `<circle cx="${cx}" cy="${cy}" r="${(R - 6) * k}" fill="none" stroke="${C.grid}"/>`;
    });
    for (let i = 0; i < bins; i += 1) {
      const a = (i * 360 / bins - 90) * Math.PI / 180;
      grid += `<line x1="${cx}" y1="${cy}" x2="${(cx + Math.cos(a) * (R - 6)).toFixed(1)}" y2="${(cy + Math.sin(a) * (R - 6)).toFixed(1)}" stroke="${C.grid}"/>`;
    }
    el.innerHTML = `<svg viewBox="0 0 ${S} ${S}" width="${S}" height="${S}">
      ${grid}
      <path d="${path(obs, 0.95)}" fill="${C.obs}" opacity=".28" stroke="${C.obs}" stroke-width="1"/>
      <path d="${path(pred, 0.95)}" fill="${C.brand2}" opacity=".22" stroke="${C.brand2}" stroke-width="1.4"/>
      <text x="${cx}" y="12" text-anchor="middle" font-size="9" fill="${C.muted}">N</text>
      <text x="${cx}" y="${S - 4}" text-anchor="middle" font-size="9" fill="${C.muted}">S</text>
    </svg>`;
  }

  /* ---------------- 预报 vs 实测 散点 ---------------- */
  function scatter(el, opts) {
    const W = Math.max(240, el.clientWidth || 300), H = Math.max(200, Math.min(260, W * 0.92));
    const pad = { t: 10, r: 12, b: 26, l: 34 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const max = opts.max;
    const x = (v) => pad.l + iw * (v / max);
    const y = (v) => pad.t + ih * (1 - v / max);
    let grid = '';
    (opts.ticks || []).forEach((v) => {
      grid += `<line x1="${pad.l}" y1="${y(v).toFixed(1)}" x2="${W - pad.r}" y2="${y(v).toFixed(1)}" stroke="${C.grid}"/>
        <line x1="${x(v).toFixed(1)}" y1="${pad.t}" x2="${x(v).toFixed(1)}" y2="${H - pad.b}" stroke="${C.grid}"/>
        <text x="${pad.l - 5}" y="${(y(v) + 3.5).toFixed(1)}" text-anchor="end" font-size="9" fill="${C.muted}">${v.toFixed(2)}</text>
        ${v > 0 ? `<text x="${x(v).toFixed(1)}" y="${H - 12}" text-anchor="middle" font-size="9" fill="${C.muted}">${v.toFixed(2)}</text>` : ''}`;
    });
    const dots = opts.pairs.map((d) => {
      const t = Math.min(1, Math.max(0, d.lead / 168));
      const r = Math.round(70 + t * 40), g = Math.round(170 - t * 60), b = Math.round(190 - t * 40);
      return `<circle cx="${x(d.x).toFixed(1)}" cy="${y(d.y).toFixed(1)}" r="2.6" fill="rgb(${r},${g},${b})" opacity=".7">
        <title>实测 ${d.x.toFixed(2)} / 预报 ${d.y.toFixed(2)} m/s · ${d.lead}h</title></circle>`;
    }).join('');
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}">
      ${grid}
      <line x1="${x(0)}" y1="${y(0)}" x2="${x(max)}" y2="${y(max)}" stroke="${C.ink2}" stroke-width="1.2" stroke-dasharray="4 3" opacity=".55"/>
      ${dots}
      <text x="${W - pad.r - 2}" y="${pad.t + 9}" text-anchor="end" font-size="9" fill="${C.muted}">纵轴：预报</text>
    </svg>`;
  }

  /* ---------------- 作业窗口时间轴 ---------------- */
  function opsTimeline(el, opts) {
    const days = opts.days;          // [{label, cells:[{status,speed,hour}]}]
    const W = Math.max(320, el.clientWidth || 640);
    const rowH = 24, gap = 5;
    const labelW = 52;
    const H = days.length * (rowH + gap) + 22;
    const iw = W - labelW - 4;
    const cw = iw / 24;
    const color = { ok: C.ok, edge: '#c9a227', bad: C.bad, off: '#dfe7ef', none: '#f1f6fa' };
    let body = '';
    days.forEach((d, r) => {
      const y = r * (rowH + gap);
      body += `<text x="0" y="${y + 16}" font-size="10" fill="${C.muted}">${d.label}</text>`;
      d.cells.forEach((c, i) => {
        if (c.status === 'none') return;
        body += `<rect x="${(labelW + i * cw).toFixed(1)}" y="${y}" width="${Math.max(1, cw - 0.8).toFixed(1)}" height="${rowH}" rx="2" fill="${color[c.status]}">
          <title>${String(c.hour).padStart(2, '0')}:00  ${c.speed.toFixed(3)} m/s</title></rect>`;
      });
    });
    let axis = '';
    for (let h = 0; h <= 24; h += 6) {
      axis += `<text x="${(labelW + h * cw).toFixed(1)}" y="${H - 6}" font-size="9" fill="#93a5b8" text-anchor="${h === 0 ? 'start' : h === 24 ? 'end' : 'middle'}">${String(h % 24).padStart(2, '0')}:00</text>`;
    }
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}">${body}${axis}</svg>`;
  }

  /* ---------------- 分组柱状 ---------------- */
  function groupedBars(el, opts) {
    const W = Math.max(320, el.clientWidth || 520), H = opts.height || 220;
    const groups = opts.groups;   // [{label, items:[{name,value,color}]}]
    const scB = niceScale(Math.max(...groups.flatMap((g) => g.items.map((i) => i.value))) * 1.18);
    const maxV = scB.top;
    const iw = W - PAD.l - PAD.r, ih = H - PAD.t - PAD.b;
    const gw = iw / groups.length;
    const barW = Math.min(26, (gw - 16) / groups[0].items.length);
    const y = (v) => PAD.t + ih * (1 - v / maxV);
    let out = '';
    scB.arr.forEach((v) => {
      out += `<line x1="${PAD.l}" y1="${y(v).toFixed(1)}" x2="${W - PAD.r}" y2="${y(v).toFixed(1)}" stroke="${C.grid}"/>
      <text x="${PAD.l - 7}" y="${(y(v) + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="${C.muted}">${v.toFixed(2)}</text>`;
    });
    groups.forEach((g, gi) => {
      const cx = PAD.l + gw * gi + gw / 2;
      const totalW = barW * g.items.length + 3 * (g.items.length - 1);
      g.items.forEach((it, ii) => {
        const x = cx - totalW / 2 + ii * (barW + 3);
        const h = Math.max(1, ih * (it.value / maxV));
        out += `<rect x="${x.toFixed(1)}" y="${(PAD.t + ih - h).toFixed(1)}" width="${barW}" height="${h.toFixed(1)}" rx="2.5" fill="${it.color}" opacity="${it.dim ? .55 : .92}">
          <title>${it.name} ${it.value.toFixed(3)} m/s</title></rect>`;
        if (it.label) out += `<text x="${(x + barW / 2).toFixed(1)}" y="${(PAD.t + ih - h - 4).toFixed(1)}" text-anchor="middle" font-size="8.5" fill="${C.ink2}">${it.value.toFixed(2)}</text>`;
      });
      out += `<text x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="${C.muted}">${g.label}</text>`;
    });
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}">${out}</svg>`;
  }

  /* ---------------- 训练曲线 ---------------- */
  function trainingCurve(el, history) {
    const W = Math.max(300, el.clientWidth || 400), H = 176;
    const iw = W - PAD.l - PAD.r, ih = H - PAD.t - PAD.b;
    const scT = niceScale(Math.max(...history.map((h) => Math.max(h.train_mse, h.val_mse))) * 1.1);
    const maxV = scT.top;
    const n = history.length;
    const x = (i) => PAD.l + iw * (i / Math.max(1, n - 1));
    const y = (v) => PAD.t + ih * (1 - v / maxV);
    const mk = (k) => history.map((h, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(h[k]).toFixed(1)).join(' ');
    let grid = '';
    scT.arr.forEach((v) => {
      grid += `<line x1="${PAD.l}" y1="${y(v).toFixed(1)}" x2="${W - PAD.r}" y2="${y(v).toFixed(1)}" stroke="${C.grid}"/>
      <text x="${PAD.l - 7}" y="${(y(v) + 3.5).toFixed(1)}" text-anchor="end" font-size="9.5" fill="${C.muted}">${v.toFixed(2)}</text>`;
    });
    const best = history.reduce((a, b, i) => (b.val_mse < history[a].val_mse ? i : a), 0);
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}">
      ${grid}
      <path d="${mk('train_mse')}" fill="none" stroke="${C.brand2}" stroke-width="1.8"/>
      <path d="${mk('val_mse')}" fill="none" stroke="${C.warn}" stroke-width="1.8"/>
      <circle cx="${x(best).toFixed(1)}" cy="${y(history[best].val_mse).toFixed(1)}" r="4" fill="#fff" stroke="${C.warn}" stroke-width="2"/>
      <text x="${x(best).toFixed(1)}" y="${(y(history[best].val_mse) - 9).toFixed(1)}" text-anchor="middle" font-size="9" fill="${C.warn}">最优 ${history[best].val_mse.toFixed(4)}</text>
      <text x="${PAD.l}" y="${H - 6}" font-size="9.5" fill="${C.muted}">epoch 1</text>
      <text x="${W - PAD.r}" y="${H - 6}" text-anchor="end" font-size="9.5" fill="${C.muted}">${n}</text>
      <text x="${PAD.l + 6}" y="${PAD.t + 10}" font-size="9.5" fill="${C.brand2}">训练 MSE</text>
      <text x="${PAD.l + 66}" y="${PAD.t + 10}" font-size="9.5" fill="${C.warn}">验证 MSE</text>
    </svg>`;
  }

  /* ---------------- 站位分布图 ---------------- */
  const TAIWAN = [
    [121.53, 25.30], [121.75, 25.22], [121.93, 25.09], [122.00, 24.98],
    [121.92, 24.84], [121.86, 24.62], [121.81, 24.42], [121.74, 24.15],
    [121.68, 23.95], [121.62, 23.72], [121.54, 23.42], [121.44, 23.12],
    [121.33, 22.92], [121.20, 22.78], [121.06, 22.66], [120.95, 22.45],
    [120.89, 22.20], [120.86, 21.93], [120.78, 21.90], [120.70, 22.02],
    [120.63, 22.18], [120.56, 22.38], [120.44, 22.52], [120.30, 22.62],
    [120.19, 22.80], [120.11, 23.05], [120.07, 23.32], [120.09, 23.62],
    [120.19, 23.88], [120.33, 24.10], [120.47, 24.28], [120.60, 24.46],
    [120.70, 24.62], [120.77, 24.78], [120.90, 24.85], [121.06, 25.01],
    [121.22, 25.12], [121.40, 25.22]
  ];

  /** 经中点二次曲线的平滑闭合路径 */
  function smoothPath(pts) {
    const n = pts.length;
    const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    let d = 'M' + pts[0][0].toFixed(1) + ' ' + pts[0][1].toFixed(1);
    for (let i = 1; i < n; i++) {
      const cur = pts[i];
      const next = pts[(i + 1) % n];
      const m = mid(cur, next);
      d += ` Q${cur[0].toFixed(1)} ${cur[1].toFixed(1)} ${m[0].toFixed(1)} ${m[1].toFixed(1)}`;
    }
    return d + ' Z';
  }

  const ISLETS = [
    { p: [119.58, 23.57], n: '澎湖' }, { p: [121.49, 22.66], n: '綠島' },
    { p: [121.55, 22.05], n: '蘭嶼' }, { p: [120.37, 22.33], n: '小琉球' },
    { p: [121.95, 24.84], n: '' }, { p: [122.08, 25.63], n: '' },
    { p: [119.95, 26.15], n: '馬祖' }, { p: [118.85, 21.07], n: '東沙' },
  ];

  function mapChart(el, opts) {
    const W = 600, H = 600;
    const lon0 = 118.2, lat0 = 26.8, sc = 100;
    const px = (lon) => (lon - lon0) * sc;
    const py = (lat) => (lat0 - lat) * sc;
    let grid = '';
    for (let lon = 119; lon <= 124; lon += 1) {
      grid += `<line x1="${px(lon)}" y1="0" x2="${px(lon)}" y2="${H}" stroke="#ffffff" stroke-width="1" opacity=".55"/>`;
      grid += `<text x="${px(lon) + 2}" y="${H - 6}" font-size="8.5" fill="#8fa8bd">${lon}°E</text>`;
    }
    for (let lat = 21; lat <= 26; lat += 1) {
      grid += `<line x1="0" y1="${py(lat)}" x2="${W}" y2="${py(lat)}" stroke="#ffffff" stroke-width="1" opacity=".55"/>`;
      grid += `<text x="4" y="${py(lat) - 3}" font-size="8.5" fill="#8fa8bd">${lat}°N</text>`;
    }
    const isl = smoothPath(TAIWAN.map((p) => [px(p[0]), py(p[1])]));
    let dots = '';
    let labels = '';
    opts.stations.forEach((s) => {
      const cx = px(s.lon), cy = py(s.lat);
      const sel = s.id === opts.selected;
      const col = !s.online ? '#a9b8c6' : s.speed > 0.6 ? C.bad : s.speed > 0.35 ? C.warn : C.ok;
      dots += `<g class="st-dot" data-id="${s.id}" style="cursor:pointer">
        ${sel ? `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="13" fill="none" stroke="${C.brand}" stroke-width="1.2" opacity=".45"/>` : ''}
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${sel ? 6.4 : 5}" fill="${col}" stroke="#fff" stroke-width="1.8"/>
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="16" fill="transparent"/>
        <title>${s.name} ${s.online ? s.speed.toFixed(2) + ' m/s' : '数据缺失'}</title>
      </g>`;
    });
    const shortName = (n) => n.replace('資料', '').replace('浮標', '').replace('波浪站', '').replace('外洋', '').replace('島浮', '');
    const labelList = opts.stations.filter((s) => s.online);
    labelList.forEach((s) => {
      const cx = px(s.lon), cy = py(s.lat);
      const right = s.lon > 121.35;
      const off = s.id === opts.selected ? 16 : 10;
      const lx = Math.max(30, Math.min(W - 30, cx + (right ? off : -off)));
      labels += `<text x="${lx.toFixed(1)}" y="${(cy - 8).toFixed(1)}" font-size="9.5"
        text-anchor="${right ? 'start' : 'end'}" fill="#3d5170" stroke="#ffffff" stroke-width="2.6"
        paint-order="stroke" style="pointer-events:none">${shortName(s.name)}</text>`;
    });
    const islets = ISLETS.map((i) => `<circle cx="${px(i.p[0]).toFixed(1)}" cy="${py(i.p[1]).toFixed(1)}" r="2.6" fill="#b7cbd9"/>`).join('');

    el.innerHTML = `<svg class="map-svg" viewBox="0 0 ${W} ${H}" width="100%">
      <defs>
        <linearGradient id="sea" x1="0" y1="0" x2="0.4" y2="1">
          <stop offset="0%" stop-color="#e9f4fb"/><stop offset="100%" stop-color="#d5e8f4"/>
        </linearGradient>
      </defs>
      <rect width="${W}" height="${H}" fill="url(#sea)"/>
      ${grid}
      <path d="${isl}" fill="#f6f4ee" stroke="#b9b3a4" stroke-width="1.4"/>
      <path d="${isl}" fill="none" stroke="#ffffff" stroke-width="3" opacity=".5"/>
      ${islets}
      <text x="${px(120.72)}" y="${py(23.72)}" font-size="10.5" fill="#9a9484" text-anchor="middle">中国台湾岛</text>
      <text x="${px(119.55)}" y="${py(23.05)}" font-size="9" fill="#88a6bd" text-anchor="middle">台湾海峡</text>
      <text x="${px(122.75)}" y="${py(24.05)}" font-size="9.5" fill="#88a6bd" text-anchor="middle">太平洋</text>
      <text x="${px(121.2)}" y="${py(26.62)}" font-size="9.5" fill="#88a6bd" text-anchor="middle">东海</text>
      <text x="${px(120.75)}" y="${py(21.55)}" font-size="9" fill="#88a6bd" text-anchor="middle">巴士海峡</text>
      ${dots}${labels}
    </svg>`;
    el.querySelectorAll('.st-dot').forEach((g) => {
      g.addEventListener('click', () => opts.onSelect(g.dataset.id));
    });
  }

  /* ---------------- 环形指标 ---------------- */
  function ring(el, opts) {
    const S = 78, r = 30, c = 2 * Math.PI * r;
    const v = Math.max(0, Math.min(1, opts.ratio));
    el.innerHTML = `<svg viewBox="0 0 ${S} ${S}" width="${S}" height="${S}">
      <circle cx="${S / 2}" cy="${S / 2}" r="${r}" fill="none" stroke="#eef3f8" stroke-width="7"/>
      <circle cx="${S / 2}" cy="${S / 2}" r="${r}" fill="none" stroke="${opts.color || C.brand2}" stroke-width="7"
        stroke-linecap="round" stroke-dasharray="${(c * v).toFixed(1)} ${c.toFixed(1)}"
        transform="rotate(-90 ${S / 2} ${S / 2})"/>
      <text x="${S / 2}" y="${S / 2 + 4}" text-anchor="middle" font-size="14" font-weight="600" fill="${C.ink}">${opts.label}</text>
    </svg>`;
  }

  global.Charts = {
    forecastChart, componentChart, compass, rose, scatter, opsTimeline, groupedBars,
    trainingCurve, mapChart, ring, niceScale, fmtMD, fmtHM, fmtDateTime, WK,
    color: C, showTip, hideTip,
  };
})(typeof window !== 'undefined' ? window : globalThis);
