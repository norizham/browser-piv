/* Accuracy tests of the analysis engine. Run with: node tests/run-tests.js */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib'), PIV = require('../js/piv-core.js');
let failed = 0;
const check = (name, value, limit) => { const ok = value <= limit; if (!ok) failed++; console.log((ok ? 'pass' : 'FAIL') + '  ' + name + ': ' + value.toPrecision(3) + ' (limit ' + limit + ')'); };
const sorted = a => Float64Array.from(a).sort(), at = (a, p) => a[Math.floor(p * (a.length - 1))];

/* Minimal reader for the 8-bit gray PNG examples. */
function readPng(file) {
  const b = fs.readFileSync(file), idat = [];
  let w, h;
  for (let p = 8; p < b.length;) {
    const n = b.readUInt32BE(p), t = b.toString('latin1', p + 4, p + 8), d = b.subarray(p + 8, p + 8 + n);
    if (t === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); if (d[8] !== 8 || d[9] !== 0 || d[12]) throw new Error('unsupported PNG'); }
    if (t === 'IDAT') idat.push(d);
    p += 12 + n;
  }
  const r = zlib.inflateSync(Buffer.concat(idat)), o = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const f = r[y * (w + 1)];
    for (let x = 0; x < w; x++) {
      const a = x ? o[y * w + x - 1] : 0, u = y ? o[(y - 1) * w + x] : 0, c = x && y ? o[(y - 1) * w + x - 1] : 0, q = a + u - c;
      const pa = Math.abs(q - a), pb = Math.abs(q - u), pc = Math.abs(q - c);
      const pred = [0, a, u, (a + u) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? u : c][f];
      o[y * w + x] = r[y * (w + 1) + 1 + x] + pred;
    }
  }
  return { w, h, data: Float32Array.from(o, v => v / 255) };
}

/* 1. Agreement with the original PIVlab code (piv_FFTmulti executed in GNU Octave) */
{
  const dir = path.join(__dirname, '..', 'examples');
  const r = PIV.analyze(readPng(dir + '/karman_01.png'), readPng(dir + '/karman_02.png'), null, { windows: [64, 32, 16], subpixel: '3pt', deform: 'linear' });
  const rows = fs.readFileSync(path.join(__dirname, 'reference', 'karman_pivlab.csv'), 'utf8').trim().split('\n').slice(1).map(l => l.split(',').map(Number)), d = [];
  for (const [x, y, u, v] of rows) { // PIVlab coordinates start at 1
    const i = Math.round((y - 1 - r.y[0]) / r.step) * r.w + Math.round((x - 1 - r.x[0]) / r.step);
    d.push(Math.hypot(u - r.u[i], v - r.v[i]));
  }
  const s = sorted(d);
  check('PIVlab example, median difference (px), ' + d.length + ' vectors', at(s, 0.5), 1e-3);
  check('PIVlab example, 99th percentile difference (px)', at(s, 0.99), 1e-2);
}

/* 2. Synthetic images with a known displacement */
const flows = {
  'uniform shift': [() => [3.3, -1.7], 0.03],
  'rotation': [(x, y) => [-(y - 192) * 0.03, (x - 192) * 0.03], 0.06],
  'shear': [(x, y) => [(y - 192) * 0.03, 0], 0.06]
};
for (const [name, [flow, limit]] of Object.entries(flows)) {
  const s = PIV.synthetic({ w: 384, h: 384, flow, seed: 3 });
  const r = PIV.analyze(s.a, s.b, null, { windows: [64, 32, 16], subpixel: '3pt', deform: 'spline' });
  const f = PIV.validateField(r, { medianThreshold: 3, stdThreshold: 7, interpolate: true });
  let e = 0, n = 0;
  for (let y = 2; y < r.h - 2; y++) for (let x = 2; x < r.w - 2; x++) { const t = flow(r.x[x], r.y[y]), i = y * r.w + x; e += (f.u[i] - t[0]) ** 2 + (f.v[i] - t[1]) ** 2; n += 2; }
  check(name + ', root mean square error (px)', Math.sqrt(e / n), limit);
}

/* Free interrogation areas: correlation against a direct sum, then a four-pass analysis */
{
  for (const n of [14, 16, 30, 34, 38]) {
    const a = new Float64Array(n * n), b = new Float64Array(n * n), o = new Float64Array(n * n), h = n / 2;
    for (let i = 0; i < n * n; i++) { a[i] = Math.abs(Math.sin(i * 12.9)); b[i] = Math.abs(Math.sin(i * 7.3 + 1)); }
    PIV.makeCorrelator(n, false)(a, b, o);
    let e = 0;
    for (let ly = -h; ly < h; ly++) for (let lx = -h; lx < h; lx++) {
      let s = 0;
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) s += a[y * n + x] * b[((y + ly + n) % n) * n + (x + lx + n) % n];
      e = Math.max(e, Math.abs(s - o[(ly + h) * n + lx + h]));
    }
    check('correlation of ' + n + ' px windows, largest error', e, 1e-9);
  }
  const flow = (x, y) => [3 + (y - 192) * 0.01, -2], s = PIV.synthetic({ w: 384, h: 384, flow, seed: 5 });
  const r = PIV.analyze(s.a, s.b, null, { windows: [100, 52, 26, 20], step: 40, subpixel: '3pt', deform: 'spline' });
  let q = 0, c = 0;
  for (let y = 2; y < r.h - 2; y++) for (let x = 2; x < r.w - 2; x++) { const f = flow(r.x[x], r.y[y]), i = y * r.w + x; q += (r.u[i] - f[0]) ** 2 + (r.v[i] - f[1]) ** 2; c += 2; }
  check('four passes 100, 52, 26, 20 px, root mean square error (px)', Math.sqrt(q / c), 0.05);
}

/* 3. Signs and units: rotation of 0.03 rad per frame gives a vorticity of 0.06 per frame */
{
  const w = 21, n = w * w, x = Float64Array.from({ length: w }, (_, i) => i * 8), u = new Float64Array(n), v = new Float64Array(n);
  for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) { u[j * w + i] = (x[j] - 80) * 0.03; v[j * w + i] = -(x[i] - 80) * 0.03; } // counterclockwise on screen
  for (const yUp of [true, false]) {
    const d = PIV.derive({ w, h: w, x, y: x, u, v, type: new Uint8Array(n).fill(1), corr: u }, { scale: 1e-4, dt: 2e-3, yUp, height: 168 });
    check('vorticity error (1/s), y ' + (yUp ? 'up' : 'down'), Math.abs(d.vorticity[220] - 0.06 / 2e-3), 1e-9);
    check('divergence (1/s)', Math.abs(d.divergence[220]), 1e-9);
  }
}
/* Velocity limits and neighbor interpolation on a linear field with two outliers */
{
  const w = 15, h = 11, n = w * h, u = Float64Array.from({ length: n }, (_, i) => 1 + 0.1 * (i % w)), v = Float64Array.from({ length: n }, (_, i) => 0.05 * ((i / w) | 0));
  const type = new Uint8Array(n).fill(1), exact = u.slice(), bad = [5 * w + 7, 2 * w + 3];
  for (const i of bad) { u[i] = -9; v[i] = 6; }
  type[0] = 0; u[0] = v[0] = NaN;
  const f = { w, h, x: u, y: u, u, v, type, corr: u };
  for (const [name, o] of [['rectangle', { limits: [0, 3, -1, 1] }], ['freehand', { region: [[0, -1], [3, -1], [3, 1], [0, 1]] }]]) for (const fillSize of [0, 3, 7]) {
    const r = PIV.validateField(f, { ...o, interpolate: true, fillSize });
    check(name + ' limits, neighborhood ' + (fillSize || 'whole field') + ', error of replaced vectors', Math.max(...bad.map(i => Math.abs(r.u[i] - exact[i]))), fillSize === 7 ? 0.01 : 1e-6); // a 7 x 7 window is cut off by the border here
    check('  wrongly classified vectors', r.type.reduce((a, q, i) => a + (q !== (i === 0 ? 0 : bad.includes(i) ? 2 : 1)), 0), 0);
  }
  const a = [], b = [];
  for (let i = 1; i <= 4000; i++) { // normally distributed cloud (Box-Muller, low-discrepancy sequence)
    const r = Math.sqrt(-2 * Math.log((i * 0.754877666) % 1)), t = 2 * Math.PI * ((i * 0.569840291) % 1);
    a.push(2 + 0.5 * r * Math.cos(t)); b.push(1 + 0.3 * r * Math.sin(t));
  }
  for (let i = 0; i < 20; i++) { a.push(-20 + i * 2); b.push(15 - i); }
  const P = PIV.autoLimits(a, b);
  check('automatic limits, valid vectors rejected (%)', a.slice(0, 4000).filter((q, i) => !PIV.inPolygon(P, q, b[i])).length / 40, 5);
  check('automatic limits, outliers accepted', a.slice(4000).filter((q, i) => PIV.inPolygon(P, q, b[4000 + i])).length, 1);
}

/* 4. Mask and region */
{
  const s = PIV.synthetic({ w: 256, h: 256, flow: () => [2, 1] }), m = new Uint8Array(256 * 256);
  for (let y = 0; y < 256; y++) m.fill(1, y * 256, y * 256 + 100);
  const r = PIV.analyze(s.a, s.b, m, { windows: [32, 16], roi: [40, 30, 180, 200], subpixel: '3pt', deform: 'linear' });
  let bad = 0;
  for (let i = 0; i < r.type.length; i++) if ((r.type[i] === 0) !== (r.x[i % r.w] < 100)) bad++;
  check('vectors with a wrong mask state', bad, 0);
  check('region offset error (px)', Math.max(0, 40 - r.x[0], r.x[r.w - 1] - 220), 0);
}

/* 5. Uncertainty: comparison with the true error of noisy synthetic images */
for (const noise of [0.1, 0.2]) {
  const flow = () => [3.3, -1.7], s = PIV.synthetic({ w: 384, h: 384, flow, seed: 5, noise });
  const f = PIV.validateField(PIV.analyze(s.a, s.b, null, { windows: [64, 32], subpixel: '3pt', deform: 'spline' }), { medianThreshold: 3, stdThreshold: 7, interpolate: true });
  let e = 0, u = 0, n = 0, inside = 0;
  for (let i = 0; i < f.u.length; i++) if (f.type[i] === 1) { const d = f.u[i] - 3.3; e += d * d; u += f.sigU[i] ** 2; n++; if (Math.abs(d) < 2 * f.sigU[i]) inside++; }
  check('uncertainty at noise ' + noise + ', relative deviation from the true error', Math.abs(Math.sqrt(u / e) - 1), 0.25);
  check('errors outside two standard uncertainties (%)', 100 - 100 * inside / n, 8);
}

/* 6. Ensemble correlation: 12 noisy image pairs with few particles */
{
  const flow = (x, y) => [3 + (y - 128) * 0.02, -1.5], o = { windows: [64, 32, 16], subpixel: '3pt', deform: 'linear' }, m = new Uint8Array(256 * 256).fill(1, 0, 256 * 60);
  const list = Array.from({ length: 12 }, (_, i) => PIV.synthetic({ w: 256, h: 256, flow, seed: i + 1, density: 0.004, noise: 0.1 }));
  let s = PIV.ensembleStart(256, 256, o);
  while (!s.done) {
    const parts = [PIV.ensembleSum(s), PIV.ensembleSum(s)];
    list.forEach((p, i) => PIV.ensembleAdd(s, parts[i % 2], p.a, p.b, m));
    s = PIV.ensembleEnd(s, PIV.ensembleMerge(...parts));
  }
  const f = s.done;
  let e = 0, n = 0, bad = 0;
  for (let i = 0; i < f.u.length; i++) {
    const y = f.y[(i / f.w) | 0], t = flow(0, y);
    if ((f.type[i] === 0) !== (y < 60)) bad++;
    if (f.type[i]) { e += (f.u[i] - t[0]) ** 2 + (f.v[i] - t[1]) ** 2; n += 2; }
  }
  check('ensemble correlation, root mean square error (px)', Math.sqrt(e / n), 0.08);
  check('ensemble correlation, vectors with a wrong mask state', bad, 0);
}

/* 7. Automatic masks: bright disk of 24 px radius, grown by 3 px, with a hole and a small bright spot */
{
  const w = 200, h = 160, d = new Float32Array(w * h).fill(0.1), r = (i, x, y) => Math.hypot(i % w - x, ((i / w) | 0) - y);
  for (let i = 0; i < d.length; i++) if ((r(i, 80, 70) < 24 && r(i, 80, 70) > 6) || r(i, 160, 120) < 5) d[i] = 0.95;
  const m = PIV.autoMask({ w, h, data: d }, { w, h, data: d }, { bright: 0.8, dark: null, contrast: null, median: 5, smooth: 0, grow: 3, minArea: 400, fill: true });
  let bad = 0;
  for (let i = 0; i < m.length; i++) if (m[i] !== (r(i, 80, 70) < 26.7 ? 1 : 0)) bad++;
  check('automatic mask, wrong pixels', bad, 40);
}

/* 8. Two light pulses in one image, and particle streaks, for shear and a jet */
for (const [name, flow] of [['shear', (x, y) => [8 + (y - 270) * 0.02, 1]], ['jet', (x, y) => [4 + 12 * Math.exp(-(((y - 270) / 90) ** 2)), 0.5]]]) {
  const s = PIV.synthetic({ w: 720, h: 540, flow, kind: 'single', density: 0.01, noise: 0.05, seed: 4, pad: 30 });
  const f = PIV.validateField(PIV.analyzeSingle(s.a, null, { windows: [64, 48, 48], step: 16, dMin: 3, dMax: 20, direction: [1, 0], subpixel: '3pt', deform: 'spline' }), { medianThreshold: 3, stdThreshold: 7, interpolate: true });
  let e = 0;
  for (let i = 0; i < f.u.length; i++) { const t = flow(0, f.y[(i / f.w) | 0]); e += (f.u[i] - t[0]) ** 2 + (f.v[i] - t[1]) ** 2; }
  check('two pulses in one image, ' + name + ', root mean square error (px)', Math.sqrt(e / f.u.length / 2), 0.15);
  const path = (x, y) => flow(x, y).map(q => 2 * q), t = PIV.findStreaks(PIV.synthetic({ w: 720, h: 540, flow: path, kind: 'streak', density: 0.0006, noise: 0.05, seed: 4, pad: 50 }).a, null, { threshold: null, minLength: 4, maxLength: 60, diameter: 2.5, direction: [1, 0] });
  const d = sorted(Array.from(t.x, (x, i) => Math.abs(Math.hypot(t.u[i], t.v[i]) - Math.hypot(...path(x, t.y[i])))));
  check('streaks, ' + name + ', median error of the path length (px), ' + d.length + ' streaks', at(d, 0.5), 0.3);
  check('streaks, ' + name + ', 90th percentile of the error (px)', at(d, 0.9), 1);
}

/* 9. Image quality: particle diameter and noise */
for (const d of [2.5, 4, 6]) {
  const q = PIV.imageQuality(PIV.synthetic({ w: 384, h: 384, flow: () => [2, 1], diameter: d, density: 0.01, noise: 0.06, seed: 2 }).a);
  check('measured particle diameter of ' + d + ' px, error (px)', Math.abs(q.diameter - d), 0.3);
}

/* 10. Experiment planner: 720 x 540 px camera, 539 fps, view width 100 mm */
{
  const plan = q => require('../js/planner.js').plan({ w: 720, h: 540, fps: 539, view: 0.1, speed: 5, diameter: 3, light: 'continuous', gap: null, ...q });
  check('planner, movement at 5 m/s, error (px)', Math.abs(plan({}).shift - 5 / 539 / 0.1 * 720), 1e-9);
  const best = [[{}, 'streak'], [{ light: 'pulsed' }, 'single'], [{ light: 'pulsed', gap: 5e-5 }, 'pair'], [{ speed: 0.1 }, 'series']];
  check('planner, cases with another recommendation', best.filter(([q, b]) => plan(q).best !== b).length, 0);
}
process.exitCode = failed ? 1 : 0;
