/* User interface: files, settings, analysis queue, viewer and export. */
'use strict';
{
  const $ = id => document.getElementById(id);
  const num = id => { const v = parseFloat($(id).value); return isFinite(v) ? v : null; };
  const canvas = $('canvas'), g = canvas.getContext('2d');

  /* Quantities: name, field, SI unit, unit without calibration, signed scale. */
  const Q = {
    speed: ['Velocity magnitude', 'm/s', 'px/frame', false],
    vorticity: ['Vorticity', '1/s', '1/frame', true],
    u: ['Velocity u', 'm/s', 'px/frame', true],
    v: ['Velocity v', 'm/s', 'px/frame', true],
    divergence: ['Divergence', '1/s', '1/frame', true],
    shear: ['Shear rate', '1/s', '1/frame', false],
    strain: ['Strain rate', '1/s', '1/frame', true],
    q: ['Q criterion', '1/s²', '1/frame²', true],
    angle: ['Flow direction', '°', '°', true],
    corr: ['Correlation coefficient', '', '', false],
    unc: ['Velocity uncertainty', 'm/s', 'px/frame', false],
    uncU: ['Uncertainty of u', 'm/s', 'px/frame', false],
    uncV: ['Uncertainty of v', 'm/s', 'px/frame', false],
    stdU: ['Standard deviation of u', 'm/s', 'px/frame', false],
    stdV: ['Standard deviation of v', 'm/s', 'px/frame', false],
    tke: ['Turbulent kinetic energy', 'm²/s²', 'px²/frame²', false]
  };
  $('quantity').append(...Object.entries(Q).map(([k, q]) => new Option(q[0], k)));
  $('quantity').value = 'speed';
  const S = {
    frames: [], get: null, size: null, pair: 0, raw: [], valid: new Map(), deleted: new Map(),
    ensemble: null, frameMasks: new Map(), autoMasks: new Map(), masks: [], roi: null, origin: null, line: null, scaleLine: null, distance: null, area: null, rect: null, region: null,
    view: { s: 1, x: 0, y: 0, fit: true }, tool: null, times: {}, draft: [], hover: null, busy: null, background: null, epoch: 0
  };

  /* ---------- Settings ---------- */

  const transient = new Set(['files', 'example', 'list', 'pair', 'view', 'distance', 'uMin', 'uMax', 'vMin', 'vMax']);
  const saved = [...$('side').elements].filter(e => e.id && /INPUT|SELECT/.test(e.tagName) && e.type !== 'file' && !transient.has(e.id));
  const KEY = 'browser-piv-settings';
  const readSettings = () => ({
    version: 1, fields: Object.fromEntries(saved.map(e => [e.id, e.type === 'checkbox' ? e.checked : e.value])),
    roi: S.roi, masks: S.masks, origin: S.origin, times: S.times, limits: { unit: 'px/frame, v downward', rectangle: S.rect, region: S.region }
  });
  function applyFields(fields) {
    if (fields && fields.w1 && !fields.passes) { // settings of an earlier version, where unused passes were 0
      fields = { ...fields, passes: String([1, 2, 3, 4].filter(p => +fields['w' + p] > 0).length || 3), step1: String(fields.w1 / 2) };
      for (let p = 2; p <= 4; p++) if (!(+fields['w' + p] > 0)) delete fields['w' + p];
    }
    // Settings saved before the frame rate option hold the time step in milliseconds
    if (fields && fields.dt !== undefined && fields.dtUnit === undefined) fields = { ...fields, dtUnit: 'ms' };
    for (const e of saved) {
      const v = fields && fields[e.id];
      if (e.type === 'checkbox') { if (typeof v === 'boolean') e.checked = v; }
      else if (typeof v === 'string') { const old = e.value; e.value = v; if (e.tagName === 'SELECT' && e.selectedIndex < 0) e.value = old; }
    }
  }
  // Calibration belongs to one experiment, so it is not carried over to the next visit
  const perExperiment = new Set(['mode', 'refPx', 'refMm', 'dt', 'cMin', 'cMax', 'subU', 'subV', 'streams', 'refVal']);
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
    for (let p = 1; p <= +$('passes').value; p++) l.push(num('w' + p));
    return l;
  }
  /* Rounds typed sizes to even numbers and keeps each area no larger than the one before. */
  function checkPasses(changed) {
    const n = +$('passes').value, notes = [];
    for (let p = 1, prev = 1024; p <= 4; p++) {
      const typed = num('w' + p), s = Math.min(prev, Math.max(8, Math.round((typed ?? prev / 2) / 2) * 2));
      if (p <= n && typed !== s) notes.push('Pass ' + p + ' was set to ' + s + ' px. ' + (typed > prev ? 'An area cannot be larger than in the pass before.' : 'Areas are even numbers from 8 to 1024 px.'));
      $('w' + p).value = s; prev = s;
      $('passRow' + p).hidden = p > n;
      if (p > 1) $('step' + p).textContent = s / 2;
    }
    const w1 = num('w1');
    if (changed === 'w1' || !(num('step1') > 0)) $('step1').value = w1 / 2;
    $('step1').value = Math.min(w1, Math.max(1, Math.round(num('step1'))));
    if (changed && notes.length) say(notes.join(' '));
    return !notes.length;
  }
  /* Measurement mode: "dual" (two images), "single" (two light pulses in one image) or "streak". */
  const mode = () => $('mode').value;
  function direction(id) { const a = (num(id) ?? 0) * Math.PI / 180; return [Math.cos(a), -Math.sin(a)]; }
  function singleSettings() {
    const even = id => Math.max(8, Math.round((num(id) || 64) / 2) * 2), w1 = even('sgW1'), w2 = Math.min(w1, even('sgW2'));
    return { windows: [w1, w2, w2], step: clampInt('sgStep', 1, 1024, 16), dMin: Math.max(0, num('sgMin') ?? 4), dMax: num('sgMax') ?? 20, direction: direction('sgDir'), roi: S.roi, subpixel: '3pt', deform: 'spline' };
  }
  function streakSettings() {
    const g = clampInt('skStep', 4, 1024, 32);
    return { threshold: num('skT'), minLength: Math.max(1, num('skMin') ?? 6), maxLength: num('skMax') ?? 80, diameter: Math.max(1, num('skD') ?? 3), direction: direction('skDir'), spacing: g, radius: Math.max(g / 2, num('skR') ?? 1.5 * g), roi: S.roi };
  }
  const modeSettings = () => mode() === 'single' ? singleSettings() : mode() === 'streak' ? streakSettings() : pivSettings();
  /* Smallest region for an analysis (px). */
  const minRegion = () => mode() === 'single' ? singleSettings().windows[0] : mode() === 'streak' ? streakSettings().spacing : windowList()[0];
  const pivSettings = () => ({
    windows: windowList(), step: num('step1'), roi: S.roi, subpixel: $('subpixel').value, deform: $('deform').value,
    linearCorrelation: $('linearCorrelation').checked, repeatLastPass: $('repeatLastPass').checked, noAutocorrelation: $('noAutocorrelation').checked
  });
  /* Time between images or pulses, or exposure time, in seconds. */
  const seconds = (v, u) => u === 'fps' ? 1 / v : v / (u === 'us' ? 1e6 : 1000);
  const timeStep = () => { const v = num('dt'); return v > 0 ? seconds(v, $('dtUnit').value) : null; };
  /* Shows the settings of the selected mode. Each mode keeps its own time. */
  let shownMode = 'dual';
  function syncMode() {
    const m = mode();
    if (m !== shownMode) {
      S.times[shownMode] = [$('dt').value, $('dtUnit').value];
      [$('dt').value, $('dtUnit').value] = S.times[m] || ['', m === 'dual' ? 'ms' : 'us'];
      shownMode = m;
    }
    document.querySelectorAll('[data-mode]').forEach(e => { e.hidden = !e.dataset.mode.split(' ').includes(m); });
    $('dtUnit').options[2].disabled = m !== 'dual';
    if (m !== 'dual') { if ($('dtUnit').value === 'fps') $('dtUnit').value = 'ms'; $('toggle').setAttribute('aria-pressed', 'false'); }
    lastUnit = $('dtUnit').value;
  }
  let lastUnit = 'ms';
  function calibration() {
    const px = num('refPx'), mm = num('refMm'), dt = timeStep();
    const on = px > 0 && mm > 0 && dt > 0;
    return { on, scale: on ? mm / 1000 / px : 1, dt: on ? dt : 1, yUp: $('yAxis').value === 'up', height: S.size ? S.size.h : 1, origin: S.origin };
  }
  const unit = k => Q[k][calibration().on ? 1 : 2];
  function validationSettings(pair) {
    const o = {
      medianRadius: +$('medianSize').value, medianThreshold: $('useMedian').checked ? num('median') || 0 : 0, stdThreshold: $('useStd').checked ? num('std') || 0 : 0,
      minCorrelation: $('useCorr').checked && mode() !== 'streak' ? num('minCorr') || 0 : 0, secondPeak: $('secondPeak').checked,
      interpolate: $('interpolate').checked, fillSize: $('fill').value === 'near' ? Math.floor(clampInt('fillSize', 3, 51, 5) / 2) * 2 + 1 : 0, smooth: $('useSmooth').checked ? num('smooth') || 0 : 0, manual: S.deleted.get(pair) || []
    };
    if (S.rect) o.limits = S.rect.map((q, i) => q ?? (i % 2 ? Infinity : -Infinity));
    if (S.region) o.region = S.region;
    return o;
  }
  /* Result on display: "frame", "mean" (time average), "phase" (phase average) or "ensemble". */
  const view = () => $('view').value;
  const ensembleMode = () => mode() === 'dual' && $('algo').value === 'ensemble';
  const period = () => clampInt('period', 2, 100000, 8);
  const phase = () => S.pair % period();
  /* Key of the displayed single result in the validation and deletion lists. */
  const resultKey = () => view() === 'ensemble' ? 'ensemble' : S.pair;
  const anyResult = () => !!S.ensemble || S.raw.some(Boolean);

  /* ---------- Messages ---------- */

  function say(text, error) { $('msg').textContent = text || ''; $('msg').classList.toggle('error', !!error); }
  const fail = e => { console.error(e); say(e.message || String(e), true); };

  /* ---------- Images ---------- */

  const pairCount = () => !S.frames.length ? 0 : mode() !== 'dual' ? S.frames.length : $('sequence').value === 'series' ? Math.max(0, S.frames.length - 1) : S.frames.length >> 1;
  const frameIndex = (p, k) => mode() !== 'dual' ? p : ($('sequence').value === 'series' ? p : 2 * p) + k;

  async function openFrames(frames, { keep } = {}) {
    if (!frames.length) throw new Error('No supported image was found in the selection.');
    if (frames.length < 2 && mode() === 'dual') throw new Error('At least two images are needed for one pair. For a single image, select another measurement mode.');
    stop();
    const get = Images.cached(frames), first = await get(0);
    S.epoch++;
    S.frames = frames; S.get = get; S.noImages = frames.some(f => f.missing); S.size = { w: first.w, h: first.h };
    if (!keep) { S.roi = S.origin = S.line = S.scaleLine = S.distance = S.area = S.rect = S.region = null; S.masks = []; clearFrameMasks(); $('subU').value = $('subV').value = 0; S.times = {}; for (const id of ['refPx', 'refMm', 'dt', 'cMin', 'cMax', 'refVal']) $(id).value = ''; }
    S.view.fit = true;
    resetResults();
    say('');
  }
  function resetResults() {
    stop();
    S.epoch++;
    S.raw = []; S.ensemble = null; S.valid.clear(); S.deleted.clear(); S.background = null; S.pair = 0;
    $('view').value = 'frame';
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
  function clearFrameMasks() { S.frameMasks.clear(); S.autoMasks.clear(); }
  /* Automatic masks are stored as run lengths, starting with the number of free pixels. */
  function packMask(m) {
    const runs = [];
    for (let i = 0, value = 0, start = 0; i <= m.length; i++) if (i === m.length || m[i] !== value) { runs.push(i - start); start = i; value = m[i]; }
    return runs;
  }
  function unpackMask(runs, o) { let at = 0; runs.forEach((n, i) => { if (i % 2) o.fill(1, at, at + n); at += n; }); return o; }
  const maskCache = new Map();
  /* Mask of one frame: masks for all frames, masks of this frame and its automatic mask. Averages and ensembles use p = null. */
  function maskArray(p) {
    const own = S.frameMasks.get(p) || [], auto = S.autoMasks.get(p), list = [...S.masks, ...own];
    if (!list.length && !auto) return null;
    const key = S.epoch + JSON.stringify(list), hit = maskCache.get(p);
    if (hit && hit.key === key && hit.auto === auto) return hit.data;
    const { w, h } = S.size, o = new Uint8Array(w * h);
    if (list.length) {
      const c = Object.assign(document.createElement('canvas'), { width: w, height: h }), q = c.getContext('2d', { willReadFrequently: true });
      for (const m of list) { q.beginPath(); m.forEach(([x, y]) => q.lineTo(x + 0.5, y + 0.5)); q.fill(); }
      const d = q.getImageData(0, 0, w, h).data;
      for (let i = 0; i < o.length; i++) o[i] = d[4 * i + 3] > 127 ? 1 : 0;
    }
    if (auto) unpackMask(auto, o);
    maskCache.delete(p); maskCache.set(p, { key, auto, data: o });
    if (maskCache.size > 6) maskCache.delete(maskCache.keys().next().value);
    return o;
  }
  function autoMaskSettings() {
    const on = (box, id, def) => $(box).checked ? num(id) ?? def : null;
    return {
      bright: on('amBright', 'amBrightT', 0.8), dark: on('amDark', 'amDarkT', 0.01), contrast: on('amContrast', 'amContrastT', 0.01),
      median: clampInt('amMedian', 1, 51, 5), smooth: clampInt('amSmooth', 0, 100, 0), grow: clampInt('amGrow', -100, 100, 3), minArea: clampInt('amArea', 0, 1e7, 1000), fill: $('amFill').checked
    };
  }
  async function makeAutoMasks(pairs) {
    const o = autoMaskSettings(), epoch = S.epoch;
    if (S.busy) return;
    if (o.bright === null && o.dark === null && o.contrast === null) return say('Select at least one automatic mask type.', true);
    let done = 0;
    const token = S.busy = { fraction: () => done / pairs.length };
    setBusy();
    try {
      for (const p of pairs) {
        const [a, b] = await Promise.all([S.get(frameIndex(p, 0)), S.get(frameIndex(p, 1))]);
        await new Promise(q => setTimeout(q));
        if (S.busy !== token || S.epoch !== epoch) return;
        S.autoMasks.set(p, packMask(PIV.autoMask(a, b, o))); S.valid.delete(p);
        done++; setBusy();
      }
      stop();
      const runs = S.autoMasks.get(S.pair) || [], n = runs.reduce((q, v, i) => q + (i % 2 ? v : 0), 0);
      say('Automatic mask set for ' + pairs.length + (pairs.length > 1 ? ' frames' : ' frame') + '. Masked part of this frame: ' + (100 * n / (S.size.w * S.size.h)).toFixed(1) + ' %.');
      refresh();
    } catch (e) { if (S.busy === token) { stop(); fail(e); } }
  }

  /* Example of the single image modes: a vortex carried by a uniform flow of U px per pulse distance or exposure. */
  const sample = (kind, U, density, name) => Images.fromMemory([0, 1, 2, 3].map(i => {
    const flow = (x, y) => { const dx = x - 270 - 60 * i, dy = y - 270, q = dx * dx + dy * dy + 1, t = 0.45 * U * 90 / q * (1 - Math.exp(-q / 6000)) * 1.4; return [U + t * dy, -t * dx]; };
    return [name + '_' + (i + 1), PIV.synthetic({ w: 720, h: 540, flow, kind, density, diameter: 2.5, noise: 0.03, seed: 11 + i, pad: 60 }).a];
  }));
  const examples = {
    single: () => sample('single', 12, 0.012, 'dual_pulse'),
    streak: () => sample('streak', 30, 0.0011, 'streaks'),
    karman: () => Images.fromUrls([1, 2, 3, 4].map(i => 'examples/karman_0' + i + '.png')),
    synthetic: () => {
      const val = (id, lo, hi, def) => Math.min(hi, Math.max(lo, num(id) ?? def)), w = Math.round(val('synW', 128, 2048, 640)), h = Math.round(val('synH', 128, 2048, 480));
      const D = val('synDisp', 0, 30, 5), R = val('synCore', 5, 500, 70), kind = $('synFlow').value, a = 1.25643; // vortex constant
      const swirl = { // counterclockwise displacement at radius r
        oseen: q => D * (1 + 1 / (2 * a)) * (R / q) * (1 - Math.exp(-a * q * q / (R * R))),
        rankine: q => q < R ? D * q / R : D * R / q,
        rotation: q => D * q / Math.hypot(w / 2, h / 2)
      }[kind];
      const U = mode() === 'dual' ? 0 : 2 * D; // one image needs a unique flow direction
      const flow = swirl ? (x, y) => { const dx = x - w / 2, dy = y - h / 2, q = Math.hypot(dx, dy) || 1e-9, t = swirl(q); return [U + t * dy / q, -t * dx / q]; } : () => [D, 0];
      const s = PIV.synthetic({ w, h, flow, density: val('synN', 0.001, 0.2, 0.03) / (mode() === 'streak' ? 25 : 1), diameter: val('synD', 1, 8, 2.5), noise: val('synNoise', 0, 0.5, 0.03), seed: 7, kind: mode(), pad: 3 * D });
      return Images.fromMemory(mode() === 'dual' ? [['synthetic_A', s.a], ['synthetic_B', s.b]] : [['synthetic', s.a]]);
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
    $('runAll').hidden = b; $('runOne').hidden = b || ensembleMode(); $('stop').hidden = !b;
    $('runAll').textContent = ensembleMode() ? 'Analyze ensemble of all frames' : 'Analyze all frames';
    for (const id of ['amOne', 'amAll']) $(id).disabled = b || !n || S.noImages;
    $('runOne').disabled = $('runAll').disabled = !n || S.noImages;
    const f = b ? S.busy.fraction() : 0;
    $('bar').firstElementChild.style.width = 100 * f + '%';
    $('bar').setAttribute('aria-valuenow', Math.round(100 * f));
  }

  /* Sends one task to a worker and returns its result. */
  const ask = (worker, message, progress) => new Promise((ok, no) => {
    worker.onmessage = e => {
      if (e.data.error) no(new Error(e.data.error));
      else if (e.data.result) ok(e.data.result);
      else if (progress) progress(e.data.progress);
    };
    worker.onerror = e => no(new Error(e.message || 'The analysis stopped unexpectedly.'));
    worker.postMessage(message);
  });
  const threads = n => Math.min(n, Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)));

  /* Ensemble correlation: every pass adds the correlation planes of all pairs before the peak search. */
  async function runEnsemble() {
    if (S.busy) return;
    const piv = pivSettings(), pre = preSettings(), epoch = S.epoch, n = pairCount(), t0 = performance.now(), total = n * piv.windows.length;
    let done = 0;
    const token = S.busy = { fraction: () => done / total };
    setBusy(); say('');
    try {
      const bg = $('background').checked ? await meanBackground() : null, enhance = k => ({ ...pre, background: bg && bg[k] });
      const workers = Array.from({ length: threads(n) }, () => { try { const w = new Worker('js/piv-worker.js'); pool.push(w); return w; } catch { return null; } });
      let state = PIV.ensembleStart(S.size.w, S.size.h, piv);
      while (!state.done) {
        const todo = allPairs(), sums = await Promise.all(workers.map(async w => {
          const own = w ? null : PIV.ensembleSum(state);
          if (w) await ask(w, { cmd: 'begin', state });
          while (todo.length && S.busy === token) {
            const p = todo.shift(), [a, b] = await Promise.all([S.get(frameIndex(p, 0)), S.get(frameIndex(p, 1))]);
            if (S.busy !== token) return null;
            if (w) await ask(w, { cmd: 'add', a, b, mask: maskArray(p), pre: enhance(0), preB: enhance(1) });
            else { await new Promise(q => setTimeout(q)); PIV.ensembleAdd(state, own, PIV.preprocess(a, enhance(0)), PIV.preprocess(b, enhance(1)), maskArray(p)); }
            done++;
            if (S.busy === token) setBusy();
          }
          return S.busy !== token ? null : w ? ask(w, { cmd: 'end' }) : own;
        }));
        if (S.busy !== token || S.epoch !== epoch) return;
        state = PIV.ensembleEnd(state, sums.reduce((a, b) => PIV.ensembleMerge(a, b)));
      }
      stop();
      S.ensemble = state.done; S.valid.delete('ensemble'); S.deleted.delete('ensemble');
      $('view').options[3].disabled = false; $('view').value = 'ensemble';
      say('Ensemble correlation of ' + n + (n > 1 ? ' frames' : ' frame') + ' finished in ' + ((performance.now() - t0) / 1000).toFixed(1) + ' s.');
      refresh();
    } catch (e) {
      if (S.busy === token) { stop(); fail(e); }
    }
  }

  async function run(pairs) {
    if (S.busy) return;
    const m = mode(), piv = modeSettings(), pre = m === 'streak' ? {} : preSettings(), epoch = S.epoch;
    const part = new Map(pairs.map(p => [p, 0])), t0 = performance.now();
    const token = S.busy = { fraction: () => [...part.values()].reduce((a, b) => a + b, 0) / part.size };
    setBusy(); say('');
    try {
      const bg = $('background').checked ? await meanBackground() : null;
      const count = threads(pairs.length);
      const todo = pairs.slice();
      const one = async (worker, p) => {
        const [a, b] = await Promise.all([S.get(frameIndex(p, 0)), S.get(frameIndex(p, 1))]);
        if (S.busy !== token) return;
        if (a.w !== S.size.w || a.h !== S.size.h || b.w !== a.w || b.h !== a.h) throw new Error('The images of frame ' + (p + 1) + ' differ in size from the first image.');
        const mask = maskArray(p), enhance = k => ({ ...pre, background: bg && bg[k] });
        let r;
        if (worker) {
          r = await ask(worker, { cmd: 'frame', mode: m, a, b: m === 'dual' ? b : null, mask, pre: enhance(0), preB: enhance(1), piv }, f => { part.set(p, f); if (S.busy === token) setBusy(); });
        } else {
          await new Promise(q => setTimeout(q, 20));
          r = PIV.process(m, PIV.preprocess(a, enhance(0)), PIV.preprocess(b, enhance(1)), mask, piv);
        }
        if (S.busy !== token || S.epoch !== epoch) return;
        part.set(p, 1);
        S.raw[p] = r; S.valid.delete(p); S.deleted.delete(p);
        setBusy();
        if (p === S.pair) { if (view() === 'ensemble') $('view').value = 'frame'; refresh(); }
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
        : 'Finished ' + pairs.length + (pairs.length > 1 ? ' frames' : ' frame') + ' in ' + ((performance.now() - t0) / 1000).toFixed(1) + ' s.' + (r && r.tx ? ' Streaks in this frame: ' + r.tx.length + '.' : ''));
      refresh();
    } catch (e) {
      if (S.busy === token) { stop(); fail(e); }
    }
  }

  /* ---------- Results ---------- */

  /* Applies the current masks to a finished analysis, so that a new mask takes effect at once. */
  function masked(raw, p) {
    const m = maskArray(p);
    if (!m) return raw;
    const o = { ...raw, u: raw.u.slice(), v: raw.v.slice(), type: raw.type.slice() }, { w, h } = S.size;
    for (let i = 0; i < o.type.length; i++) {
      const x = Math.min(w - 1, Math.round(o.x[i % o.w])), y = Math.min(h - 1, Math.round(o.y[(i / o.w) | 0]));
      if (m[y * w + x]) { o.type[i] = 0; o.u[i] = o.v[i] = NaN; }
    }
    return o;
  }
  function field(p) {
    const raw = p === 'ensemble' ? S.ensemble : S.raw[p];
    if (!raw) return null;
    let f = S.valid.get(p);
    if (!f) S.valid.set(p, f = PIV.validateField(masked(raw, p === 'ensemble' ? null : p), validationSettings(p)));
    return f;
  }
  function donePairs() {
    const ref = S.raw.find(Boolean);
    return S.raw.map((r, i) => r && r.w === ref.w && r.h === ref.h && r.window === ref.window ? i : -1).filter(i => i >= 0);
  }
  const averageOf = list => list.length ? PIV.average(list.map(field)) : null;
  /* Analyzed frames with the same position in the period as the displayed one. */
  const phaseFrames = (k = phase()) => donePairs().filter(p => p % period() === k);
  /* Results for export: all phases in the phase view, otherwise all analyzed frames. */
  function allResults() {
    if (view() !== 'phase') return S.raw.flatMap((r, p) => r ? [[p + 1, p]] : []).map(([n, p]) => [n, field(p), S.raw[p]]);
    return Array.from({ length: period() }, (_, k) => [k + 1, averageOf(phaseFrames(k)), null]).filter(e => e[1]);
  }
  /* Physical quantities of a field. The subtracted flow only shifts u and v. */
  function physical(f) {
    const c = calibration(), k = c.scale / c.dt, su = (num('subU') || 0) / k, sv = (c.yUp ? -1 : 1) * (num('subV') || 0) / k;
    const g2 = su || sv ? { ...f, u: f.u.map(q => q - su), v: f.v.map(q => q - sv) } : f, d = PIV.derive(g2, c);
    if (f.varU) { d.stdU = f.varU.map(q => Math.sqrt(q) * k); d.stdV = f.varV.map(q => Math.sqrt(q) * k); d.tke = f.varU.map((q, i) => 0.5 * (q + f.varV[i]) * k * k); }
    if (!d.unc) d.unc = d.uncU = d.uncV = new Float64Array(d.u.length).fill(NaN); // not defined for an ensemble
    return Object.assign(d, { px: f.x, py: f.y, pu: g2.u, pv: g2.v, fu: f.u, fv: f.v });
  }
  let shown = null; // derived quantities of the current view
  function update() {
    const list = donePairs(), o = $('view').options;
    o[1].disabled = o[2].disabled = list.length < 2; o[3].disabled = !S.ensemble;
    if ($('view').selectedOptions[0].disabled) $('view').value = 'frame';
    const v = view(), f = v === 'mean' ? averageOf(list) : v === 'phase' ? averageOf(phaseFrames()) : field(resultKey());
    shown = f && physical(f);
    for (const q of $('quantity').options) q.disabled = /^(std|tke)/.test(q.value) ? !(f && f.varU) : /^unc/.test(q.value) ? !!f && !f.sigU : q.value === 'corr' && mode() === 'streak';
    if ($('quantity').selectedOptions[0].disabled) $('quantity').value = 'speed';
  }
  let queued = false;
  function refresh() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(async () => { queued = false; try { update(); texts(); await loadBackdrop(); draw(); charts(); extracts(); plotDraw(); } catch (e) { fail(e); } });
  }

  const fmt = v => v === null || v !== v ? '–' : v === 0 ? '0' : Math.abs(v) >= 1e5 || Math.abs(v) < 1e-3 ? v.toExponential(2) : String(+v.toPrecision(4));

  const tick = v => { const a = Math.abs(v); return a && (a >= 1e5 || a < 1e-3) ? v.toExponential(1) : String(+v.toPrecision(3)); };

  /* The rectangle is stored in px/frame with v downward. Fields and plot use the displayed units and axes. */
  const velocityScale = () => { const c = calibration(), k = c.scale / c.dt; return [k, c.yUp ? -k : k]; };
  function displayRect() {
    if (!S.rect) return [null, null, null, null];
    const [ku, kv] = velocityScale(), m = (v, k) => v === null ? null : v * k, [a, b, c, d] = S.rect;
    return kv < 0 ? [m(a, ku), m(b, ku), m(d, kv), m(c, kv)] : [m(a, ku), m(b, ku), m(c, kv), m(d, kv)];
  }
  function setRect([a, b, c, d]) {
    const [ku, kv] = velocityScale(), m = (v, k) => v === null ? null : v / k, order = (p, q) => p !== null && q !== null && p > q ? [q, p] : [p, q];
    [a, b] = order(a, b); [c, d] = order(c, d);
    S.rect = [a, b, c, d].every(q => q === null) ? null : kv < 0 ? [m(a, ku), m(b, ku), m(d, kv), m(c, kv)] : [m(a, ku), m(b, ku), m(c, kv), m(d, kv)];
  }

  function texts() {
    const n = pairCount();
    const v = view(), last = v === 'phase' ? Math.min(period(), n) : n;
    $('pair').max = Math.max(0, last - 1); $('pair').value = v === 'phase' ? phase() : S.pair; $('pair').disabled = last < 2 || v === 'mean' || v === 'ensemble';
    $('viewRow').hidden = $('view').options[1].disabled && $('view').options[3].disabled;
    $('pairText').textContent = v === 'mean' ? 'Average of ' + donePairs().length + ' frames' : v === 'phase' ? 'Phase (' + (phase() + 1) + '/' + period() + '): average of ' + phaseFrames().length + ' frames' : v === 'ensemble' ? 'Ensemble of ' + S.ensemble.pairs + ' frames' : n ? 'Frame (' + (S.pair + 1) + '/' + n + '): ' + S.frames[frameIndex(S.pair, side())].name : 'No frame';
    const done = S.raw.filter(Boolean).length;
    $('doneText').textContent = done + ' of ' + n + ' frames analyzed.'; $('clearAll').disabled = !done;
    const few = donePairs().length < 2, cycles = Math.floor(donePairs().length / period());
    $('meanText').textContent = few ? 'At least two analyzed frames are needed.' : 'Frames in the time average: ' + donePairs().length + '.'; $('showMean').disabled = $('showPhase').disabled = few;
    $('phaseText').textContent = few ? '' : 'Complete periods: ' + cycles + '. ' + (cycles < 2 ? 'At least two periods are needed for an average.' : 'Select the phase with the slider under Tools.');
    $('algoText').textContent = ensembleMode() ? 'One mean velocity field is calculated from all frames together. Suitable for low seeding density or noisy images of a steady mean flow.' : 'Every frame gives its own velocity field.';
    $('repeatLastPass').disabled = ensembleMode();
    const mine = (S.frameMasks.get(S.pair) || []).length;
    $('maskText').textContent = 'Masks for all frames: ' + S.masks.length + '. Masks of this frame: ' + mine + (S.autoMasks.has(S.pair) ? ' and one automatic mask' : '') + '.' + (S.autoMasks.size ? ' Frames with an automatic mask: ' + S.autoMasks.size + '.' : '');
    $('amClear').disabled = !S.autoMasks.size;
    $('imsize').textContent = S.size ? 'Image size: ' + S.size.w + ' x ' + S.size.h + ' px, ' + S.frames.length + ' images.' + (S.noImages ? ' This session was saved without images. Load the images again to repeat the analysis.' : '') : '';
    $('uncNote').textContent = !/^unc/.test($('quantity').value) ? '' : v === 'mean' || v === 'phase'
      ? 'Standard uncertainty of the average: the standard deviation divided by the square root of the number of frames.'
      : mode() === 'streak' ? 'Standard uncertainty (one standard deviation) from the scatter of the streaks around each grid point. Points with few streaks have no value.' : 'Standard uncertainty (one standard deviation) from the correlation statistics of the matched images, after Wieneke (2015). Two or more passes are recommended. Replaced vectors have no value.';
    $('subText').textContent = 'The subtracted flow is given in ' + unit('u') + '.';
    if ($('list').options.length !== S.frames.length || $('list').dataset.epoch !== String(S.frames.length && S.frames[0].name)) {
      $('list').replaceChildren(...S.frames.map((f, i) => new Option(f.name, i))); $('list').dataset.epoch = S.frames.length ? S.frames[0].name : '';
    }
    if (n) $('list').value = frameIndex(S.pair, side());
    const l = windowList(), c = calibration();
    $('stepText').textContent = 'Vector spacing of the result: ' + (l.length > 1 ? l[l.length - 1] / 2 : num('step1')) + ' px.';
    $('roiText').textContent = S.roi ? 'Region: ' + S.roi[2] + ' x ' + S.roi[3] + ' px at (' + S.roi[0] + ', ' + S.roi[1] + ').' : 'Region inactive. The full image is analyzed.';
    const m = mode(), fps = $('dtUnit').value === 'fps', step = timeStep(), what = { dual: 'Time between images A and B', single: 'Time between the two light pulses', streak: 'Exposure time' }[m];
    $('modeText').textContent = { dual: 'Two images, each with one light pulse. Time series with continuous light also belong here.', single: 'One image that holds both light pulses. The displacement is found by autocorrelation.', streak: 'One image with a long exposure. The length of the particle streaks gives the velocity.' }[m];
    $('dtLabel').textContent = fps ? 'Frame rate' : m === 'dual' ? 'Time step' : m === 'single' ? 'Pulse distance' : 'Exposure time';
    $('dtText').textContent = step === null ? (fps ? 'Frame rate of the recording. Images A and B are consecutive frames.' : what + '.') : what + ': ' + fmt(step * 1000) + ' ms' + (m !== 'dual' ? '.' : fps ? ', for consecutive frames.' : ' (' + fmt(1 / step) + ' frames per second).');
    const sg = singleSettings();
    $('sgText').textContent = sg.dMax > sg.windows[0] / 2 - 2 ? 'The first area must be more than twice the largest displacement (at least ' + 2 * Math.ceil(sg.dMax + 2) + ' px).' : 'The first area finds the displacement, the final area refines it.';
    $('calText').textContent = c.on ? 'Scale: ' + fmt(c.scale * 1e6) + ' µm/px. One px/frame equals ' + fmt(c.scale / c.dt) + ' m/s.' : 'Results are in pixels per frame until distance and time step are given.';
    $('rangeText').textContent = 'Color bar range, ' + barTitle();
    $('rangeNote').textContent = num('cMin') !== null && num('cMax') !== null && num('cMin') >= num('cMax') ? 'The maximum must be larger than the minimum.' : num('cMin') === null && num('cMax') === null ? 'Automatic range. Type values to fix it.' : 'Empty fields are set automatically.';
    $('limText').textContent = 'Limits (' + unit('u') + ')';
    const lim = displayRect();
    ['uMin', 'uMax', 'vMin', 'vMax'].forEach((id, i) => { if (document.activeElement !== $(id)) $(id).value = lim[i] === null ? '' : +lim[i].toPrecision(5); });
    $('limState').textContent = S.rect || S.region ? 'Limit active: ' + [S.rect && 'rectangle', S.region && 'freehand region'].filter(Boolean).join(' and ') + '.' : 'Limit inactive.';
    $('limClear').disabled = !(S.rect || S.region);
    $('fillSize').disabled = $('fill').value !== 'near' || !$('interpolate').checked; $('fill').disabled = !$('interpolate').checked;
    for (const id of ['limRect', 'limFree', 'limAuto']) $(id).disabled = !anyResult();
    $('histDraw').disabled = $('scatDraw').disabled = !shown;
    $('maskUndo').disabled = !scopeMasks().length; $('maskClear').disabled = !S.masks.length && !S.frameMasks.size; $('areaClear').disabled = !S.area; $('lineClear').disabled = !S.line; $('roiClear').disabled = !S.roi; $('originClear').disabled = !S.origin;
    $('deleteUndo').disabled = !(S.deleted.get(resultKey()) || []).length;
    for (const id of ['saveCsv', 'savePng', 'saveSvg', 'saveTec', 'saveVtk', 'meanU', 'meanV', 'saveMat']) $(id).disabled = !shown;
    $('saveAll').textContent = 'Text file, all ' + (v === 'phase' ? 'phases' : 'frames') + ' (CSV)'; $('saveMatAll').textContent = 'MATLAB file, all ' + (v === 'phase' ? 'phases' : 'frames') + ' (MAT)';
    $('saveAll').disabled = $('saveMatAll').disabled = !S.raw.some(Boolean); $('saveSes').disabled = !n; $('sesImages').disabled = S.noImages;
    $('sesText').textContent = done + ' of ' + n + ' frames are analyzed.';
    $('refVal').disabled = $('refPos').value === 'none'; $('refText').textContent = 'Length (' + unit('u') + '), empty = automatic';
    $('saveProfile').disabled = !(shown && S.line); $('saveStreaks').disabled = !(S.raw[S.pair] && S.raw[S.pair].tx);
    setBusy();
  }

  /* ---------- Viewer ---------- */

  const side = () => +($('toggle').getAttribute('aria-pressed') === 'true');
  let backdrop = null, backdropKey = '';
  async function loadBackdrop() {
    if (!S.frames.length) return;
    const i = frameIndex(S.pair, side()), pre = $('showPre').checked ? mode() === 'streak' ? {} : preSettings() : null;
    const key = S.epoch + '|' + i + '|' + JSON.stringify(pre) + $('background').checked;
    if (key === backdropKey) return;
    backdropKey = key;
    let img = await S.get(i);
    if (pre) {
      const bg = $('background').checked ? (await meanBackground())[side()] : null;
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
    plasma: ['#0d0887', '#4c02a1', '#7e03a8', '#a92395', '#cc4778', '#e56b5d', '#f89540', '#fdc527', '#f0f921'],
    jet: ['#000080', '#0000ff', '#0080ff', '#00ffff', '#80ff80', '#ffff00', '#ff8000', '#ff0000', '#800000'],
    gray: ['#000000', '#202020', '#404040', '#606060', '#808080', '#9f9f9f', '#bfbfbf', '#dfdfdf', '#ffffff'],
    cyc: ['#6e40aa', '#4c6edb', '#1ac7c2', '#40f373', '#aff05b', '#ff8c38', '#fe4b83', '#be3caf', '#6e40aa']
  };
  const lut = Object.fromEntries(Object.entries(stops).map(([k, s]) => {
    const c = s.map(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)));
    return [k, Array.from({ length: 256 }, (_, i) => { const t = i / 255 * 8, j = Math.min(7, Math.floor(t)); return c[j].map((a, q) => Math.round(a + (c[j + 1][q] - a) * (t - j))); })];
  }));
  const mapOf = k => $('cmap').value !== 'auto' ? lut[$('cmap').value] : lut[k === 'angle' ? 'cyc' : Q[k][3] ? 'div' : 'seq'];

  const mapOn = () => /both|contour/.test($('plotType').value);
  function range(k) {
    let lo = num('cMin'), hi = num('cMax');
    if (k === 'angle') { lo ??= -180; hi ??= 180; }
    if (lo === null || hi === null) {
      const a = PIV.percentile(shown[k], 0.005), b = PIV.percentile(shown[k], 0.995);
      if (Q[k][3]) { const m = Math.max(Math.abs(a), Math.abs(b)) || 1; lo ??= -m; hi ??= m; } else { lo ??= k === 'corr' ? Math.min(0, a) : 0; hi ??= b || 1; }
    }
    return hi > lo ? [lo, hi] : [lo, lo + 1];
  }

  /* Distance between drawn vectors, line width, and length of a displacement of one pixel. */
  function vectorScale(t, px) {
    const step = shown.w > 1 ? shown.px[1] - shown.px[0] : 16, every = num('every') || Math.max(1, Math.ceil(13 * px / (step * t.s)));
    const ref = PIV.percentile(Float64Array.from(shown.pu, (u, i) => Math.hypot(u, shown.pv[i])), 0.95) || 1;
    return { every, ref, wide: Math.min(10, Math.max(0.25, num('vWidth') ?? 1)) * 1.1 * px, len: every * step * t.s / ref * 0.95 * (num('vScale') || 1) };
  }
  function arrow(c, x, y, u, v, wide, px) {
    const L = Math.hypot(u, v), a = Math.atan2(v, u), hd = Math.min(L * 0.45, 4 * px + 2 * wide);
    c.moveTo(x, y); c.lineTo(x + u, y + v);
    if (L > 2 * px) for (const e of [2.6, -2.6]) { c.moveTo(x + u, y + v); c.lineTo(x + u + hd * Math.cos(a + e), y + v + hd * Math.sin(a + e)); }
  }
  /* Size of the figure text relative to 13 px, from the font size in points (96 px per 25.4 mm). */
  const textUnit = px => px * Math.min(36, Math.max(4, num('fontSize') ?? 10)) * 96 / 72 / 13;
  const textFont = z => 13 * z + 'px ' + $('fontName').value;
  /* Reference vector in a corner of the box [x0, y0, x1, y1]. */
  function refVector(c, t, px, box) {
    const pos = $('refPos').value;
    if (pos === 'none' || !shown || !/both|vectors/.test($('plotType').value)) return;
    const { ref, wide, len } = vectorScale(t, px), k = velocityScale()[0], p = Math.pow(10, Math.floor(Math.log10(ref * k))), typed = num('refVal');
    const val = typed > 0 ? typed : [5, 2, 1].find(q => q * p <= ref * k * 1.001) * p, L = val / k * len, z = textUnit(px), m = 8 * z;
    c.save();
    c.font = textFont(z); c.textBaseline = 'middle'; c.textAlign = 'left';
    const label = fmt(val) + ' ' + unit('u'), w = L + c.measureText(label).width + 3 * m, h = 28 * z;
    const x = /left/.test(pos) ? box[0] + m : box[2] - m - w, y = /top/.test(pos) ? box[1] + m : box[3] - m - h;
    c.fillStyle = '#ffffffe6'; c.fillRect(x, y, w, h);
    c.beginPath(); arrow(c, x + m, y + h / 2, L, 0, wide, px);
    c.strokeStyle = c.fillStyle = '#000'; c.lineWidth = wide; c.stroke();
    c.fillText(label, x + L + 2 * m, y + h / 2);
    c.restore();
  }

  let autoLayer = {};
  /* Draws the scene. t: { s, x, y } maps image pixels to device-independent canvas pixels. */
  function scene(c, t, px) {
    const X = x => x * t.s + t.x, Y = y => y * t.s + t.y, { w, h } = S.size, k = mapOn() ? $('quantity').value : '';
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
    if (shown && k && k !== 'angle' && $('lines').checked) {
      const [lo, hi] = range(k), n = clampInt('levels', 2, 50, 10), f = shown[k], w1 = shown.w;
      c.beginPath();
      for (let q = 1; q < n; q++) {
        const L = lo + (hi - lo) * q / n;
        for (let y = 0; y < shown.h - 1; y++) for (let x = 0; x < w1 - 1; x++) {
          const i = y * w1 + x, z = [f[i], f[i + 1], f[i + w1 + 1], f[i + w1]], p = [];
          if (z.some(v => v !== v)) continue;
          // Crossings on the four cell edges, joined in pairs
          for (let e = 0; e < 4; e++) {
            const a = z[e], b = z[(e + 1) % 4];
            if ((a > L) === (b > L)) continue;
            const t = (L - a) / (b - a), P = [[0, 0], [1, 0], [1, 1], [0, 1]], s0 = P[e], s1 = P[(e + 1) % 4];
            p.push([x + s0[0] + (s1[0] - s0[0]) * t, y + s0[1] + (s1[1] - s0[1]) * t]);
          }
          const st = shown.px[1] - shown.px[0];
          for (let e = 0; e + 1 < p.length; e += 2) {
            c.moveTo(X(shown.px[0] + p[e][0] * st + 0.5), Y(shown.py[0] + p[e][1] * st + 0.5));
            c.lineTo(X(shown.px[0] + p[e + 1][0] * st + 0.5), Y(shown.py[0] + p[e + 1][1] * st + 0.5));
          }
        }
      }
      c.strokeStyle = $('colLines').value; c.lineWidth = px; c.stroke();
    }
    if (shown && /both|vectors/.test($('plotType').value)) {
      const { every, wide, len } = vectorScale(t, px);
      for (const [types, color] of [[[1, 3], $('colValid').value], [[2], $('colInter').value]]) {
        c.beginPath();
        for (let y = every >> 1; y < shown.h; y += every) for (let x = every >> 1; x < shown.w; x += every) {
          const i = y * shown.w + x, u = shown.pu[i] * len, v = shown.pv[i] * len;
          if (u !== u || !types.includes(shown.type[i])) continue;
          arrow(c, X(shown.px[x] + 0.5), Y(shown.py[y] + 0.5), u, v, wide, px);
        }
        c.strokeStyle = color; c.lineWidth = wide; c.lineCap = c.lineJoin = 'round'; c.stroke(); c.lineCap = 'butt'; c.lineJoin = 'miter';
      }
    }
    if (shown && $('streams').checked) {
      c.beginPath();
      for (const l of streamlines(clampInt('streamN', 3, 60, 14))) l.forEach((p, i) => i ? c.lineTo(X(p[0] + 0.5), Y(p[1] + 0.5)) : c.moveTo(X(p[0] + 0.5), Y(p[1] + 0.5)));
      c.strokeStyle = $('colStream').value; c.lineWidth = 1.6 * px; c.stroke();
    }
    const path = (pts, close) => { c.beginPath(); pts.forEach(p => c.lineTo(X(p[0] + 0.5), Y(p[1] + 0.5))); if (close) c.closePath(); };
    const seen = view() === 'frame' && mode() === 'streak' && $('skShow').checked && S.raw[S.pair];
    if (seen && seen.tx) {
      c.beginPath();
      seen.tx.forEach((x, i) => { const y = seen.ty[i], u = seen.tu[i] / 2, v = seen.tv[i] / 2; c.moveTo(X(x - u + 0.5), Y(y - v + 0.5)); c.lineTo(X(x + u + 0.5), Y(y + v + 0.5)); });
      c.strokeStyle = $('skColor').value; c.lineWidth = 1.5 * px; c.stroke();
    }
    const single = view() === 'frame', auto = single && S.autoMasks.get(S.pair);
    if (auto) {
      if (autoLayer.runs !== auto) {
        const o = Object.assign(document.createElement('canvas'), { width: w, height: h }), q = o.getContext('2d'), d = q.createImageData(w, h), m = unpackMask(auto, new Uint8Array(w * h));
        for (let i = 0; i < m.length; i++) if (m[i]) { d.data[4 * i] = 200; d.data[4 * i + 1] = d.data[4 * i + 2] = 32; d.data[4 * i + 3] = 153; }
        q.putImageData(d, 0, 0);
        autoLayer = { runs: auto, image: o };
      }
      c.drawImage(autoLayer.image, t.x, t.y, w * t.s, h * t.s);
    }
    for (const m of single ? [...S.masks, ...(S.frameMasks.get(S.pair) || [])] : S.masks) { path(m, true); c.fillStyle = '#c8202099'; c.fill(); }
    if (S.area) { path(S.area, true); c.strokeStyle = '#ffe14d'; c.lineWidth = 2 * px; c.stroke(); }
    if (S.line) { path(S.line); c.strokeStyle = '#000'; c.lineWidth = 5 * px; c.stroke(); c.strokeStyle = '#ffe14d'; c.lineWidth = 2.5 * px; c.stroke(); }
    return { X, Y, path };
  }
  /* Streamlines from a regular grid of seeds, second-order integration in both directions. */
  function streamlines(n) {
    if (shown.w < 3 || shown.h < 3) return [];
    const st = shown.px[1] - shown.px[0], W = shown.w, H = shown.h, cell = Math.max(1, W / n / 3), cw = Math.ceil(W / cell), used = new Int32Array(cw * Math.ceil(H / cell)), out = [];
    const at = (x, y) => {
      if (x < 0 || y < 0 || x > W - 1 || y > H - 1) return null;
      const i = Math.min(Math.floor(x), W - 2), j = Math.min(Math.floor(y), H - 2), p = x - i, q = y - j, k = j * W + i;
      const f = a => (a[k] * (1 - p) + a[k + 1] * p) * (1 - q) + (a[k + W] * (1 - p) + a[k + W + 1] * p) * q, u = f(shown.pu), v = f(shown.pv), L = Math.hypot(u, v);
      return L > 1e-6 ? [u / L, v / L] : null;
    };
    const cellOf = (x, y) => Math.floor(y / cell) * cw + Math.floor(x / cell), rows = Math.max(2, Math.round(n * H / W));
    let id = 0;
    for (let b = 0; b < rows; b++) for (let a = 0; a < n; a++) {
      const x0 = (a + 0.5) / n * (W - 1), y0 = (b + 0.5) / rows * (H - 1);
      if (used[cellOf(x0, y0)]) continue;
      id++;
      const half = [1, -1].map(s => {
        const l = []; let x = x0, y = y0;
        for (let i = 0; i < 1500; i++) {
          const d = at(x, y), m = d && at(x + s * 0.2 * d[0], y + s * 0.2 * d[1]);
          if (!m) break;
          x += s * 0.4 * m[0]; y += s * 0.4 * m[1];
          if (x < 0 || y < 0 || x > W - 1 || y > H - 1) break;
          const o = used[cellOf(x, y)];
          if (o && o !== id) break;
          used[cellOf(x, y)] = id;
          l.push([shown.px[0] + x * st, shown.py[0] + y * st]);
          if (i > 20 && Math.hypot(x - x0, y - y0) < 0.3) break;
        }
        return l;
      });
      out.push([...half[1].reverse(), [shown.px[0] + x0 * st, shown.py[0] + y0 * st], ...half[0]]);
    }
    return out;
  }
  /* Space for the color bar around the image: left, right, top, bottom. */
  function barInset(px) {
    const p = $('barPos').value;
    if (!shown || !mapOn() || p === 'none') return [0, 0, 0, 0];
    px = textUnit(px);
    return ['left', 'right', 'top', 'bottom'].map(q => q !== p ? 0 : (q === 'left' || q === 'right' ? 112 : 68) * px);
  }
  /* Draws the color bar into the strip (x, y, w, h) next to the image. */
  function colorbar(c, x, y, w, h, px, ink) {
    const k = $('quantity').value, [lo, hi] = range(k), m = mapOf(k), flat = /top|bottom/.test($('barPos').value);
    px = textUnit(px);
    const pad = (flat ? 40 : 24) * px, len = (flat ? w : h) - 2 * pad, n = 4;
    c.font = textFont(px); c.textBaseline = 'middle';
    for (let i = 0; i < 256; i++) {
      c.fillStyle = 'rgb(' + m[i] + ')';
      if (flat) c.fillRect(x + pad + len * i / 256, y + 8 * px, len / 256 + (i < 255 ? 1 : 0), 16 * px);
      else c.fillRect(x + 28 * px, y + pad + len * (1 - (i + 1) / 256), 16 * px, len / 256 + (i ? 1 : 0));
    }
    c.strokeStyle = c.fillStyle = ink; c.lineWidth = px;
    if (flat) c.strokeRect(x + pad, y + 8 * px, len, 16 * px); else c.strokeRect(x + 28 * px, y + pad, 16 * px, len);
    c.textAlign = flat ? 'center' : 'left';
    for (let i = 0; i <= n; i++) {
      const t = tick(lo + (hi - lo) * i / n);
      if (flat) c.fillText(t, x + pad + len * i / n, y + 36 * px); else c.fillText(t, x + 50 * px, y + pad + len * (1 - i / n));
    }
    c.textAlign = 'center';
    c.font = textFont(px * Math.min(1, (flat ? w : h) / c.measureText(barTitle()).width)); // long titles shrink to the bar
    if (flat) c.fillText(barTitle(), x + w / 2, y + 56 * px);
    else { c.save(); c.translate(x + 14 * px, y + h / 2); c.rotate(-Math.PI / 2); c.fillText(barTitle(), 0, 0); c.restore(); }
  }
  const barTitle = () => { const k = $('quantity').value; return k ? Q[k][0] + (unit(k) ? ' (' + unit(k) + ')' : '') : ''; };

  function draw() {
    const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    if (!r.width) return;
    if (canvas.width !== Math.round(r.width * dpr) || canvas.height !== Math.round(r.height * dpr)) { canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#050806'; g.fillRect(0, 0, r.width, r.height);
    if (!S.size || !S.frames.length) return;
    const [bl, br, bt, bb] = barInset(1), v = S.view, iw = r.width - bl - br, ih = r.height - bt - bb;
    $('msg').style.bottom = bb + 10 + 'px'; $('hint').style.top = bt + 10 + 'px';
    if (v.fit) { v.s = Math.min(iw / S.size.w, ih / S.size.h); v.x = bl + (iw - S.size.w * v.s) / 2; v.y = bt + (ih - S.size.h * v.s) / 2; }
    if ($('refPos').value === 'bottom left') $('msg').style.bottom = bb + 10 + 44 * textUnit(1) + 'px';
    g.save(); g.beginPath(); g.rect(bl, bt, iw, ih); g.clip();
    const { X, Y, path } = scene(g, v, 1);
    refVector(g, v, 1, [Math.max(bl, X(0)), Math.max(bt, Y(0)), Math.min(bl + iw, X(S.size.w)), Math.min(bt + ih, Y(S.size.h))]);
    if (S.roi) { g.strokeStyle = '#4db8ff'; g.lineWidth = 2; g.strokeRect(X(S.roi[0]), Y(S.roi[1]), S.roi[2] * v.s, S.roi[3] * v.s); }
    if (S.distance) { path(S.distance); g.strokeStyle = '#ff7ad9'; g.lineWidth = 2; g.stroke(); }
    if (S.scaleLine) { path(S.scaleLine); g.strokeStyle = '#4db8ff'; g.lineWidth = 2; g.stroke(); }
    if (S.origin) { const x = X(S.origin[0] + 0.5), y = Y(S.origin[1] + 0.5); g.strokeStyle = '#4db8ff'; g.lineWidth = 2; g.beginPath(); g.moveTo(x - 9, y); g.lineTo(x + 9, y); g.moveTo(x, y - 9); g.lineTo(x, y + 9); g.stroke(); }
    if (S.draft.length) {
      const pts = S.hover ? [...S.draft, S.hover] : S.draft;
      g.strokeStyle = '#ffe14d'; g.lineWidth = 2;
      if (S.tool === 'roi' && pts.length > 1) { const [a, b] = [pts[0], pts[pts.length - 1]]; g.strokeRect(X(Math.min(a[0], b[0])), Y(Math.min(a[1], b[1])), Math.abs(a[0] - b[0]) * v.s, Math.abs(a[1] - b[1]) * v.s); }
      else {
        const close = S.hover && nearStart(S.hover);
        path(close ? S.draft : pts, close);
        if (S.tool !== 'profile' && S.draft.length > 1) { g.fillStyle = '#ffe14d33'; g.fill(); }
        g.stroke(); g.fillStyle = '#ffe14d';
        if (S.tool !== 'profile' && S.draft.length > 2) { g.beginPath(); g.arc(X(S.draft[0][0] + 0.5), Y(S.draft[0][1] + 0.5), close ? 11 : 8, 0, 7); if (close) g.fill(); else g.stroke(); }
        for (const p of S.draft) g.fillRect(X(p[0] + 0.5) - 3, Y(p[1] + 0.5) - 3, 6, 6); }
    }
    g.restore();
    if (bl + br + bt + bb) colorbar(g, br ? r.width - br : 0, bb ? r.height - bb : 0, bl + br || r.width, bt + bb || r.height, 1, '#dfeee5');
  }

  /* ---------- Drawing tools ---------- */

  const hints = {
    roi: 'Drag a rectangle around the region to analyze.', mask: 'Click the corners of the mask.',
    scale: 'Drag along a known distance in the image.', profile: 'Click the points of the line.', area: 'Click the corners of the area.', distance: 'Drag between two points.',
    origin: 'Click the position of the coordinate origin.', delete: 'Click vectors to delete them.'
  };
  /* Mask list that the drawing tools change. */
  const scopeMasks = () => $('maskScope').value === 'frame' ? S.frameMasks.get(S.pair) || [] : S.masks;
  const isPoly = t => t === 'mask' || t === 'profile' || t === 'area';
  function setTool(t) {
    S.tool = S.tool === t ? null : t; S.draft = []; S.hover = null;
    document.querySelectorAll('[data-tool]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tool === S.tool));
    $('stage').classList.toggle('draw', !!S.tool);
    $('hint').hidden = !S.tool; $('hintDone').hidden = $('hintUndo').hidden = !isPoly(S.tool);
    $('hintDone').textContent = S.tool === 'mask' ? 'Close and set mask' : S.tool === 'area' ? 'Close area' : 'Finish line';
    if (S.tool) { $('hint').firstElementChild.textContent = hints[S.tool]; say(''); }
    if (isPoly(S.tool)) { polyHint(); canvas.focus({ preventScroll: true }); }
    draw();
  }
  const minPoints = () => S.tool === 'profile' ? 2 : 3;
  const nearStart = p => S.tool !== 'profile' && S.draft.length > 2 && Math.hypot(p[0] - S.draft[0][0], p[1] - S.draft[0][1]) * S.view.s < 14;
  function polyHint() {
    const n = S.draft.length, ready = n >= minPoints(), what = S.tool === 'mask' ? 'mask' : S.tool === 'area' ? 'area' : 'line';
    $('hintDone').disabled = !ready; $('hintUndo').disabled = !n;
    $('hint').firstElementChild.textContent = !ready ? hints[S.tool] : S.tool === 'profile'
      ? 'Double-click or press Enter to finish the line.' : 'Click the first point, double-click or press Enter to close the ' + what + '.';
  }
  function undoPoint() { S.draft.pop(); polyHint(); draw(); }
  function finishTool() {
    if (isPoly(S.tool) && S.draft.length < minPoints()) return;
    const d = S.draft, t = S.tool, inX = v => Math.max(0, Math.min(S.size.w, Math.round(v))), inY = v => Math.max(0, Math.min(S.size.h, Math.round(v)));
    if (t === 'mask') { if ($('maskScope').value === 'frame' && !S.frameMasks.has(S.pair)) S.frameMasks.set(S.pair, []); scopeMasks().push(d.map(p => p.map(q => +q.toFixed(1)))); S.valid.clear(); }
    if (d.length > 1) {
      const [a, b] = [d[0], d[d.length - 1]], L = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (t === 'roi') {
        const x = inX(Math.min(a[0], b[0])), y = inY(Math.min(a[1], b[1])), w = inX(Math.max(a[0], b[0])) - x, h = inY(Math.max(a[1], b[1])) - y;
        if (Math.min(w, h) < minRegion()) { setTool(t); return say('The region must be at least as large as the first window (' + minRegion() + ' px).', true); }
        S.roi = [x, y, w, h];
      }
      if (t === 'scale' && L > 2) { S.scaleLine = [a, b]; $('refPx').value = +L.toFixed(2); S.valid.clear(); }
      if (t === 'distance' && L > 0) S.distance = [a, b];
      if (t === 'profile') S.line = d.slice();
      if (t === 'area' && d.length > 2) S.area = d.slice();
    }
    setTool(t);
    if (t === 'roi' && anyResult()) say('Select Analyze to apply the new region.');
    if (t === 'mask') say('Mask ' + scopeMasks().length + ($('maskScope').value === 'frame' ? ' of frame ' + (S.pair + 1) : '') + ' is set.' + (anyResult() ? ' Vectors inside are excluded. A new analysis also refines the vectors along its edge.' : ''));
    refresh();
  }
  const at = e => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left - S.view.x) / S.view.s - 0.5, (e.clientY - r.top - S.view.y) / S.view.s - 0.5]; };
  let drag = null;
  canvas.addEventListener('pointerdown', e => {
    if (!S.size || e.button) return;
    const p = at(e);
    if (!S.tool) { if (e.pointerType === 'touch' && S.view.fit) return; drag = { x: e.clientX, y: e.clientY, vx: S.view.x, vy: S.view.y }; canvas.setPointerCapture(e.pointerId); return; }
    if (isPoly(S.tool)) { if (nearStart(p)) return finishTool(); const q = S.draft[S.draft.length - 1]; if (!q || Math.hypot(q[0] - p[0], q[1] - p[1]) * S.view.s > 5) S.draft.push(p); polyHint(); draw(); return; }
    if (S.tool === 'origin') { S.origin = p.map(q => +q.toFixed(1)); setTool('origin'); return refresh(); }
    if (S.tool === 'delete') {
      if (!shown || view() === 'mean' || view() === 'phase') return say('Select a single analyzed frame before deleting vectors.', true);
      const i = nearest(p);
      if (i >= 0 && shown.type[i]) { const k = resultKey(), l = S.deleted.get(k) || []; if (!l.includes(i)) l.push(i); S.deleted.set(k, l); S.valid.delete(k); refresh(); }
      return;
    }
    canvas.setPointerCapture(e.pointerId); drag = { draw: true }; S.draft = [p];
  });
  canvas.addEventListener('pointermove', e => {
    if (!S.size) return;
    const p = at(e);
    if (drag && drag.draw) { S.draft = [S.draft[0], p]; draw(); }
    else if (drag) { S.view.fit = false; S.view.x = drag.vx + e.clientX - drag.x; S.view.y = drag.vy + e.clientY - drag.y; draw(); }
    else if (isPoly(S.tool) && S.draft.length) { S.hover = p; draw(); }
    probe(p);
  });
  canvas.addEventListener('pointerup', () => { const d = drag; drag = null; if (d && d.draw) finishTool(); });
  canvas.addEventListener('pointercancel', () => { drag = null; S.draft = []; draw(); });
  canvas.addEventListener('pointerleave', () => probe([-1e9, -1e9]));
  canvas.addEventListener('dblclick', () => { if (isPoly(S.tool)) finishTool(); });
  canvas.addEventListener('contextmenu', e => { if (isPoly(S.tool)) { e.preventDefault(); finishTool(); } });
  addEventListener('keydown', e => { if (S.tool && e.key === 'Escape') setTool(S.tool); if (isPoly(S.tool) && !/INPUT|SELECT/.test(e.target.tagName)) {
      if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); finishTool(); }
      if (e.key === 'Backspace') { e.preventDefault(); undoPoint(); }
    } });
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
  const fill = (id, list) => $(id).replaceChildren(...list.flatMap(([a, b]) => [Object.assign(document.createElement('dt'), { textContent: a }), Object.assign(document.createElement('dd'), { textContent: b })]));
  function probe(p) {
    const i = nearest(p), k = $('quantity').value, no = 'N/A', L = calibration().on ? [1000, ' mm'] : [1, ' px'];
    const w = shown ? shown.w : 1, ok = i >= 0;
    fill('probe', [['x', ok ? fmt(shown.x[i % w] * L[0]) + L[1] : no], ['y', ok ? fmt(shown.y[(i / w) | 0] * L[0]) + L[1] : no],
      ['u', ok ? fmt(shown.u[i]) + ' ' + unit('u') : no], ['v', ok ? fmt(shown.v[i]) + ' ' + unit('v') : no],
      ...(k ? [[Q[k][0], ok ? fmt(shown[k][i]) + ' ' + unit(k) : no]] : [])]);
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

  /* Bilinear sampling along the poly-line, 200 intervals of equal length. */
  function profile() {
    if (!shown || !S.line || shown.w < 2 || shown.h < 2) return null;
    const pts = S.line, cum = [0], sc = calibration().scale, st = shown.px[1] - shown.px[0], n = 200, out = [];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const get = (f, x, y) => {
      const gx = (x - shown.px[0]) / st, gy = (y - shown.py[0]) / st;
      if (gx < 0 || gy < 0 || gx > shown.w - 1 || gy > shown.h - 1) return NaN;
      const i = Math.min(Math.floor(gx), shown.w - 2), j = Math.min(Math.floor(gy), shown.h - 2), p = gx - i, q = gy - j, k = j * shown.w + i;
      return (f[k] * (1 - p) + f[k + 1] * p) * (1 - q) + (f[k + shown.w] * (1 - p) + f[k + shown.w + 1] * p) * q;
    };
    for (let i = 0, k = 1; i <= n; i++) {
      const s = i / n * cum[cum.length - 1];
      while (k < pts.length - 1 && s > cum[k]) k++;
      const t = (s - cum[k - 1]) / (cum[k] - cum[k - 1] || 1), x = pts[k - 1][0] + (pts[k][0] - pts[k - 1][0]) * t, y = pts[k - 1][1] + (pts[k][1] - pts[k - 1][1]) * t;
      out.push({ s: s * sc, at: q => get(shown[q], x, y) });
    }
    return out;
  }
  /* Distance, angle, and area values. */
  function extracts() {
    const c = calibration(), cal = c.on, len = v => cal ? fmt(v * c.scale * 1000) + ' mm' : fmt(v) + ' px', k = $('quantity').value || 'speed';
    if (S.distance) {
      const [a, b] = S.distance, dx = b[0] - a[0], dy = b[1] - a[1];
      fill('distOut', [['Distance', len(Math.hypot(dx, dy))], ['Horizontal', len(Math.abs(dx))], ['Vertical', len(Math.abs(dy))], ['Angle', fmt(Math.atan2(c.yUp ? -dy : dy, dx) * 180 / Math.PI) + '°']]);
    } else fill('distOut', []);
    if (!shown || !S.area) return fill('areaOut', []);
    const st = (shown.px[1] - shown.px[0]) * c.scale, P = S.area;
    let n = 0, sum = 0, circ = 0, max = -Infinity, min = Infinity;
    for (let j = 0; j < shown.h; j++) for (let i = 0; i < shown.w; i++) {
      const x = shown.px[i], y = shown.py[j], v = shown[k][j * shown.w + i];
      if (!PIV.inPolygon(P, x, y) || v !== v) continue;
      n++; sum += v; circ += shown.vorticity[j * shown.w + i] || 0; max = Math.max(max, v); min = Math.min(min, v);
    }
    let area = 0;
    P.forEach((p, i) => { const q = P[(i + 1) % P.length]; area += p[0] * q[1] - q[0] * p[1]; });
    area = Math.abs(area) / 2 * c.scale * c.scale;
    fill('areaOut', [['Parameter', Q[k][0]], ['Vectors in area', String(n)], ['Mean', n ? fmt(sum / n) + ' ' + unit(k) : 'N/A'], ['Minimum', n ? fmt(min) + ' ' + unit(k) : 'N/A'], ['Maximum', n ? fmt(max) + ' ' + unit(k) : 'N/A'],
      ['Area', cal ? fmt(area * 1e6) + ' mm²' : fmt(area) + ' px²'], ['Circulation', fmt(circ * st * st) + (cal ? ' m²/s' : ' px²/frame')]]);
  }
  function charts() {
    const p = $('prof'), k = $('quantity').value || 'speed', u = unit(k);
    p.replaceChildren(); stats();
    $('profNote').textContent = Q[k][0] + (u ? ' (' + u + ')' : '');
    if (!p.clientWidth) return;
    if (!shown) return empty(p, 'No analysis yet.');
    const q = profile();
    if (!q) return empty(p, 'No poly-line drawn yet.');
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
    if (!shown) return fill('stats', [['Vectors', 'N/A']]);
    const c = [0, 0, 0, 0]; shown.type.forEach(t => c[t]++);
    const n = c[1] + c[2] + c[3], un = unit('u'), U = PIV.meanStd(shown.u), V = PIV.meanStd(shown.v), M = PIV.meanStd(shown.speed);
    const ext = (a, f, s) => { let m = s; for (const q of a) if (q === q) m = f(m, q); return isFinite(m) ? fmt(m) + ' ' + un : 'N/A'; };
    fill('stats', [
      ['Mean u', fmt(U.mean) + ' ± ' + fmt(U.std) + ' ' + un], ['Mean v', fmt(V.mean) + ' ± ' + fmt(V.std) + ' ' + un],
      ['Max u', ext(shown.u, Math.max, -Infinity)], ['Min u', ext(shown.u, Math.min, Infinity)], ['Max v', ext(shown.v, Math.max, -Infinity)], ['Min v', ext(shown.v, Math.min, Infinity)],
      ['Mean magnitude', fmt(M.mean) + ' ± ' + fmt(M.std) + ' ' + un], ['Max magnitude', ext(shown.speed, Math.max, -Infinity)],
      ...(shown.unc.some(q => q === q) ? [['Mean uncertainty u', fmt(PIV.meanStd(shown.uncU).mean) + ' ' + un], ['Mean uncertainty v', fmt(PIV.meanStd(shown.uncV).mean) + ' ' + un]] : []),
      ['Vectors', n.toLocaleString('en-US') + ' (' + shown.w + ' x ' + shown.h + ')'],
      ...(view() === 'mean' || view() === 'phase' ? [] : [['Valid', (n ? 100 * (c[1] + c[3]) / n : 0).toFixed(1) + ' %']])]);
  }

  /* ---------- Plot window: velocity limits, histogram, scatter plot ---------- */

  const W = { kind: null, mode: 'rect', zoom: 1, draft: null, ax: null, data: null };
  const plot = $('plot'), pc = plot.getContext('2d');
  function plotOpen(kind, mode) {
    if (S.tool) setTool(S.tool);
    W.kind = kind; W.mode = mode || W.mode; W.zoom = 1; W.draft = null;
    $('plotWin').hidden = false;
    plotDraw();
  }
  function plotClose() { W.kind = W.draft = null; $('plotWin').hidden = true; }

  /* Unfiltered displacements of the current frame or of all analyzed frames. */
  function limitData() {
    const ens = view() === 'ensemble', list = ens ? ['ensemble'] : $('limAll').checked ? donePairs() : S.raw[S.pair] ? [S.pair] : [], u = [], v = [];
    for (const p of list) { const f = ens ? masked(S.ensemble, null) : masked(S.raw[p], p); for (let i = 0; i < f.u.length; i++) if (f.type[i] && f.u[i] === f.u[i]) { u.push(f.u[i]); v.push(f.v[i]); } }
    return [u, v];
  }
  function plotAxes(xr, yr, xl, yl) {
    const r = plot.getBoundingClientRect(), dpr = window.devicePixelRatio || 1, w = r.width, h = r.height, L = 78, R = 18, T = 14, B = 52;
    plot.width = Math.round(w * dpr); plot.height = Math.round(h * dpr);
    pc.setTransform(dpr, 0, 0, dpr, 0, 0); pc.fillStyle = '#fff'; pc.fillRect(0, 0, w, h);
    const x = v => L + (v - xr[0]) / (xr[1] - xr[0]) * (w - L - R), y = v => h - B - (v - yr[0]) / (yr[1] - yr[0]) * (h - T - B);
    pc.font = '14px Inter, system-ui, sans-serif'; pc.strokeStyle = '#d9dedb'; pc.fillStyle = '#111'; pc.lineWidth = 1; pc.textBaseline = 'middle';
    pc.textAlign = 'center';
    for (const v of ticks(xr[0], xr[1], Math.max(2, Math.floor(w / 110)))) { pc.beginPath(); pc.moveTo(x(v), T); pc.lineTo(x(v), h - B); pc.stroke(); pc.fillText(fmt(v), x(v), h - B + 15); }
    pc.textAlign = 'right';
    for (const v of ticks(yr[0], yr[1], Math.max(2, Math.floor(h / 70)))) { pc.beginPath(); pc.moveTo(L, y(v)); pc.lineTo(w - R, y(v)); pc.stroke(); pc.fillText(fmt(v), L - 7, y(v)); }
    pc.textAlign = 'center'; pc.fillText(xl, (L + w - R) / 2, h - 13);
    pc.save(); pc.translate(15, (T + h - B) / 2); pc.rotate(-Math.PI / 2); pc.fillText(yl, 0, 0); pc.restore();
    pc.strokeStyle = '#111'; pc.strokeRect(L, T, w - L - R, h - T - B);
    W.ax = { x, y, L, T, w: w - L - R, h: h - T - B, inv: (px, py) => [xr[0] + (px - L) / (w - L - R) * (xr[1] - xr[0]), yr[0] + (h - B - py) / (h - T - B) * (yr[1] - yr[0])] };
    pc.save(); pc.beginPath(); pc.rect(L, T, w - L - R, h - T - B); pc.clip();
    return W.ax;
  }
  const span = a => { let lo = Infinity, hi = -Infinity; for (const v of a) if (v === v) { if (v < lo) lo = v; if (v > hi) hi = v; } if (!(hi > lo)) { lo = (isFinite(lo) ? lo : 0) - 0.5; hi = lo + 1; } const m = (hi - lo) * 0.04; return [lo - m, hi + m]; };
  function points(us, vs, A, color) {
    pc.fillStyle = color;
    const st = Math.max(1, Math.ceil(us.length / 200000)), d = us.length > 20000 ? 1.5 : 2.4;
    for (let i = 0; i < us.length; i += st) pc.fillRect(A.x(us[i]) - d / 2, A.y(vs[i]) - d / 2, d, d);
  }
  const FREQ = { u: 'u velocity', v: 'v velocity', speed: 'Velocity magnitude', sub: 'Sub-pixel displacement', shown: '' };

  function plotDraw() {
    if (!W.kind) return;
    const isLim = W.kind === 'limits', un = unit('u');
    document.querySelectorAll('.limOnly').forEach(e => { e.hidden = !isLim; });
    $('winRect').setAttribute('aria-pressed', W.mode === 'rect'); $('winFree').setAttribute('aria-pressed', W.mode === 'free');
    plot.style.cursor = isLim ? 'crosshair' : 'default';
    W.data = null;
    if (isLim) {
      $('plotTitle').textContent = 'Velocity limits';
      const [ku, kv] = velocityScale(), [pu, pv] = limitData();
      if (!pu.length) { $('plotNote').textContent = 'This frame has no analysis yet.'; plotAxes([0, 1], [0, 1], 'u', 'v'); return pc.restore(); }
      let xr = span(pu.map(q => q * ku)), yr = span(pv.map(q => q * kv));
      if (W.zoom > 1) {
        const mid = (a, k) => PIV.percentile(a, 0.5) * k, z = (r, m) => { const hw = (r[1] - r[0]) / 2 / W.zoom; return [m - hw, m + hw]; };
        xr = z(xr, mid(pu, ku)); yr = z(yr, mid(pv, kv));
      }
      const A = plotAxes(xr, yr, 'u (' + un + ')', 'v (' + un + ')'), R = S.rect && S.rect.map((q, i) => q ?? (i % 2 ? Infinity : -Infinity));
      const good = [[], []], bad = [[], []];
      W.data = [['u [' + un + ']', 'v [' + un + ']', 'inside']];
      for (let i = 0; i < pu.length; i++) {
        const ok = !(R && (pu[i] < R[0] || pu[i] > R[1] || pv[i] < R[2] || pv[i] > R[3])) && !(S.region && !PIV.inPolygon(S.region, pu[i], pv[i])), t = ok ? good : bad;
        t[0].push(pu[i] * ku); t[1].push(pv[i] * kv);
        W.data.push([n7(pu[i] * ku), n7(pv[i] * kv), ok ? 1 : 0]);
      }
      points(bad[0], bad[1], A, '#d9480f'); points(good[0], good[1], A, '#00853a');
      const shape = (P, dash) => { pc.beginPath(); P.forEach(q => pc.lineTo(A.x(q[0]), A.y(q[1]))); pc.closePath(); pc.setLineDash(dash); pc.strokeStyle = '#0b3d91'; pc.lineWidth = 2; pc.stroke(); pc.fillStyle = '#0b3d9112'; pc.fill(); pc.setLineDash([]); };
      if (S.rect) { const [a, b, c, d] = displayRect().map((q, i) => q ?? (i < 2 ? xr : yr)[i % 2]); shape([[a, c], [b, c], [b, d], [a, d]], []); }
      if (S.region) shape(S.region.map(q => [q[0] * ku, q[1] * kv]), []);
      if (W.draft && W.draft.length > 1) shape(W.mode === 'rect' ? [W.draft[0], [W.draft[1][0], W.draft[0][1]], W.draft[1], [W.draft[0][0], W.draft[1][1]]] : W.draft, [6, 4]);
      pc.restore();
      $('plotNote').textContent = (S.rect || S.region ? (100 * good[0].length / pu.length).toFixed(1) + ' % of the vectors are inside the limits. ' : '') +
        (W.mode === 'rect' ? 'Drag a rectangle around the valid velocities.' : 'Drag a freehand outline around the valid velocities.');
      return;
    }
    if (!shown) { plotAxes([0, 1], [0, 1], '', ''); pc.restore(); $('plotNote').textContent = 'This frame has no analysis yet.'; return; }
    const use = a => Array.from(a).filter((v, i) => v === v && shown.type[i]);
    $('plotNote').textContent = { mean: 'Time average', phase: 'Phase ' + (phase() + 1), ensemble: 'Ensemble correlation', frame: 'Frame ' + (S.pair + 1) }[view()];
    if (W.kind === 'scatter') {
      $('plotTitle').textContent = 'Scatter plot u and v';
      const x = use(shown.u), y = use(shown.v), A = plotAxes(span(x), span(y), 'u (' + un + ')', 'v (' + un + ')');
      points(x, y, A, '#c92a2a'); pc.restore();
      W.data = [['u [' + un + ']', 'v [' + un + ']'], ...x.map((v, i) => [n7(v), n7(y[i])])];
      return;
    }
    const s = $('histSel').value, q = $('quantity').value || 'speed', key = s === 'shown' ? q : s, name = s === 'shown' ? Q[q][0] : FREQ[s];
    const val = s === 'sub' ? [...use(shown.fu), ...use(shown.fv)].map(v => Math.abs(v) % 1) : use(shown[key]), uq = s === 'sub' ? 'px' : unit(key), bins = clampInt('bins', 2, 1000, 100);
    let [lo, hi] = s === 'sub' ? [0, 1] : [Infinity, -Infinity];
    if (s !== 'sub') { for (const v of val) { if (v < lo) lo = v; if (v > hi) hi = v; } if (!(hi > lo)) { lo = (val[0] || 0) - 0.5; hi = lo + 1; } }
    const count = new Array(bins).fill(0);
    for (const v of val) count[Math.min(bins - 1, Math.floor((v - lo) / (hi - lo) * bins))]++;
    $('plotTitle').textContent = 'Histogram: ' + name;
    const label = name + (uq ? ' (' + uq + ')' : ''), A = plotAxes([lo, hi], [0, Math.max(1, ...count) * 1.05], label, 'Frequency');
    pc.fillStyle = '#00853a';
    count.forEach((n, i) => { const x0 = A.x(lo + (hi - lo) * i / bins), x1 = A.x(lo + (hi - lo) * (i + 1) / bins), y = A.y(n); pc.fillRect(x0, y, Math.max(1, x1 - x0 - (x1 - x0 > 4 ? 1 : 0)), A.T + A.h - y); });
    pc.restore();
    W.data = [['bin center' + (uq ? ' [' + uq + ']' : ''), 'frequency'], ...count.map((n, i) => [n7(lo + (hi - lo) * (i + 0.5) / bins), n])];
  }
  const limitsChanged = () => { S.valid.clear(); refresh(); };
  const plotAt = e => { const r = plot.getBoundingClientRect(), A = W.ax; return A.inv(Math.min(A.L + A.w, Math.max(A.L, e.clientX - r.left)), Math.min(A.T + A.h, Math.max(A.T, e.clientY - r.top))); };
  let plotting = false;
  plot.addEventListener('pointerdown', e => { if (W.kind !== 'limits' || e.button) return; plot.setPointerCapture(e.pointerId); plotting = true; W.draft = [plotAt(e)]; });
  plot.addEventListener('pointermove', e => { if (!plotting) return; const p = plotAt(e); if (W.mode === 'rect') W.draft[1] = p; else W.draft.push(p); plotDraw(); });
  plot.addEventListener('pointercancel', () => { plotting = false; W.draft = null; plotDraw(); });
  plot.addEventListener('pointerup', () => {
    if (!plotting) return;
    plotting = false;
    const d = W.draft, A = W.ax; W.draft = null;
    const wide = Math.max(...d.map(p => A.x(p[0]))) - Math.min(...d.map(p => A.x(p[0]))), high = Math.max(...d.map(p => A.y(p[1]))) - Math.min(...d.map(p => A.y(p[1])));
    if (wide < 4 || high < 4) return plotDraw();
    if (W.mode === 'rect') setRect([d[0][0], d[1][0], d[0][1], d[1][1]]);
    else { const [ku, kv] = velocityScale(), st = Math.max(1, Math.floor(d.length / 200)); S.region = d.filter((_, i) => i % st === 0).map(p => [p[0] / ku, p[1] / kv]); }
    limitsChanged();
  });
  plot.addEventListener('wheel', e => { if (W.kind !== 'limits') return; e.preventDefault(); W.zoom = Math.min(200, Math.max(1, W.zoom * Math.exp(-e.deltaY * 0.002))); plotDraw(); }, { passive: false });
  $('winIn').onclick = () => { W.zoom = Math.min(200, W.zoom * 1.6); plotDraw(); };
  $('winOut').onclick = () => { W.zoom = Math.max(1, W.zoom / 1.6); plotDraw(); };
  $('winClose').onclick = plotClose;
  $('limRect').onclick = $('winRect').onclick = () => W.kind === 'limits' ? (W.mode = 'rect', plotDraw()) : plotOpen('limits', 'rect');
  $('limFree').onclick = $('winFree').onclick = () => W.kind === 'limits' ? (W.mode = 'free', plotDraw()) : plotOpen('limits', 'free');
  const auto = () => { if (W.kind !== 'limits') plotOpen('limits', 'free'); const P = PIV.autoLimits(...limitData()); if (!P) return say('Automatic limits were not found.', true); S.region = P; W.mode = 'free'; limitsChanged(); };
  $('limAuto').onclick = $('winAuto').onclick = auto;
  $('limClear').onclick = $('winClear').onclick = () => { S.rect = S.region = null; limitsChanged(); };
  $('limAll').onchange = plotDraw;
  for (const id of ['uMin', 'uMax', 'vMin', 'vMax']) $(id).addEventListener('change', () => setRect(['uMin', 'uMax', 'vMin', 'vMax'].map(num)));
  $('histDraw').onclick = () => plotOpen('hist'); $('scatDraw').onclick = () => plotOpen('scatter');
  $('histSel').addEventListener('change', plotDraw); $('bins').addEventListener('change', plotDraw);
  $('winPng').onclick = () => exporting(async () => save('piv_' + W.kind + '.png', await new Promise(q => plot.toBlob(q, 'image/png'))))();
  $('winCsv').onclick = () => exporting(() => save('piv_' + W.kind + '.csv', csv(W.data)))();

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
  const cols = ['u', 'v', 'speed', 'vorticity', 'divergence', 'shear', 'strain', 'q', 'corr', 'uncU', 'uncV'];
  const head = () => { const cal = calibration().on; return ['x [' + (cal ? 'm' : 'px') + ']', 'y [' + (cal ? 'm' : 'px') + ']', ...cols.map(k => k + (unit(k) ? ' [' + unit(k).replace('²', '^2') + ']' : '')), 'type']; };
  function rows(d, first) {
    const o = [];
    for (let i = 0; i < d.w * d.h; i++) if (d.type[i]) o.push([...first, n7(d.x[i % d.w]), n7(d.y[(i / d.w) | 0]), ...cols.map(k => n7(d[k][i])), d.type[i]]);
    return o;
  }
  /* Plain text formats of Tecplot and ParaView (legacy VTK). Rows are written with ascending y. */
  function gridFile(kind) {
    const d = shown, w = d.w, h = d.h, ys = Array.from({ length: h }, (_, j) => j), z = (v, none = '0') => v === v ? String(+v.toPrecision(7)) : none;
    const val = (k, n) => z(d[k][n], /^unc/.test(k) ? '-1' : '0'); // replaced vectors have no uncertainty
    if (h > 1 && d.y[1] < d.y[0]) ys.reverse();
    const at = f => ys.flatMap(j => Array.from({ length: w }, (_, i) => f(j * w + i, i, j)));
    if (kind === 'tec') return ['TITLE = "' + ABOUT.name + '"', 'VARIABLES = "x" "y" ' + cols.map(k => '"' + k + '"').join(' ') + ' "type"', 'ZONE I=' + w + ', J=' + h + ', F=POINT',
      ...at((n, i, j) => [z(d.x[i]), z(d.y[j]), ...cols.map(k => val(k, n)), d.type[n]].join(' '))].join('\n') + '\n';
    const o = ['# vtk DataFile Version 3.0', ABOUT.name, 'ASCII', 'DATASET STRUCTURED_GRID', 'DIMENSIONS ' + w + ' ' + h + ' 1', 'POINTS ' + w * h + ' double',
      ...at((n, i, j) => z(d.x[i]) + ' ' + z(d.y[j]) + ' 0'), 'POINT_DATA ' + w * h, 'VECTORS velocity double', ...at(n => z(d.u[n]) + ' ' + z(d.v[n]) + ' 0')];
    for (const k of cols.slice(2)) o.push('SCALARS ' + k + ' double 1', 'LOOKUP_TABLE default', ...at(n => val(k, n)));
    o.push('SCALARS type int 1', 'LOOKUP_TABLE default', ...at(n => d.type[n]));
    return o.join('\n') + '\n';
  }
  $('saveTec').onclick = () => exporting(() => save(stem() + '.dat', new Blob([gridFile('tec')], { type: 'text/plain' })))();
  $('saveVtk').onclick = () => exporting(() => save(stem() + '.vtk', new Blob([gridFile('vtk')], { type: 'text/plain' })))();
  const four = n => String(n + 1).padStart(4, '0');
  const stem = () => ({ mean: 'piv_average', ensemble: 'piv_ensemble', phase: 'piv_phase_' + four(phase()), frame: 'piv_frame_' + four(S.pair) })[view()];
  $('saveCsv').onclick = exporting(() => save(stem() + '.csv', csv([head(), ...rows(shown, [])])));
  $('saveAll').onclick = exporting(() => {
    const name = view() === 'phase' ? 'phase' : 'frame', o = [[name, ...head()]];
    for (const [n, f] of allResults()) for (const q of rows(physical(f), [n])) o.push(q);
    return save('piv_all_' + name + 's.csv', csv(o));
  });
  /* Variables of the MAT file. list: [number, validated field, raw field or null, result key] per frame; one frame gives matrices, several give cells. */
  function matVariables(list, single) {
    const c = calibration(), k = velocityScale(), smooth = $('useSmooth').checked, cells = {}, put = (name, v) => { (cells[name] ??= []).push(v); };
    for (const [, f, raw, key] of list) {
      const d = physical(f), { w, h } = d, m = data => data ? { w, h, data } : null, plain = smooth && raw ? PIV.validateField(raw, { ...validationSettings(key), smooth: 0 }) : f;
      const first = raw || f, scaled = (a, q) => m(Float64Array.from(a, z => z * q));
      put('x', m(Float64Array.from({ length: w * h }, (_, i) => d.x[i % w]))); put('y', m(Float64Array.from({ length: w * h }, (_, i) => d.y[(i / w) | 0])));
      put('u_original', scaled(first.u, k[0])); put('v_original', scaled(first.v, k[1])); put('typevector_original', m(first.type));
      put('u_filtered', scaled(plain.u, k[0])); put('v_filtered', scaled(plain.v, k[1])); put('typevector_filtered', m(f.type));
      put('u_smoothed', smooth ? scaled(f.u, k[0]) : null); put('v_smoothed', smooth ? scaled(f.v, k[1]) : null);
      for (const [name, q] of [['u_component', 'u'], ['v_component', 'v'], ['velocity_magnitude', 'speed'], ['vorticity', 'vorticity'], ['divergence', 'divergence'], ['q_criterion', 'q'], ['shear_rate', 'shear'], ['strain_rate', 'strain'], ['vectorangle', 'angle'],
        ['correlation_map', 'corr'], ['uncertainty_map', 'unc'], ['uncertainty_u', 'uncU'], ['uncertainty_v', 'uncV'], ['std_u', 'stdU'], ['std_v', 'stdV'], ['tke', 'tke']]) put(name, m(d[q]));
    }
    const o = Object.fromEntries(Object.entries(cells).map(([name, v]) => [name, single ? v[0] : v]));
    return {
      ...o, frame: single ? list[0][0] : { w: 1, h: list.length, data: list.map(e => e[0]) }, calxy: c.scale, calu: k[0], calv: k[1], units: c.on ? '[m] respectively [m/s]' : '[px] respectively [px/frame]',
      information: ['Variable names follow the MAT export of PIVlab.', 'With several frames, each variable is a cell array and "frame" lists the frame or phase numbers.', 'typevector: 0 masked, 1 measured, 2 replaced or rejected, 3 second correlation peak.',
        'u_original, v_original: result of the correlation.', 'u_filtered, v_filtered: after validation and interpolation.', 'u_smoothed, v_smoothed: after smoothing, empty if smoothing is off.', 'u_component, v_component and the derived quantities include smoothing and the subtracted flow.', 'uncertainty_*: standard uncertainty (one standard deviation).']
    };
  }
  $('saveMat').onclick = exporting(() => {
    const v = view(), f = v === 'mean' ? averageOf(donePairs()) : v === 'phase' ? averageOf(phaseFrames()) : field(resultKey());
    const raw = v === 'frame' ? masked(S.raw[S.pair], S.pair) : v === 'ensemble' ? masked(S.ensemble, null) : null;
    return save(stem() + '.mat', MatFile.file(matVariables([[v === 'phase' ? phase() + 1 : v === 'frame' ? S.pair + 1 : 0, f, raw, resultKey()]], true)));
  });
  $('saveMatAll').onclick = exporting(() => save(view() === 'phase' ? 'piv_all_phases.mat' : 'piv_all_frames.mat', MatFile.file(matVariables(allResults().map(([n, f, raw]) => [n, f, raw && masked(raw, n - 1), n - 1]), false))));
  $('saveStreaks').onclick = exporting(() => {
    const t = S.raw[S.pair], c = calibration(), [ku, kv] = velocityScale(), o = c.origin || [0, c.yUp ? c.height - 1 : 0], L = c.on ? 'm' : 'px', un = unit('u');
    return save(stem() + '_streaks.csv', csv([['x [' + L + ']', 'y [' + L + ']', 'u [' + un + ']', 'v [' + un + ']', 'speed [' + un + ']', 'path length [px]', 'streak width [px]'],
      ...Array.from(t.tx, (x, i) => { const len = Math.hypot(t.tu[i], t.tv[i]); return [(x - o[0]) * c.scale, (c.yUp ? -1 : 1) * (t.ty[i] - o[1]) * c.scale, t.tu[i] * ku, t.tv[i] * kv, len * ku, len, t.tw[i]].map(n7); })]));
  });
  $('saveProfile').onclick = exporting(() => {
    const L = calibration().on ? 'm' : 'px';
    return save(stem() + '_profile.csv', csv([['distance [' + L + ']', ...head().slice(2, -1)], ...profile().map(e => [n7(e.s), ...cols.map(k => n7(e.at(k)))])]));
  });
  /* Draws the figure with its color bar. px: drawing units per 1/96 inch, W: width. open(w, h) returns the context. */
  function figure(W, px, open) {
    const pad = 8 * px, [bl, br, bt, bb] = barInset(px), iw = W - 2 * pad - bl - br, z = iw / S.size.w, ih = S.size.h * z, x = pad + bl, y = pad + bt;
    if (iw < W / 4) throw new Error('The figure is too narrow for this font size.');
    const H = ih + 2 * pad + bt + bb, q = open(W, H), t = { s: z, x, y };
    q.fillStyle = '#ffffff'; q.fillRect(0, 0, W, H);
    q.save(); q.beginPath(); q.rect(x, y, iw, ih); q.clip();
    scene(q, t, px); refVector(q, t, px, [x, y, x + iw, y + ih]);
    q.restore();
    if (bl + br) colorbar(q, br ? x + iw : pad, y, bl + br, ih, px, '#000');
    if (bt + bb) colorbar(q, x, bb ? y + ih : pad, iw, bt + bb, px, '#000');
    return q;
  }
  const figureSize = () => [Math.min(1000, Math.max(30, num('figWidth') ?? 190)), Math.min(1200, Math.max(72, num('figDpi') ?? 300))];
  $('savePng').onclick = exporting(async () => {
    const [mm, dpi] = figureSize();
    const q = figure(Math.round(mm / 25.4 * dpi), dpi / 96, (w, h) => {
      const c = Object.assign(document.createElement('canvas'), { width: w, height: Math.round(h) }), g2 = c.getContext('2d');
      if (!g2 || Math.max(w, h) > 16384) throw new Error(Figure.tooLarge);
      return g2;
    });
    await save(stem() + '.png', await Figure.png(q.canvas, dpi));
  });
  $('saveSvg').onclick = exporting(() => {
    const [mm, dpi] = figureSize();
    return save(stem() + '.svg', figure(mm / 25.4 * 96, 1, (w, h) => new Figure.SvgContext(w, h, dpi / 96)).blob(mm));
  });
  $('saveSet').onclick = exporting(() => save('piv_settings.json', new Blob([JSON.stringify(readSettings(), null, 2)], { type: 'application/json' })));
  const point = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite), pointList = (P, n) => Array.isArray(P) && P.length >= n && P.every(point) ? P : null;
  function applySettings(o) {
    if (!o || !o.fields || typeof o.fields !== 'object') throw new Error('This file does not contain settings of this program.');
    applyFields(o.fields.mode ? o.fields : { ...o.fields, mode: 'dual' }); checkPasses();
    const list = o.times && typeof o.times === 'object' ? o.times : {};
    S.times = Object.fromEntries(['dual', 'single', 'streak'].filter(m => Array.isArray(list[m])).map(m => [m, [String(list[m][0]), String(list[m][1])]]));
    shownMode = mode(); syncMode();
    const r = o.roi;
    S.roi = Array.isArray(r) && r.length === 4 && r.every(q => Number.isInteger(q) && q >= 0) && S.size && r[0] + r[2] <= S.size.w && r[1] + r[3] <= S.size.h ? r : null;
    S.masks = Array.isArray(o.masks) ? o.masks.filter(m => pointList(m, 3)) : [];
    S.origin = point(o.origin) ? o.origin : null;
    const L = o.limits || {}, q = L.rectangle;
    S.rect = Array.isArray(q) && q.length === 4 && q.every(z => z === null || Number.isFinite(z)) ? q : null;
    S.region = pointList(L.region, 3);
    remember();
  }
  $('loadSet').onchange = async e => {
    try {
      applySettings(JSON.parse(await e.target.files[0].text()));
      resetResults(); say('Settings loaded. Select Analyze to apply them.');
    } catch (err) { fail(err instanceof SyntaxError ? new Error('This file does not contain settings of this program.') : err); }
    e.target.value = '';
  };

  /* ---------- Sessions ---------- */

  $('saveSes').onclick = exporting(async () => {
    if (S.busy) throw new Error('The analysis is still running. Save the session when it has finished.');
    say('Saving the session.');
    const meta = {
      software: ABOUT.name, version: 1, settings: readSettings(), size: S.size, frames: S.frames.map(f => f.name), pair: S.pair, side: side(), view: view(), frameMasks: [...S.frameMasks], autoMasks: [...S.autoMasks],
      deleted: [...S.deleted], line: S.line, area: S.area, distance: S.distance, scaleLine: S.scaleLine
    };
    await save('piv_session.bpiv', await Session.pack(meta, S.raw, S.ensemble, $('sesImages').checked && !S.noImages ? S.frames : null));
    say('Session saved.');
  });
  async function loadSession(file) {
    try {
      say('Loading the session.');
      const { header: o, raw, ensemble, frames } = await Session.unpack(file);
      const m = o.settings && o.settings.fields && o.settings.fields.mode;
      $('mode').value = ['single', 'streak'].includes(m) ? m : 'dual'; syncMode();
      await openFrames(frames);
      $('example').value = '';
      applySettings(o.settings);
      S.raw = raw; S.ensemble = ensemble;
      const frameList = l => (Array.isArray(l) ? l : []).filter(e => Array.isArray(e) && Number.isInteger(e[0]) && Array.isArray(e[1])), area = S.size.w * S.size.h;
      S.frameMasks = new Map(frameList(o.frameMasks).map(([p, l]) => [p, l.filter(m => pointList(m, 3))]));
      S.autoMasks = new Map(frameList(o.autoMasks).filter(([, l]) => l.every(q => Number.isInteger(q) && q >= 0) && l.reduce((a, q) => a + q, 0) === area));
      S.deleted = new Map((Array.isArray(o.deleted) ? o.deleted : []).filter(e => Array.isArray(e) && Array.isArray(e[1]) && e[1].every(Number.isInteger)));
      S.line = pointList(o.line, 2); S.area = pointList(o.area, 3); S.distance = pointList(o.distance, 2); S.scaleLine = pointList(o.scaleLine, 2);
      S.pair = Math.min(Math.max(0, pairCount() - 1), Math.max(0, o.pair | 0));
      $('toggle').setAttribute('aria-pressed', String(!!o.side)); for (const q of $('view').options) q.disabled = false;
      $('view').value = ['mean', 'phase', 'ensemble'].includes(o.view) ? o.view : o.mean ? 'mean' : 'frame';
      refresh();
      say('Session loaded: ' + raw.filter(Boolean).length + ' of ' + pairCount() + ' frames analyzed.');
    } catch (e) { fail(e); }
  }
  $('loadSes').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) loadSession(f); };

  /* ---------- Events ---------- */

  const allPairs = () => Array.from({ length: pairCount() }, (_, i) => i);
  $('runAll').onclick = () => ensembleMode() ? runEnsemble() : run(allPairs());
  $('runOne').onclick = () => run([S.pair]);
  $('stop').onclick = () => { stop(); say('Analysis stopped.'); refresh(); };
  $('side').onsubmit = e => e.preventDefault();
  const open = files => files.length === 1 && /\.bpiv$/i.test(files[0].name) ? loadSession(files[0]) : Images.fromFiles(files).then(openFrames).then(() => { $('example').value = ''; say(S.frames.length + ' images opened, ' + pairCount() + ' pairs.' + (S.frames.length % 2 && $('sequence').value === 'pairs' ? ' The last image has no partner and is ignored.' : '')); }).catch(fail);
  $('files').onchange = e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) open(f); };
  $('stage').addEventListener('dragover', e => e.preventDefault());
  $('stage').addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length) open([...e.dataTransfer.files]); });
  /* Settings that belong to the built-in examples. The scale and the times are typical values of an air flow. */
  const exampleSettings = {
    single: { sgW1: 64, sgW2: 48, sgStep: 16, sgMin: 5, sgMax: 26, sgDir: 0, refPx: 720, refMm: 144, dt: 400, dtUnit: 'us' },
    streak: { skT: '', skMin: 8, skMax: 70, skD: 3, skDir: 0, skStep: 32, skR: 48, refPx: 720, refMm: 144, dt: 1, dtUnit: 'ms' }
  };
  async function openExample(name) {
    if (name !== 'synthetic') $('mode').value = exampleSettings[name] ? name : 'dual';
    $('sequence').value = 'pairs'; syncMode();
    await openFrames(examples[name]());
    for (const [id, v] of Object.entries(exampleSettings[name] || {})) $(id).value = v;
    lastUnit = $('dtUnit').value;
    await run([0]);
  }
  $('example').onchange = e => { if (e.target.value) openExample(e.target.value).catch(fail); };
  $('mode').addEventListener('change', () => { syncMode(); clearFrameMasks(); resetResults(); say(S.frames.length ? 'Check the settings of this mode, then select Analyze.' : 'Select Load images to start.'); });
  $('sequence').addEventListener('change', () => { clearFrameMasks(); resetResults(); });
  $('pair').oninput = e => { S.pair = +e.target.value; refresh(); };
  document.querySelectorAll('[data-tool]').forEach(b => { b.setAttribute('aria-pressed', false); b.onclick = () => { if (S.size) setTool(b.dataset.tool); }; });
  $('hintCancel').onclick = () => setTool(S.tool); $('hintDone').onclick = () => finishTool(); $('hintUndo').onclick = undoPoint;
  $('roiClear').onclick = () => { S.roi = null; refresh(); };
  $('amOne').onclick = () => makeAutoMasks([S.pair]); $('amAll').onclick = () => makeAutoMasks(allPairs());
  $('showMean').onclick = () => { $('view').value = 'mean'; refresh(); }; $('showPhase').onclick = () => { $('view').value = 'phase'; refresh(); };
  const maskRemoved = () => { S.valid.clear(); if (anyResult()) say('Select Analyze to calculate the vectors in the uncovered region.'); refresh(); };
  $('maskUndo').onclick = () => { scopeMasks().pop(); maskRemoved(); };
  $('amClear').onclick = () => { S.autoMasks.clear(); maskRemoved(); };
  $('originClear').onclick = () => { S.origin = null; refresh(); };
  $('deleteUndo').onclick = () => { S.deleted.get(resultKey()).pop(); S.valid.delete(resultKey()); refresh(); };
  
  $('maskClear').onclick = () => { S.masks = []; S.frameMasks.clear(); maskRemoved(); };
  $('lineClear').onclick = () => { S.line = null; refresh(); };
  $('areaClear').onclick = () => { S.area = null; refresh(); };
  $('clearAll').onclick = resetResults;
  // A new unit keeps the same time, so the typed value is converted
  $('dtUnit').addEventListener('change', () => { const v = num('dt'), u = $('dtUnit').value; if (v > 0) { const t = seconds(v, lastUnit); $('dt').value = +(u === 'fps' ? 1 / t : t * (u === 'us' ? 1e6 : 1000)).toPrecision(12); } lastUnit = u; });
  $('calClear').onclick = () => { for (const id of ['refPx', 'refMm', 'dt']) $(id).value = ''; S.scaleLine = null; S.valid.clear(); refresh(); };
  $('autoScale').onclick = () => { $('cMin').value = $('cMax').value = ''; refresh(); };
  $('meanU').onclick = () => { $('subU').value = +((num('subU') || 0) + PIV.meanStd(shown.u).mean).toPrecision(5); refresh(); };
  $('meanV').onclick = () => { $('subV').value = +((num('subV') || 0) + PIV.meanStd(shown.v).mean).toPrecision(5); refresh(); };
  $('toggle').onclick = () => { $('toggle').setAttribute('aria-pressed', !side()); refresh(); };
  $('list').onchange = e => { const i = +e.target.value, s = $('sequence').value === 'series'; const one = mode() !== 'dual'; S.pair = Math.min(pairCount() - 1, s || one ? i : i >> 1); $('toggle').setAttribute('aria-pressed', String(!one && (s ? i > S.pair : i % 2 === 1))); refresh(); };
  $('synMake').onclick = () => { $('sequence').value = 'pairs'; openFrames(examples.synthetic()).then(() => say('Synthetic images created. Select Analyze to process them.')).catch(fail); };
  $('newSession').onclick = () => { closeMenus(); openPanel('images'); stop(); S.frames = []; S.noImages = false; S.size = shown = backdrop = null; backdropKey = ''; S.roi = S.origin = S.line = S.scaleLine = S.distance = S.area = S.rect = S.region = null; S.masks = []; clearFrameMasks(); S.times = {}; for (const id of ['refPx', 'refMm', 'dt', 'cMin', 'cMax', 'refVal']) $(id).value = ''; $('subU').value = $('subV').value = 0; $('example').value = ''; resetResults(); say('Select Load images to start.'); };

  /* ---------- Experiment planner ---------- */

  $('plCamera').append(...Object.entries(Planner.cameras).map(([k, c]) => new Option(c[0], k)));
  const time = t => t >= 0.1 ? fmt(t) + ' s' : t >= 1e-3 ? fmt(t * 1000) + ' ms' : fmt(t * 1e6) + ' µs';
  function planInput() {
    const v = id => { const q = num(id); return q > 0 ? q : null; }, gap = num('plGap');
    const i = { w: v('plW'), h: v('plH'), fps: v('plFps'), view: v('plView') && v('plView') / 1000, speed: v('plSpeed'), diameter: v('plD') || 3, light: $('plLight').value, gap: gap > 0 ? gap / 1e6 : null };
    return i.w && i.h && i.fps && i.view && i.speed ? i : null;
  }
  let planned = null;
  function showPlan() {
    const i = planInput(), out = $('plOut');
    $('plGapRow').hidden = $('plLight').value !== 'pulsed';
    out.replaceChildren(); planned = null;
    if (!i) { out.append(Object.assign(document.createElement('p'), { className: 'note', textContent: 'Enter the camera, the view width and the largest flow speed.' })); return; }
    const p = Planner.plan(i), pixel = num('plPixel'), one = q => +q.toPrecision(3);
    planned = { i, p };
    const card = (key, title, verdict, rows) => {
      const d = document.createElement('div'), l = document.createElement('dl'), b = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Use these settings' });
      d.className = 'plan' + (p.best === key ? ' best' : '');
      d.append(Object.assign(document.createElement('h3'), { textContent: title }), Object.assign(document.createElement('p'), { textContent: (p.best === key ? 'Recommended. ' : '') + verdict }), l);
      l.append(...rows.flatMap(([a, q]) => [Object.assign(document.createElement('dt'), { textContent: a }), Object.assign(document.createElement('dd'), { textContent: q })]));
      if (p[key].ok || key === 'pair' && i.light === 'pulsed') { b.onclick = () => usePlan(key); d.append(b); }
      return d;
    };
    const head = document.createElement('dl');
    head.className = 'plain';
    head.append(...[['Scale', fmt(p.scale * 1e6) + ' µm/px'], ...(pixel > 0 ? [['Magnification', fmt(pixel * 1e-6 / p.scale)]] : []), ['Movement at ' + fmt(i.fps) + ' fps', fmt(one(p.shift)) + ' px'], ['Longest light time for sharp particles', time(p.blur)]]
      .flatMap(([a, q]) => [Object.assign(document.createElement('dt'), { textContent: a }), Object.assign(document.createElement('dd'), { textContent: q })]));
    const pulsed = i.light === 'pulsed', px = q => fmt(one(q)) + ' px', needs = 'A light source with two short pulses is needed.';
    const cards = {
      series: card('series', 'Dual frame, continuous recording', p.series.ok ? 'Consecutive images are used as pairs.' : 'The particles move ' + px(p.shift) + ' between images. The limit for this camera is ' + p.limit / 4 + ' px.',
        p.series.ok ? [['Frame rate', fmt(one(p.series.fps)) + ' fps'], ['Exposure or light time', 'up to ' + time(p.series.exposure)], ['Movement', px(p.series.move)], ['First area', p.series.window + ' px']] : []),
      pair: card('pair', 'Dual frame, dual pulse', !pulsed ? needs : !p.pair.known ? 'Possible if the camera can start the second exposure within ' + time(p.pair.dt) + ' after the first one.' : p.pair.ok ? 'The first pulse is at the end of image A, the second at the start of image B.' : 'The gap between two exposures is longer than the time between the pulses.',
        pulsed ? [['Time between pulses', time(p.pair.dt)], ['Pulse length', 'up to ' + time(p.pair.pulse)], ['Movement', px(p.pair.move)], ['First area', p.pair.window + ' px']] : []),
      single: card('single', 'Single frame, dual pulse', pulsed ? 'Both pulses are recorded in one exposure. The flow needs one main direction.' : needs,
        pulsed ? [['Time between pulses', time(p.single.dt)], ['Pulse length', 'up to ' + time(p.single.pulse)], ['Movement', px(p.single.move)], ['First area', p.single.window + ' px']] : []),
      streak: card('streak', 'Streak velocimetry', p.streak.ok ? 'One longer exposure with continuous light. The flow needs one main direction.' : 'The exposure would be longer than the time between images at this frame rate.',
        [['Exposure or light time', time(p.streak.exposure)], ['Path of the particles', px(p.streak.move)]])
    };
    out.append(head, ...Object.keys(cards).sort((a, b) => (b === p.best) - (a === p.best) || p[b].ok - p[a].ok).map(k => cards[k]));
  }
  /* Enters the planned values in the analysis and calibration settings. */
  function usePlan(key) {
    const { i, p } = planned, q = p[key], set = (id, v) => { $(id).value = v; }, r = v => +v.toPrecision(4);
    set('mode', key === 'single' || key === 'streak' ? key : 'dual'); syncMode();
    if (mode() === 'dual') {
      set('sequence', key === 'series' ? 'series' : 'pairs');
      const w = q.window; set('passes', w > 64 ? 4 : w > 32 ? 3 : 2);
      set('w1', w); set('step1', w / 2);
      for (let k = 2; k <= 4; k++) set('w' + k, Math.max(16, Math.round(w / 2 ** (k - 1) / 2) * 2));
      checkPasses();
    } else if (key === 'single') { set('sgW1', q.window); set('sgW2', Math.min(48, q.window)); set('sgMin', r(q.min)); set('sgMax', q.max); } else { set('skMin', r(q.min)); set('skMax', q.max); set('skD', r(i.diameter)); }
    if (key === 'series') { set('dt', r(q.fps)); set('dtUnit', 'fps'); } else { set('dt', r((key === 'streak' ? q.exposure : q.dt) * 1e6)); set('dtUnit', 'us'); }
    lastUnit = $('dtUnit').value;
    set('refPx', i.w); set('refMm', r(i.view * 1000)); S.scaleLine = null;
    remember(); clearFrameMasks(); resetResults();
    say('The planned settings and the calibration are set. The frames must be recorded with these values.');
  }
  $('plCamera').onchange = () => { const c = Planner.cameras[$('plCamera').value]; ['plW', 'plH', 'plPixel', 'plFps'].forEach((id, k) => { if (c[k + 1]) $(id).value = c[k + 1]; }); showPlan(); };
  document.querySelector('[data-panel="planner"]').addEventListener('input', showPlan);

  /* ---------- Image quality ---------- */

  $('qualityRun').onclick = async () => {
    try {
      if (!S.frames.length || S.noImages) throw new Error('Load images first.');
      $('qualityOut').replaceChildren();
      say('Checking the images.');
      const m = mode(), a = await S.get(frameIndex(S.pair, 0)), b = m === 'dual' ? await S.get(frameIndex(S.pair, 1)) : null, mask = maskArray(S.pair), [, , W, H] = S.roi || [0, 0, a.w, a.h];
      await new Promise(q => setTimeout(q, 30));
      const q = PIV.imageQuality(a, S.roi), list = [], add = (level, name, value, text) => list.push({ level, name, value, text });
      if (q.brightness < 0.12) add(1, 'Brightness', fmt(Math.round(100 * q.brightness)) + ' % of full scale', 'The particles are dark. More light, a longer exposure or more gain is recommended.');
      else add(0, 'Brightness', fmt(Math.round(100 * q.brightness)) + ' % of full scale', 'Good.');
      if (q.saturated > 0.002) add(1, 'Saturated pixels', fmt(100 * q.saturated) + ' %', 'Bright regions are cut off. Less light is recommended, or a mask over reflections.');
      add(q.contrast < 4 ? 2 : q.contrast < 8 ? 1 : 0, 'Particles compared with noise', q.contrast > 200 ? 'very high' : fmt(+q.contrast.toPrecision(2)) + ' times', q.contrast < 4 ? 'Particles hardly stand out. More light or larger particles are needed.' : q.contrast < 8 ? 'Usable. More light improves the result.' : 'Good.');
      if (m !== 'streak') {
        const small = q.diameter < 1.8, large = q.diameter > 6;
        add(small || large ? 1 : 0, 'Particle image diameter', q.diameter <= 1.5 ? 'below 2 px' : fmt(+q.diameter.toPrecision(2)) + ' px', small ? 'Small particles pull the displacement to whole pixels. A slightly defocused lens or a smaller aperture helps.' : large ? 'Large particles need large areas. A sharper focus is recommended.' : 'Good. The best range is 2 to 4 px.');
        const set = modeSettings(), win = set.windows[set.windows.length - 1], n = q.density * win * win / (m === 'single' ? 2 : 1), pool = ensembleMode() ? pairCount() : 1;
        // Limits from image pairs with known motion: below 1.2 more than 20 % outliers, below 4 up to 10 %
        const [low, good] = m === 'single' ? [3, 6] : [1.2, 4];
        add(n * pool < low ? 2 : n * pool < good ? 1 : 0, 'Particles per final area (' + win + ' px)', fmt(+n.toPrecision(2)) + (pool > 1 ? ' x ' + pool + ' frames' : ''), n * pool < good ? 'At least ' + good + ' are recommended: ' + (n > 0 ? Math.ceil(win * Math.sqrt(good / n) / 8) * 8 + ' px areas, ' : '') + (m === 'dual' ? 'ensemble correlation ' : '') + 'or more particles.' : 'Good.');
      }
      const clean = z => PIV.preprocess(z, { background: null, roi: S.roi });
      if (m === 'dual') {
        const big = [256, 128, 64, 32].find(z => z <= Math.min(W, H) / 3) || 32, f = PIV.validateField(PIV.analyze(clean(a), clean(b), mask, { windows: [big], roi: S.roi, subpixel: '3pt', deform: 'linear' }), { medianThreshold: 3, stdThreshold: 7 });
        const d = Float64Array.from(f.u, (u, k) => Math.hypot(u, f.v[k])), max = PIV.percentile(d, 0.98), first = windowList()[0], share = f.type.reduce((s, t) => s + (t === 1), 0) / Math.max(1, f.type.reduce((s, t) => s + (t > 0), 0));
        if (share < 0.7) add(2, 'Largest movement', 'not clear', 'Images A and B do not match well. Check the pairing of the images and the time between them.');
        else add(max > first / 2 ? 2 : max > first / 4 * 1.2 ? 1 : max < 1 ? 1 : 0, 'Largest movement', fmt(+max.toPrecision(3)) + ' px', max > first / 4 * 1.2 ? 'A first area of at least ' + Math.ceil(4 * max / 8) * 8 + ' px is recommended, now ' + first + ' px. A shorter time step also helps.' : max < 1 ? 'Small movement gives a large relative error. A longer time step is recommended.' : 'Good for the first area of ' + first + ' px.');
      }
      if (m === 'streak') {
        const s = streakSettings(), t = PIV.findStreaks(clean(a), mask, s), n = t.x.length, len = Float64Array.from(t.u, (u, k) => Math.hypot(u, t.v[k])), per = n / (W * H) * Math.PI * s.radius ** 2, r = t.rejected, all = n + r.border + r.length + r.overlap;
        add(n < 20 ? 2 : per < 4 ? 1 : 0, 'Streaks found', String(n), n < 20 ? 'Too few streaks. Check the brightness threshold and the path lengths.' : per < 4 ? 'About ' + fmt(+per.toPrecision(2)) + ' per averaging circle. A larger radius or more particles is recommended.' : 'Good.');
        if (n) { const mid = PIV.percentile(len, 0.5); add(mid < 4 * s.diameter ? 1 : 0, 'Typical path length', fmt(+mid.toPrecision(3)) + ' px', mid < 4 * s.diameter ? 'Short streaks give a large relative error. A longer exposure is recommended.' : 'Good.'); }
        if (all) add(r.overlap / all > 0.25 ? 1 : 0, 'Crossing streaks', fmt(+(100 * r.overlap / all).toPrecision(2)) + ' %', r.overlap / all > 0.25 ? 'Fewer particles or a shorter exposure is recommended.' : 'Good.');
      }
      const worst = Math.max(...list.map(e => e.level));
      $('qualityOut').replaceChildren(Object.assign(document.createElement('p'), { textContent: ['The images are suitable.', 'The images are usable. The marked points can be improved.', 'These images are unlikely to give good vectors. See the marked points.'][worst] }),
        ...list.map(e => { const d = document.createElement('div'); d.className = 'check-row l' + e.level; d.append(Object.assign(document.createElement('strong'), { textContent: ['✓ ', '! ', '✕ '][e.level] + e.name + ': ' + e.value }), Object.assign(document.createElement('p'), { className: 'note', textContent: e.text })); return d; }));
      say('Image check of frame ' + (S.pair + 1) + ' finished.');
    } catch (e) { fail(e); }
  };

  /* ---------- Menu bar and panels ---------- */

  const menus = [...document.querySelectorAll('.menu')];
  const closeMenus = () => menus.forEach(m => { m.lastElementChild.hidden = true; m.firstElementChild.setAttribute('aria-expanded', false); });
  const openMenu = m => { closeMenus(); const u = m.lastElementChild; u.hidden = false; u.style.left = ''; m.firstElementChild.setAttribute('aria-expanded', true); const over = u.getBoundingClientRect().right - document.documentElement.clientWidth + 8; if (over > 0) u.style.left = -over + 'px'; };
  function openPanel(name) {
    if (W.kind && name !== (W.kind === 'limits' ? 'valid' : 'stats')) plotClose();
    document.querySelectorAll('.panel').forEach(p => { p.hidden = p.dataset.panel !== name; });
    document.querySelectorAll('[data-open]').forEach(b => { if (b.dataset.open === name) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
    if (S.tool) setTool(S.tool);
    charts();
  }
  menus.forEach(m => {
    m.firstElementChild.onclick = () => m.lastElementChild.hidden ? openMenu(m) : closeMenus();
    m.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse' && menus.some(q => q !== m && !q.lastElementChild.hidden)) openMenu(m); });
  });
  document.querySelectorAll('[data-open]').forEach(b => { b.onclick = () => { closeMenus(); openPanel(b.dataset.open); }; });
  document.addEventListener('click', e => { if (!e.target.closest('.menu')) closeMenus(); });
  addEventListener('keydown', e => { if (e.key === 'Escape') { closeMenus(); if (W.kind && !W.draft) plotClose(); } });

  const analysisIds = new Set(['algo', 'clahe', 'claheSize', 'highpass', 'highpassSize', 'denoise', 'denoiseSize', 'cap', 'stretch', 'background', 'passes', 'w1', 'w2', 'w3', 'w4', 'step1', 'subpixel', 'deform', 'linearCorrelation', 'repeatLastPass', 'noAutocorrelation']);
  const displayIds = new Set(['quantity', 'plotType', 'refPos', 'refVal', 'fontSize', 'fontName', 'figWidth', 'figDpi', 'sesImages', 'lines', 'levels', 'colLines', 'barPos', 'every', 'vScale', 'vWidth', 'cMin', 'cMax', 'opacity', 'cmap', 'colValid', 'colInter', 'streams', 'streamN', 'colStream', 'view', 'period', 'maskScope', 'subU', 'subV', 'histSel', 'bins']);
  $('side').addEventListener('change', e => {
    const id = e.target.id;
    if (e.target.type === 'file' || ['example', 'mode', 'sequence', 'list', 'pair'].includes(id)) { if (id === 'mode') remember(); return; }
    if (id.startsWith('syn') || /^pl[A-Z]/.test(id)) return remember();
    if (/^am[A-Z]/.test(id)) { remember(); if (S.autoMasks.has(S.pair)) makeAutoMasks([S.pair]); return; } // keeps the visible mask up to date
    if (id === 'quantity') $('cMin').value = $('cMax').value = '';
    const passesOk = /^(passes|w[1-4]|step1)$/.test(id) ? checkPasses(id) : true;
    if (passesOk && (analysisIds.has(id) || /^(sg|sk)(?!Show|Color)[A-Z]/.test(id)) && anyResult()) say('Select Analyze to apply the changed settings.');
    if (!displayIds.has(id) && !/^sk(Show|Color)$/.test(id)) S.valid.clear();
    remember(); refresh();
  });
  const watch = new ResizeObserver(() => { draw(); charts(); plotDraw(); });
  watch.observe($('stage'));

  document.title = $('appName').textContent = ABOUT.name;
  $('aboutText').textContent = ABOUT.description;
  $('devLine').hidden = !ABOUT.developer; $('devLine').textContent = 'Developed by ' + ABOUT.developer;
  $('aboutDev').replaceChildren(...[['Developer', ABOUT.developer], ['Affiliation', ABOUT.affiliation], ['Contact', ABOUT.contact], ['Source code', ABOUT.source]].filter(l => l[1]).flatMap(([k, v]) => {
    const href = /^https?:/.test(v) ? v : /^[^\s@]+@[^\s@]+$/.test(v) ? 'mailto:' + v : null, dd = document.createElement('dd');
    dd.append(href ? Object.assign(document.createElement('a'), { href, textContent: v.replace(/^https?:\/\//, '') }) : v);
    return [Object.assign(document.createElement('dt'), { textContent: k }), dd];
  }));

  showPlan(); checkPasses(); syncMode(); openPanel('images'); probe([-1e9, -1e9]);
  openExample('karman').catch(fail);
}
