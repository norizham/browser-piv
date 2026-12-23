/* User interface: files, settings, analysis queue, viewer and export. */
'use strict';
{
  const $ = id => document.getElementById(id);
  const num = id => { const v = parseFloat($(id).value); return isFinite(v) ? v : null; };
  const canvas = $('canvas'), g = canvas.getContext('2d');

  /* Quantities: name, field, SI unit, unit without calibration, signed scale. */
  const Q = {
    speed: ['Speed', 'm/s', 'px/frame', false],
    vorticity: ['Vorticity', '1/s', '1/frame', true],
    u: ['Velocity u', 'm/s', 'px/frame', true],
    v: ['Velocity v', 'm/s', 'px/frame', true],
    divergence: ['Divergence', '1/s', '1/frame', true],
    shear: ['Shear rate', '1/s', '1/frame', false],
    strain: ['Strain rate', '1/s', '1/frame', true],
    q: ['Q criterion', '1/s²', '1/frame²', true],
    angle: ['Flow direction', '°', '°', true],
    corr: ['Correlation coefficient', '', '', false]
  };
  $('quantity').append(new Option('Image only', ''), ...Object.entries(Q).map(([k, q]) => new Option(q[0], k)));
  $('quantity').value = 'speed';
  for (let p = 1; p <= 4; p++) {
    if (p > 1) $('w' + p).append(new Option('Off', '0'));
    for (const s of [256, 128, 64, 32, 16, 8]) if (p > 1 || s > 8) $('w' + p).append(new Option(s, s));
    $('w' + p).value = [64, 32, 16, 0][p - 1];
  }

  const S = {
    frames: [], get: null, size: null, pair: 0, raw: [], valid: new Map(), deleted: new Map(),
    masks: [], roi: null, origin: null, line: null, scaleLine: null,
    view: { s: 1, x: 0, y: 0, fit: true }, tool: null, draft: [], hover: null, busy: null, background: null, epoch: 0
  };

  /* ---------- Settings ---------- */

  const saved = [...$('steps').elements, $('quantity'), $('vectors'), $('every'), $('vScale'), $('cMin'), $('cMax'), $('opacity')]
    .filter(e => e.id && /INPUT|SELECT/.test(e.tagName) && e.type !== 'file' && e.id !== 'example');
  const KEY = 'browser-piv-settings';
  const readSettings = () => ({
    version: 1, fields: Object.fromEntries(saved.map(e => [e.id, e.type === 'checkbox' ? e.checked : e.value])),
    roi: S.roi, masks: S.masks, origin: S.origin
  });
  function applyFields(fields) {
    for (const e of saved) {
      const v = fields && fields[e.id];
      if (e.type === 'checkbox') { if (typeof v === 'boolean') e.checked = v; }
      else if (typeof v === 'string') { const old = e.value; e.value = v; if (e.tagName === 'SELECT' && e.value !== v) e.value = old; }
    }
  }
  // Calibration belongs to one experiment, so it is not carried over to the next visit
  const perExperiment = new Set(['refPx', 'refMm', 'dt', 'uMin', 'uMax', 'vMin', 'vMax', 'useLimits', 'cMin', 'cMax']);
  const remember = () => {
    try { const f = readSettings().fields; for (const k of perExperiment) delete f[k]; localStorage.setItem(KEY, JSON.stringify(f)); } catch { /* storage unavailable */ }
  };
  try { applyFields(JSON.parse(localStorage.getItem(KEY) || 'null')); } catch { /* keep defaults */ }

  const clampInt = (id, lo, hi, def) => { const v = num(id); return v === null ? def : Math.min(hi, Math.max(lo, Math.round(v))); };
  const preSettings = () => ({
    roi: S.roi, stretch: $('stretch').checked, cap: $('cap').checked,
    clahe: $('clahe').checked, claheSize: clampInt('claheSize', 8, 512, 64),
    highpass: $('highpass').checked, highpassSize: clampInt('highpassSize', 3, 101, 15),
    denoise: $('denoise').checked, denoiseSize: clampInt('denoiseSize', 3, 15, 3)
  });
  function windowList() {
    const l = [];
    for (let p = 1; p <= 4; p++) { const s = +$('w' + p).value; if (!s) break; l.push(s); }
    return l;
  }
  const pivSettings = () => ({
    windows: windowList(), roi: S.roi, subpixel: $('subpixel').value, deform: $('deform').value,
    linearCorrelation: $('linearCorrelation').checked, repeatLastPass: $('repeatLastPass').checked, noAutocorrelation: $('noAutocorrelation').checked
  });
  function calibration() {
    const px = num('refPx'), mm = num('refMm'), dt = num('dt');
    const on = px > 0 && mm > 0 && dt > 0;
    return { on, scale: on ? mm / 1000 / px : 1, dt: on ? dt / 1000 : 1, yUp: $('yAxis').value === 'up', height: S.size ? S.size.h : 1, origin: S.origin };
  }
  const unit = k => Q[k][calibration().on ? 1 : 2];
  function validationSettings(pair) {
    const c = calibration(), k = c.scale / c.dt, o = {
      medianThreshold: $('useMedian').checked ? num('median') || 0 : 0, stdThreshold: $('useStd').checked ? num('std') || 0 : 0,
      minCorrelation: $('useCorr').checked ? num('minCorr') || 0 : 0, secondPeak: $('secondPeak').checked,
      interpolate: $('interpolate').checked, smooth: $('useSmooth').checked ? num('smooth') || 0 : 0, manual: S.deleted.get(pair) || []
    };
    if ($('useLimits').checked) {
      const lim = (id, inf) => { const v = num(id); return v === null ? inf : v / k; };
      let v0 = lim('vMin', -Infinity), v1 = lim('vMax', Infinity);
      if (c.yUp) [v0, v1] = [-v1, -v0];
      o.limits = [lim('uMin', -Infinity), lim('uMax', Infinity), v0, v1];
    }
    return o;
  }

  /* ---------- Messages ---------- */

  function say(text, error) { $('msg').textContent = text || ''; $('msg').classList.toggle('error', !!error); }
  const fail = e => { console.error(e); say(e.message || String(e), true); };

  /* ---------- Images ---------- */

  const pairCount = () => $('sequence').value === 'series' ? Math.max(0, S.frames.length - 1) : S.frames.length >> 1;
  const frameIndex = (p, k) => ($('sequence').value === 'series' ? p : 2 * p) + k;

  async function openFrames(frames, { keep } = {}) {
    if (!frames.length) throw new Error('No supported image was found in the selection.');
    if (frames.length < 2) throw new Error('At least two images are needed for one pair.');
    stop();
    const get = Images.cached(frames), first = await get(0);
    S.epoch++;
    S.frames = frames; S.get = get; S.size = { w: first.w, h: first.h };
    if (!keep) { S.roi = S.origin = S.line = S.scaleLine = null; S.masks = []; for (const id of ['refPx', 'refMm', 'dt', 'cMin', 'cMax']) $(id).value = ''; }
    S.view.fit = true;
    resetResults();
    say('');
  }
  function resetResults() {
    stop();
    S.epoch++;
    S.raw = []; S.valid.clear(); S.deleted.clear(); S.background = null; S.pair = 0;
    $('mean').checked = false;
    refresh();
  }
  async function meanBackground() {
    if (S.background) return S.background;
    const b = [0, 1].map(() => new Float32Array(S.size.w * S.size.h)), n = pairCount();
    for (let k = 0; k < 2; k++) for (let p = 0; p < n; p++) {
      const { data } = await S.get(frameIndex(p, k));
      for (let i = 0; i < data.length; i++) b[k][i] += data[i] / n;
    }
    return S.background = b;
  }
  function maskArray() {
    if (!S.masks.length) return null;
    const { w, h } = S.size, c = Object.assign(document.createElement('canvas'), { width: w, height: h }), q = c.getContext('2d');
    for (const m of S.masks) { q.beginPath(); m.forEach(([x, y]) => q.lineTo(x + 0.5, y + 0.5)); q.fill(); }
    const p = q.getImageData(0, 0, w, h).data, o = new Uint8Array(w * h);
    for (let i = 0; i < o.length; i++) o[i] = p[4 * i + 3] > 127 ? 1 : 0;
    return o;
  }

  const examples = {
    karman: () => Images.fromUrls([1, 2, 3, 4].map(i => 'examples/karman_0' + i + '.png')),
    vortex: () => {
      const r0 = 70, peak = 5, w = 640, h = 480;
      const flow = (x, y) => { // Lamb-Oseen vortex, 5 px/frame at a radius of 70 px, counterclockwise
        const dx = x - w / 2, dy = y - h / 2, r = Math.hypot(dx, dy) || 1e-9, a = 1.25643;
        const t = peak * (1 + 1 / (2 * a)) * (r0 / r) * (1 - Math.exp(-a * r * r / (r0 * r0)));
        return [t * dy / r, -t * dx / r];
      };
      const s = PIV.synthetic({ w, h, flow, noise: 0.03, seed: 7 });
      return Images.fromMemory([['synthetic_a', s.a], ['synthetic_b', s.b]]);
    }
  };

  /* ---------- Analysis queue ---------- */

  let pool = [];
  function stop() {
    pool.forEach(w => w.terminate()); pool = [];
    S.busy = null;
    setBusy();
  }
  function setBusy() {
    const b = !!S.busy, n = pairCount();
    $('runOne').hidden = b || n < 2; $('runAll').hidden = b; $('stop').hidden = !b;
    $('runAll').textContent = n > 1 ? 'Analyze all ' + n + ' pairs' : 'Analyze';
    $('runOne').disabled = $('runAll').disabled = !n;
    const f = b ? S.busy.fraction() : 0;
    $('bar').firstElementChild.style.width = 100 * f + '%';
    $('bar').setAttribute('aria-valuenow', Math.round(100 * f));
  }

  async function run(pairs) {
    if (S.busy) return;
    const piv = pivSettings(), pre = preSettings(), mask = maskArray(), epoch = S.epoch;
    const part = new Map(pairs.map(p => [p, 0])), t0 = performance.now();
    const token = S.busy = { fraction: () => [...part.values()].reduce((a, b) => a + b, 0) / part.size };
    setBusy(); say('');
    try {
      const bg = $('background').checked ? await meanBackground() : null;
      const count = Math.min(pairs.length, Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)));
      const todo = pairs.slice();
      const one = async (worker, p) => {
        const [a, b] = await Promise.all([S.get(frameIndex(p, 0)), S.get(frameIndex(p, 1))]);
        if (S.busy !== token) return;
        if (a.w !== S.size.w || a.h !== S.size.h || b.w !== a.w || b.h !== a.h) throw new Error('The images of pair ' + (p + 1) + ' differ in size from the first image.');
        const enhance = k => ({ ...pre, background: bg && bg[k] });
        let r;
        if (worker) {
          r = await new Promise((ok, no) => {
            worker.onmessage = e => {
              if (e.data.error) no(new Error(e.data.error));
              else if (e.data.result) ok(e.data.result);
              else { part.set(p, e.data.progress); if (S.busy === token) setBusy(); }
            };
            worker.onerror = e => no(new Error(e.message || 'The analysis stopped unexpectedly.'));
            worker.postMessage({ a, b, mask, pre: enhance(0), preB: enhance(1), piv });
          });
        } else {
          await new Promise(q => setTimeout(q, 20));
          r = PIV.analyze(PIV.preprocess(a, enhance(0)), PIV.preprocess(b, enhance(1)), mask, piv);
        }
        if (S.busy !== token || S.epoch !== epoch) return;
        part.set(p, 1);
        S.raw[p] = r; S.valid.delete(p); S.deleted.delete(p);
        setBusy();
        if (p === S.pair) refresh();
      };
      await Promise.all(Array.from({ length: count }, async () => {
        let w = null;
        try { w = new Worker('js/piv-worker.js'); pool.push(w); } catch { /* pages opened from disk run without workers */ }
        while (todo.length && S.busy === token) await one(w, todo.shift());
      }));
      if (S.busy !== token) return;
      stop();
      const r = S.raw[S.pair], bad = r && r.firstPassRejected > 0.33;
      say(bad
        ? 'The first pass rejected ' + Math.round(100 * r.firstPassRejected) + ' % of the vectors. A larger first window, a shorter time step or denser seeding is recommended.'
        : 'Finished ' + pairs.length + (pairs.length > 1 ? ' pairs' : ' pair') + ' in ' + ((performance.now() - t0) / 1000).toFixed(1) + ' s.');
      refresh();
    } catch (e) {
      if (S.busy === token) { stop(); fail(e); }
    }
  }

  /* ---------- Results ---------- */

  function field(p) {
    if (!S.raw[p]) return null;
    let f = S.valid.get(p);
    if (!f) S.valid.set(p, f = PIV.validateField(S.raw[p], validationSettings(p)));
    return f;
  }
  function donePairs() {
    const ref = S.raw.find(Boolean);
    return S.raw.map((r, i) => r && r.w === ref.w && r.h === ref.h && r.window === ref.window ? i : -1).filter(i => i >= 0);
  }
  let shown = null; // derived quantities of the current view
  function update() {
    const list = donePairs();
    $('mean').disabled = list.length < 2;
    if (list.length < 2) $('mean').checked = false;
    const f = $('mean').checked ? PIV.average(list.map(field)) : field(S.pair);
    shown = f && Object.assign(PIV.derive(f, calibration()), { px: f.x, py: f.y, pu: f.u, pv: f.v });
  }
  let queued = false;
  function refresh() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(async () => { queued = false; try { update(); texts(); await loadBackdrop(); draw(); charts(); } catch (e) { fail(e); } });
  }

  const fmt = v => v === null || v !== v ? '–' : v === 0 ? '0' : Math.abs(v) >= 1e5 || Math.abs(v) < 1e-3 ? v.toExponential(2) : String(+v.toPrecision(4));

  function texts() {
    const n = pairCount();
    $('pair').max = Math.max(0, n - 1); $('pair').value = S.pair; $('pair').disabled = n < 2 || $('mean').checked;
    $('pairText').textContent = $('mean').checked ? 'Average of ' + donePairs().length + ' pairs' : n ? 'Pair ' + (S.pair + 1) + ' of ' + n : 'No pair';
    const l = windowList(), c = calibration();
    $('stepText').textContent = 'Vector spacing: ' + l[l.length - 1] / 2 + ' px (50 % overlap).';
    $('roiText').textContent = S.roi ? 'Region: ' + S.roi[2] + ' x ' + S.roi[3] + ' px at (' + S.roi[0] + ', ' + S.roi[1] + ').' : 'The full image is analyzed.';
    $('calText').textContent = c.on ? 'Scale: ' + fmt(c.scale * 1e6) + ' µm/px. One px/frame equals ' + fmt(c.scale / c.dt) + ' m/s.' : 'Results are in pixels per frame until distance and time step are given.';
    $('limText').textContent = 'Minimum and maximum of u and v (' + unit('u') + ')';
    $('maskUndo').disabled = !S.masks.length; $('roiClear').disabled = !S.roi; $('originClear').disabled = !S.origin;
    $('deleteUndo').disabled = !(S.deleted.get(S.pair) || []).length;
    for (const id of ['saveCsv', 'savePng']) $(id).disabled = !shown;
    $('saveAll').disabled = !S.raw.some(Boolean);
    $('saveProfile').disabled = !(shown && S.line);
    setBusy();
  }

  /* ---------- Viewer ---------- */

  let backdrop = null, backdropKey = '';
  async function loadBackdrop() {
    if (!S.frames.length) return;
    const i = frameIndex(S.pair, +$('frameAB').value), pre = $('showPre').checked ? preSettings() : null;
    const key = S.epoch + '|' + i + '|' + JSON.stringify(pre) + $('background').checked;
    if (key === backdropKey) return;
    backdropKey = key;
    let img = await S.get(i);
    if (pre) {
      const bg = $('background').checked ? (await meanBackground())[+$('frameAB').value] : null;
      img = PIV.preprocess(img, { ...pre, background: bg });
    }
    if (backdropKey !== key) return;
    const c = document.createElement('canvas'); c.width = img.w; c.height = img.h;
    const q = c.getContext('2d'), d = q.createImageData(img.w, img.h), gain = 255 / Math.max(0.02, PIV.percentile(img.data.length > 4e5 ? img.data.filter((_, k) => k % 7 === 0) : img.data, 0.998));
    for (let k = 0; k < img.data.length; k++) { const v = img.data[k] * gain; d.data[4 * k] = d.data[4 * k + 1] = d.data[4 * k + 2] = v; d.data[4 * k + 3] = 255; }
    q.putImageData(d, 0, 0);
    backdrop = c;
  }

  const stops = {
    seq: ['#440154', '#472d7b', '#3b528b', '#2c728e', '#21918c', '#28ae80', '#5ec962', '#addc30', '#fde725'],
    div: ['#053061', '#2166ac', '#4393c3', '#92c5de', '#f7f7f7', '#f4a582', '#d6604d', '#b2182b', '#67001f'],
    cyc: ['#6e40aa', '#4c6edb', '#1ac7c2', '#40f373', '#aff05b', '#ff8c38', '#fe4b83', '#be3caf', '#6e40aa']
  };
  const lut = Object.fromEntries(Object.entries(stops).map(([k, s]) => {
    const c = s.map(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)));
    return [k, Array.from({ length: 256 }, (_, i) => { const t = i / 255 * 8, j = Math.min(7, Math.floor(t)); return c[j].map((a, q) => Math.round(a + (c[j + 1][q] - a) * (t - j))); })];
  }));
  const mapOf = k => lut[k === 'angle' ? 'cyc' : Q[k][3] ? 'div' : 'seq'];

  function range(k) {
    let lo = num('cMin'), hi = num('cMax');
    if (k === 'angle') return [-180, 180];
    if (lo === null || hi === null) {
      const a = PIV.percentile(shown[k], 0.005), b = PIV.percentile(shown[k], 0.995);
      if (Q[k][3]) { const m = Math.max(Math.abs(a), Math.abs(b)) || 1; lo ??= -m; hi ??= m; } else { lo ??= k === 'corr' ? Math.min(0, a) : 0; hi ??= b || 1; }
    }
    return hi > lo ? [lo, hi] : [lo, lo + 1];
  }

  /* Draws the scene. t: { s, x, y } maps image pixels to device-independent canvas pixels. */
  function scene(c, t, px) {
    const X = x => x * t.s + t.x, Y = y => y * t.s + t.y, { w, h } = S.size, k = $('quantity').value;
    c.imageSmoothingEnabled = t.s < 3;
    if (backdrop) c.drawImage(backdrop, t.x, t.y, w * t.s, h * t.s);
    if (shown && k) {
      const [lo, hi] = range(k), m = mapOf(k), f = shown[k], o = document.createElement('canvas');
      o.width = shown.w; o.height = shown.h;
      const q = o.getContext('2d'), d = q.createImageData(shown.w, shown.h);
      for (let i = 0; i < f.length; i++) if (f[i] === f[i] && shown.type[i]) {
        const p = m[Math.max(0, Math.min(255, Math.round((f[i] - lo) / (hi - lo) * 255)))];
        d.data[4 * i] = p[0]; d.data[4 * i + 1] = p[1]; d.data[4 * i + 2] = p[2]; d.data[4 * i + 3] = 255;
      }
      q.putImageData(d, 0, 0);
      const step = shown.w > 1 ? shown.px[1] - shown.px[0] : 16;
      c.globalAlpha = Math.min(100, Math.max(0, num('opacity') ?? 85)) / 100;
      c.imageSmoothingEnabled = k !== 'angle';
      c.drawImage(o, X(shown.px[0] - step / 2 + 0.5), Y(shown.py[0] - step / 2 + 0.5), shown.w * step * t.s, shown.h * step * t.s);
      c.globalAlpha = 1;
    }
    if (shown && $('vectors').checked) {
      const step = shown.w > 1 ? shown.px[1] - shown.px[0] : 16;
      const every = num('every') || Math.max(1, Math.ceil(13 * px / (step * t.s)));
      const ref = PIV.percentile(Float64Array.from(shown.pu, (u, i) => Math.hypot(u, shown.pv[i])), 0.95) || 1;
      const len = every * step * t.s / ref * 0.95 * (num('vScale') || 1);
      for (const [types, color] of [[[1, 3], k ? '#ffffff' : '#00e05a'], [[2], '#ff9d2e']]) {
        c.beginPath();
        for (let y = every >> 1; y < shown.h; y += every) for (let x = every >> 1; x < shown.w; x += every) {
          const i = y * shown.w + x, u = shown.pu[i] * len, v = shown.pv[i] * len;
          if (u !== u || !types.includes(shown.type[i])) continue;
          const x0 = X(shown.px[x] + 0.5), y0 = Y(shown.py[y] + 0.5), L = Math.hypot(u, v), a = Math.atan2(v, u), hd = Math.min(L * 0.4, 5 * px);
          c.moveTo(x0, y0); c.lineTo(x0 + u, y0 + v);
          if (L > 2 * px) for (const e of [2.6, -2.6]) { c.moveTo(x0 + u, y0 + v); c.lineTo(x0 + u + hd * Math.cos(a + e), y0 + v + hd * Math.sin(a + e)); }
        }
        c.strokeStyle = color; c.lineWidth = 1.1 * px; c.stroke();
      }
    }
    const path = (pts, close) => { c.beginPath(); pts.forEach(p => c.lineTo(X(p[0] + 0.5), Y(p[1] + 0.5))); if (close) c.closePath(); };
    for (const m of S.masks) { path(m, true); c.fillStyle = '#c8202099'; c.fill(); }
    if (S.line) { path(S.line); c.strokeStyle = '#000'; c.lineWidth = 5 * px; c.stroke(); c.strokeStyle = '#ffe14d'; c.lineWidth = 2.5 * px; c.stroke(); }
    return { X, Y, path };
  }
  function colorbar(c, x, y, w, h, px, ink) {
    const k = $('quantity').value;
    if (!shown || !k) return;
    const [lo, hi] = range(k), m = mapOf(k);
    for (let i = 0; i < 256; i++) { c.fillStyle = 'rgb(' + m[i] + ')'; c.fillRect(x, y + h * (1 - (i + 1) / 256), w, h / 256 + 1); }
    c.strokeStyle = ink; c.lineWidth = px; c.strokeRect(x, y, w, h);
    c.fillStyle = ink; c.font = 13 * px + 'px Inter, system-ui, sans-serif'; c.textBaseline = 'middle'; c.textAlign = 'left';
    for (let i = 0; i <= 4; i++) c.fillText(fmt(lo + (hi - lo) * i / 4), x + w + 6 * px, y + h * (1 - i / 4));
  }
  const barTitle = () => { const k = $('quantity').value; return k ? Q[k][0] + (unit(k) ? ' (' + unit(k) + ')' : '') : ''; };

  function draw() {
    const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    if (!r.width) return;
    if (canvas.width !== Math.round(r.width * dpr) || canvas.height !== Math.round(r.height * dpr)) { canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#050806'; g.fillRect(0, 0, r.width, r.height);
    if (!S.size) return;
    const bar = shown && $('quantity').value ? 96 : 0, v = S.view;
    if (v.fit) { v.s = Math.min((r.width - bar) / S.size.w, r.height / S.size.h); v.x = (r.width - bar - S.size.w * v.s) / 2; v.y = (r.height - S.size.h * v.s) / 2; }
    g.save(); g.beginPath(); g.rect(0, 0, r.width - bar, r.height); g.clip();
    const { X, Y, path } = scene(g, v, 1);
    if (S.roi) { g.strokeStyle = '#4db8ff'; g.lineWidth = 2; g.strokeRect(X(S.roi[0]), Y(S.roi[1]), S.roi[2] * v.s, S.roi[3] * v.s); }
    if (S.scaleLine) { path(S.scaleLine); g.strokeStyle = '#4db8ff'; g.lineWidth = 2; g.stroke(); }
    if (S.origin) { const x = X(S.origin[0] + 0.5), y = Y(S.origin[1] + 0.5); g.strokeStyle = '#4db8ff'; g.lineWidth = 2; g.beginPath(); g.moveTo(x - 9, y); g.lineTo(x + 9, y); g.moveTo(x, y - 9); g.lineTo(x, y + 9); g.stroke(); }
    if (S.draft.length) {
      const pts = S.hover ? [...S.draft, S.hover] : S.draft;
      g.strokeStyle = '#ffe14d'; g.lineWidth = 2;
      if (S.tool === 'roi' && pts.length > 1) { const [a, b] = [pts[0], pts[pts.length - 1]]; g.strokeRect(X(Math.min(a[0], b[0])), Y(Math.min(a[1], b[1])), Math.abs(a[0] - b[0]) * v.s, Math.abs(a[1] - b[1]) * v.s); }
      else { path(pts); g.stroke(); g.fillStyle = '#ffe14d'; for (const p of S.draft) g.fillRect(X(p[0] + 0.5) - 3, Y(p[1] + 0.5) - 3, 6, 6); }
    }
    g.restore();
    if (bar) colorbar(g, r.width - 84, 24, 16, r.height - 48, 1, '#dfeee5');
  }

  /* ---------- Drawing tools ---------- */

  const hints = {
    roi: 'Drag a rectangle around the region to analyze.', mask: 'Click the corners of the polygon, then select Finish.',
    scale: 'Drag along a known distance in the image.', profile: 'Drag a line across the velocity field.',
    origin: 'Click the position of the coordinate origin.', delete: 'Click vectors to delete them.'
  };
  function setTool(t) {
    S.tool = S.tool === t ? null : t; S.draft = []; S.hover = null;
    document.querySelectorAll('[data-tool]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tool === S.tool));
    $('stage').classList.toggle('draw', !!S.tool);
    $('hint').hidden = !S.tool; $('hintDone').hidden = S.tool !== 'mask' && S.tool !== 'delete';
    if (S.tool) { $('hint').firstElementChild.textContent = hints[S.tool]; say(''); }
    draw();
  }
  function finishTool() {
    const d = S.draft, t = S.tool, inX = v => Math.max(0, Math.min(S.size.w, Math.round(v))), inY = v => Math.max(0, Math.min(S.size.h, Math.round(v)));
    if (t === 'mask' && d.length > 2) S.masks.push(d.map(p => p.map(q => +q.toFixed(1))));
    if (d.length > 1) {
      const [a, b] = [d[0], d[d.length - 1]], L = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (t === 'roi') {
        const x = inX(Math.min(a[0], b[0])), y = inY(Math.min(a[1], b[1])), w = inX(Math.max(a[0], b[0])) - x, h = inY(Math.max(a[1], b[1])) - y;
        if (Math.min(w, h) < windowList()[0]) { setTool(t); return say('The region must be at least as large as the first window (' + windowList()[0] + ' px).', true); }
        S.roi = [x, y, w, h];
      }
      if (t === 'scale' && L > 2) { S.scaleLine = [a, b]; $('refPx').value = +L.toFixed(2); S.valid.clear(); }
      if (t === 'profile' && L > 2) S.line = [a, b];
    }
    setTool(t);
    if ((t === 'roi' || t === 'mask') && S.raw.some(Boolean)) say('Select Analyze to apply the new region or mask.');
    refresh();
  }
  const at = e => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left - S.view.x) / S.view.s - 0.5, (e.clientY - r.top - S.view.y) / S.view.s - 0.5]; };
  let drag = null;
  canvas.addEventListener('pointerdown', e => {
    if (!S.size || e.button) return;
    const p = at(e);
    if (!S.tool) { if (e.pointerType === 'touch' && S.view.fit) return; drag = { x: e.clientX, y: e.clientY, vx: S.view.x, vy: S.view.y }; canvas.setPointerCapture(e.pointerId); return; }
    if (S.tool === 'mask') { S.draft.push(p); draw(); return; }
    if (S.tool === 'origin') { S.origin = p.map(q => +q.toFixed(1)); setTool('origin'); return refresh(); }
    if (S.tool === 'delete') {
      if (!shown || $('mean').checked) return say('Select a single analyzed pair before deleting vectors.', true);
      const i = nearest(p);
      if (i >= 0 && shown.type[i]) { const l = S.deleted.get(S.pair) || []; if (!l.includes(i)) l.push(i); S.deleted.set(S.pair, l); S.valid.delete(S.pair); refresh(); }
      return;
    }
    canvas.setPointerCapture(e.pointerId); drag = { draw: true }; S.draft = [p];
  });
  canvas.addEventListener('pointermove', e => {
    if (!S.size) return;
    const p = at(e);
    if (drag && drag.draw) { S.draft = [S.draft[0], p]; draw(); }
    else if (drag) { S.view.fit = false; S.view.x = drag.vx + e.clientX - drag.x; S.view.y = drag.vy + e.clientY - drag.y; draw(); }
    else if (S.tool === 'mask' && S.draft.length) { S.hover = p; draw(); }
    probe(p);
  });
  canvas.addEventListener('pointerup', () => { const d = drag; drag = null; if (d && d.draw) finishTool(); });
  canvas.addEventListener('pointercancel', () => { drag = null; S.draft = []; draw(); });
  canvas.addEventListener('pointerleave', () => { $('probe').textContent = ''; });
  canvas.addEventListener('dblclick', () => { if (S.tool === 'mask') finishTool(); });
  addEventListener('keydown', e => { if (S.tool && e.key === 'Escape') setTool(S.tool); if (S.tool === 'mask' && e.key === 'Enter' && e.target === canvas) finishTool(); });
  function zoom(f, cx, cy) {
    const r = canvas.getBoundingClientRect(), v = S.view; cx ??= r.width / 2; cy ??= r.height / 2;
    const s = Math.min(40, Math.max(0.05, v.s * f)); v.x = cx - (cx - v.x) * s / v.s; v.y = cy - (cy - v.y) * s / v.s; v.s = s; v.fit = false; draw();
  }
  canvas.addEventListener('wheel', e => { if (!S.size || !(e.ctrlKey || document.activeElement === canvas || !S.view.fit)) return; e.preventDefault(); const r = canvas.getBoundingClientRect(); zoom(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  $('zoomIn').onclick = () => zoom(1.4); $('zoomOut').onclick = () => zoom(1 / 1.4); $('zoomFit').onclick = () => { S.view.fit = true; draw(); };

  function nearest(p) {
    if (!shown || shown.w < 2 || shown.h < 2) return -1;
    const st = shown.px[1] - shown.px[0], x = Math.round((p[0] - shown.px[0]) / st), y = Math.round((p[1] - shown.py[0]) / st);
    return x < 0 || y < 0 || x >= shown.w || y >= shown.h ? -1 : y * shown.w + x;
  }
  function probe(p) {
    const i = nearest(p);
    if (i < 0) { $('probe').textContent = ''; return; }
    const w = shown.w, c = calibration(), k = $('quantity').value, L = c.on ? [1000, 'mm'] : [1, 'px'];
    const t = ['x ' + fmt(shown.x[i % w] * L[0]) + ' ' + L[1], 'y ' + fmt(shown.y[(i / w) | 0] * L[0]) + ' ' + L[1], 'u ' + fmt(shown.u[i]), 'v ' + fmt(shown.v[i]) + ' ' + unit('v')];
    if (k && k !== 'u' && k !== 'v') t.push(Q[k][0].toLowerCase() + ' ' + fmt(shown[k][i]) + ' ' + unit(k));
    $('probe').textContent = t.join('   ');
  }

  /* ---------- Charts ---------- */

  const NS = 'http://www.w3.org/2000/svg';
  function el(tag, a, text) { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); if (text !== undefined) e.textContent = text; return e; }
  function ticks(lo, hi, n) {
    const raw = (hi - lo) / n, p = Math.pow(10, Math.floor(Math.log10(raw))), st = [1, 2, 5, 10].map(q => q * p).find(q => q >= raw * 0.999), o = [];
    for (let v = Math.ceil(lo / st) * st; v <= hi + st * 1e-6; v += st) o.push(Math.abs(v) < st * 1e-9 ? 0 : v);
    return o;
  }
  function axes(svg, xr, yr, xl) {
    const W = svg.clientWidth || 300, H = 170, L = 52, B = 38, T = 8, R = 10;
    const x = v => L + (v - xr[0]) / (xr[1] - xr[0]) * (W - L - R), y = v => H - B - (v - yr[0]) / (yr[1] - yr[0]) * (H - B - T);
    for (const v of ticks(yr[0], yr[1], 3)) svg.append(el('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: 'var(--line)' }), el('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }, fmt(v)));
    for (const v of ticks(xr[0], xr[1], Math.max(2, Math.floor(W / 95)))) svg.append(el('text', { x: x(v), y: H - B + 16, 'text-anchor': 'middle' }, fmt(v)));
    svg.append(el('text', { x: (L + W - R) / 2, y: H - 4, 'text-anchor': 'middle' }, xl));
    return { x, y, base: H - B };
  }
  const empty = (svg, t) => { svg.append(el('text', { x: 0, y: 20 }, t)); };

  /* Bilinear sampling of the shown quantity along the profile line. */
  function profile() {
    if (!shown || !S.line || shown.w < 2 || shown.h < 2) return null;
    const [a, b] = S.line, n = 200, L = Math.hypot(b[0] - a[0], b[1] - a[1]), sc = calibration().scale, st = shown.px[1] - shown.px[0], out = [];
    const get = (f, x, y) => {
      const gx = (x - shown.px[0]) / st, gy = (y - shown.py[0]) / st;
      if (gx < 0 || gy < 0 || gx > shown.w - 1 || gy > shown.h - 1) return NaN;
      const i = Math.min(Math.floor(gx), shown.w - 2), j = Math.min(Math.floor(gy), shown.h - 2), p = gx - i, q = gy - j, k = j * shown.w + i;
      return (f[k] * (1 - p) + f[k + 1] * p) * (1 - q) + (f[k + shown.w] * (1 - p) + f[k + shown.w + 1] * p) * q;
    };
    for (let i = 0; i <= n; i++) { const t = i / n, x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t; out.push({ x, y, s: t * L * sc, at: k => get(shown[k], x, y) }); }
    return out;
  }
  function charts() {
    const h = $('hist'), p = $('prof'), k = $('quantity').value || 'speed', u = unit(k), label = Q[k][0] + (u ? ' (' + u + ')' : '');
    h.replaceChildren(); p.replaceChildren();
    $('histTitle').textContent = 'Distribution of ' + Q[k][0].toLowerCase(); $('profTitle').textContent = 'Line profile of ' + Q[k][0].toLowerCase();
    stats();
    if (!shown) { empty(h, 'Run an analysis to see the distribution.'); empty(p, 'Run an analysis to see a profile.'); return; }
    const val = Array.from(shown[k]).filter((v, i) => v === v && (shown.type[i] === 1 || shown.type[i] === 3));
    if (val.length > 1) {
      let lo = PIV.percentile(val, 0.001), hi = PIV.percentile(val, 0.999);
      if (!(hi > lo)) { lo -= 0.5; hi += 0.5; }
      const bins = 48, c = new Array(bins).fill(0);
      for (const v of val) if (v >= lo && v <= hi) c[Math.min(bins - 1, Math.floor((v - lo) / (hi - lo) * bins))]++;
      const m = Math.max(...c) / val.length * 100, A = axes(h, [lo, hi], [0, m * 1.05], label);
      c.forEach((n, i) => { const x0 = A.x(lo + (hi - lo) * i / bins), x1 = A.x(lo + (hi - lo) * (i + 1) / bins), y = A.y(n / val.length * 100); h.append(el('rect', { x: x0, y, width: Math.max(0.5, x1 - x0 - 1), height: A.base - y, fill: '#00a645' })); });
      h.append(el('text', { x: 56, y: 16 }, '% of vectors'));
    }
    const q = profile();
    if (!q) return empty(p, 'Select Line profile and drag across the field.');
    const cal = calibration().on, d = q.map(e => [e.s * (cal ? 1000 : 1), e.at(k)]), ok = d.filter(e => e[1] === e[1]);
    if (ok.length < 2) return empty(p, 'The line lies outside the vector field.');
    let lo = Math.min(...ok.map(e => e[1])), hi = Math.max(...ok.map(e => e[1]));
    if (!Q[k][3]) lo = Math.min(0, lo);
    if (hi - lo < 1e-12) hi = lo + 1;
    const A = axes(p, [0, d[d.length - 1][0]], [lo, hi + (hi - lo) * 0.05], 'Distance (' + (cal ? 'mm' : 'px') + ')');
    let path = '', pen = 'M';
    for (const e of d) { if (e[1] !== e[1]) { pen = 'M'; continue; } path += pen + A.x(e[0]).toFixed(1) + ' ' + A.y(e[1]).toFixed(1); pen = 'L'; }
    p.append(el('path', { d: path, fill: 'none', stroke: '#00a645', 'stroke-width': 2 }));
  }
  function stats() {
    const dl = $('stats'); dl.replaceChildren();
    const add = (a, b) => dl.append(Object.assign(document.createElement('dt'), { textContent: a }), Object.assign(document.createElement('dd'), { textContent: b }));
    if (S.size) add('Image size', S.size.w + ' x ' + S.size.h + ' px');
    if (!shown) return;
    const c = [0, 0, 0, 0]; shown.type.forEach(t => c[t]++);
    const n = c[1] + c[2] + c[3], m = k => fmt(PIV.meanStd(shown[k]).mean) + ' ' + unit(k), max = shown.speed.reduce((a, b) => b > a ? b : a, 0);
    add('Vectors', n.toLocaleString('en-US') + ' (' + shown.w + ' x ' + shown.h + ')');
    if (!$('mean').checked) { add('Accepted', (n ? 100 * (c[1] + c[3]) / n : 0).toFixed(1) + ' %'); }
    add('Mean u', m('u')); add('Mean v', m('v')); add('Mean speed', m('speed')); add('Maximum speed', fmt(max) + ' ' + unit('speed'));
  }

  /* ---------- Export ---------- */

  async function save(name, blob) {
    if (window.claude && window.claude.use) {
      const d = await window.claude.use('downloads');
      if (d) { await d.save({ filename: name, data: blob }); return; }
    }
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
  const exporting = fn => async () => { try { await fn(); } catch (e) { fail(e.message ? e : new Error('The file was not saved.')); } };
  const csv = rows => new Blob([rows.map(r => r.join(',')).join('\n') + '\n'], { type: 'text/csv' });
  const n7 = v => v === v ? String(+v.toPrecision(7)) : 'NaN';
  const cols = ['u', 'v', 'speed', 'vorticity', 'divergence', 'shear', 'strain', 'q', 'corr'];
  const head = () => { const cal = calibration().on; return ['x [' + (cal ? 'm' : 'px') + ']', 'y [' + (cal ? 'm' : 'px') + ']', ...cols.map(k => k + (unit(k) ? ' [' + unit(k).replace('²', '^2') + ']' : '')), 'type']; };
  function rows(d, first) {
    const o = [];
    for (let i = 0; i < d.w * d.h; i++) if (d.type[i]) o.push([...first, n7(d.x[i % d.w]), n7(d.y[(i / d.w) | 0]), ...cols.map(k => n7(d[k][i])), d.type[i]]);
    return o;
  }
  const stem = () => $('mean').checked ? 'piv_average' : 'piv_pair_' + String(S.pair + 1).padStart(4, '0');
  $('saveCsv').onclick = exporting(() => save(stem() + '.csv', csv([head(), ...rows(shown, [])])));
  $('saveAll').onclick = exporting(() => {
    const o = [['pair', ...head()]];
    S.raw.forEach((r, p) => { if (r) for (const q of rows(PIV.derive(field(p), calibration()), [p + 1])) o.push(q); });
    return save('piv_all_pairs.csv', csv(o));
  });
  $('saveProfile').onclick = exporting(() => {
    const L = calibration().on ? 'm' : 'px';
    return save(stem() + '_profile.csv', csv([['distance [' + L + ']', ...head().slice(2, -1)], ...profile().map(e => [n7(e.s), ...cols.map(k => n7(e.at(k)))])]));
  });
  $('savePng').onclick = exporting(async () => {
    const z = Math.max(1, 1600 / S.size.w), px = Math.max(1, S.size.w * z / 900), pad = 16 * px, bar = $('quantity').value ? 110 * px : 0, top = 30 * px;
    const c = Object.assign(document.createElement('canvas'), { width: Math.round(S.size.w * z + 2 * pad + bar), height: Math.round(S.size.h * z + pad + top) }), q = c.getContext('2d');
    q.fillStyle = '#fff'; q.fillRect(0, 0, c.width, c.height);
    q.save(); q.beginPath(); q.rect(pad, top, S.size.w * z, S.size.h * z); q.clip();
    scene(q, { s: z, x: pad, y: top }, px);
    q.restore();
    colorbar(q, pad * 2 + S.size.w * z, top, 18 * px, S.size.h * z, px, '#000');
    q.fillStyle = '#000'; q.font = 14 * px + 'px Inter, system-ui, sans-serif'; q.textAlign = 'left'; q.textBaseline = 'middle'; q.fillText(barTitle(), pad, top / 2);
    await save(stem() + '.png', await new Promise(r => c.toBlob(r, 'image/png')));
  });
  $('saveSet').onclick = exporting(() => save('piv_settings.json', new Blob([JSON.stringify(readSettings(), null, 2)], { type: 'application/json' })));
  $('loadSet').onchange = async e => {
    try {
      const o = JSON.parse(await e.target.files[0].text());
      if (!o || typeof o.fields !== 'object') throw new Error('This file does not contain settings of this program.');
      const point = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
      applyFields(o.fields);
      const r = o.roi;
      S.roi = Array.isArray(r) && r.length === 4 && r.every(q => Number.isInteger(q) && q >= 0) && S.size && r[0] + r[2] <= S.size.w && r[1] + r[3] <= S.size.h ? r : null;
      S.masks = Array.isArray(o.masks) ? o.masks.filter(m => Array.isArray(m) && m.length > 2 && m.every(point)) : [];
      S.origin = point(o.origin) ? o.origin : null;
      remember(); resetResults(); say('Settings loaded. Select Analyze to apply them.');
    } catch (err) { fail(err instanceof SyntaxError ? new Error('This file does not contain settings of this program.') : err); }
    e.target.value = '';
  };

  /* ---------- Events ---------- */

  const allPairs = () => Array.from({ length: pairCount() }, (_, i) => i);
  $('runAll').onclick = () => run(allPairs());
  $('runOne').onclick = () => run([S.pair]);
  $('stop').onclick = () => { stop(); say('Analysis stopped.'); refresh(); };
  $('steps').onsubmit = e => e.preventDefault();
  const open = (files) => Images.fromFiles(files).then(openFrames).then(() => { $('example').value = ''; say(S.frames.length + ' images opened, ' + pairCount() + ' pairs.' + (S.frames.length % 2 && $('sequence').value === 'pairs' ? ' The last image has no partner and is ignored.' : '')); }).catch(fail);
  $('files').onchange = e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) open(f); };
  $('stage').addEventListener('dragover', e => e.preventDefault());
  $('stage').addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length) open([...e.dataTransfer.files]); });
  async function openExample(name) { await openFrames(examples[name]()); await run([0]); }
  $('example').onchange = e => { if (e.target.value) { $('sequence').value = 'pairs'; openExample(e.target.value).catch(fail); } };
  $('sequence').addEventListener('change', resetResults);
  $('pair').oninput = e => { S.pair = +e.target.value; refresh(); };
  document.querySelectorAll('[data-tool]').forEach(b => { b.setAttribute('aria-pressed', false); b.onclick = () => { if (S.size) setTool(b.dataset.tool); }; });
  $('hintCancel').onclick = () => setTool(S.tool); $('hintDone').onclick = () => finishTool();
  $('roiClear').onclick = () => { S.roi = null; refresh(); };
  $('maskUndo').onclick = () => { S.masks.pop(); refresh(); };
  $('originClear').onclick = () => { S.origin = null; refresh(); };
  $('deleteUndo').onclick = () => { S.deleted.get(S.pair).pop(); S.valid.delete(S.pair); refresh(); };
  $('viewSet').onclick = () => { const o = $('viewOpts'); o.hidden = !o.hidden; $('viewSet').setAttribute('aria-expanded', !o.hidden); draw(); };
  $('quantity').onchange = () => { $('cMin').value = $('cMax').value = ''; remember(); refresh(); };
  for (const id of ['vectors', 'every', 'vScale', 'cMin', 'cMax', 'opacity', 'frameAB', 'mean']) $(id).addEventListener('change', () => { remember(); refresh(); });

  const analysisIds = new Set(['clahe', 'claheSize', 'highpass', 'highpassSize', 'denoise', 'denoiseSize', 'cap', 'stretch', 'background', 'w1', 'w2', 'w3', 'w4', 'subpixel', 'deform', 'linearCorrelation', 'repeatLastPass', 'noAutocorrelation']);
  $('steps').addEventListener('change', e => {
    const id = e.target.id;
    if (e.target.type === 'file' || id === 'example' || id === 'sequence') return;
    if (id[0] === 'w' && id.length === 2) {
      // Windows may not grow from one pass to the next, and an empty pass ends the list
      for (let p = 2, prev = +$('w1').value; p <= 4; p++) { const s = $('w' + p); if (!prev) s.value = 0; else if (+s.value > prev) s.value = prev; prev = +s.value; }
    }
    if (analysisIds.has(id) && S.raw.some(Boolean)) say('Select Analyze to apply the changed settings.');
    S.valid.clear();
    remember(); refresh();
  });
  const watch = new ResizeObserver(() => { draw(); charts(); });
  watch.observe($('stage')); watch.observe($('data'));

  openExample('karman').catch(fail);
}
