// Coin vision engine: finds coins in a photo and guesses their type with OpenCV.js.
// No UI code here, so the same file can be reused by the Google Apps Script version (phase 3).
const Vision = (() => {
  const SPECS = [
    {id: 'b10',   name: '10 บาท',       short: '10',  mm: 26,    metal: 'twotone', val: 10,   color: '#F2C14E'},
    {id: 'b5',    name: '5 บาท',        short: '5',   mm: 24,    metal: 'silver',  val: 5,    color: '#7FC8F8'},
    {id: 'b2',    name: '2 บาท',        short: '2',   mm: 21.75, metal: 'gold',    val: 2,    color: '#F59E42'},
    {id: 'b2old', name: '2 บาท (เก่า)', short: '2',   mm: 22,    metal: 'silver',  val: 2,    color: '#E58FE5'},
    {id: 'b1',    name: '1 บาท',        short: '1',   mm: 20,    metal: 'silver',  val: 1,    color: '#FFFFFF'},
    {id: 's50',   name: '50 สต.',       short: '50ส', mm: 18,    metal: 'copper',  val: 0.5,  color: '#B8E986'},
    {id: 's25',   name: '25 สต.',       short: '25ส', mm: 16,    metal: 'copper',  val: 0.25, color: '#9EE6D8'}
  ];
  const METAL_TH = {silver: 'เงิน', gold: 'ทอง', copper: 'ทองแดง', twotone: 'สองสี'};
  let CV = null;

  // ---------- OpenCV loading ----------
  function load() {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        const c = window.cv;
        if (c instanceof Promise) { c.then((m) => { window.cv = m; tick(); }); return; }
        if (c && c.Mat) { CV = c; resolve(); return; }
        if (c && !c._hooked) { c._hooked = true; c.onRuntimeInitialized = tick; }
        if (Date.now() - started > 60000) { reject(new Error('timeout')); return; }
        setTimeout(tick, 150);
      };
      tick();
    });
  }

  // ---------- detection ----------
  // work: canvas with the photo. s: settings {bg, autoThr, thr, minD}
  function detect(work, s) {
    const W = work.width, H = work.height;
    const src = CV.imread(work);
    const gray = new CV.Mat(); CV.cvtColor(src, gray, CV.COLOR_RGBA2GRAY);
    const rgb = new CV.Mat(); CV.cvtColor(src, rgb, CV.COLOR_RGBA2RGB);
    const blur = new CV.Mat();
    if (s.bg === 'color') {
      // distance of every pixel from the mat colour (taken from the middle of the photo), in Lab space
      const lab = new CV.Mat(); CV.cvtColor(rgb, lab, CV.COLOR_RGB2Lab);
      CV.GaussianBlur(lab, lab, new CV.Size(9, 9), 0);
      const d = lab.data, n = W * H;
      const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
      for (let y = Math.floor(H * 0.2); y < H * 0.8; y += 2) {
        for (let x = Math.floor(W * 0.15); x < W * 0.85; x += 2) {
          const i = (y * W + x) * 3; hist[0][d[i]]++; hist[1][d[i + 1]]++; hist[2][d[i + 2]]++;
        }
      }
      const med = hist.map((h) => { let tot = 0; h.forEach((v) => { tot += v; }); let acc = 0; for (let k = 0; k < 256; k++) { acc += h[k]; if (acc >= tot / 2) return k; } return 128; });
      const dist = new CV.Mat(H, W, CV.CV_8UC1); const out = dist.data;
      for (let i = 0; i < n; i++) {
        const dl = (d[i * 3] - med[0]) * 0.35, da = d[i * 3 + 1] - med[1], db = d[i * 3 + 2] - med[2];
        out[i] = Math.min(255, Math.sqrt(dl * dl + da * da + db * db) * 3);
      }
      dist.copyTo(blur); lab.delete(); dist.delete();
    } else {
      // brightness = max(R,G,B) so dark copper coins still stand out from a dark mat
      const hsv = new CV.Mat(); CV.cvtColor(rgb, hsv, CV.COLOR_RGB2HSV);
      const ch = new CV.MatVector(); CV.split(hsv, ch);
      const vch = ch.get(2);
      CV.GaussianBlur(vch, blur, new CV.Size(7, 7), 0);
      [hsv, ch, vch].forEach((m) => m.delete());
    }
    rgb.delete();

    const bin = new CV.Mat();
    const type = s.bg === 'light' ? CV.THRESH_BINARY_INV : CV.THRESH_BINARY;
    let usedThr;
    if (s.autoThr && s.bg === 'color') {
      // Otsu from the middle of the photo only, so a white table around the mat does not skew it
      usedThr = otsuCentral(blur.data, W, H);
      CV.threshold(blur, bin, usedThr, 255, CV.THRESH_BINARY);
    } else {
      usedThr = s.autoThr ? CV.threshold(blur, bin, 0, 255, type + CV.THRESH_OTSU)
                          : CV.threshold(blur, bin, s.thr, 255, type);
    }
    const k = CV.getStructuringElement(CV.MORPH_ELLIPSE, new CV.Size(5, 5));
    CV.morphologyEx(bin, bin, CV.MORPH_OPEN, k);
    CV.morphologyEx(bin, bin, CV.MORPH_CLOSE, k);

    const notGlare = new CV.Mat(); CV.threshold(gray, notGlare, 238, 255, CV.THRESH_BINARY_INV);
    const mask = CV.Mat.zeros(H, W, CV.CV_8UC1);
    const cs = new CV.MatVector(), hier = new CV.Mat();
    CV.findContours(bin, cs, hier, CV.RETR_EXTERNAL, CV.CHAIN_APPROX_NONE);

    const coins = []; const blobs = [];
    const minR = s.minD / 2;
    // 1) keep regions that do not touch the photo edge (table, wall, labels usually do), fill their holes
    const filled = CV.Mat.zeros(H, W, CV.CV_8UC1);
    const multi = [];
    for (let i = 0; i < cs.size(); i++) {
      const c = cs.get(i);
      const b = CV.boundingRect(c);
      const touches = b.x <= 1 || b.y <= 1 || b.x + b.width >= W - 1 || b.y + b.height >= H - 1;
      const mec = CV.minEnclosingCircle(c);
      if (!touches && mec.radius >= minR) {
        CV.drawContours(filled, cs, i, new CV.Scalar(255), -1);
        const area = CV.contourArea(c);
        const per = CV.arcLength(c, true);
        const circ = per > 0 ? 4 * Math.PI * area / (per * per) : 0;
        const fill = area / (Math.PI * mec.radius * mec.radius);
        if (circ > 0.8 && fill > 0.8) {
          const dpx = 2 * Math.sqrt(area / Math.PI);   // a single, separate coin
          coins.push({x: mec.center.x, y: mec.center.y, r: dpx / 2, dpx});
        } else {
          multi.push({x: b.x, y: b.y, w: b.width, h: b.height, area});
        }
      }
      c.delete();
    }
    // 2) split regions where coins touch: every coin centre is a peak of the distance-to-edge map
    if (multi.length) {
      const dt = new CV.Mat(); CV.distanceTransform(filled, dt, CV.DIST_L2, 5);
      const dd = dt.data32F;
      const peaks = [];
      multi.forEach((m) => {
        for (let y = Math.max(1, m.y); y < Math.min(H - 1, m.y + m.h); y++) {
          for (let x = Math.max(1, m.x); x < Math.min(W - 1, m.x + m.w); x++) {
            const v = dd[y * W + x];
            if (v < minR) continue;
            let isMax = true;
            for (let dy = -1; dy <= 1 && isMax; dy++) for (let dx = -1; dx <= 1; dx++) {
              if ((dx || dy) && dd[(y + dy) * W + x + dx] > v) { isMax = false; break; }
            }
            if (isMax) peaks.push({x, y, v});
          }
        }
      });
      peaks.sort((a, b) => b.v - a.v);
      const ref = coins.length ? median(coins.map((c) => c.r)) : (peaks.length ? peaks[0].v : 0);
      const kept = [];
      peaks.forEach((p) => {
        if (p.v < ref * 0.6 || p.v > ref * 1.6) return;
        if (kept.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < Math.max(q.v, p.v) * 1.3)) return;
        kept.push(p);
      });
      kept.forEach((p) => { const r = p.v + 1; coins.push({x: p.x, y: p.y, r, dpx: 2 * r, split: true}); });
      multi.forEach((m) => {
        const n = kept.filter((p) => p.x >= m.x && p.x < m.x + m.w && p.y >= m.y && p.y < m.y + m.h).length;
        if (n) return;
        const D = 2 * ref;
        if (ref && m.w > D * 0.7 && m.w < D * 1.3 && m.h > D * 0.7 && m.h < D * 1.3 && m.area >= Math.PI * ref * ref * 0.55) {
          // coin-sized but only partly seen (dirty coin, shadow): count it, but ask the user to check
          coins.push({x: m.x + m.w / 2, y: m.y + m.h / 2, r: (m.w + m.h) / 4, dpx: (m.w + m.h) / 2, guess: true});
        } else if (!coins.length || m.area <= Math.PI * ref * ref * 8) blobs.push(m);
      });
      dt.delete();
    }
    coins.forEach((c) => {
      c.center = meanIn(src, mask, notGlare, c.x, c.y, c.r * 0.42, 0);
      c.ring = meanIn(src, mask, notGlare, c.x, c.y, c.r * 0.88, c.r * 0.68);
    });
    coins.sort((a, b) => (Math.round(a.y / 60) - Math.round(b.y / 60)) || (a.x - b.x));
    filled.delete();

    const rgba = new CV.Mat(); CV.cvtColor(bin, rgba, CV.COLOR_GRAY2RGBA);
    const maskImg = new ImageData(new Uint8ClampedArray(rgba.data), W, H);
    [src, gray, blur, bin, k, notGlare, mask, cs, hier, rgba].forEach((m) => m.delete());
    return {coins, blobs, mask: maskImg, thr: Math.round(usedThr)};
  }

  function otsuCentral(d, W, H) {
    const h = new Float64Array(256); let n = 0;
    for (let y = Math.floor(H * 0.2); y < H * 0.8; y += 2) {
      for (let x = Math.floor(W * 0.15); x < W * 0.85; x += 2) { h[d[y * W + x]]++; n++; }
    }
    let sum = 0; for (let i = 0; i < 256; i++) sum += i * h[i];
    let sB = 0, wB = 0, best = 0, thr = 60;
    for (let t = 0; t < 256; t++) {
      wB += h[t]; if (!wB) continue;
      const wF = n - wB; if (!wF) break;
      sB += t * h[t];
      const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) * (mB - mF);
      if (v > best) { best = v; thr = t; }
    }
    return thr;
  }
  function meanIn(src, mask, notGlare, x, y, rOut, rIn) {
    mask.setTo(new CV.Scalar(0));
    const p = new CV.Point(Math.round(x), Math.round(y));
    CV.circle(mask, p, Math.max(1, Math.round(rOut)), new CV.Scalar(255), -1);
    if (rIn > 0) CV.circle(mask, p, Math.round(rIn), new CV.Scalar(0), -1);
    CV.bitwise_and(mask, notGlare, mask);
    const m = CV.mean(src, mask);
    return [m[0], m[1], m[2]];
  }

  // ---------- classification ----------
  function rgb2hsv([r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let h = 0;
    if (d > 0) {
      if (mx === r) h = 60 * (((g - b) / d) % 6);
      else if (mx === g) h = 60 * ((b - r) / d + 2);
      else h = 60 * ((r - g) / d + 4);
    }
    if (h < 0) h += 360;
    return {h, s: mx ? d / mx : 0, v: mx};
  }
  function rgb2lab([r, g, b]) {
    const f = (v) => { v /= 255; return v > 0.04045 ? Math.pow((v + 0.055) / 1.055, 2.4) : v / 12.92; };
    r = f(r); g = f(g); b = f(b);
    let X = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047, Y = r * 0.2126 + g * 0.7152 + b * 0.0722, Z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
    const h = (t) => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
    X = h(X); Y = h(Y); Z = h(Z);
    return [116 * Y - 16, 500 * (X - Y), 200 * (Y - Z)];
  }
  function colorKind(rgb, satMin) {
    const c = rgb2hsv(rgb);
    if (c.s < satMin) return 'silver';
    if (c.h < 32 || c.h > 330) return 'copper';
    if (c.h < 100) return 'gold';
    return 'silver';
  }
  function median(a) { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }

  // s: settings {only10, old2, satMin, tol}. Sets spec/sure/mm on every coin; returns the scale used.
  function classify(coins, s, manualScale) {
    coins.forEach((c) => {
      if (!c.center) { c.metal = null; return; }   // coin added by hand
      const kc = colorKind(c.center, s.satMin), kr = colorKind(c.ring, s.satMin);
      c.kc = kc; c.kr = kr;
      // two-tone (10 baht): centre clearly more yellow than the ring, judged relatively so tinted light still works
      const lc = rgb2lab(c.center), lr = rgb2lab(c.ring);
      c.yellowDiff = lc[2] - lr[2];
      const twotone = c.yellowDiff >= 8;
      c.metal = twotone ? 'twotone' : kc;
      if (twotone) { c.kc = 'gold'; c.kr = 'silver'; }
    });
    const tt = coins.filter((c) => c.metal === 'twotone' && !c.guess);
    const auto = tt.length ? median(tt.map((c) => c.dpx)) / 26 : null;
    let scale = null, scaleSrc = '';
    if (manualScale) { scale = manualScale; scaleSrc = 'manual'; }
    else if (auto) { scale = auto; scaleSrc = 'auto'; }

    // local scale from the nearest 10-baht coins: corrects for a phone held at an angle
    coins.forEach((c) => {
      if (manualScale || !tt.length) { c.scale = scale; return; }
      const near = tt.map((t) => ({d: Math.hypot(t.x - c.x, t.y - c.y), s: t.dpx / 26}))
        .sort((a, b) => a.d - b.d).slice(0, 6);
      c.scale = median(near.map((n) => n.s));
    });

    const pool = SPECS.filter((p) => s.old2 || p.id !== 'b2old');
    coins.forEach((c) => {
      c.mm = c.scale ? c.dpx / c.scale : null;
      if (c.manual) { c.spec = SPECS.find((p) => p.id === c.manual); c.sure = true; return; }
      if (s.only10) {
        c.spec = SPECS[0];
        c.sure = !c.guess && (!c.mm || Math.abs(c.mm - 26) <= 2.5);
        return;
      }
      if (c.metal === 'twotone' && (!c.mm || Math.abs(c.mm - 26) <= 2.5)) { c.spec = SPECS[0]; c.sure = !c.guess; return; }
      if (!c.mm) { c.spec = null; c.sure = false; return; }
      const same = pool.filter((p) => p.metal === c.metal || (p.id === 'b10' && (c.metal === 'silver' || c.metal === 'gold')));
      const cands = (same.length ? same : pool).slice().sort((a, b) => Math.abs(c.mm - a.mm) - Math.abs(c.mm - b.mm));
      const d1 = Math.abs(c.mm - cands[0].mm);
      const d2 = cands[1] ? Math.abs(c.mm - cands[1].mm) : 99;
      c.spec = cands[0];
      c.sure = !c.guess && d1 <= s.tol && (d2 - d1) >= 0.4 && cands[0].metal === c.metal;
    });
    return {scale, scaleSrc};
  }

  return {SPECS, METAL_TH, load, detect, classify, median, isReady: () => !!CV};
})();
