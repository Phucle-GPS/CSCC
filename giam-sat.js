/* =====================================================================
   TRUNG TÂM GIÁM SÁT (#/giam-sat)
   Bố cục làm theo màn hình giám sát của Smart City Platform (smarthcm.city):
   thanh cảnh báo mới nhất · danh sách tủ quanh ghim (≤ 2 km) · bản đồ tủ ·
   bảng điều khiển tủ nhiều tab (Điều khiển, Ngưỡng, Đo lường, Điện áp,
   Dòng điện, kWh, Đèn, Thông tin, Cảnh báo) – mở được nhiều tủ cùng lúc.
   Kèm khối "Sự cố từ smarthcm.city": nhận danh sách sự cố qua nút đánh dấu
   (bookmarklet) chạy trên trang smarthcm.city đã đăng nhập, hoặc dán JSON.
   File này nạp TRƯỚC script chính: chỉ khai báo, mọi tham chiếu tới App, LG,
   CFG… nằm trong hàm nên chạy được khi script chính đã sẵn sàng.
   ===================================================================== */
const GS = {
  SCP_ORIGIN: 'https://www.smarthcm.city',
  SCP_DIST: {1: 0, 3: 1, 14: 2, 16: 3},          // mã quận smarthcm → chỉ số quận của LIGHTING-GIS
  SCP_ST: {0: 'Chưa xử lý', 10: 'Yêu cầu xử lý', 20: 'Chưa cần xử lý', 30: 'Đã xử lý'},
  // Mã lỗi bộ điều khiển (PLC) và đồng hồ đa năng (PM) theo cách đánh số của SCP
  PLC_ERR: {1: 'Kết nối PLC', 3: 'Thời gian bị reset', 4: 'Tủ bị mất điện', 5: 'Mất điện ngõ vào Contactor', 6: 'Hết dung lượng 4G', 7: 'Tủ dính Contactor – đầu ra có dòng'},
  PM_ERR: {1: 'Quá áp pha 1', 2: 'Thấp áp pha 1', 3: 'Quá áp pha 2', 4: 'Thấp áp pha 2', 5: 'Quá áp pha 3', 6: 'Thấp áp pha 3',
    7: 'Quá dòng pha 1', 8: 'Thấp dòng pha 1', 9: 'Quá dòng pha 2', 10: 'Thấp dòng pha 2', 11: 'Quá dòng pha 3', 12: 'Thấp dòng pha 3',
    13: 'Mất kết nối với đồng hồ', 14: 'Không tải pha 1', 15: 'Không tải pha 2', 16: 'Không tải pha 3', 17: 'Dòng rò cao'},
  TABS: [['dk', 'Điều khiển'], ['nguong', 'Ngưỡng'], ['do', 'Đo lường'], ['u', 'Điện áp'], ['i', 'Dòng điện'], ['kwh', 'kWh'], ['den', 'Đèn'], ['tt', 'Thông tin'], ['cb', 'Cảnh báo']],
  LIVE_TABS: ['dk', 'nguong', 'do', 'u', 'i', 'cb'],
  RADII: [[1000, '1 km'], [2000, '2 km'], [5000, '5 km'], [0, 'Tất cả']],

  view: null, pin: null, pinMode: false, open: [], q: '', z: 1,
  hideAlarm: false, hideLeft: false, scpFilter: 'ton', scpQ: '', scpN: 40,
  st: null,

  /* ---------- Lưu trên máy ---------- */
  load() {
    if (this.st) return;
    const s = store.get('gs.state', {});
    this.st = s;
    this.pin = s.pin || null; this.radius = s.radius ?? 2000; this.hideAlarm = !!s.hideAlarm; this.hideLeft = !!s.hideLeft;
    this.open = Array.isArray(s.open) ? s.open.slice(0, 4) : [];
    this.scp = store.get('gs.scp', null);
    this.th = store.get('gs.th', {});
  },
  save() {
    store.set('gs.state', {pin: this.pin, radius: this.radius, hideAlarm: this.hideAlarm, hideLeft: this.hideLeft,
      open: this.open.map(b => ({key: b.key, tab: b.tab, x: b.x, y: b.y}))});
  },
  thr(key) {                                       // ngưỡng cảnh báo của tủ (giống tab Setup của SCP)
    const g = this.gisOf(key), iexp = g && g.exp ? g.exp / 3 : 0;
    const d = {hiV: CFG.V_MAX_OK, loV: CFG.V_MIN_OK, hysV: 5, enHiV: 1, enLoV: 1,
      hiI: iexp ? +(iexp * 1.3 + 0.5).toFixed(1) : 30, loI: iexp ? +(iexp * 0.7).toFixed(1) : 0, hysI: 0.5, noLoad: CFG.I_ZERO, enHiI: 1, enLoI: iexp ? 1 : 0, leak: 0.03};
    return Object.assign(d, this.th[key] || {});
  },

  /* ---------- Tiện ích ---------- */
  gisOf(key) { const c = App.cabs[key]; return c && c.cfg.gis !== undefined ? LG.byT[c.cfg.gis] : null; },
  cabsShown() {                                     // tủ GIS đang hiện (theo quận bật) kèm tủ đang chạy
    if (!LG.ready) return [];
    return LG.cabs.filter(g => Filt.qs[g.q]).map(g => ({g, c: gisCab(g.t)}));
  },
  state(c) { return c ? App.cabState(c) : 'none'; },
  lit(c, k) { const t = c && c.tele; if (!t || !c.online) return false; const i = (t.i || []).reduce((s, x) => s + (x || 0), 0); return (t.do || [])[k] === 1 && i >= CFG.I_ZERO; },
  dist(g) { return this.pin ? Math.hypot(g.x - this.pin.x, g.y - this.pin.y) : 0; },
  ago(ms) {
    const d = new Date(ms), now = new Date(), hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const day = Math.round((new Date(now.toDateString()) - new Date(d.toDateString())) / 864e5);
    return day === 0 ? `${hm}, hôm nay` : day === 1 ? `${hm}, hôm qua` : `${hm}, ${d.getDate()}/${d.getMonth() + 1}`;
  },
  // Mã lỗi PLC / PM tính từ cảnh báo đang mở và số đo, theo bảng mã của SCP
  errCodes(c) {
    const plc = [], pm = [];
    if (!c) return {plc, pm};
    const a = c.active, t = c.tele || {}, th = this.thr(c.cfg.key);
    if (!c.online || a.MAT_KET_NOI) plc.push(1);
    if (a.MAT_DIEN) plc.push(4);
    if (a.CB_TONG) plc.push(5);
    if (a.K_KHONG_CAT || a.SANG_NGAY) plc.push(7);
    if (!c.online || !c.tele) return {plc, pm};
    if (a.LOI_DONG_HO || (t.v || []).every(v => v === null)) { pm.push(13); return {plc, pm}; }
    const on = (t.do || []).some(Boolean), g = this.gisOf(c.cfg.key), loaded = !g || g.exp / 3 > th.noLoad;   // tủ không có đèn trong GIS thì không báo "không tải"
    [0, 1, 2].forEach(k => {
      const v = (t.v || [])[k], i = (t.i || [])[k];
      if (v !== null && v !== undefined && v >= CFG.V_LOST) {
        if (th.enHiV && v > th.hiV) pm.push(1 + k * 2);
        if (th.enLoV && v < th.loV) pm.push(2 + k * 2);
      }
      if (i !== null && i !== undefined && on && !a.MAT_DIEN && !a.CB_TONG) {
        if (th.enHiI && i > th.hiI) pm.push(7 + k * 2);
        else if (loaded && i < th.noLoad) pm.push(14 + k);
        else if (th.enLoI && i < th.loI) pm.push(8 + k * 2);
      }
    });
    return {plc, pm};
  },

  /* ---------- Giao diện chính ---------- */
  page() {
    this.load();
    if (!LG.ready) return `<h1>Giám sát</h1>${gisLoading()}`;
    return `<div class="gs">
      <div class="gs-alarm" id="gsAlarm"${this.hideAlarm ? ' hidden' : ''}></div>
      <div class="gs-top">
        <div class="gs-kpis" id="gsKpi"></div>
        <div class="gs-tools">
          <button class="btn sm${this.hideAlarm ? '' : ' on2'}" data-act="gs-alarm" title="Ẩn/hiện thanh cảnh báo">🔔 Cảnh báo</button>
          <button class="btn sm${this.hideLeft ? '' : ' on2'}" data-act="gs-left" title="Ẩn/hiện danh sách tủ">☰ Danh sách</button>
          <button class="btn sm${this.pinMode ? ' on' : ''}" data-act="gs-pinmode" title="Bấm rồi chọn điểm trên bản đồ">📌 Đặt ghim</button>
          <button class="btn sm" data-act="gs-gps" title="Đặt ghim tại vị trí của bạn">📍 Vị trí của tôi</button>
          <button class="btn sm" data-act="gs-fit" title="Xem toàn bộ">⤢ Toàn cảnh</button>
        </div>
      </div>
      ${qChips('gs-q')}
      <div class="gs-body${this.hideLeft ? ' noleft' : ''}">
        <aside class="gs-left"${this.hideLeft ? ' hidden' : ''}>
          <div class="row" style="gap:6px;margin-bottom:6px"><input class="in grow" id="gsQ" placeholder="Tìm tủ: mã, tên, địa chỉ…" value="${esc(this.q)}" autocomplete="off">
            <select class="in" id="gsR" aria-label="Bán kính">${this.RADII.map(([r, n]) => `<option value="${r}"${r === this.radius ? ' selected' : ''}>${n}</option>`).join('')}</select></div>
          <div id="gsList" class="gs-list"></div>
        </aside>
        <section class="gs-main" id="gsWrap">
          <div class="gs-mapbox"><canvas id="gsMap" class="gs-map"></canvas>
          <div class="gs-legend"><span><i style="background:#22c55e"></i>Bình thường</span><span><i style="background:#f59e0b"></i>Cảnh báo</span><span><i style="background:#ef4444"></i>Sự cố</span><span><i style="background:#8a96a3"></i>Mất kết nối</span><span><i class="lit"></i>Đang sáng</span></div>
          <div class="gs-zoom"><button data-act="gs-zoom" data-val="1.5" aria-label="Phóng to">+</button><button data-act="gs-zoom" data-val="0.667" aria-label="Thu nhỏ">−</button></div></div>
          <div id="gsBoxes" class="gs-boxes"></div>
        </section>
      </div>
      <div class="panel" id="gsScp" style="margin-top:12px">${this.scpPanel()}</div>
    </div>`;
  },
  mount() {
    this.load();
    const cv = document.getElementById('gsMap'); if (!cv) return;
    if (!this.view || !this.view.s) this.fit();
    this.bindMap(cv);
    const q = document.getElementById('gsQ');
    q.oninput = () => { this.q = q.value; this.fillList(); this.draw(); };
    document.getElementById('gsR').onchange = e => { this.radius = +e.target.value; this.save(); this.fillList(); this.draw(); };
    const sq = document.getElementById('gsScpQ');
    if (sq) sq.oninput = () => { this.scpQ = sq.value; this.fillScpList(); };
    this.open = this.open.filter(b => App.cabs[b.key]);
    this.fillAll(true);
  },
  tick() {
    if (!document.getElementById('gsMap')) return;
    if (this.drag) return;
    this.fillAll(false);
  },
  fillAll(full) {
    this.fillAlarm(); this.fillKpi(); this.fillList(); this.draw(); this.fillBoxes(full);
  },
  fillAlarm() {
    const el = document.getElementById('gsAlarm'); if (!el || this.hideAlarm) return;
    const list = App.incidents.filter(x => x.status !== 'done').sort((a, b) => b.at - a.at).slice(0, 3);
    el.classList.toggle('calm', !list.length);
    el.innerHTML = list.length ? list.map(x => {
      const info = ALARM[x.code] || {label: x.code, sev: 1}, ph = x.phases.length ? ' ' + x.phases.map(p => phaseLabel(x.code, p)).join(', ') : '';
      return `<a href="javascript:" data-act="gs-openkey" data-key="${esc(x.cab)}" class="gs-al s${info.sev}"><b>${esc(x.tu)}</b>: ${esc(info.label + ph)} <small>(${this.ago(x.at)})</small></a>`;
    }).join('') : '<span class="sub">✅ Không có cảnh báo đang mở</span>';
  },
  fillKpi() {
    const el = document.getElementById('gsKpi'); if (!el) return;
    const all = this.cabsShown();
    let on = 0, lit = 0, bad = 0, warn = 0, kw = 0;
    all.forEach(({c}) => { if (!c) return; if (c.online && c.tele) on++; if (this.lit(c, 0) || this.lit(c, 1)) lit++; const s = this.state(c); if (s === 'bad') bad++; if (s === 'warn') warn++; kw += (c.tele?.p || []).reduce((a, b) => a + (b || 0), 0) / 1000; });
    el.innerHTML = `<div><span>Tổng tủ</span><b>${all.length}</b></div><div><span>Kết nối</span><b style="color:var(--ok)">${on}</b></div>
      <div><span>Mất kết nối</span><b>${all.length - on}</b></div><div><span>Đang sáng</span><b style="color:var(--lamp)">${lit}</b></div>
      <div><span>Sự cố</span><b style="color:var(--bad)">${bad}</b></div><div><span>Cảnh báo</span><b style="color:var(--warn)">${warn}</b></div>
      <div><span>Công suất</span><b>${kw.toFixed(1)}<small>kW</small></b></div>`;
  },
  listRows() {
    const u = unaccent(this.q.trim());
    let rows = this.cabsShown();
    if (u) rows = rows.filter(({g}) => unaccent(`${g.id} ${g.name} ${g.addr} ${g.ward} ${g.pe}`).includes(u));
    rows.forEach(r => { r.d = this.dist(r.g); });
    if (this.pin && this.radius && !u) rows = rows.filter(r => r.d <= this.radius);
    if (this.pin) rows.sort((a, b) => a.d - b.d); else rows.sort((a, b) => a.g.id.localeCompare(b.g.id));
    return rows;
  },
  fillList() {
    const el = document.getElementById('gsList'); if (!el || this.hideLeft) return;
    const rows = this.listRows(), max = 300;
    const rad = this.RADII.find(r => r[0] === this.radius)?.[1] || '';
    el.innerHTML = `<table class="gs-tbl"><thead><tr><th>#</th><th>Tủ ${this.pin && this.radius && !this.q ? '(≤ ' + rad + ')' : ''}</th><th class="num">${this.pin ? 'km' : ''}</th></tr></thead><tbody>
      ${this.pin ? `<tr class="gs-pinrow"><td>0</td><td colspan="2"><a href="javascript:" data-act="gs-topin">📌 Ghim</a> <a href="javascript:" data-act="gs-unpin" class="sub" style="float:right">bỏ ghim</a></td></tr>` : ''}
      ${rows.slice(0, max).map(({g, c, d}, n) => {
        const s = this.state(c), open = this.open.some(b => b.key === c?.cfg.key);
        return `<tr class="${open ? 'open' : ''}" data-act="gs-open" data-t="${g.t}"><td>${n + 1}</td><td><span class="dot ${({ok: 'ok', warn: 'warn', bad: 'bad'})[s] || ''}"></span> <b>${esc(g.id)}</b>${this.lit(c, 0) ? ' 💡' : ''}<div class="sub">${esc(g.name)}</div></td><td class="num sub">${this.pin ? (d / 1000).toFixed(2) : ''}</td></tr>`;
      }).join('')}
      ${rows.length > max ? `<tr><td colspan="3" class="sub">… và ${rows.length - max} tủ khác – gõ để lọc</td></tr>` : ''}
      ${!rows.length ? '<tr><td colspan="3" class="sub">Không có tủ nào. Đổi bán kính hoặc bỏ ghim.</td></tr>' : ''}
      </tbody></table>`;
  },

  /* ---------- Bản đồ 2D (nền CAD của LIGHTING-GIS) ---------- */
  fit(list) {
    const cv = document.getElementById('gsMap');
    const gs = (list || this.cabsShown().map(r => r.g)); if (!gs.length || !cv) { this.view = {cx: 0, cy: 0, s: 0.05}; return; }
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    gs.forEach(g => { x0 = Math.min(x0, g.x); x1 = Math.max(x1, g.x); y0 = Math.min(y0, g.y); y1 = Math.max(y1, g.y); });
    const w = cv.clientWidth || 800, h = cv.clientHeight || 500;
    this.view = {cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, s: Math.min(w / Math.max(200, x1 - x0), h / Math.max(200, y1 - y0)) * 0.9};
  },
  toS(x, y) { const v = this.view; return [(x - v.cx) * v.s + this.W / 2, this.H / 2 - (y - v.cy) * v.s]; },
  toW(sx, sy) { const v = this.view; return [(sx - this.W / 2) / v.s + v.cx, v.cy - (sy - this.H / 2) / v.s]; },
  center(x, y, minS) { this.view.cx = x; this.view.cy = y; if (minS && this.view.s < minS) this.view.s = minS; },
  bindMap(cv) {
    const ptrs = new Map(); let start = null, moved = false, pinch = null;
    cv.onpointerdown = e => {
      cv.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, [e.offsetX, e.offsetY]);
      if (ptrs.size === 1) { start = {x: e.offsetX, y: e.offsetY, cx: this.view.cx, cy: this.view.cy}; moved = false; this.drag = true; }
      if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch = {d: Math.hypot(a[0] - b[0], a[1] - b[1]), s: this.view.s}; }
    };
    cv.onpointermove = e => {
      if (!ptrs.has(e.pointerId)) { this.hover(e.offsetX, e.offsetY, cv); return; }
      ptrs.set(e.pointerId, [e.offsetX, e.offsetY]);
      if (ptrs.size === 2 && pinch) { const [a, b] = [...ptrs.values()]; this.view.s = Math.max(0.005, Math.min(8, pinch.s * Math.hypot(a[0] - b[0], a[1] - b[1]) / pinch.d)); moved = true; this.draw(); return; }
      if (!start) return;
      const dx = e.offsetX - start.x, dy = e.offsetY - start.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
      this.view.cx = start.cx - dx / this.view.s; this.view.cy = start.cy + dy / this.view.s;
      this.draw();
    };
    const up = e => {
      ptrs.delete(e.pointerId);
      if (ptrs.size < 2) pinch = null;
      if (ptrs.size) return;
      this.drag = false;
      if (start && !moved) this.click(e.offsetX, e.offsetY);
      start = null;
    };
    cv.onpointerup = up; cv.onpointercancel = up;
    cv.onwheel = e => {
      e.preventDefault();
      const k = Math.exp(-e.deltaY * 0.0015), [wx, wy] = this.toW(e.offsetX, e.offsetY);
      this.view.s = Math.max(0.005, Math.min(8, this.view.s * k));
      const [sx, sy] = this.toS(wx, wy); this.view.cx += (sx - e.offsetX) / this.view.s; this.view.cy -= (sy - e.offsetY) / this.view.s;
      this.draw();
    };
    cv.ondblclick = e => { const g = this.pick(e.offsetX, e.offsetY); if (g) { this.center(g.x, g.y, 1.2); this.draw(); } };
  },
  pick(sx, sy) {
    let best = null, bd = 14;
    this.cabsShown().forEach(({g}) => { const [x, y] = this.toS(g.x, g.y), d = Math.hypot(x - sx, y - sy); if (d < bd) { bd = d; best = g; } });
    return best;
  },
  hover(sx, sy, cv) { const g = this.pick(sx, sy); cv.style.cursor = this.pinMode ? 'crosshair' : g ? 'pointer' : 'grab'; cv.title = g ? `${g.id} – ${g.name}` : ''; },
  click(sx, sy) {
    if (this.pinMode) { const [x, y] = this.toW(sx, sy); this.pin = {x, y}; this.pinMode = false; this.save(); render(true); return; }
    const g = this.pick(sx, sy); if (g) this.openT(g.t);
  },
  draw() {
    const cv = document.getElementById('gsMap'); if (!cv || !this.view) return;
    const {ctx, w, h} = setupCanvas(cv); this.W = w; this.H = h;
    const dark = document.documentElement.dataset.theme === 'dark' || (document.documentElement.dataset.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
    const M = MAPC[dark ? 'dark' : 'light'];
    ctx.fillStyle = M.bg; ctx.fillRect(0, 0, w, h);
    const v = this.view, [wx0, wy1] = this.toW(0, 0), [wx1, wy0] = this.toW(w, h);
    const path = (arrs, color, lw) => {
      ctx.strokeStyle = color; ctx.lineWidth = lw; ctx.beginPath();
      for (const p of arrs) {
        let inV = false; for (let q = 0; q < p.length; q += 2) if (p[q] > wx0 && p[q] < wx1 && p[q + 1] > wy0 && p[q + 1] < wy1) { inV = true; break; }
        if (!inV) continue;
        for (let q = 0; q < p.length; q += 2) { const sx = (p[q] - v.cx) * v.s + w / 2, sy = h / 2 - (p[q + 1] - v.cy) * v.s; if (q) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); }
      }
      ctx.stroke();
    };
    if (LG.base) {
      path(LG.base.river, M.river, 1.2);
      if (v.s > 0.08) path(LG.base.edge, M.edge, v.s > 0.5 ? 1 : 0.6);
      path(LG.base.ward, M.ward + '88', 1);
    }
    // ghim + vòng bán kính
    if (this.pin) {
      const [px, py] = this.toS(this.pin.x, this.pin.y);
      if (this.radius) { ctx.strokeStyle = '#3b82f6'; ctx.fillStyle = 'rgba(59,130,246,.07)'; ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]); ctx.beginPath(); ctx.arc(px, py, this.radius * v.s, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.setLineDash([]); }
    }
    const COL = {ok: '#22c55e', warn: '#f59e0b', bad: '#ef4444', off: '#8a96a3', none: '#59636e'};
    const r = Math.max(3, Math.min(9, v.s * 12)), openKeys = new Set(this.open.map(b => b.key));
    const blink = Math.floor(Date.now() / 500) % 2;
    this.cabsShown().forEach(({g, c}) => {
      const [x, y] = this.toS(g.x, g.y); if (x < -20 || y < -20 || x > w + 20 || y > h + 20) return;
      const s = this.state(c), lit = this.lit(c, 0) || this.lit(c, 1);
      if (lit) { ctx.fillStyle = 'rgba(255,210,63,.28)'; ctx.beginPath(); ctx.arc(x, y, r * 2.1, 0, Math.PI * 2); ctx.fill(); }
      ctx.fillStyle = s === 'bad' && blink ? '#fff' : COL[s]; ctx.strokeStyle = s === 'bad' ? COL.bad : 'rgba(0,0,0,.55)'; ctx.lineWidth = s === 'bad' ? 2 : 1;
      ctx.fillRect(x - r, y - r, r * 2, r * 2); ctx.strokeRect(x - r, y - r, r * 2, r * 2);
      if (c && openKeys.has(c.cfg.key)) { ctx.strokeStyle = '#3b82f6'; ctx.lineWidth = 2.5; ctx.strokeRect(x - r - 4, y - r - 4, r * 2 + 8, r * 2 + 8); }
      if (v.s > 0.35) { ctx.font = '600 11px system-ui'; ctx.fillStyle = M.road; ctx.strokeStyle = M.halo; ctx.lineWidth = 3; ctx.strokeText(g.id, x + r + 3, y + 4); ctx.fillText(g.id, x + r + 3, y + 4); }
    });
    if (this.pin) {
      const [px, py] = this.toS(this.pin.x, this.pin.y);
      ctx.font = '24px system-ui'; ctx.textAlign = 'center'; ctx.fillText('📌', px + 4, py); ctx.textAlign = 'left';
    }
    // thước tỉ lệ
    const m = [50, 100, 200, 500, 1000, 2000, 5000].find(m2 => m2 * v.s > 70) || 5000;
    ctx.fillStyle = M.road; ctx.strokeStyle = M.road; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(12, h - 14); ctx.lineTo(12 + m * v.s, h - 14); ctx.stroke();
    ctx.font = '11px system-ui'; ctx.fillText(m >= 1000 ? m / 1000 + ' km' : m + ' m', 12, h - 20);
  },

  /* ---------- Bảng điều khiển tủ (popup) ---------- */
  openT(t) { const c = gisCab(t); if (!c) { toast('Tủ chưa có dữ liệu (bật Demo hoặc kết nối MQTT)'); return; } this.openKey(c.cfg.key); },
  openKey(key) {
    const c = App.cabs[key]; if (!c) return;
    let b = this.open.find(x => x.key === key);
    if (!b) {
      const n = this.open.length;
      b = {key, tab: 'dk', x: 12 + (n % 3) * 28, y: 12 + (n % 3) * 28};
      this.open.push(b); if (this.open.length > 4) this.open.shift();
    }
    this.open = this.open.filter(x => x !== b).concat(b);           // đưa lên trên cùng
    const g = this.gisOf(key); if (g) this.center(g.x, g.y, 0.4);
    this.save(); this.fillAll(true);
  },
  fillBoxes(full) {
    const el = document.getElementById('gsBoxes'); if (!el) return;
    const ids = this.open.map(b => 'gsb-' + hash(b.key));
    [...el.children].forEach(ch => { if (!ids.includes(ch.id)) ch.remove(); });
    this.open.forEach((b, n) => {
      const id = 'gsb-' + hash(b.key); let box = document.getElementById(id);
      const c = App.cabs[b.key]; if (!c) return;
      if (!box) {
        box = document.createElement('div'); box.id = id; box.className = 'gs-box'; el.appendChild(box); full = true;
        box.addEventListener('pointerdown', () => { if (this.open[this.open.length - 1] !== b) { this.open = this.open.filter(x => x !== b).concat(b); this.save(); this.raise(); } });
      }
      box.style.left = b.x + 'px'; box.style.top = b.y + 'px';
      const ae = document.activeElement, typing = ae && box.contains(ae) && ['INPUT', 'SELECT', 'TEXTAREA'].includes(ae.tagName);
      if (full || box.dataset.tab !== b.tab) {
        box.dataset.tab = b.tab;
        box.innerHTML = `<div class="gs-bh"><span class="dot ${({ok: 'ok', warn: 'warn', bad: 'bad'})[this.state(c)] || ''}"></span><b class="grow">${esc(c.cfg.id)} – ${esc(c.cfg.name)}</b>
          <a class="btn sm" href="#/tu/${encodeURIComponent(c.cfg.key)}/vao-ra" title="Mở bảng tủ đầy đủ">↗</a><button class="btn sm" data-act="gs-close" data-key="${esc(b.key)}" aria-label="Đóng">✕</button></div>
          <div class="gs-tabs">${this.TABS.map(([k, nm]) => `<button data-act="gs-tab" data-key="${esc(b.key)}" data-val="${k}" class="${k === b.tab ? 'on' : ''}">${nm}</button>`).join('')}</div>
          <div class="gs-bb">${this.tabHtml(c, b.tab, b)}</div>`;
        this.dragable(box.querySelector('.gs-bh'), b, box);
        this.after(c, b, box);
      } else if (this.LIVE_TABS.includes(b.tab) && !typing) {
        box.querySelector('.gs-bh .dot').className = 'dot ' + (({ok: 'ok', warn: 'warn', bad: 'bad'})[this.state(c)] || '');
        if (b.tab === 'u' || b.tab === 'i') this.after(c, b, box);
        else box.querySelector('.gs-bb').innerHTML = this.tabHtml(c, b.tab, b);
      }
    });
    this.raise();
  },
  raise() { this.open.forEach((b, n) => { const x = document.getElementById('gsb-' + hash(b.key)); if (x) x.style.zIndex = 10 + n; }); },
  dragable(h, b, box) {
    h.onpointerdown = e => {
      if (e.target.closest('button,a') || innerWidth < 900) return;
      const sx = e.clientX - b.x, sy = e.clientY - b.y, wrap = document.getElementById('gsWrap');
      h.setPointerCapture(e.pointerId);
      h.onpointermove = ev => {
        b.x = Math.max(0, Math.min(wrap.clientWidth - 120, ev.clientX - sx)); b.y = Math.max(0, Math.min(wrap.clientHeight - 40, ev.clientY - sy));
        box.style.left = b.x + 'px'; box.style.top = b.y + 'px';
      };
      h.onpointerup = () => { h.onpointermove = null; this.save(); };
    };
  },
  after(c, b, box) {
    const cid = 'gsc-' + hash(b.key), colors = [cssVar('--pa'), cssVar('--pb'), cssVar('--pc')];
    const fill = arr => Array(Math.max(0, CFG.HIST - arr.length)).fill(null).concat(arr);
    if (b.tab === 'u') lineChart(cid, [0, 1, 2].map(k => fill(c.hist.map(hh => hh.v[k]))), colors);
    if (b.tab === 'i') lineChart(cid, [0, 1, 2].map(k => fill(c.hist.map(hh => hh.i[k]))), colors, 0);
    if (b.tab === 'kwh') {
      const st = energyStats(c.cfg.key, App.nowFor(c));
      barChart(cid, st.days.map(d => d.k.slice(8) + '/' + d.k.slice(5, 7)), st.days.map(d => d.v));
    }
    if (b.tab === 'u' || b.tab === 'i') {
      const t = c.tele || {}, arr = (b.tab === 'u' ? t.v : t.i) || [], el = box.querySelector('.gs-now');
      if (el) el.innerHTML = [0, 1, 2].map(k => `<span style="color:${colors[k]}">Pha ${k + 1}: <b>${num(arr[k], b.tab === 'u' ? 1 : 2)}</b> ${b.tab === 'u' ? 'V' : 'A'}</span>`).join('');
    }
  },
  tabHtml(c, tab, b) {
    const t = c.tele || {}, key = esc(c.cfg.key), cid = 'gsc-' + hash(c.cfg.key);
    if (tab === 'dk') {
      const s = this.state(c), err = this.errCodes(c), l1 = this.lit(c, 0), l2 = this.lit(c, 1), manual = t.mode === 'remote', local = t.di && t.di[DI.AUTO] === 0;
      const sch = t.sch || [], hm = m => m === undefined ? '—' : `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
      const ts = t.ts ? new Date(t.ts * 1000) : null;
      const kBtn = (k, lbl) => { const on = (t.do || [])[k] === 1, pend = App.pendingFor(c.cfg.key, c.cfg.doNames[k]);
        return `<button class="btn sm gs-k${on ? ' kon' : ''}" data-act="do" data-key="${key}" data-ch="${k + 1}" data-val="${on ? 0 : 1}"${!c.online || local || pend ? ' disabled' : ''}>${lbl}: ${pend ? '…' : on ? 'Đóng' : 'Mở'}</button>`; };
      return `<div class="gs-dk">
        <div class="gs-schem">
          <div class="gs-lamp${l1 ? ' on' : ''}" title="K1 – ${esc(c.cfg.doNames[0])}">💡<small>K1</small></div><div class="gs-line${l1 ? ' on' : ''}"></div>
          <div class="gs-cab s-${s}" title="Trạng thái tủ"><span>${s === 'off' ? 'Mất KN' : s === 'ok' ? 'Bình thường' : 'Lỗi'}</span></div>
          <div class="gs-line${l2 ? ' on' : ''}"></div><div class="gs-lamp${l2 ? ' on' : ''}" title="K2 – ${esc(c.cfg.doNames[1])}">💡<small>K2</small></div>
        </div>
        <div class="gs-conn ${c.online ? 'ok' : 'off'}">${c.online ? 'Đã kết nối' : 'Mất kết nối'}${c.online && c.lastSeen ? ' · ' + Math.round((Date.now() - c.lastSeen) / 1000) + ' giây trước' : ''}</div>
        ${err.plc.length ? `<div class="gs-err">${err.plc.map(k => `Lỗi: (${k}) ${this.PLC_ERR[k]}`).join('<br>')}</div>` : ''}
        <div class="gs-grid2">
          <span>Chế độ</span><b>${local ? '✋ Tay tại tủ' : manual ? '📱 Điều khiển từ xa' : '🕒 Tự động theo lịch'}</b>
          <span>Điều khiển tay</span><span>${manual ? `<button class="btn sm" data-act="mode-auto" data-key="${key}"${local ? ' disabled' : ''}>Về tự động</button>` : '<span class="sub">Bấm K1/K2 để chuyển sang điều khiển từ xa</span>'}</span>
          <span>Contactor</span><span class="row" style="gap:6px">${kBtn(0, 'C1')}${kBtn(1, 'C2')}<span class="pill${(t.do || [])[2] ? ' ok' : ''}">C3: ${(t.do || [])[2] ? 'Đóng' : 'Mở'}</span></span>
        </div>
        <table class="gs-mini"><thead><tr><th>Lịch (chế độ 1)</th><th>Bật</th><th>Tắt</th><th></th></tr></thead><tbody>
          ${[0, 1, 2].map(k => { const r = sch[k] || []; return `<tr><td>${esc(c.cfg.doNames[k])}</td><td>${hm(r[1])}</td><td>${hm(r[2])}</td><td>${r[0] ? '<span class="pill ok">Dùng</span>' : '<span class="pill">Tắt</span>'}</td></tr>`; }).join('')}
        </tbody></table>
        <div class="sub">Giờ thiết bị: ${ts ? `${pad(ts.getHours())}:${pad(ts.getMinutes())} ${pad(ts.getDate())}/${pad(ts.getMonth() + 1)}/${ts.getFullYear()}` : '—'} · <a href="#/tu/${key}/lich">Sửa lịch</a></div>
      </div>`;
    }
    if (tab === 'nguong') {
      const th = this.thr(c.cfg.key), err = this.errCodes(c), v = t.v || [], i = t.i || [];
      const gauge = (val, lo, hi, max, unit) => {
        const p = val === null || val === undefined ? 0 : Math.max(0, Math.min(1, val / max)), bad = val !== null && val !== undefined && (val > hi || (lo && val < lo));
        return `<div class="gs-gauge${bad ? ' bad' : ''}"><div class="gs-gbar"><i style="width:${p * 100}%"></i>${lo ? `<em style="left:${lo / max * 100}%"></em>` : ''}<em class="hi" style="left:${Math.min(100, hi / max * 100)}%"></em></div><b>${num(val, unit === 'V' ? 1 : 2)} ${unit}</b></div>`;
      };
      const inp = (k, val, step) => `<input class="in gs-th" type="number" step="${step}" data-k="${k}" value="${val}">`;
      const chk = (k, on) => `<input type="checkbox" class="gs-thc" data-k="${k}"${on ? ' checked' : ''}>`;
      const vmax = Math.max(260, th.hiV + 20), imax = Math.max(th.hiI * 1.25, 2);
      return `<div class="gs-err pm">${err.pm.length ? err.pm.map(k => `(${k}) Lỗi ${this.PM_ERR[k].toLowerCase()}`).join(' · ') : 'Đồng hồ: không có lỗi'}</div>
        <table class="gs-mini"><thead><tr><th></th><th>Dùng</th><th>Ngưỡng</th><th>Số đo hiện tại</th></tr></thead><tbody>
          <tr><td>Điện áp cao (V)</td><td>${chk('enHiV', th.enHiV)}</td><td>${inp('hiV', th.hiV, 1)}</td><td rowspan="3">${[0, 1, 2].map(k => gauge(v[k], th.enLoV ? th.loV : 0, th.hiV, vmax, 'V')).join('')}</td></tr>
          <tr><td>Điện áp thấp (V)</td><td>${chk('enLoV', th.enLoV)}</td><td>${inp('loV', th.loV, 1)}</td></tr>
          <tr><td>Trễ điện áp (V)</td><td></td><td>${inp('hysV', th.hysV, 1)}</td></tr>
          <tr><td>Dòng cao (A/pha)</td><td>${chk('enHiI', th.enHiI)}</td><td>${inp('hiI', th.hiI, 0.1)}</td><td rowspan="4">${[0, 1, 2].map(k => gauge(i[k], th.enLoI ? th.loI : 0, th.hiI, imax, 'A')).join('')}</td></tr>
          <tr><td>Dòng thấp (A/pha)</td><td>${chk('enLoI', th.enLoI)}</td><td>${inp('loI', th.loI, 0.1)}</td></tr>
          <tr><td>Trễ dòng (A)</td><td></td><td>${inp('hysI', th.hysI, 0.1)}</td></tr>
          <tr><td>Không tải (A)</td><td></td><td>${inp('noLoad', th.noLoad, 0.05)}</td></tr>
        </tbody></table>
        <div class="btns"><button class="btn sm pri" data-act="gs-thsave" data-key="${key}">Lưu ngưỡng</button><button class="btn sm" data-act="gs-threset" data-key="${key}">Mặc định</button>
          <span class="sub">Dòng chuẩn theo GIS: ${num((this.gisOf(c.cfg.key)?.exp || 0) / 3, 2)} A/pha. Ngưỡng lưu trên máy này, dùng để báo mã lỗi đồng hồ.</span></div>`;
    }
    if (tab === 'do') {
      const v = t.v || [], i = t.i || [], p = t.p || [], pf = t.pf || [];
      const S = [0, 1, 2].map(k => v[k] !== null && v[k] !== undefined && i[k] !== null && i[k] !== undefined ? v[k] * i[k] : null);
      const Q = S.map((s, k) => s === null || p[k] === null || p[k] === undefined ? null : Math.sqrt(Math.max(0, s * s - p[k] * p[k])));
      const sum = a => a.some(x => x !== null && x !== undefined) ? a.reduce((x, y) => x + (y || 0), 0) : null;
      const vv = v.filter(x => x !== null && x !== undefined), vln = vv.length ? vv.reduce((a, b2) => a + b2, 0) / vv.length : null;
      const ll = (a, b2) => a === null || a === undefined || b2 === null || b2 === undefined ? null : Math.sqrt(a * a + b2 * b2 + a * b2);
      const Ptot = sum(p), Stot = sum(S), Qtot = sum(Q), PF = Ptot !== null && Stot ? Ptot / Stot : null;
      const kwh = t.kwh, kvah = kwh !== undefined && PF ? kwh / Math.max(0.5, PF) : null, kvarh = kvah !== null && kwh !== undefined ? Math.sqrt(Math.max(0, kvah * kvah - kwh * kwh)) : null;
      const cell = (n, val, d, u) => `<div><span>${n}</span><b>${num(val, d)}</b><small>${u}</small></div>`;
      return `<div class="gs-meas">
        ${cell('Cos φ', PF, 2, '')}${cell('P tổng', Ptot === null ? null : Ptot / 1000, 2, 'kW')}${cell('S tổng', Stot === null ? null : Stot / 1000, 2, 'kVA')}${cell('Q tổng', Qtot === null ? null : Qtot / 1000, 2, 'kVAr')}
        ${cell('kWh', kwh, 1, 'kWh')}${cell('kVAh', kvah, 1, 'kVAh')}${cell('kVArh', kvarh, 1, 'kVArh')}${cell('Tần số', t.f, 2, 'Hz')}
        ${cell('I tổng', sum(i), 2, 'A')}${cell('V LN tb', vln, 1, 'V')}${cell('Dòng rò', c.online && c.tele ? 0 : null, 2, 'A')}${cell('Sóng 4G', t.rssi, 0, 'dBm')}
      </div>
      <table class="gs-mini"><thead><tr><th></th>${[1, 2, 3].map(k => `<th class="num" style="color:var(--p${'abc'[k - 1]})">Pha ${k}</th>`).join('')}</tr></thead><tbody>
        <tr><td>U pha (V)</td>${[0, 1, 2].map(k => `<td class="num"><b>${num(v[k], 1)}</b></td>`).join('')}</tr>
        <tr><td>U dây (V)</td><td class="num">${num(ll(v[0], v[1]), 1)}<small> V12</small></td><td class="num">${num(ll(v[1], v[2]), 1)}<small> V23</small></td><td class="num">${num(ll(v[2], v[0]), 1)}<small> V31</small></td></tr>
        <tr><td>I (A)</td>${[0, 1, 2].map(k => `<td class="num"><b>${num(i[k], 2)}</b></td>`).join('')}</tr>
        <tr><td>P (W)</td>${[0, 1, 2].map(k => `<td class="num">${num(p[k], 0)}</td>`).join('')}</tr>
        <tr><td>S (VA)</td>${[0, 1, 2].map(k => `<td class="num">${num(S[k], 0)}</td>`).join('')}</tr>
        <tr><td>Q (VAr)</td>${[0, 1, 2].map(k => `<td class="num">${num(Q[k], 0)}</td>`).join('')}</tr>
        <tr><td>Cos φ</td>${[0, 1, 2].map(k => `<td class="num">${num(pf[k], 2)}</td>`).join('')}</tr>
      </tbody></table>`;
    }
    if (tab === 'u' || tab === 'i') return `<div class="gs-now row" style="gap:12px;font-size:13px"></div><canvas id="${cid}" class="gs-chart"></canvas><div class="sub">${tab === 'u' ? 'Điện áp' : 'Dòng điện'} 3 pha, cập nhật trực tiếp (10 phút gần nhất).</div>`;
    if (tab === 'kwh') {
      const st = energyStats(c.cfg.key, App.nowFor(c));
      return `<div class="gs-meas">${[['Hôm nay', st.today], ['Hôm qua', (st.days[st.days.length - 2] || {}).v], ['TB/ngày', st.avg], ['Tháng này', st.month]].map(([n, val]) => `<div><span>${n}</span><b>${num(val, 1)}</b><small>kWh</small></div>`).join('')}</div>
        <canvas id="${cid}" class="gs-chart"></canvas><div class="sub">Điện năng tiêu thụ 14 ngày gần nhất (cột vàng: hôm nay).</div>`;
    }
    if (tab === 'den') {
      const g = this.gisOf(c.cfg.key); if (!g) return '<div class="empty">Tủ chưa gắn dữ liệu LIGHTING-GIS.</div>';
      const dev = c.cfg.source === 'sim' ? App.devices[g.id] : null, est = cabEst(g.t);
      const types = new Map(); let w = 0, nl = 0;
      g.poles.forEach(i => { (LG.LAMPS[i] || []).forEach(l => { types.set(l.w, (types.get(l.w) || 0) + 1); nl++; }); w += LG.PI[i] * 220; });
      const lit = i => dev ? dev.poleLit(i) : est.known ? est.on : null;
      const nLit = dev ? g.poles.filter(i => dev.poleLit(i) && LG.PL[i]).length : null;
      return `<div class="gs-meas"><div><span>Số trụ</span><b>${g.poles.length}</b></div><div><span>Số bộ đèn</span><b>${nl}</b></div>
          <div><span>Đang sáng</span><b style="color:var(--lamp)">${nLit === null ? (est.on ? 'Có' : 'Không') : nLit}</b></div><div><span>Công suất lắp</span><b>${(w / 1000).toFixed(1)}</b><small>kW</small></div></div>
        <div class="sub" style="margin:4px 0 6px">${[...types].map(([k, n]) => `${n} × ${esc(k)}`).join(' · ') || 'Chưa có danh mục đèn'}</div>
        <div class="gs-scroll"><table class="gs-mini"><thead><tr><th>#</th><th>Trụ</th><th>Đèn</th><th>Đường</th><th></th></tr></thead><tbody>
        ${g.poles.slice(0, 300).map((i, n) => { const L = lit(i), has = LG.PL[i] > 0;
          return `<tr><td>${n + 1}</td><td><a href="#/ban-do/p/${i}">${esc(LG.poleName(i))}</a></td><td>${esc(LG.lampSummary(i).lamps)}</td><td class="sub">${esc(LG.street(i))}</td><td>${!has ? '' : L === null ? '—' : L ? '💡' : '<span style="opacity:.45">⚫</span>'}</td></tr>`; }).join('')}
        </tbody></table></div>
        ${dev ? '' : '<div class="sub">Tủ thật chỉ đo dòng tổng: trạng thái từng trụ là ước tính theo dòng điện.</div>'}`;
    }
    if (tab === 'tt') {
      const g = this.gisOf(c.cfg.key);
      const row = (k, val) => `<span>${k}</span><b>${esc(val ?? '—') || '—'}</b>`;
      return `<div class="gs-grid2">${row('Mã tủ', c.cfg.id)}${row('Tên tủ', c.cfg.name)}${row('Khu vực', c.cfg.area)}${row('Tổ phụ trách', c.cfg.team)}
          ${g ? row('Địa chỉ', g.addr) + row('Mã PE', g.pe) + row('Phường', g.ward) + row('Quản lý', g.mgr) + row('Kiểu điều khiển', g.kntt ? 'KNTT (điều khiển từ xa)' : g.comm || 'Thường') + row('Số trụ / bộ đèn', `${g.poles.length} / ${g.nlamp || '—'}`) + row('Cáp ngầm / nổi', `${Math.round(g.cNgam || 0)} m / ${Math.round(g.cNoi || 0)} m`) + row('Dòng chuẩn (GIS)', (g.exp || 0).toFixed(2) + ' A') : ''}
          ${row('Nguồn số liệu', c.cfg.source === 'sim' ? 'Demo (giả lập)' : 'Thiết bị thật (MQTT)')}</div>
        <div class="btns">${g ? `<a class="btn sm" href="#/ban-do/t/${g.t}">🗺️ Bản đồ</a><button class="btn sm" data-act="sc-open" data-t="${g.t}">📟 SCADA</button>` : ''}<a class="btn sm" href="#/tu/${key}/3d">🧊 Sơ đồ tủ</a><a class="btn sm" href="#/tu/${key}/dien-nang">⚡ Điện năng</a></div>`;
    }
    if (tab === 'cb') {
      const inc = App.incidents.filter(x => x.cab === c.cfg.key).sort((a, b2) => b2.at - a.at).slice(0, 20);
      const act = Object.values(c.active);
      return `${act.length ? `<div class="alarms" style="margin-bottom:8px">${alarmPills(c)}</div>` : '<div class="sub" style="margin-bottom:8px">✅ Không có cảnh báo đang mở</div>'}
        <div class="gs-scroll"><table class="gs-mini"><thead><tr><th>Thời gian</th><th>Nội dung</th><th>Trạng thái</th></tr></thead><tbody>
        ${inc.map(x => `<tr><td class="sub">${fmtTime(x.at)}</td><td>${ALARM[x.code]?.icon || ''} ${esc(ALARM[x.code]?.label || x.code)}${x.phases.length ? ' – ' + x.phases.map(p2 => phaseLabel(x.code, p2)).join(', ') : ''}</td><td><span class="pill ${x.status === 'done' ? 'ok' : x.status === 'new' ? 'bad' : 'warn'}">${STATUS[x.status]}</span></td></tr>`).join('') || '<tr><td colspan="3" class="sub">Chưa có sự cố.</td></tr>'}
        </tbody></table>
        <h3 style="margin:10px 0 4px;font-size:14px">Nhật ký tủ</h3>${c.log.slice(0, 30).map(l => `<div class="sub">${fmtTime(l.t)} – ${esc(l.s)}</div>`).join('') || '<div class="sub">Trống</div>'}</div>
        <div class="btns"><a class="btn sm" href="#/canh-bao">🚨 Danh sách sự cố</a></div>`;
    }
    return '';
  },

  /* ---------- Sự cố từ smarthcm.city ---------- */
  bookmarklet() {
    const me = location.origin + location.pathname;
    const code = `(async()=>{if(!/smarthcm\\.city$/.test(location.hostname)){alert('Mở trang smarthcm.city (đã đăng nhập) rồi bấm lại');return}` +
      `const n=Date.now();let r;try{r=await fetch('/service/Incident.asmx/ListIncidentV1',{method:'POST',headers:{'Content-Type':'application/json; charset=utf-8'},` +
      `body:JSON.stringify({filterObj:{Districts:{1:'1',3:'3',14:'14',16:'16'},Wards:{},StatusId:{},StartDate:'/Date('+(n-31*864e5)+')/',EndDate:'/Date('+n+')/',Cabinets:{}}})})}catch(e){alert('Lỗi mạng: '+e);return}` +
      `if(!r.ok){alert('smarthcm trả lỗi '+r.status+' – đăng nhập lại');return}const j=await r.json(),d=(j.d||[]).map(x=>({Id:x.Id,CreatedAt:x.CreatedAt,Content:x.Content,CreatedBy:x.CreatedBy,` +
      `Address:x.Address,Lat:x.Latitude,Lng:x.Longitude,CabinetId:x.CabinetId,Cab:x.Cabinet&&x.Cabinet.Name,Dist:x.Cabinet&&x.Cabinet.District,StatusId:x.StatusId,SolvedAt:x.SolvedAt,` +
      `SolvedContent:x.SolvedContent,MTId:x.MTId,C1022Id:x.C1022Id,IncidentType:x.IncidentType}));const u=${JSON.stringify(me)},w=window.open(u+'#/giam-sat','cscc');` +
      `if(!w){alert('Trình duyệt chặn cửa sổ mới – cho phép popup rồi bấm lại');return}let k=0;const o=new URL(u).origin,t=setInterval(()=>{try{w.postMessage({type:'scp-incidents',at:n,list:d},o)}catch(e){}if(++k>40)clearInterval(t)},500);` +
      `addEventListener('message',e=>{if(e.origin===o&&e.data==='scp-ok')clearInterval(t)})})()`;
    return 'javascript:' + encodeURIComponent(code);
  },
  scpParse(v) {                                     // "/Date(1700000000000)/" → ms
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return v;
    const m = /Date\((-?\d+)/.exec(v); if (m) return +m[1];
    const t = Date.parse(v); return Number.isNaN(t) ? null : t;
  },
  scpDist(x) {
    let d = x.Dist; if (d && typeof d === 'object') d = d.Id ?? d.DistrictId ?? d.Name;
    if (typeof d === 'string' && !/^\d+$/.test(d)) { const u = unaccent(d); return u.includes('binh thanh') ? 2 : u.includes('phu nhuan') ? 3 : /\b3\b/.test(u) ? 1 : /\b1\b/.test(u) ? 0 : null; }
    return this.SCP_DIST[+d] ?? null;
  },
  scpImport(list, at, src) {
    if (!Array.isArray(list)) throw new Error('Không thấy danh sách sự cố (cần mảng, hoặc {d:[…]})');
    const norm = list.map(x => ({Id: x.Id, at: this.scpParse(x.CreatedAt), Content: x.Content || '', CreatedBy: x.CreatedBy || '', Address: x.Address || '',
      Lat: x.Lat ?? x.Latitude, Lng: x.Lng ?? x.Longitude, CabinetId: x.CabinetId, Cab: x.Cab ?? x.Cabinet?.Name ?? '', q: this.scpDist({Dist: x.Dist ?? x.Cabinet?.District}),
      StatusId: x.StatusId, solved: this.scpParse(x.SolvedAt), SolvedContent: x.SolvedContent || '', MTId: x.MTId, c1022: x.C1022Id !== null && x.C1022Id !== undefined || x.IncidentType === 0}));
    norm.forEach(x => { if (x.q === null) { const g = LG.ready && x.Cab ? LG.byId[String(x.Cab).trim()] : null; if (g) x.q = g.q; } });
    this.scp = {at: at || Date.now(), src: src || 'smarthcm.city', list: norm};
    store.set('gs.scp', this.scp);
  },
  scpTon(x) { return (x.StatusId === 0 || x.StatusId === 10) && !x.solved && !x.MTId; },
  scpDup(list) {                                    // nghi trùng: cùng tủ/sát nhau, < 6 giờ, nội dung giống ≥ 60%, dãy số giống hệt
    const words = s => new Set(unaccent(s).replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length > 1));
    const nums = s => (String(s).match(/\d+/g) || []).join(',');
    const pairs = [], arr = list.filter(x => x.at);
    for (let a = 0; a < arr.length; a++) for (let b = a + 1; b < arr.length; b++) {
      const x = arr[a], y = arr[b];
      if (Math.abs(x.at - y.at) > 6 * 3600e3) continue;
      const near = (x.CabinetId && x.CabinetId === y.CabinetId) || (x.Lat && y.Lat && Math.abs(x.Lat - y.Lat) < 0.0005 && Math.abs(x.Lng - y.Lng) < 0.0005);
      if (!near || nums(x.Content) !== nums(y.Content)) continue;
      const wx = words(x.Content), wy = words(y.Content), inter = [...wx].filter(w => wy.has(w)).length;
      if (inter / Math.max(1, Math.min(wx.size, wy.size)) >= 0.6) pairs.push([x, y]);
    }
    return pairs;
  },
  scpPanel() {
    const s = this.scp, bm = this.bookmarklet();
    const head = `<div class="row" style="margin-bottom:6px"><h2 class="grow" style="margin:0">📥 Sự cố từ smarthcm.city</h2>
      ${s ? `<span class="sub">Cập nhật ${fmtTime(s.at)} · ${s.list.length} sự cố</span>` : ''}</div>`;
    const how = `<details class="log"${s ? '' : ' open'}><summary>Cách lấy dữ liệu (1 lần cài, sau đó 1 chạm)</summary>
      <ol class="sub" style="margin:6px 0 0;padding-left:18px">
        <li>Kéo nút <a class="btn sm" href="${bm}" title="Kéo lên thanh dấu trang" onclick="event.preventDefault();toast('Kéo nút này lên thanh dấu trang (bookmark) của trình duyệt')">⭐ Lấy sự cố SCP</a> lên thanh dấu trang. Trên điện thoại: chép mã bên dưới, tạo dấu trang mới và dán vào ô địa chỉ.</li>
        <li>Mở <b>smarthcm.city</b>, đăng nhập như thường lệ.</li>
        <li>Bấm dấu trang <b>Lấy sự cố SCP</b>: app này tự mở và nhận danh sách sự cố 4 quận trong 31 ngày (theo khoảng thời gian đang chọn trên trang Sự cố).</li>
      </ol>
      <div class="btns"><button class="btn sm" data-act="gs-bmcopy">📋 Chép mã dấu trang</button><button class="btn sm" data-act="gs-paste">📄 Dán JSON từ API</button>${s ? '<button class="btn sm danger" data-act="gs-scpclear">Xoá dữ liệu SCP</button>' : ''}</div>
      <p class="sub" style="margin:6px 0 0">Mật khẩu smarthcm không đi qua app này: dấu trang chạy trong phiên đã đăng nhập của bạn và chỉ gửi danh sách sự cố sang tab CSCC.</p></details>`;
    if (!s) return head + how;
    const list = s.list, now = Date.now(), Q = [0, 1, 2, 3];
    const ton = list.filter(x => this.scpTon(x)), new24 = list.filter(x => x.at && now - x.at < 864e5);
    const dups = this.scpDup(ton.length ? ton : list);
    const byQ = Q.map(q => ton.filter(x => x.q === q).length);
    return head + `<div class="gs-meas">
        <div><span>Mới 24 giờ</span><b>${new24.length}</b><small>1022: ${new24.filter(x => x.c1022).length}</small></div>
        <div><span>Tồn chưa sửa</span><b style="color:var(--bad)">${ton.length}</b><small>chưa có duy tu</small></div>
        ${Q.map(q => `<div><span>${LG.QNAME[q]}</span><b style="color:${LG.QC[q]}">${byQ[q]}</b><small>tồn</small></div>`).join('')}
        <div><span>Nghi trùng</span><b style="color:var(--warn)">${dups.length}</b><small>cặp</small></div>
      </div>
      ${dups.length ? `<div class="sub" style="margin:4px 0">🔁 Nghi trùng cần xem: ${dups.slice(0, 12).map(([a, b]) => `${a.Id}/${b.Id}`).join(' · ')}${dups.length > 12 ? ' …' : ''}</div>` : ''}
      <div class="row" style="gap:6px;margin:8px 0;flex-wrap:wrap">
        <div class="tabs" style="margin:0">${[['ton', 'Tồn chưa sửa'], ['24h', 'Mới 24h'], ['1022', '1022'], ['done', 'Đã xử lý'], ['all', 'Tất cả']].map(([k, n]) => `<button data-act="gs-scpf" data-val="${k}" class="${k === this.scpFilter ? 'on' : ''}">${n}</button>`).join('')}</div>
        <input class="in grow" id="gsScpQ" placeholder="Lọc: nội dung, địa chỉ, tủ, mã…" value="${esc(this.scpQ)}" autocomplete="off" style="min-width:160px">
        <button class="btn sm" data-act="gs-scpreport">📋 Tin báo cáo</button><button class="btn sm" data-act="gs-scpcsv">⬇️ Excel</button>
      </div>
      <div id="gsScpList"></div>${how}`;
  },
  scpRows() {
    const s = this.scp; if (!s) return [];
    const now = Date.now(), f = this.scpFilter, u = unaccent(this.scpQ.trim());
    let rows = s.list.filter(x => f === 'all' || (f === 'ton' ? this.scpTon(x) : f === '24h' ? x.at && now - x.at < 864e5 : f === '1022' ? x.c1022 : f === 'done' ? x.StatusId === 30 || !!x.solved : true));
    if (u) rows = rows.filter(x => unaccent(`${x.Id} ${x.Content} ${x.Address} ${x.Cab} ${x.CreatedBy}`).includes(u));
    return rows.sort((a, b) => (b.at || 0) - (a.at || 0));
  },
  fillScpList() {
    const el = document.getElementById('gsScpList'); if (!el) return;
    const rows = this.scpRows();
    el.innerHTML = `<div class="gs-scroll" style="max-height:520px"><table class="gs-mini gs-scp"><thead><tr><th>Mã</th><th>Thời gian</th><th>Nội dung</th><th>Tủ</th><th>Quận</th><th>Trạng thái</th><th></th></tr></thead><tbody>
      ${rows.slice(0, this.scpN).map(x => {
        const g = x.Cab ? LG.byId[String(x.Cab).trim()] : null, st = this.SCP_ST[x.StatusId] ?? x.StatusId;
        return `<tr><td>${esc(x.Id)}${x.c1022 ? ' <span class="pill bad">1022</span>' : ''}</td><td class="sub">${x.at ? fmtTime(x.at) : '—'}</td>
          <td>${esc(x.Content)}<div class="sub">${esc(x.Address)}${x.CreatedBy ? ' · ' + esc(x.CreatedBy) : ''}</div>${x.SolvedContent ? `<div class="sub">✔ ${esc(x.SolvedContent)}</div>` : ''}</td>
          <td>${g ? `<a href="javascript:" data-act="gs-open" data-t="${g.t}"><b>${esc(x.Cab)}</b></a>` : esc(x.Cab || '—')}</td><td>${x.q === null ? '—' : LG.QSHORT[x.q]}</td>
          <td><span class="pill ${x.StatusId === 30 || x.solved ? 'ok' : x.MTId ? 'acc' : x.StatusId === 20 ? '' : 'bad'}">${esc(st)}${x.MTId ? ' · có duy tu' : ''}</span></td>
          <td>${g ? `<button class="btn sm" data-act="gs-scpinc" data-id="${esc(x.Id)}" title="Đưa vào danh sách Cảnh báo để giao tổ">➕ Giao tổ</button>` : ''}</td></tr>`;
      }).join('') || '<tr><td colspan="7" class="sub">Không có sự cố ở mục này.</td></tr>'}
      </tbody></table></div>
      ${rows.length > this.scpN ? `<div class="btns"><button class="btn sm" data-act="gs-scpmore">Xem thêm (${rows.length - this.scpN})</button></div>` : ''}`;
  },
  scpReport() {
    const s = this.scp; if (!s) return '';
    const now = new Date(), list = s.list, ton = list.filter(x => this.scpTon(x)), n24 = list.filter(x => x.at && Date.now() - x.at < 864e5);
    const byQ = [0, 2, 1, 3].map(q => `${LG.QSHORT[q]} ${ton.filter(x => x.q === q).length}`).join(' | ');
    const dups = this.scpDup(ton.length ? ton : list);
    return `📋 BÁO CÁO SỰ CỐ ${pad(now.getDate())}/${pad(now.getMonth() + 1)} (Q1, Q3, PN, BT)\n• Mới 24h: ${n24.length} (1022: ${n24.filter(x => x.c1022).length})\n• Tồn chưa sửa: ${ton.length} — ${byQ}\n` +
      (dups.length ? `• Nghi trùng cần xem: ${dups.map(([a, b]) => a.Id + '/' + b.Id).join(', ')}\n` : '') +
      [0, 2, 1, 3].map(q => { const xs = ton.filter(x => x.q === q); return xs.length ? `\n${LG.QNAME[q]}:\n` + xs.slice(0, 30).map(x => `- ${x.Cab || '?'}: ${x.Content}${x.Address ? ' (' + x.Address + ')' : ''}`).join('\n') : ''; }).join('');
  },
  scpToIncident(id) {
    const x = (this.scp?.list || []).find(y => String(y.Id) === String(id)); if (!x) return;
    const g = LG.byId[String(x.Cab).trim()], c = g ? gisCab(g.t) : null;
    if (!c) { toast('Không tìm thấy tủ ' + (x.Cab || '') + ' trong dữ liệu'); return; }
    if (App.incidents.some(y => y.scpId === x.Id)) { toast('Sự cố SCP ' + x.Id + ' đã có trong Cảnh báo'); location.hash = '#/canh-bao'; return; }
    const inc = {no: 'SC-' + String(++App.seq).padStart(4, '0'), cab: c.cfg.key, tu: c.cfg.id, name: c.cfg.name, area: c.cfg.area, code: 'GHI_NHAN', phases: [], activePh: [],
      at: x.at || Date.now(), status: 'new', team: c.cfg.team, note: `SCP #${x.Id}: ${x.Content}${x.Address ? ' – ' + x.Address : ''}`, count: 1, cleared: false, scpId: x.Id,
      log: [{t: Date.now(), s: `Nhận từ smarthcm.city #${x.Id}${x.CreatedBy ? ' (' + x.CreatedBy + ')' : ''}`}]};
    App.incidents.push(inc); App.saveInc(); App.incDirty = true;
    toast(`➕ ${inc.no}: đã đưa sự cố SCP #${x.Id} vào Cảnh báo – giao tổ ${c.cfg.team}`);
  },

  /* ---------- Thao tác ---------- */
  act(a, el) {
    const key = el.dataset.key;
    switch (a) {
      case 'gs-q': { const q = +el.dataset.q; if (q < 0) Filt.qs = [true, true, true, true]; else Filt.qs[q] = !Filt.qs[q]; Filt.save(); render(true); break; }
      case 'gs-alarm': this.hideAlarm = !this.hideAlarm; this.save(); render(true); break;
      case 'gs-left': this.hideLeft = !this.hideLeft; this.save(); render(true); break;
      case 'gs-pinmode': this.pinMode = !this.pinMode; if (this.pinMode) toast('Chạm vào bản đồ để đặt ghim'); render(true); break;
      case 'gs-unpin': this.pin = null; this.save(); render(true); break;
      case 'gs-topin': if (this.pin) { this.center(this.pin.x, this.pin.y, 0.25); this.draw(); } break;
      case 'gs-fit': this.fit(); this.draw(); break;
      case 'gs-zoom': this.view.s = Math.max(0.005, Math.min(8, this.view.s * +el.dataset.val)); this.draw(); break;
      case 'gs-gps': this.gps(); break;
      case 'gs-open': this.openT(+el.dataset.t); break;
      case 'gs-openkey': this.openKey(key); break;
      case 'gs-close': this.open = this.open.filter(b => b.key !== key); this.save(); this.fillBoxes(); this.draw(); this.fillList(); break;
      case 'gs-tab': { const b = this.open.find(x => x.key === key); if (b) { b.tab = el.dataset.val; this.save(); this.fillBoxes(); } break; }
      case 'gs-thsave': {
        const box = el.closest('.gs-box'), th = {};
        box.querySelectorAll('.gs-th').forEach(i => { if (i.value !== '') th[i.dataset.k] = +i.value; });
        box.querySelectorAll('.gs-thc').forEach(i => { th[i.dataset.k] = i.checked ? 1 : 0; });
        this.th[key] = th; store.set('gs.th', this.th); toast('Đã lưu ngưỡng cảnh báo'); document.activeElement.blur(); this.fillBoxes(true); break;
      }
      case 'gs-threset': delete this.th[key]; store.set('gs.th', this.th); this.fillBoxes(true); break;
      case 'gs-scpf': this.scpFilter = el.dataset.val; this.scpN = 40; document.querySelectorAll('[data-act="gs-scpf"]').forEach(x => x.classList.toggle('on', x === el)); this.fillScpList(); break;
      case 'gs-scpmore': this.scpN += 60; this.fillScpList(); break;
      case 'gs-scpinc': this.scpToIncident(el.dataset.id); break;
      case 'gs-scpreport': { const txt = this.scpReport(); openModal(`<h2>Tin báo cáo sự cố</h2><textarea class="in" style="width:100%;min-height:260px;font-size:13px" readonly>${esc(txt)}</textarea>
          <div class="btns"><button class="btn" id="mNo">Đóng</button><button class="btn pri" id="mYes">📋 Chép</button></div>`); $('#mNo').onclick = closeModal; $('#mYes').onclick = () => { copyText(txt, 'Đã chép – dán vào Zalo'); closeModal(); }; break; }
      case 'gs-scpcsv': {
        const head = ['Mã', 'Thời gian', 'Nội dung', 'Địa chỉ', 'Tủ', 'Quận', 'Trạng thái', 'Có duy tu', '1022', 'Người tạo', 'Ngày xử lý', 'Nội dung xử lý'];
        const rows = this.scpRows().map(x => [x.Id, x.at ? fmtTime(x.at) : '', x.Content, x.Address, x.Cab, x.q === null ? '' : LG.QNAME[x.q], this.SCP_ST[x.StatusId] ?? x.StatusId, x.MTId ? 'Có' : '', x.c1022 ? 'Có' : '', x.CreatedBy, x.solved ? fmtTime(x.solved) : '', x.SolvedContent]);
        download(`su-co-scp-${dayKey(Date.now())}.csv`, '\ufeff' + [csvRow(head), ...rows.map(csvRow)].join('\r\n'), 'text/csv;charset=utf-8'); break;
      }
      case 'gs-scpclear': this.scp = null; store.set('gs.scp', null); this.refreshScp(); break;
      case 'gs-bmcopy': copyText(this.bookmarklet(), 'Đã chép mã – tạo dấu trang mới, dán vào ô URL'); break;
      case 'gs-paste': {
        openModal(`<h2>Dán dữ liệu sự cố</h2><p class="sub">Dán kết quả JSON của <code>Incident.asmx/ListIncidentV1</code> (dạng <code>{"d":[…]}</code> hoặc mảng).</p>
          <textarea class="in" id="gsPasteIn" style="width:100%;min-height:200px;font-size:12px"></textarea>
          <div class="btns"><button class="btn" id="mNo">Huỷ</button><button class="btn pri" id="mYes">Nhập</button></div>`);
        $('#mNo').onclick = closeModal;
        $('#mYes').onclick = () => {
          try { const j = JSON.parse($('#gsPasteIn').value); this.scpImport(Array.isArray(j) ? j : j.d, Date.now(), 'dán tay'); closeModal(); this.refreshScp(); toast(`Đã nhập ${this.scp.list.length} sự cố`); }
          catch (e) { toast('Không đọc được JSON: ' + e.message); }
        };
        break;
      }
    }
  },
  refreshScp() { const el = document.getElementById('gsScp'); if (!el) return; el.innerHTML = this.scpPanel(); const sq = document.getElementById('gsScpQ'); if (sq) sq.oninput = () => { this.scpQ = sq.value; this.fillScpList(); }; this.fillScpList(); },
  gps() {
    if (!navigator.geolocation) { toast('Thiết bị không hỗ trợ định vị'); return; }
    toast('Đang lấy vị trí…');
    navigator.geolocation.getCurrentPosition(p => {
      const lat = p.coords.latitude, lon = p.coords.longitude;
      let best = null, bd = Infinity;                 // quy đổi qua tủ gần nhất (đã có toạ độ WGS)
      LG.cabs.forEach(g => { const [la, lo] = cabLatLon(g), d = (la - lat) ** 2 + ((lo - lon) * Math.cos(lat * Math.PI / 180)) ** 2; if (d < bd) { bd = d; best = {g, la, lo}; } });
      if (!best) return;
      const x = best.g.x + (lon - best.lo) * 111320 * Math.cos(lat * Math.PI / 180), y = best.g.y + (lat - best.la) * 110574;
      if (Math.hypot(x - best.g.x, y - best.g.y) > 20000) { toast('Bạn đang ở ngoài khu vực quản lý'); return; }
      this.pin = {x, y}; this.save(); this.center(x, y, 0.25); render(true);
      toast(`📍 Đã đặt ghim tại vị trí của bạn (±${Math.round(p.coords.accuracy)} m)`);
    }, e => toast('Không lấy được vị trí: ' + e.message), {enableHighAccuracy: true, timeout: 15000});
  }
};

// Nhận danh sách sự cố do dấu trang chạy trên smarthcm.city gửi sang
window.addEventListener('message', e => {
  if (e.origin !== GS.SCP_ORIGIN || !e.data || e.data.type !== 'scp-incidents') return;
  try { e.source.postMessage('scp-ok', e.origin); } catch (err) { /* bỏ qua */ }
  if (GS.scp && GS.scp.at === e.data.at) return;
  try {
    GS.load(); GS.scpImport(e.data.list, e.data.at, 'smarthcm.city');
    toast(`📥 Đã nhận ${GS.scp.list.length} sự cố từ smarthcm.city`);
    if (location.hash.startsWith('#/giam-sat')) GS.refreshScp(); else location.hash = '#/giam-sat';
  } catch (err) { toast('Dữ liệu SCP không hợp lệ: ' + err.message); }
});
