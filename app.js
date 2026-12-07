// Coin counter app: screens, editing (tap to fix / add / delete), saving and history.
const App = (() => {
  const $ = (id) => document.getElementById(id);
  const SPECS = Vision.SPECS;
  const specOf = (id) => SPECS.find((p) => p.id === id);

  // ---------- storage (this device only, until phase 3 sends to Google Sheet) ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
  };
  const DEFAULTS = {name: '', branch: '', only10: false, old2: false, bg: 'color', autoThr: true, thr: 60, minD: 30, satMin: 0.2, tol: 0.9, showMask: false};
  const S = Object.assign({}, DEFAULTS, store.get('coin.settings', {}));
  let manualScale = store.get('coin.scale', null);
  let history = store.get('coin.history', []);
  const saveSettings = () => store.set('coin.settings', S);

  // ---------- state of the photo being counted ----------
  const work = document.createElement('canvas');
  let coins = [], blobs = [], maskImg = null, scaleInfo = {scale: null, scaleSrc: ''};
  let undo = [], edits = 0, zoom = 1, waitingForCv = false, current = 'home';

  // ---------- helpers ----------
  const fmt = (n) => n.toLocaleString('th-TH', {minimumFractionDigits: 2, maximumFractionDigits: 2});
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const timeTh = (ts) => new Date(ts).toLocaleTimeString('th-TH', {hour: '2-digit', minute: '2-digit'}) + ' น.';
  const dateTh = (ts) => new Date(ts).toLocaleDateString('th-TH', {day: 'numeric', month: 'short', year: 'numeric'});
  const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
  let toastT = null;
  function toast(t) { const el = $('toast'); el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, 2600); }

  // ---------- navigation ----------
  function show(name) {
    current = name;
    document.querySelectorAll('.screen').forEach((el) => { el.hidden = el.id !== 'scr-' + name; });
    const tabbed = ['home', 'history', 'settings'].includes(name);
    $('tabs').hidden = !tabbed;
    $('resultBar').hidden = name !== 'result';
    document.querySelectorAll('nav.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
    window.scrollTo(0, 0);
    if (name === 'home') renderHome();
    if (name === 'history') renderHistory();
    if (name === 'settings') fillSettings();
  }
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-go]');
    if (t) { e.preventDefault(); show(t.dataset.go); }
  });

  // ---------- OpenCV ----------
  function setCv(text, cls) { $('cvText').textContent = text; $('cvStatus').className = 'status ' + (cls || ''); }
  function onCvScript() {
    Vision.load().then(() => {
      setCv('พร้อมนับ', 'ok');
      if (waitingForCv) { waitingForCv = false; runDetect(); }
    }).catch(onCvError);
  }
  function onCvError() {
    setCv('โหลดระบบไม่สำเร็จ', 'err');
    $('busy').hidden = true;
    toast('โหลดระบบนับเหรียญไม่สำเร็จ ตรวจอินเทอร์เน็ตแล้วรีเฟรชหน้า');
  }

  // ---------- photo in ----------
  function onFile(e) {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); setImage(img); };
    img.onerror = () => { URL.revokeObjectURL(url); toast('เปิดรูปนี้ไม่ได้ ถ้าเป็นไฟล์ HEIC ให้ถ่ายผ่านปุ่มในหน้านี้แทน'); };
    img.src = url;
  }
  $('fileCam').addEventListener('change', onFile);
  $('fileAlbum').addEventListener('change', onFile);

  function setImage(img) {
    const MAX = 1400;
    const k = Math.min(1, MAX / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
    work.width = Math.round((img.naturalWidth || img.width) * k);
    work.height = Math.round((img.naturalHeight || img.height) * k);
    work.getContext('2d').drawImage(img, 0, 0, work.width, work.height);
    coins = []; blobs = []; undo = []; edits = 0; zoom = 1;
    show('result');
    runDetect();
  }
  function runDetect() {
    $('busy').hidden = false;
    if (!Vision.isReady()) { $('busyText').textContent = 'กำลังเตรียมระบบนับเหรียญ…'; waitingForCv = true; return; }
    $('busyText').textContent = 'กำลังนับเหรียญ…';
    setTimeout(() => {
      try {
        const r = Vision.detect(work, S);
        coins = r.coins; blobs = r.blobs; maskImg = r.mask;
        if (S.autoThr) { S.thr = r.thr; saveSettings(); }
        undo = []; edits = 0;
        reclassify();
      } catch (err) {
        toast('นับไม่สำเร็จ ลองถ่ายรูปใหม่');
      }
      $('busy').hidden = true;
    }, 40);
  }
  function reclassify() {
    scaleInfo = Vision.classify(coins, S, manualScale);
    renderResult();
  }

  // ---------- result screen ----------
  const view = $('view');
  function renderResult() {
    if (!work.width) return;
    const W = work.width, H = work.height;
    view.width = W; view.height = H;
    view.style.width = (zoom * 100) + '%';
    const g = view.getContext('2d');
    if (S.showMask && maskImg) g.putImageData(maskImg, 0, 0); else g.drawImage(work, 0, 0);
    const lw = Math.max(3, W / 300);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    coins.forEach((c) => {
      const ok = c.sure && c.spec;
      const col = ok ? c.spec.color : '#FF4D4D';
      g.setLineDash(ok ? [] : [lw * 3, lw * 2]);
      g.lineWidth = lw; g.strokeStyle = col;
      g.beginPath(); g.arc(c.x, c.y, c.r + lw * 1.2, 0, Math.PI * 2); g.stroke();
      g.setLineDash([]);
      const label = (c.spec ? c.spec.short : '') + (ok ? '' : '?');
      const fs = Math.max(13, Math.min(c.r * 0.62, W / 22));
      g.font = `700 ${fs}px 'IBM Plex Sans Thai', system-ui, sans-serif`;
      const tw = g.measureText(label).width + fs * 0.7;
      g.fillStyle = 'rgba(14,16,19,.78)';
      roundRect(g, c.x - tw / 2, c.y - fs * 0.7, tw, fs * 1.4, fs * 0.35); g.fill();
      g.fillStyle = col; g.fillText(label, c.x, c.y + fs * 0.04);
      if (c.added) {   // small "+" marker for coins added by hand
        g.fillStyle = '#FFFFFF'; g.beginPath(); g.arc(c.x + c.r * 0.72, c.y - c.r * 0.72, fs * 0.42, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#1F4E79'; g.font = `700 ${fs * 0.6}px system-ui`; g.fillText('+', c.x + c.r * 0.72, c.y - c.r * 0.7);
      }
    });
    blobs.forEach((b) => {
      g.setLineDash([lw * 3, lw * 2]); g.lineWidth = lw; g.strokeStyle = '#FF4D4D';
      g.strokeRect(b.x, b.y, b.w, b.h); g.setLineDash([]);
    });
    renderSummary();
    $('undoBtn').disabled = !undo.length;
    $('zoomOut').disabled = zoom <= 1; $('zoomIn').disabled = zoom >= 3;
  }
  function roundRect(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  function stats(includeUnsure) {
    const counts = {}; let total = 0, unsure = 0, n = 0;
    coins.forEach((c) => {
      const use = c.spec && (c.sure || includeUnsure);
      if (use) { counts[c.spec.id] = (counts[c.spec.id] || 0) + 1; total += c.spec.val; n++; }
      if (!c.sure) unsure++;
    });
    return {counts, total, unsure, n};
  }
  function renderSummary() {
    const st = stats(false);
    $('sumBody').innerHTML = SPECS.filter((p) => st.counts[p.id]).map((p) =>
      `<tr><td><span class="dot" style="border-color:${p.color === '#FFFFFF' ? '#9AA3AD' : p.color}"></span>${p.name}</td><td class="r">${st.counts[p.id]}</td><td class="r">${fmt(st.counts[p.id] * p.val)}</td></tr>`
    ).join('') || '<tr><td colspan="3" class="muted">ยังไม่มีเหรียญที่มั่นใจ</td></tr>';
    $('totalVal').textContent = fmt(st.total) + ' ฿';
    $('totalNote').textContent = st.unsure ? `ยอดรวม (ยังไม่รวม ${st.unsure} เหรียญรอตรวจ)` : `ยอดรวม · ${st.n} เหรียญ`;
    let b = '';
    if (st.unsure) b += `<div class="banner bad"><b>${st.unsure} เหรียญ</b>&nbsp;รอตรวจ (วงแดง) แตะเพื่อเลือกชนิดหรือลบ</div>`;
    if (blobs.length) b += `<div class="banner bad">มี ${blobs.length} จุดที่อาจเป็นเหรียญซ้อนกัน (กรอบแดง) แตะในกรอบเพื่อเพิ่มเหรียญ หรือเกลี่ยแล้วถ่ายใหม่</div>`;
    if (!coins.length) b += '<div class="banner bad">ไม่พบเหรียญ ลองถ่ายใหม่บนผ้าสีเข้ม หรือแตะที่เหรียญเพื่อเพิ่มเอง</div>';
    if (!S.only10 && coins.length && !scaleInfo.scale) b += '<div class="banner info">ไม่พบเหรียญ 10 บาทในรูป ระบบจึงยังไม่รู้ขนาดจริง แตะเหรียญที่รู้ชนิด 1 เหรียญ แล้วกด "ใช้เหรียญนี้เป็นขนาดอ้างอิง"</div>';
    $('banners').innerHTML = b;
  }

  // zoom
  $('zoomIn').addEventListener('click', () => { zoom = Math.min(3, zoom + 1); renderResult(); });
  $('zoomOut').addEventListener('click', () => { zoom = Math.max(1, zoom - 1); renderResult(); });

  // tap on photo
  view.addEventListener('click', (e) => {
    const rect = view.getBoundingClientRect();
    const x = (e.clientX - rect.left) * view.width / rect.width;
    const y = (e.clientY - rect.top) * view.height / rect.height;
    let best = -1, bd = Infinity;
    coins.forEach((c, i) => { const d = Math.hypot(c.x - x, c.y - y); if (d <= c.r * 1.1 && d < bd) { bd = d; best = i; } });
    if (best >= 0) openCoinSheet(coins[best]); else openAddSheet(x, y);
  });

  // ---------- sheet: fix / delete / add ----------
  let sheetAction = null;
  function typeButtons(currentId, onPick) {
    const list = SPECS.filter((p) => S.old2 || p.id !== 'b2old');
    const box = $('shTypes'); box.innerHTML = '';
    list.forEach((p) => {
      const b = document.createElement('button');
      b.type = 'button';
      if (p.id === currentId) b.className = 'on';
      b.innerHTML = `<b>${p.name}</b><span>${p.mm} มม.</span>`;
      b.addEventListener('click', () => { $('sheet').close(); onPick(p); });
      box.appendChild(b);
    });
  }
  function openCoinSheet(c) {
    $('shTitle').textContent = 'เหรียญนี้คือ?';
    const parts = [];
    if (c.mm) parts.push('วัดได้ ' + c.mm.toFixed(1) + ' มม.');
    if (c.metal) parts.push('สี' + Vision.METAL_TH[c.metal]);
    if (c.added) parts.push('เพิ่มเอง');
    $('shInfo').textContent = parts.join(' · ');
    const g = $('shGuess');
    if (!c.sure && c.spec) { g.hidden = false; g.textContent = 'ระบบเดา: ' + c.spec.name + ' (ไม่แน่ใจ)'; } else g.hidden = true;
    typeButtons(c.spec && c.sure ? c.spec.id : null, (p) => {
      undo.push({t: 'set', c, prev: c.manual}); c.manual = p.id; edits++; reclassify();
    });
    const ex = $('shExtra'); ex.innerHTML = '';
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'btn danger block'; del.textContent = 'ไม่ใช่เหรียญ (ลบจุดนี้)';
    del.addEventListener('click', () => {
      $('sheet').close();
      const i = coins.indexOf(c); if (i < 0) return;
      coins.splice(i, 1); undo.push({t: 'del', c, i}); edits++; reclassify();
    });
    ex.appendChild(del);
    if (!S.only10 && !c.added) {
      const cal = document.createElement('button');
      cal.type = 'button'; cal.className = 'btn block'; cal.textContent = 'ใช้เหรียญนี้เป็นขนาดอ้างอิง';
      cal.addEventListener('click', () => {
        $('sheet').close();
        const id = c.manual || (c.spec && c.spec.id) || 'b10';
        pickForCalibration(c, id);
      });
      ex.appendChild(cal);
    }
    $('sheet').showModal();
  }
  function pickForCalibration(c, id) {
    typeButtons(id, (p) => {
      manualScale = c.dpx / p.mm; store.set('coin.scale', manualScale);
      undo.push({t: 'set', c, prev: c.manual}); c.manual = p.id; edits++;
      reclassify(); toast('ตั้งขนาดอ้างอิงจาก ' + p.name + ' แล้ว');
    });
    $('shTitle').textContent = 'เหรียญนี้คือเหรียญอะไร?';
    $('shInfo').textContent = 'ระบบจะใช้ขนาดของเหรียญนี้เทียบกับเหรียญอื่น';
    $('shGuess').hidden = true; $('shExtra').innerHTML = '';
    $('sheet').showModal();
  }
  function openAddSheet(x, y) {
    const r = coins.length ? Vision.median(coins.map((c) => c.r)) : work.width / 22;
    const add = (p) => {
      const c = {x, y, r, dpx: 2 * r, manual: p.id, added: true};
      coins.push(c); undo.push({t: 'add', c}); edits++; reclassify();
    };
    if (S.only10) { add(specOf('b10')); toast('เพิ่มเหรียญ 10 บาทแล้ว (กดปุ่มย้อนกลับด้านบนถ้าเพิ่มผิด)'); return; }
    $('shTitle').textContent = 'เพิ่มเหรียญตรงนี้';
    $('shInfo').textContent = 'เลือกชนิดของเหรียญที่ระบบมองไม่เห็น';
    $('shGuess').hidden = true; $('shExtra').innerHTML = '';
    typeButtons(null, add);
    $('sheet').showModal();
  }
  $('shCancel').addEventListener('click', () => $('sheet').close());
  $('sheet').addEventListener('click', (e) => { if (e.target === $('sheet')) $('sheet').close(); });

  $('undoBtn').addEventListener('click', () => {
    const a = undo.pop(); if (!a) return;
    if (a.t === 'set') a.c.manual = a.prev;
    if (a.t === 'del') coins.splice(Math.min(a.i, coins.length), 0, a.c);
    if (a.t === 'add') { const i = coins.indexOf(a.c); if (i >= 0) coins.splice(i, 1); }
    edits = Math.max(0, edits - 1);
    reclassify();
  });

  // ---------- confirm dialog ----------
  function ask(title, text, buttons) {
    $('askTitle').textContent = title; $('askText').textContent = text;
    const box = $('askBtns'); box.innerHTML = '';
    buttons.forEach(([label, cls, fn]) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'btn block ' + (cls || ''); b.textContent = label;
      b.addEventListener('click', () => { $('ask').close(); if (fn) fn(); });
      box.appendChild(b);
    });
    $('ask').showModal();
  }

  // ---------- save ----------
  $('saveBtn').addEventListener('click', () => {
    if (!work.width) return;
    const st = stats(false);
    if (!st.unsure) { doSave(false); return; }
    const all = stats(true);
    ask(`ยังมี ${st.unsure} เหรียญรอตรวจ`, 'จะนับเหรียญที่รอตรวจด้วยหรือไม่', [
      [`นับรวมตามที่ระบบเดา (${fmt(all.total)} ฿)`, 'primary', () => doSave(true)],
      [`ไม่นับเหรียญที่รอตรวจ (${fmt(st.total)} ฿)`, '', () => doSave(false)],
      ['กลับไปตรวจก่อน', '', null]
    ]);
  });
  function thumbnail() {
    const t = document.createElement('canvas');
    const k = 240 / Math.max(view.width, view.height);
    t.width = Math.round(view.width * k); t.height = Math.round(view.height * k);
    t.getContext('2d').drawImage(view, 0, 0, t.width, t.height);
    return t.toDataURL('image/jpeg', 0.6);
  }
  function doSave(includeUnsure) {
    const st = stats(includeUnsure);
    const rec = {
      id: Date.now().toString(36), ts: Date.now(), name: S.name, branch: S.branch,
      counts: st.counts, total: st.total, coins: st.n, edits, unsure: includeUnsure ? 0 : st.unsure,
      guessedIncluded: includeUnsure ? st.unsure : 0, thumb: thumbnail()
    };
    history.unshift(rec);
    if (history.length > 300) history = history.slice(0, 300);
    if (!store.set('coin.history', history)) {
      // storage full: drop old thumbnails and try again
      history.forEach((h, i) => { if (i > 30) h.thumb = null; });
      if (!store.set('coin.history', history)) toast('พื้นที่ในเครื่องเต็ม บันทึกไม่สำเร็จ');
    }
    $('savedCard').innerHTML = recordHtml(rec);
    show('saved');
  }
  function recordHtml(r) {
    const rows = SPECS.filter((p) => r.counts[p.id]).map((p) => `<div class="kv"><span>${p.name} × ${r.counts[p.id]}</span><span>${fmt(r.counts[p.id] * p.val)}</span></div>`).join('');
    return `<div class="kv"><span>วันเวลา</span><span>${dateTh(r.ts)} · ${timeTh(r.ts)}</span></div>
      <div class="kv"><span>ผู้นับ / สาขา</span><span>${esc(r.name || '-')} · ${esc(r.branch || '-')}</span></div>
      <div class="kv"><span>จำนวนเหรียญ</span><span>${r.coins} เหรียญ</span></div>
      <div class="kv"><span>แก้ไขด้วยมือ</span><span>${r.edits} ครั้ง</span></div>
      ${r.guessedIncluded ? `<div class="kv"><span>นับตามที่ระบบเดา</span><span>${r.guessedIncluded} เหรียญ</span></div>` : ''}
      ${r.unsure ? `<div class="kv"><span>ไม่ได้นับ (รอตรวจ)</span><span>${r.unsure} เหรียญ</span></div>` : ''}
      <div style="height:1px;background:#EEF1F4;margin:6px 0"></div>${rows}
      <div class="kv" style="align-items:baseline"><b>ยอดรวม</b><b style="font-size:24px">${fmt(r.total)} ฿</b></div>`;
  }

  // ---------- home ----------
  function itemHtml(r, i) {
    const badge = r.edits || r.guessedIncluded || r.unsure
      ? `<span class="pill warn">แก้มือ ${r.edits}${r.unsure ? ' · ไม่นับ ' + r.unsure : ''}</span>` : '<span class="pill ok">ผ่าน</span>';
    const img = r.thumb ? `<img src="${r.thumb}" alt="">` : '<span class="thumb"></span>';
    return `<button class="item" type="button" data-i="${i}">${img}<span class="grow"><b>${timeTh(r.ts)} · ${r.coins} เหรียญ</b><span class="muted small">${sameDay(r.ts, Date.now()) ? '' : dateTh(r.ts) + ' · '}${esc(r.name || 'ไม่ระบุชื่อ')}</span></span><span class="amt"><b>${fmt(r.total)} ฿</b>${badge}</span></button>`;
  }
  function renderHome() {
    $('hello').textContent = S.name ? 'สวัสดี, ' + S.name : 'สวัสดี (ตั้งชื่อได้ในหน้าตั้งค่า)';
    $('branchChip').textContent = S.branch ? 'สาขา: ' + S.branch : 'ยังไม่ได้ตั้งสาขา';
    $('todayLabel').textContent = new Date().toLocaleDateString('th-TH', {weekday: 'long', day: 'numeric', month: 'short'});
    const today = history.filter((r) => sameDay(r.ts, Date.now()));
    $('todayTotal').textContent = fmt(today.reduce((a, r) => a + r.total, 0)) + ' ฿';
    $('todaySub').textContent = today.length ? `นับแล้ว ${today.length} ครั้ง · ${today.reduce((a, r) => a + r.coins, 0)} เหรียญ` : 'ยังไม่มีการนับวันนี้';
    $('recentList').innerHTML = history.slice(0, 3).map((r, i) => itemHtml(r, i)).join('') || '<div class="empty">ยังไม่มีประวัติ กดถ่ายรูปเพื่อเริ่มนับ</div>';
  }

  // ---------- history ----------
  let histFilter = 'today', histOpen = -1;
  $('histFilters').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-f]'); if (!b) return;
    histFilter = b.dataset.f;
    document.querySelectorAll('#histFilters button').forEach((x) => x.classList.toggle('on', x === b));
    renderHistory();
  });
  function renderHistory() {
    const now = Date.now();
    const list = history.map((r, i) => ({r, i})).filter(({r}) =>
      histFilter === 'all' || (histFilter === 'today' ? sameDay(r.ts, now) : now - r.ts < 7 * 864e5));
    $('histTotal').textContent = fmt(list.reduce((a, x) => a + x.r.total, 0)) + ' ฿';
    $('histCount').textContent = `${list.length} ครั้ง / ${list.reduce((a, x) => a + x.r.coins, 0)}`;
    $('histList').innerHTML = list.map(({r, i}) => itemHtml(r, i)).join('') || '<div class="empty">ไม่มีรายการในช่วงนี้</div>';
  }
  document.addEventListener('click', (e) => {
    const it = e.target.closest('.item[data-i]'); if (!it) return;
    histOpen = +it.dataset.i;
    const r = history[histOpen]; if (!r) return;
    $('histDetail').innerHTML = (r.thumb ? `<img src="${r.thumb}" alt="รูปที่นับ" style="width:100%;border-radius:12px;margin-bottom:10px">` : '') + recordHtml(r);
    $('histDlg').showModal();
  });
  $('histClose').addEventListener('click', () => $('histDlg').close());
  $('histDel').addEventListener('click', () => {
    $('histDlg').close();
    ask('ลบรายการนี้?', 'ลบแล้วกู้คืนไม่ได้', [
      ['ลบ', 'danger', () => { history.splice(histOpen, 1); store.set('coin.history', history); show(current); }],
      ['ยกเลิก', '', null]
    ]);
  });

  // ---------- settings ----------
  const F = {setName: 'name', setBranch: 'branch', setOnly10: 'only10', setOld2: 'old2', setBg: 'bg', setThr: 'thr', setMinD: 'minD', setSat: 'satMin', setTol: 'tol', setMask: 'showMask'};
  function labels() {
    $('thrVal').textContent = S.autoThr ? S.thr + ' (อัตโนมัติ)' : S.thr;
    $('minDVal').textContent = S.minD; $('satVal').textContent = (+S.satMin).toFixed(2); $('tolVal').textContent = (+S.tol).toFixed(1);
    $('calInfo').textContent = manualScale ? `ตั้งเองไว้: ${manualScale.toFixed(2)} พิกเซล/มม. (ใช้แทนการวัดจากเหรียญ 10 บาท)` : 'อัตโนมัติ: ใช้เหรียญ 10 บาทในรูปเป็นไม้บรรทัด';
  }
  function fillSettings() {
    Object.entries(F).forEach(([id, k]) => { const el = $(id); if (el.type === 'checkbox') el.checked = !!S[k]; else el.value = S[k]; });
    $('setAuto').value = S.autoThr ? '1' : '0';
    labels();
  }
  Object.entries(F).forEach(([id, k]) => {
    const el = $(id);
    el.addEventListener(el.type === 'range' ? 'input' : 'change', () => {
      S[k] = el.type === 'checkbox' ? el.checked : (el.type === 'range' ? +el.value : el.value);
      if (k === 'thr') S.autoThr = false, $('setAuto').value = '0';
      saveSettings(); labels();
    });
  });
  $('setAuto').addEventListener('change', () => { S.autoThr = $('setAuto').value === '1'; saveSettings(); labels(); });
  // changes that need a new detection / classification are applied when the result screen is next shown
  ['setBg', 'setAuto', 'setThr', 'setMinD'].forEach((id) => $(id).addEventListener('change', () => { if (work.width) needDetect = true; }));
  ['setOnly10', 'setOld2', 'setSat', 'setTol', 'setMask'].forEach((id) => $(id).addEventListener('change', () => { if (work.width) needClassify = true; }));
  let needDetect = false, needClassify = false;
  const _show = show;
  show = function (name) {   // re-run detection if settings changed while a photo is open
    _show(name);
    if (name === 'result' && needDetect) { needDetect = needClassify = false; runDetect(); }
    else if (name === 'result' && needClassify) { needClassify = false; reclassify(); }
  };
  $('clearCal').addEventListener('click', () => { manualScale = null; store.set('coin.scale', null); labels(); needClassify = true; toast('ล้างขนาดอ้างอิงแล้ว'); });
  $('clearHist').addEventListener('click', () => ask('ล้างประวัติทั้งหมด?', `ลบ ${history.length} รายการ กู้คืนไม่ได้`, [
    ['ล้างทั้งหมด', 'danger', () => { history = []; store.set('coin.history', history); toast('ล้างประวัติแล้ว'); }],
    ['ยกเลิก', '', null]
  ]));
  $('testBtn').addEventListener('click', makeTestImage);

  // ---------- synthetic test photo ----------
  function makeTestImage() {
    const c = document.createElement('canvas');
    const W = 1200, H = 900, ppm = 7;
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    const bg = g.createRadialGradient(W / 2, H / 2, 100, W / 2, H / 2, 800);
    bg.addColorStop(0, '#1d1e22'); bg.addColorStop(1, '#0f1012');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    const list = ['b10', 'b10', 'b10', 'b5', 'b5', 'b2', 'b2', 'b1', 'b1', 'b1', 's50', 's25'];
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const placed = [];
    list.forEach((id) => {
      const sp = specOf(id), r = sp.mm * ppm / 2;
      for (let t = 0; t < 500; t++) {
        const x = r + 30 + rnd() * (W - 2 * r - 60), y = r + 30 + rnd() * (H - 2 * r - 60);
        if (placed.every((p) => Math.hypot(p.x - x, p.y - y) > p.r + r + 18)) { placed.push({x, y, r, sp}); break; }
      }
    });
    const pal = {silver: ['#e6e9ec', '#9fa5ac'], gold: ['#eec96c', '#b4862a'], copper: ['#d38d58', '#8b4c24']};
    placed.forEach((p, i) => {
      const grad = (c1, c2, rr) => { const gr = g.createRadialGradient(p.x - rr * .3, p.y - rr * .3, rr * .1, p.x, p.y, rr); gr.addColorStop(0, c1); gr.addColorStop(1, c2); return gr; };
      const disk = (rr, fill) => { g.beginPath(); g.arc(p.x, p.y, rr, 0, Math.PI * 2); g.fillStyle = fill; g.fill(); };
      if (p.sp.metal === 'twotone') { disk(p.r, grad(...pal.silver, p.r)); disk(p.r * 0.62, grad(...pal.gold, p.r * 0.62)); }
      else disk(p.r, grad(...pal[p.sp.metal], p.r));
      g.strokeStyle = 'rgba(0,0,0,.25)'; g.lineWidth = 2; g.beginPath(); g.arc(p.x, p.y, p.r * 0.86, 0, Math.PI * 2); g.stroke();
      if (i === 4) { g.beginPath(); g.ellipse(p.x - p.r * .25, p.y - p.r * .3, p.r * .22, p.r * .12, -0.6, 0, Math.PI * 2); g.fillStyle = 'rgba(255,255,255,.95)'; g.fill(); }
    });
    setImage(c);
  }

  // ---------- start ----------
  document.documentElement.lang = 'th';
  show('home');
  // load OpenCV (about 10 MB, once) after the page is up
  const cvScript = document.createElement('script');
  cvScript.async = true;
  cvScript.src = 'https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js';
  cvScript.onload = onCvScript;
  cvScript.onerror = onCvError;
  document.head.appendChild(cvScript);
  return {onCvScript, onCvError, setImage, get coins() { return coins; }, stats, show: (n) => show(n)};
})();
