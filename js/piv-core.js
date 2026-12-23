/*
 * piv-core.js: particle image velocimetry engine.
 *
 * JavaScript port of the core algorithms of PIVlab
 * (https://github.com/Shrediquette/PIVlab), Copyright (c) 2021 Dr. William Thielicke,
 * MIT License. See THIRD_PARTY_NOTICES.md.
 *
 * Ported parts: piv_FFTmulti (multi-pass window deformation correlation),
 * PIVlab_preproc (image enhancement), PIVlab_postproc and filtervectors (validation),
 * derivative_calc (derived quantities).
 *
 * Conventions: arrays are row-major typed arrays. Displacements are in pixels per
 * frame pair, u to the right and v downward (image axes). Unit conversion and axis
 * orientation are applied later, in derive().
 *
 * The file runs unchanged in a page, in a Web Worker and in Node.js.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PIV = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- Fast Fourier transform (Stockham, radices 4, 2, 3, 5 and any small prime) ---------- */

  const factorize = n => {
    const f = [];
    while (n % 4 === 0) { f.push(4); n /= 4; }
    for (let p = 2; n > 1; p++) while (n % p === 0) { f.push(p); n /= p; }
    return f;
  };
  const isFast = n => Math.max(...factorize(n)) <= 13;
  /* Smallest even size with factors 2, 3 and 5 that is not below n. */
  function fastSize(n) {
    for (let m = n + (n & 1); ; m += 2) { let q = m; for (const p of [2, 3, 5]) while (q % p === 0) q /= p; if (q === 1) return m; }
  }

  const plans = new Map();
  function plan(n) {
    let p = plans.get(n);
    if (p) return p;
    const cos = new Float64Array(n), sin = new Float64Array(n);
    for (let i = 0; i < n; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = -Math.sin(2 * Math.PI * i / n); }
    p = { n, factors: factorize(n), cos, sin, xr: new Float64Array(n * n), xi: new Float64Array(n * n) };
    plans.set(n, p);
    return p;
  }

  /*
   * Transforms all columns of an n x n array. Each stage works on whole rows of
   * adjacent columns, which keeps memory access sequential.
   */
  function columns(re, im, p) {
    const { n, factors, cos, sin } = p;
    let ar = re, ai = im, br = p.xr, bi = p.xi, l = n, s = 1;
    for (const r of factors) {
      const m = l / r, tw = n / l;
      for (let i = 0; i < m; i++) for (let j = 0; j < s; j++) {
        const inp = q => (s * (i + m * q) + j) * n, outp = k => (s * (r * i + k) + j) * n;
        if (r === 2) {
          const a = inp(0), b = inp(1), c = outp(0), d = outp(1), wr = cos[i * tw], wi = sin[i * tw];
          for (let x = 0; x < n; x++) {
            const ur = ar[a + x], ui = ai[a + x], vr = ar[b + x], vi = ai[b + x], tr = ur - vr, ti = ui - vi;
            br[c + x] = ur + vr; bi[c + x] = ui + vi;
            br[d + x] = tr * wr - ti * wi; bi[d + x] = tr * wi + ti * wr;
          }
        } else if (r === 4) {
          const a = inp(0), b = inp(1), c = inp(2), d = inp(3), e = outp(0), f = outp(1), g = outp(2), h = outp(3);
          const w1r = cos[i * tw], w1i = sin[i * tw], w2r = cos[2 * i * tw], w2i = sin[2 * i * tw], w3r = cos[3 * i * tw], w3i = sin[3 * i * tw];
          for (let x = 0; x < n; x++) {
            const s0r = ar[a + x] + ar[c + x], s0i = ai[a + x] + ai[c + x], d0r = ar[a + x] - ar[c + x], d0i = ai[a + x] - ai[c + x];
            const s1r = ar[b + x] + ar[d + x], s1i = ai[b + x] + ai[d + x], d1r = ar[b + x] - ar[d + x], d1i = ai[b + x] - ai[d + x];
            br[e + x] = s0r + s1r; bi[e + x] = s0i + s1i;
            let tr = d0r + d1i, ti = d0i - d1r;
            br[f + x] = tr * w1r - ti * w1i; bi[f + x] = tr * w1i + ti * w1r;
            tr = s0r - s1r; ti = s0i - s1i;
            br[g + x] = tr * w2r - ti * w2i; bi[g + x] = tr * w2i + ti * w2r;
            tr = d0r - d1i; ti = d0i + d1r;
            br[h + x] = tr * w3r - ti * w3i; bi[h + x] = tr * w3i + ti * w3r;
          }
        } else {
          for (let k = 0; k < r; k++) {
            const o = outp(k);
            for (let q = 0; q < r; q++) {
              const a = inp(q), t = (i * k * tw + (q * k % r) * (n / r)) % n, wr = cos[t], wi = sin[t];
              if (!q) for (let x = 0; x < n; x++) { const ur = ar[a + x], ui = ai[a + x]; br[o + x] = ur * wr - ui * wi; bi[o + x] = ur * wi + ui * wr; }
              else for (let x = 0; x < n; x++) { const ur = ar[a + x], ui = ai[a + x]; br[o + x] += ur * wr - ui * wi; bi[o + x] += ur * wi + ui * wr; }
            }
          }
        }
      }
      l = m; s *= r;
      let t = ar; ar = br; br = t; t = ai; ai = bi; bi = t;
    }
    if (ar !== re) { re.set(ar); im.set(ai); }
  }
  function transpose(a, n) {
    for (let y = 0; y < n; y++) for (let x = y + 1; x < n; x++) { const i = y * n + x, j = x * n + y, t = a[i]; a[i] = a[j]; a[j] = t; }
  }
  /* Two-dimensional transform. The result is transposed: index [kx * n + ky]. */
  function fft2(re, im, n) {
    const p = plan(n);
    columns(re, im, p);
    transpose(re, n); transpose(im, n);
    columns(re, im, p);
  }

  /*
   * Cross-correlation of two real n x n windows, zero lag at (n/2, n/2).
   * Both windows are packed into one complex transform. The window size n may be any
   * even number: sizes with large prime factors are zero-padded, and the circular
   * correlation is recovered exactly by adding the lags that differ by n. The two
   * transforms each transpose the data, so the result has the original orientation.
   */
  function makeCorrelator(n, linear) {
    const padded = linear || !isFast(n), m = padded ? fastSize(2 * n) : n, mm = m * m, wrap = padded && !linear;
    const re = new Float64Array(mm), im = new Float64Array(mm);
    const cr = new Float64Array(mm), ci = new Float64Array(mm);
    return function correlate(a, b, out) {
      if (padded) {
        let ma = 0, mb = 0;
        if (linear) for (let i = 0; i < n * n; i++) { ma += a[i]; mb += b[i]; }
        ma /= n * n; mb /= n * n;
        re.fill(0); im.fill(0);
        for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
          re[y * m + x] = a[y * n + x] - ma;
          im[y * m + x] = b[y * n + x] - mb;
        }
      } else {
        re.set(a); im.set(b);
      }
      fft2(re, im, m);
      for (let y = 0; y < m; y++) {
        const y2 = (m - y) % m;
        for (let x = 0; x < m; x++) {
          const i = y * m + x, j = y2 * m + (m - x) % m;
          const ar = (re[i] + re[j]) / 2, ai = (im[i] - im[j]) / 2;
          const br = (im[i] + im[j]) / 2, bi = (re[j] - re[i]) / 2;
          // conj(A) * B, conjugated so that a forward transform acts as the inverse
          cr[i] = ar * br + ai * bi;
          ci[i] = -(ar * bi - ai * br);
        }
      }
      fft2(cr, ci, m);
      const h = n / 2;
      for (let y = 0; y < n; y++) {
        const ly = y - h, r0 = ((ly + m) % m) * m, r1 = ((ly + (ly < 0 ? n : m - n)) % m) * m;
        for (let x = 0; x < n; x++) {
          const lx = x - h, c0 = (lx + m) % m;
          let s = cr[r0 + c0];
          if (wrap) { const c1 = (lx + (lx < 0 ? n : m - n)) % m; s += cr[r0 + c1] + cr[r1 + c0] + cr[r1 + c1]; }
          out[y * n + x] = s / mm;
        }
      }
    };
  }

  /* ---------- Small numeric helpers ---------- */

  function countNaN(a) { let c = 0; for (let i = 0; i < a.length; i++) if (a[i] !== a[i]) c++; return c; }

  function meanStd(a) {
    let n = 0, s = 0;
    for (let i = 0; i < a.length; i++) if (a[i] === a[i]) { s += a[i]; n++; }
    const mean = n ? s / n : NaN;
    let q = 0;
    for (let i = 0; i < a.length; i++) if (a[i] === a[i]) q += (a[i] - mean) * (a[i] - mean);
    return { n, mean, std: n > 1 ? Math.sqrt(q / (n - 1)) : 0 };
  }

  function percentile(a, p) {
    const v = Float64Array.from(a).filter(x => x === x).sort();
    if (!v.length) return NaN;
    const t = p * (v.length - 1), i = Math.floor(t);
    return v[i] + (v[Math.min(i + 1, v.length - 1)] - v[i]) * (t - i);
  }

  /*
   * Fills NaN nodes with the spring analogy (inpaint_nans method 4 in PIVlab):
   * every missing node is connected to its four neighbors by springs. The
   * equilibrium is found with conjugate gradients.
   */
  function inpaint(a, w, h) {
    const out = Float64Array.from(a), idx = [];
    for (let i = 0; i < a.length; i++) if (a[i] !== a[i]) idx.push(i);
    const n = idx.length;
    if (!n) return out;
    if (n === a.length) return out.fill(0);
    const pos = new Int32Array(a.length).fill(-1);
    idx.forEach((v, k) => { pos[v] = k; });
    const nb = new Int32Array(n * 4).fill(-1), deg = new Float64Array(n), rhs = new Float64Array(n);
    let known = 0, cnt = 0;
    for (let i = 0; i < a.length; i++) if (a[i] === a[i]) { known += a[i]; cnt++; }
    known /= cnt;
    for (let k = 0; k < n; k++) {
      const i = idx[k], x = i % w, y = (i - x) / w;
      const list = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (let q = 0; q < 4; q++) {
        const j = list[q];
        if (j < 0) continue;
        deg[k]++;
        if (pos[j] >= 0) nb[k * 4 + q] = pos[j]; else rhs[k] += a[j];
      }
    }
    const x = new Float64Array(n).fill(known), r = new Float64Array(n), p = new Float64Array(n), Ap = new Float64Array(n);
    const mul = (v, o) => {
      for (let k = 0; k < n; k++) {
        let s = deg[k] * v[k];
        for (let q = k * 4; q < k * 4 + 4; q++) if (nb[q] >= 0) s -= v[nb[q]];
        o[k] = s;
      }
    };
    mul(x, Ap);
    let rz = 0, r0 = 0;
    for (let k = 0; k < n; k++) { r[k] = rhs[k] - Ap[k]; p[k] = r[k] / deg[k]; rz += r[k] * p[k]; r0 += rhs[k] * rhs[k]; }
    const tol = 1e-16 * (r0 + 1e-12);
    for (let it = 0; it < 4 * n + 50 && rz > tol; it++) {
      mul(p, Ap);
      let pAp = 0;
      for (let k = 0; k < n; k++) pAp += p[k] * Ap[k];
      if (!(pAp > 0)) break;
      const al = rz / pAp;
      let rz2 = 0;
      for (let k = 0; k < n; k++) { x[k] += al * p[k]; r[k] -= al * Ap[k]; rz2 += r[k] * r[k] / deg[k]; }
      const be = rz2 / rz;
      for (let k = 0; k < n; k++) p[k] = r[k] / deg[k] + be * p[k];
      rz = rz2;
    }
    for (let k = 0; k < n; k++) out[idx[k]] = x[k];
    return out;
  }

  /* Median filter with symmetric borders, as medfilt2(..., 'symmetric'). */
  function medfilt(a, w, h, b) {
    const out = new Float64Array(a.length), size = (2 * b + 1) * (2 * b + 1);
    const buf = new Float64Array(size), mid = size >> 1;
    const ref = (i, n) => { if (n === 1) return 0; while (i < 0 || i >= n) i = i < 0 ? -1 - i : 2 * n - 1 - i; return i; };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let k = 0;
      for (let j = -b; j <= b; j++) {
        const yy = ref(y + j, h) * w;
        for (let i = -b; i <= b; i++) {
          const v = a[yy + ref(x + i, w)];
          let q = k++;
          while (q > 0 && buf[q - 1] > v) { buf[q] = buf[q - 1]; q--; }
          buf[q] = v;
        }
      }
      out[y * w + x] = buf[mid];
    }
    return out;
  }

  /*
   * Penalized least squares smoothing in the discrete cosine domain
   * (D. Garcia, Comput. Stat. Data Anal. 54, 1167-1178, 2010).
   * When `s` is omitted, it is chosen by generalized cross-validation.
   */
  const dctCache = new Map();
  function dctMatrix(n) {
    let m = dctCache.get(n);
    if (m) return m;
    m = new Float64Array(n * n);
    for (let k = 0; k < n; k++) {
      const c = Math.sqrt((k ? 2 : 1) / n);
      for (let i = 0; i < n; i++) m[k * n + i] = c * Math.cos(Math.PI * (i + 0.5) * k / n);
    }
    if (dctCache.size > 16) dctCache.clear();
    dctCache.set(n, m);
    return m;
  }
  function dct2(a, w, h, inverse) {
    const Mx = dctMatrix(w), My = dctMatrix(h), t = new Float64Array(w * h), o = new Float64Array(w * h);
    for (let y = 0; y < h; y++) for (let k = 0; k < w; k++) {
      let s = 0;
      if (inverse) for (let i = 0; i < w; i++) s += Mx[i * w + k] * a[y * w + i];
      else for (let i = 0; i < w; i++) s += Mx[k * w + i] * a[y * w + i];
      t[y * w + k] = s;
    }
    for (let k = 0; k < h; k++) for (let i = 0; i < h; i++) {
      const c = inverse ? My[i * h + k] : My[k * h + i];
      for (let x = 0; x < w; x++) o[k * w + x] += c * t[i * w + x];
    }
    return o;
  }
  function smoothn(a, w, h, s) {
    if (w * h < 2) return Float64Array.from(a);
    const d = dct2(a, w, h, false), L2 = new Float64Array(w * h), n = w * h;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const l = -4 + 2 * Math.cos(Math.PI * x / w) + 2 * Math.cos(Math.PI * y / h);
      L2[y * w + x] = l * l;
    }
    if (s === undefined) {
      const dims = (w > 1 ? 1 : 0) + (h > 1 ? 1 : 0);
      const bound = H => { const q = Math.pow(H, 2 / dims); return (Math.pow((1 + Math.sqrt(1 + 8 * q)) / 4 / q, 2) - 1) / 16; };
      const score = p => {
        const sp = Math.pow(10, p);
        let rss = 0, tr = 0;
        for (let i = 0; i < n; i++) { const g = 1 / (1 + sp * L2[i]), e = d[i] * (g - 1); rss += e * e; tr += g; }
        return rss / n / Math.pow(1 - tr / n, 2);
      };
      let lo = Math.log10(bound(0.99)), hi = Math.log10(bound(1e-6));
      const gr = (Math.sqrt(5) - 1) / 2;
      let c = hi - gr * (hi - lo), e = lo + gr * (hi - lo), fc = score(c), fe = score(e);
      while (hi - lo > 0.05) {
        if (fc < fe) { hi = e; e = c; fe = fc; c = hi - gr * (hi - lo); fc = score(c); }
        else { lo = c; c = e; fc = fe; e = lo + gr * (hi - lo); fe = score(e); }
      }
      s = Math.pow(10, (lo + hi) / 2);
    }
    for (let i = 0; i < n; i++) d[i] /= 1 + s * L2[i];
    return dct2(d, w, h, true);
  }

  /*
   * One-dimensional interpolation weights of a not-a-knot cubic spline with
   * uniform knots, evaluated (and extrapolated) at the positions `q`, given in
   * knot units. Returns a function that maps knot values to interpolated values.
   */
  function splineMap(n, q) {
    const M = new Float64Array(n), cp = new Float64Array(n);
    return function (f, o) {
      if (n === 1) { for (let i = 0; i < q.length; i++) o[i] = f[0]; return; }
      M.fill(0);
      if (n > 2) {
        const d = i => 6 * (f[i - 1] - 2 * f[i] + f[i + 1]);
        if (n === 3) { M[0] = M[1] = M[2] = d(1) / 6; }
        else {
          M[1] = d(1) / 6; cp[1] = 0;
          for (let i = 2; i < n - 2; i++) { const den = 4 - cp[i - 1]; cp[i] = 1 / den; M[i] = (d(i) - M[i - 1]) / den; }
          M[n - 2] = d(n - 2) / 6;
          for (let i = n - 3; i >= 2; i--) M[i] -= cp[i] * M[i + 1];
          M[0] = 2 * M[1] - M[2]; M[n - 1] = 2 * M[n - 2] - M[n - 3];
        }
      }
      for (let i = 0; i < q.length; i++) {
        const k = Math.min(Math.max(Math.floor(q[i]), 0), n - 2), t = q[i] - k, s = 1 - t;
        o[i] = s * f[k] + t * f[k + 1] + ((s * s * s - s) * M[k] + (t * t * t - t) * M[k + 1]) / 6;
      }
    };
  }
  function resample(a, xOld, yOld, xNew, yNew) {
    const w = xOld.length, h = yOld.length, W = xNew.length, H = yNew.length;
    const unit = (old, nw) => { const st = old.length > 1 ? old[1] - old[0] : 1; return nw.map(v => (v - old[0]) / st); };
    const mx = splineMap(w, unit(xOld, xNew)), my = splineMap(h, unit(yOld, yNew));
    const t = new Float64Array(W * h), o = new Float64Array(W * H), row = new Float64Array(W);
    for (let y = 0; y < h; y++) { mx(a.subarray(y * w, y * w + w), row); t.set(row, y * W); }
    const col = new Float64Array(h), res = new Float64Array(H);
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < h; y++) col[y] = t[y * W + x];
      my(col, res);
      for (let y = 0; y < H; y++) o[y * W + x] = res[y];
    }
    return o;
  }

  /* ---------- Image sampling ---------- */

  /* Cubic B-spline prefilter (mirror boundaries), rows then columns. */
  function bsplineCoefficients(img, w, h) {
    const c = Float64Array.from(img), z = Math.sqrt(3) - 2, lam = 6;
    const line = (off, st, n) => {
      if (n < 2) return;
      let s = c[off], zk = z;
      for (let k = 1; k < Math.min(n, 30); k++) { s += zk * c[off + k * st]; zk *= z; }
      c[off] = s * lam;
      for (let k = 1; k < n; k++) c[off + k * st] = c[off + k * st] * lam + z * c[off + (k - 1) * st];
      const e = off + (n - 1) * st;
      c[e] = z / (z * z - 1) * (c[e] + z * c[e - st]);
      for (let k = n - 2; k >= 0; k--) c[off + k * st] = z * (c[off + (k + 1) * st] - c[off + k * st]);
    };
    for (let y = 0; y < h; y++) line(y * w, 1, w);
    for (let x = 0; x < w; x++) line(x, w, h);
    return c;
  }
  function makeSampler(img, w, h, mode) {
    if (mode === 'spline') {
      const c = bsplineCoefficients(img, w, h);
      const m = (i, n) => i < 0 ? -i : i >= n ? 2 * n - 2 - i : i;
      return (x, y) => {
        if (!(x >= 0 && y >= 0 && x <= w - 1 && y <= h - 1)) return NaN;
        const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
        const gx = 1 - fx, gy = 1 - fy;
        const wx0 = gx * gx * gx / 6, wx1 = 2 / 3 - fx * fx * (2 - fx) / 2, wx3 = fx * fx * fx / 6, wx2 = 1 - wx0 - wx1 - wx3;
        const wy = [gy * gy * gy / 6, 2 / 3 - fy * fy * (2 - fy) / 2, 0, fy * fy * fy / 6];
        wy[2] = 1 - wy[0] - wy[1] - wy[3];
        const x0 = m(ix - 1, w), x1 = ix, x2 = m(ix + 1, w), x3 = m(ix + 2, w);
        let s = 0;
        for (let j = 0; j < 4; j++) {
          const r = m(iy - 1 + j, h) * w;
          s += wy[j] * (wx0 * c[r + x0] + wx1 * c[r + x1] + wx2 * c[r + x2] + wx3 * c[r + x3]);
        }
        return s;
      };
    }
    return (x, y) => {
      if (!(x >= 0 && y >= 0 && x <= w - 1 && y <= h - 1)) return NaN;
      const ix = Math.min(Math.floor(x), w - 2), iy = Math.min(Math.floor(y), h - 2);
      const fx = x - ix, fy = y - iy, i = iy * w + ix;
      return (img[i] * (1 - fx) + img[i + 1] * fx) * (1 - fy) + (img[i + w] * (1 - fx) + img[i + w + 1] * fx) * fy;
    };
  }

  /* ---------- Vector validation ---------- */

  /* True if the point lies inside the closed polygon [[x, y], ...]. */
  function inPolygon(P, x, y) {
    let inside = false;
    for (let a = 0, b = P.length - 1; a < P.length; b = a++) {
      if ((P[a][1] > y) !== (P[b][1] > y) && x < (P[b][0] - P[a][0]) * (y - P[a][1]) / (P[b][1] - P[a][1]) + P[a][0]) inside = !inside;
    }
    return inside;
  }
  /* Velocity limits: a rectangle [uMin, uMax, vMin, vMax] and a freehand region, both optional. */
  const withinLimits = (o, u, v) => !(o.limits && (u < o.limits[0] || u > o.limits[1] || v < o.limits[2] || v > o.limits[3])) &&
    !(o.region && !inPolygon(o.region, u, v));

  /*
   * Automatic velocity limits as in PIVlab: the occupied cells of the u-v plane are
   * smoothed, and the outline of the largest dense region is returned as a polygon.
   */
  function autoLimits(u, v) {
    // Only the neighborhood of the central 90 % is gridded, so that far outliers do not coarsen the grid
    const near = a => { const p = percentile(a, 0.05), q = percentile(a, 0.95), d = Math.max(q - p, 1e-9); return [p - d, q + d]; };
    const [ua, ub] = near(u), [va, vb] = near(v), pts = [];
    for (let i = 0; i < u.length; i++) if (u[i] >= ua && u[i] <= ub && v[i] >= va && v[i] <= vb) pts.push(i);
    if (pts.length < 10) return null;
    const count = Math.max(625, pts.length), low = Math.ceil(Math.sqrt(count) / 25), n = Math.min(1500, Math.ceil(Math.sqrt(count)) + 30);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const i of pts) { u0 = Math.min(u0, u[i]); u1 = Math.max(u1, u[i]); v0 = Math.min(v0, v[i]); v1 = Math.max(v1, v[i]); }
    if (!(u1 > u0 && v1 > v0)) return null;
    let m = new Float64Array(n * n);
    for (const i of pts) m[Math.round((v[i] - v0) / (v1 - v0) * (n - 1)) * n + Math.round((u[i] - u0) / (u1 - u0) * (n - 1))] = 1;
    const morph = (a, grow) => a.map((_, i) => {
      const x = i % n, y = (i - x) / n;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        if (dx * dx + dy * dy > 5) continue;
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= n || Y >= n) continue;
        if ((a[Y * n + X] > 0) === grow) return grow ? 1 : 0;
      }
      return grow ? 0 : 1;
    });
    m = morph(morph(morph(morph(m, true), false), false), true); // closing, then opening
    m = separable(m, n, n, gaussKernel(2 * Math.ceil(2 * low) + 1, low)).map(q => q > 0.333 ? 1 : 0);
    const label = new Int32Array(n * n);
    let best = 0, size = 0, id = 0;
    for (let s = 0; s < n * n; s++) {
      if (!m[s] || label[s]) continue;
      const stack = [s]; let k = 0;
      label[s] = ++id;
      while (stack.length) {
        const i = stack.pop(), x = i % n; k++;
        for (const j of [x > 0 ? i - 1 : -1, x < n - 1 ? i + 1 : -1, i - n, i + n]) if (j >= 0 && j < n * n && m[j] && !label[j]) { label[j] = id; stack.push(j); }
      }
      if (k > size) { size = k; best = id; }
    }
    if (!best) return null;
    // Outline along the cell edges, region on the right-hand side; the longest loop is the outer one
    const on = (x, y) => x >= 0 && y >= 0 && x < n && y < n && label[y * n + x] === best, next = new Map(), W = n + 1;
    const edge = (x, y, X, Y) => { const k = y * W + x; if (!next.has(k)) next.set(k, []); next.get(k).push(Y * W + X); };
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (on(x, y)) {
      if (!on(x, y - 1)) edge(x, y, x + 1, y);
      if (!on(x + 1, y)) edge(x + 1, y, x + 1, y + 1);
      if (!on(x, y + 1)) edge(x + 1, y + 1, x, y + 1);
      if (!on(x - 1, y)) edge(x, y + 1, x, y);
    }
    let loop = [];
    while (next.size) {
      const start = next.keys().next().value, l = [];
      let k = start;
      do { l.push(k); const e = next.get(k), q = e.pop(); if (!e.length) next.delete(k); k = q; } while (k !== start && next.has(k));
      if (l.length > loop.length) loop = l;
    }
    const step = Math.max(1, Math.floor(loop.length / 80)), P = [];
    for (let i = 0; i < loop.length; i += step) { // average over one step to remove the stairs
      let x = 0, y = 0;
      for (let q = 0; q < step; q++) { const k = loop[(i + q) % loop.length]; x += k % W; y += (k / W) | 0; }
      P.push([u0 + (x / step - 0.5) / (n - 1) * (u1 - u0), v0 + (y / step - 0.5) / (n - 1) * (v1 - v0)]);
    }
    return P;
  }

  /*
   * Replaces rejected vectors by the mean of the valid neighbors in a size x size
   * window, weighted with the inverse squared distance. Gaps wider than the window
   * are closed step by step from their border. Masked nodes stay empty.
   */
  function fillFromNeighbors(u, v, type, w, h, size) {
    const b = Math.max(1, Math.floor(size / 2)), U = Float64Array.from(u), V = Float64Array.from(v);
    let open = [];
    for (let i = 0; i < U.length; i++) if (type[i] && U[i] !== U[i]) open.push(i);
    while (open.length) {
      const found = [], rest = [];
      for (const i of open) {
        const x = i % w, y = (i - x) / w;
        let s = 0, a = 0, c = 0;
        for (let Y = Math.max(0, y - b); Y <= Math.min(h - 1, y + b); Y++) for (let X = Math.max(0, x - b); X <= Math.min(w - 1, x + b); X++) {
          const j = Y * w + X;
          if (U[j] !== U[j]) continue;
          const g = 1 / ((X - x) * (X - x) + (Y - y) * (Y - y));
          s += g; a += g * U[j]; c += g * V[j];
        }
        if (s) found.push([i, a / s, c / s]); else rest.push(i);
      }
      if (!found.length) break;
      for (const [i, a, c] of found) { U[i] = a; V[i] = c; }
      open = rest;
    }
    return { u: U, v: V };
  }

  function medianTestScore(u, v, refU, refV, w, h, b = 2) {
    const eps = 0.1;
    const mu = medfilt(refU, w, h, b), mv = medfilt(refV, w, h, b);
    const ru = medfilt(refU.map((x, i) => Math.abs(x - mu[i])), w, h, b);
    const rv = medfilt(refV.map((x, i) => Math.abs(x - mv[i])), w, h, b);
    const s = new Float64Array(u.length);
    for (let i = 0; i < s.length; i++) s[i] = Math.hypot((u[i] - mu[i]) / (ru[i] + eps), (v[i] - mv[i]) / (rv[i] + eps));
    return s;
  }

  /* Velocity limits, normalized median test (Westerweel and Scarano 2005), global standard deviation test. */
  function validate(uIn, vIn, w, h, o) {
    const u = Float64Array.from(uIn), v = Float64Array.from(vIn), n = u.length;
    if (o.limits || o.region) for (let i = 0; i < n; i++) if (u[i] === u[i] && !withinLimits(o, u[i], v[i])) u[i] = v[i] = NaN;
    if (o.medianThreshold > 0 && countNaN(u) < n) {
      const s = medianTestScore(...[u, v, u, v].map(a => inpaint(a, w, h)), w, h, o.medianRadius);
      for (let i = 0; i < n; i++) if (s[i] > o.medianThreshold) u[i] = v[i] = NaN;
    }
    if (o.stdThreshold > 0) {
      for (const a of [u, v]) {
        const { mean, std } = meanStd(a), t = o.stdThreshold * std;
        for (let i = 0; i < n; i++) if (Math.abs(a[i] - mean) > t) a[i] = NaN;
      }
    }
    for (let i = 0; i < n; i++) if (u[i] !== u[i] || v[i] !== v[i]) u[i] = v[i] = NaN;
    return { u, v };
  }

  /*
   * Validation of a finished analysis. Rejected vectors are first replaced by the
   * second correlation peak if that peak passes the same tests, then interpolated.
   * fillSize selects neighbor interpolation with that window; without it the spring method of PIVlab is used.
   * type: 0 masked, 1 measured, 2 rejected (interpolated if requested), 3 second peak.
   */
  function validateField(r, o) {
    const { w, h } = r, n = w * h, masked = i => r.type[i] === 0;
    let u = Float64Array.from(r.u), v = Float64Array.from(r.v);
    const manual = new Set(o.manual || []);
    for (let i = 0; i < n; i++) {
      if (manual.has(i) || (o.minCorrelation > 0 && !(r.corr[i] >= o.minCorrelation))) u[i] = v[i] = NaN;
    }
    ({ u, v } = validate(u, v, w, h, o));
    const type = new Uint8Array(n);
    for (let i = 0; i < n; i++) type[i] = masked(i) ? 0 : u[i] !== u[i] ? 2 : 1;
    if (o.secondPeak && r.u2 && countNaN(u) < n) {
      const su = inpaint(u, w, h), sv = inpaint(v, w, h);
      const score = o.medianThreshold > 0 ? medianTestScore(r.u2, r.v2, su, sv, w, h, o.medianRadius) : null;
      const a = meanStd(u), b = meanStd(v), take = [];
      for (let i = 0; i < n; i++) {
        const p = r.u2[i], q = r.v2[i];
        if (type[i] !== 2 || manual.has(i) || !(p === p && q === q)) continue;
        if (o.minCorrelation > 0 && !(r.corr[i] >= o.minCorrelation)) continue;
        if (!withinLimits(o, p, q)) continue;
        if (score && !(score[i] <= o.medianThreshold)) continue;
        if (o.stdThreshold > 0 && (Math.abs(p - a.mean) > o.stdThreshold * a.std || Math.abs(q - b.mean) > o.stdThreshold * b.std)) continue;
        take.push(i);
      }
      for (const i of take) { u[i] = r.u2[i]; v[i] = r.v2[i]; type[i] = 3; }
    }
    if (o.interpolate && countNaN(u) < n) {
      if (o.fillSize) ({ u, v } = fillFromNeighbors(u, v, type, w, h, o.fillSize));
      if (!o.fillSize || o.smooth > 0) { u = inpaint(u, w, h); v = inpaint(v, w, h); }
    }
    if (o.smooth > 0 && countNaN(u) === 0) { u = smoothn(u, w, h, o.smooth); v = smoothn(v, w, h, o.smooth); }
    for (let i = 0; i < n; i++) if (masked(i)) u[i] = v[i] = NaN;
    // The uncertainty belongs to the measured first peak, so replaced vectors have none
    const known = a => a && Float32Array.from(a, (q, i) => type[i] === 1 ? q : NaN);
    return { w, h, x: r.x, y: r.y, u, v, type, corr: r.corr, sigU: known(r.sigU), sigV: known(r.sigV) };
  }

  /* ---------- Correlation analysis ---------- */


  /* First window position in the padded image and number of windows, centered on a region of N pixels. */
  function grid(N, ia, step, P) {
    const span = step * Math.floor(N / step), count = Math.floor((span - ia) / step) + 1;
    return { first: P + Math.round(Math.max(0, N - (span - ia) - ia - 2) / 2), count };
  }
  /* Region of an image with a border of P pixels, filled with the given value or the minimum of the region. */
  function padded(img, [rx, ry, W, H], P, value) {
    const w = W + 2 * P, row = y => img.data.subarray((ry + y) * img.w + rx, (ry + y) * img.w + rx + W);
    if (value === undefined) { value = Infinity; for (let y = 0; y < H; y++) for (const q of row(y)) if (q < value) value = q; }
    const p = new Float64Array(w * (H + 2 * P)).fill(value);
    for (let y = 0; y < H; y++) p.set(row(y), (y + P) * w + P);
    return { data: p, value };
  }
  /* Second image, deformed with a displacement field (bilinear between vectors). */
  function warp(sampleB, gx, gy, u, v, step, cw, ch) {
    const nx = gx.count, ny = gy.count, C = new Float64Array(cw * ch), half = (cw - (nx - 1) * step) / 2;
    for (let y = 0; y < ch; y++) {
      const gyy = (y - half) / step, y0 = Math.floor(gyy), fy = gyy - y0;
      const r0 = Math.min(Math.max(y0, 0), ny - 1) * nx, r1 = Math.min(Math.max(y0 + 1, 0), ny - 1) * nx;
      for (let x = 0; x < cw; x++) {
        const gxx = (x - half) / step, x0 = Math.floor(gxx), fx = gxx - x0;
        const c0 = Math.min(Math.max(x0, 0), nx - 1), c1 = Math.min(Math.max(x0 + 1, 0), nx - 1);
        const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
        C[y * cw + x] = sampleB(
          x + gx.first + w00 * u[r0 + c0] + w10 * u[r0 + c1] + w01 * u[r1 + c0] + w11 * u[r1 + c1],
          y + gy.first + w00 * v[r0 + c0] + w10 * v[r0 + c1] + w01 * v[r1 + c0] + w11 * v[r1 + c1]);
      }
    }
    return C;
  }

  /* Three-point Gaussian fit, or nine-point two-dimensional Gaussian fit (Nobach and Honkanen 2005). */
  function subpixel(c, n, px, py, method, out) {
    out[0] = out[1] = out[2] = NaN;
    if (px < 1 || py < 1 || px > n - 2 || py > n - 2) return;
    const i = py * n + px, L = Math.log;
    if (method === '2d') {
      let c10 = 0, c01 = 0, c11 = 0, c20 = 0, c02 = 0;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        const l = L(c[i + a + b * n]);
        c10 += a * l; c01 += b * l; c11 += a * b * l; c20 += (3 * a * a - 2) * l; c02 += (3 * b * b - 2) * l;
      }
      c10 /= 6; c01 /= 6; c11 /= 4; c20 /= 6; c02 /= 6;
      const den = 4 * c20 * c02 - c11 * c11;
      out[0] = px + (c11 * c01 - 2 * c10 * c02) / den - n / 2;
      out[1] = py + (c11 * c10 - 2 * c01 * c20) / den - n / 2;
      out[2] = Math.max(Math.sqrt(-1 / (2 * c20)) || 0, Math.sqrt(-1 / (2 * c02)) || 0);
    } else {
      const f0 = L(c[i]);
      let a = L(c[i - n]), b = L(c[i + n]), den = 2 * a - 4 * f0 + 2 * b;
      out[1] = py + (a - b) / den - n / 2;
      out[2] = Math.sqrt(-2 / den);
      a = L(c[i - 1]); b = L(c[i + 1]); den = 2 * a - 4 * f0 + 2 * b;
      out[0] = px + (a - b) / den - n / 2;
    }
    if (!isFinite(out[0]) || !isFinite(out[1]) || Math.abs(out[0]) > n / 2 || Math.abs(out[1]) > n / 2) out[0] = out[1] = NaN;
  }

  /*
   * Uncertainty of one displacement vector from correlation statistics, after
   * B. Wieneke (2015), PIV uncertainty quantification from correlation statistics,
   * Measurement Science and Technology 26, 074002, doi 10.1088/0957-0233/26/7/074002.
   * a, b: matched windows of n x n pixels. The variance of the correlation differences,
   * including the covariance of nearby pixels, is passed through the three-point Gaussian fit.
   * out: standard uncertainty (one standard deviation) of u and v in pixels.
   */
  function windowUncertainty(a, b, n, out) {
    const N = n * n, m = n - 1, M = m * n, d = new Float64Array(M);
    let sa = 0, sb = 0;
    for (let i = 0; i < N; i++) { sa += a[i]; sb += b[i]; }
    sa /= N; sb /= N;
    for (let i = 0; i < N; i++) { a[i] -= sa; b[i] -= sb; }
    for (let axis = 0; axis < 2; axis++) {
      // Lines run along the evaluated direction: m differences per line, n lines
      const s = axis ? n : 1, t = axis ? 1 : n;
      let c0 = 0, c1 = 0, mean = 0;
      for (let j = 0; j < n; j++) for (let i = 0; i < m; i++) {
        const p = j * t + i * s, q = p + s, f = a[p] * b[q], g = a[q] * b[p];
        c0 += a[p] * b[p] + a[q] * b[q]; c1 += f + g;
        mean += d[j * m + i] = f - g;
      }
      c0 /= 2; c1 /= 2; mean /= M;
      let s0 = 0;
      for (let i = 0; i < M; i++) { d[i] -= mean; s0 += d[i] * d[i]; }
      // Covariance sums grow outward from zero shift until they fall below 5 % of the variance
      let sum = s0;
      const L = Math.min(6, m >> 1), sign = [1, -1];
      for (const e of sign) for (let y = e > 0 ? 0 : 1; y <= L; y++) {
        let first = true;
        for (let x = e > 0 && y === 0 ? 1 : e > 0 ? 0 : 1; x <= L; x++) {
          let c = 0;
          const x0 = e > 0 ? 0 : x, x1 = e > 0 ? m - x : m;
          for (let j = 0; j < n - y; j++) for (let i = x0, p = j * m, q = (j + y) * m + e * x; i < x1; i++) c += d[p + i] * d[q + i];
          if (c < 0.05 * s0) break;
          first = false;
          sum += 2 * c;
        }
        if (first && !(e > 0 && y === 0)) break;
      }
      const h = Math.sqrt(sum) / 2, up = c1 + h, lo = c1 - h, k = 2 * Math.log(c0) - Math.log(up) - Math.log(lo);
      out[axis] = lo > 0 && c0 > 0 && k > 0 ? Math.log(up / lo) / 2 / k : NaN;
    }
  }

  /*
   * Analyzes one image pair.
   * a, b: { w, h, data } gray images scaled 0..1. mask: Uint8Array (1 = excluded) or null.
   * o: { windows: [64, 32, 16] (even sizes in px), step (of the first pass, default 50 %), roi: [x, y, w, h] or null, subpixel: '3pt' | '2d',
   *      deform: 'linear' | 'spline', linearCorrelation, noAutocorrelation, repeatLastPass }
   */
  function analyze(a, b, mask, o, progress) {
    if (a.w !== b.w || a.h !== b.h) throw new Error('The two images of a pair must have the same size.');
    const windows = o.windows.slice(), passes = windows.length;
    if (!windows.length || windows.some(s => !(s >= 4) || s % 2)) throw new Error('Interrogation areas must be even numbers of at least 4 px.');
    const [rx, ry, W, H] = o.roi || [0, 0, a.w, a.h];
    let ia = windows[0], step = o.step || ia / 2;
    if (W < ia || H < ia) throw new Error('The analysis region is smaller than the first interrogation window (' + ia + ' px).');
    const P = ia / 2, w = W + 2 * P, h = H + 2 * P;
    const pa = padded(a, [rx, ry, W, H], P), A = pa.data, B = padded(b, [rx, ry, W, H], P, pa.value).data;
    const sampleB = makeSampler(B, w, h, o.deform);

    let xs = null, ys = null, u = null, v = null, corr, type, u2, v2, oldDelta = 1, warning = null, sigU, sigV;
    const res = new Float64Array(3);
    for (let pass = 0, rep = 0; pass < passes;) {
      const last = pass === passes - 1, deformed = pass > 0 || rep > 0;
      let prevU = null, prevV = null;
      if (deformed) {
        prevU = u; prevV = v;
        const f = validate(u, v, xs.length, ys.length, { stdThreshold: 8, medianThreshold: 5 });
        if (pass === 1 && rep === 0) {
          let m = 0, bad = 0;
          for (let i = 0; i < type.length; i++) if (!type[i]) m++; else if (f.u[i] !== f.u[i]) bad++;
          warning = bad / Math.max(1, type.length - m);
        }
        const s = last ? undefined : 4;
        u = smoothn(inpaint(f.u, xs.length, ys.length), xs.length, ys.length, s);
        v = smoothn(inpaint(f.v, xs.length, ys.length), xs.length, ys.length, s);
      }
      if (rep === 0 && pass > 0) { ia = windows[pass]; step = ia / 2; }

      // Window grid, centered on the region (zero-based coordinates in the padded image)
      const gx = grid(W, ia, step, P), gy = grid(H, ia, step, P), nx = gx.count, ny = gy.count, n = nx * ny;
      const nxs = Float64Array.from({ length: nx }, (_, i) => gx.first + i * step + ia / 2);
      const nys = Float64Array.from({ length: ny }, (_, i) => gy.first + i * step + ia / 2);
      if (deformed && rep === 0) { u = resample(u, xs, ys, nxs, nys); v = resample(v, xs, ys, nxs, nys); }
      if (!u) { u = new Float64Array(n); v = new Float64Array(n); }
      xs = nxs; ys = nys;

      const cw = (nx - 1) * step + ia, ch = (ny - 1) * step + ia;
      const C = deformed ? warp(sampleB, gx, gy, u, v, step, cw, ch) : new Float64Array(cw * ch);
      if (!deformed) for (let y = 0; y < ch; y++) C.set(B.subarray((y + gy.first) * w + gx.first, (y + gy.first) * w + gx.first + cw), y * cw);

      const correlate = makeCorrelator(ia, o.linearCorrelation && last), N2 = ia * ia;
      const wa = new Float64Array(N2), wb = new Float64Array(N2), R = new Float64Array(N2), F = new Float64Array(N2);
      type = new Uint8Array(n).fill(1);
      const nu = new Float64Array(n).fill(NaN), nv = new Float64Array(n).fill(NaN);
      if (last) { corr = new Float64Array(n); u2 = new Float64Array(n).fill(NaN); v2 = new Float64Array(n).fill(NaN); }

      // Weight that keeps the correction search near the predictor in refinement passes
      let weight = null;
      const rad = o.noAutocorrelation ? 4 : Math.floor(ia / 3);
      if (deformed && Math.floor(ia / 3) >= 3) {
        weight = new Float64Array(N2);
        for (let y = 0; y < ia; y++) for (let x = 0; x < ia; x++) {
          const dx = x - ia / 2, dy = y - ia / 2;
          if (Math.abs(dx) <= rad && Math.abs(dy) <= rad) weight[y * ia + x] = Math.min(1, Math.max(0, rad + 0.5 - Math.hypot(dx, dy)));
        }
      }
      const rescale = m => {
        let mn = Infinity, mx = -Infinity;
        for (let i = 0; i < N2; i++) { if (m[i] < mn) mn = m[i]; if (m[i] > mx) mx = m[i]; }
        const k = 255 / (mx - mn);
        for (let i = 0; i < N2; i++) m[i] = (m[i] - mn) * k;
        return mx > mn;
      };

      for (let iy = 0; iy < ny; iy++) {
        for (let ix = 0; ix < nx; ix++) {
          const k = iy * nx + ix, X = ix * step, Y = iy * step;
          if (mask) {
            const mx = Math.round(X + gx.first - P + ia / 2) + rx, my = Math.round(Y + gy.first - P + ia / 2) + ry;
            if (mask[Math.min(my, a.h - 1) * a.w + Math.min(mx, a.w - 1)]) { type[k] = 0; continue; }
          }
          let sa = 0, sb = 0;
          for (let y = 0; y < ia; y++) for (let x = 0; x < ia; x++) {
            const p = A[(Y + y + gy.first) * w + X + x + gx.first], q = C[(Y + y) * cw + X + x];
            wa[y * ia + x] = p; wb[y * ia + x] = q; sa += p; sb += q;
          }
          if (sb !== sb) continue; // window left the image
          if (last) {
            sa /= N2; sb /= N2;
            let ab = 0, aa = 0, bb = 0;
            for (let i = 0; i < N2; i++) { const p = wa[i] - sa, q = wb[i] - sb; ab += p * q; aa += p * p; bb += q * q; }
            corr[k] = aa * bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
            if (!(aa * bb > 0)) continue; // no texture
          }
          correlate(wa, wb, R);
          if (!deformed && o.noAutocorrelation) {
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
              R[(ia / 2 + dy) * ia + ia / 2 + dx] *= 1 - Math.exp(-(dx * dx + dy * dy) / 4.5);
            }
          }
          if (last) F.set(R);
          if (weight) {
            let m = 0;
            for (let i = 0; i < N2; i++) m += R[i];
            m /= N2;
            for (let i = 0; i < N2; i++) R[i] = R[i] * weight[i] + m * (1 - weight[i]);
          }
          if (!rescale(R)) continue;
          let p = 0;
          for (let i = 1; i < N2; i++) if (R[i] > R[p]) p = i;
          const px = p % ia, py = (p - px) / ia;
          subpixel(R, ia, px, py, o.subpixel, res);
          nu[k] = u[k] + res[0]; nv[k] = v[k] + res[1];
          if (last) {
            // Second peak: first peak suppressed with a Gaussian of its own width
            const sg = res[2] > 0 && isFinite(res[2]) ? res[2] : (ia / 2 - 1) / 3;
            rescale(F);
            let q = -1, best = 0;
            for (let y = 1; y < ia - 1; y++) for (let x = 1; x < ia - 1; x++) {
              const val = F[y * ia + x] * (1 - Math.exp(-((x - px) * (x - px) + (y - py) * (y - py)) / (2 * sg * sg)));
              if (val > best) { best = val; q = y * ia + x; }
            }
            if (q >= 0) {
              const qx = q % ia;
              subpixel(F, ia, qx, (q - qx) / ia, o.subpixel, res);
              u2[k] = u[k] + res[0]; v2[k] = v[k] + res[1];
            }
          }
        }
        if (progress) progress((pass + (iy + 1) / ny) / passes);
      }
      u = nu; v = nv;

      if (last && o.repeatLastPass && rep < 5) {
        let d = 0;
        if (rep > 0) {
          let c = 0;
          for (let i = 0; i < n; i++) { const e = Math.abs(prevU[i] - u[i]) + Math.abs(prevV[i] - v[i]); if (e === e) { d += e; c++; } }
          d /= Math.max(1, c);
        }
        const change = Math.abs(oldDelta - d);
        oldDelta = rep > 0 ? d : 1;
        if (rep === 0 || change > 0.025) { rep++; continue; }
      }
      if (last) {
        const e = correlationUncertainty();
        sigU = e.sigU; sigV = e.sigV;
      }
      pass++;

      /* Matches the images with the measured field, then evaluates the remaining differences in every window. */
      function correlationUncertainty() {
        const f = validate(u, v, nx, ny, { stdThreshold: 8, medianThreshold: 5 }), sigU = new Float32Array(n).fill(NaN), sigV = new Float32Array(n).fill(NaN);
        if (countNaN(f.u) === n) return { sigU, sigV };
        const D = warp(sampleB, gx, gy, inpaint(f.u, nx, ny), inpaint(f.v, nx, ny), step, cw, ch), wa = new Float64Array(ia * ia), wb = new Float64Array(ia * ia), out = new Float64Array(2);
        for (let k = 0; k < n; k++) {
          if (!type[k] || u[k] !== u[k]) continue;
          const X = k % nx * step, Y = ((k / nx) | 0) * step;
          for (let y = 0; y < ia; y++) for (let x = 0; x < ia; x++) {
            wa[y * ia + x] = A[(Y + y + gy.first) * w + X + x + gx.first]; wb[y * ia + x] = D[(Y + y) * cw + X + x];
          }
          windowUncertainty(wa, wb, ia, out);
          sigU[k] = out[0]; sigV[k] = out[1];
        }
        return { sigU, sigV };
      }
    }
    return {
      w: xs.length, h: ys.length, window: ia, step,
      x: xs.map(q => q - P + rx), y: ys.map(q => q - P + ry), // zero-based pixel coordinates
      u, v, u2, v2, corr, sigU, sigV, type, firstPassRejected: warning
    };
  }

  /* ---------- Ensemble correlation ---------- */

  /*
   * One vector field from many image pairs: the correlation planes of all pairs are added
   * before the peak is searched (after piv_FFTensemble of PIVlab). The state holds one pass:
   *   state = ensembleStart(w, h, o)
   *   until state.done: sum = ensembleSum(state), ensembleAdd(state, sum, a, b, mask) for every pair,
   *   state = ensembleEnd(state, sum). Partial sums of several threads are joined with ensembleMerge.
   */
  function ensembleGrid(s, pass, step) {
    const ia = s.o.windows[pass], P = ia / 2, [, , W, H] = s.roi, gx = grid(W, ia, step, P), gy = grid(H, ia, step, P);
    const at = g => Float64Array.from({ length: g.count }, (_, i) => g.first + i * step); // window centers inside the region
    return { ...s, pass, ia, step, gx, gy, xs: at(gx), ys: at(gy) };
  }
  function ensembleStart(w, h, o) {
    if (!o.windows.length || o.windows.some(q => !(q >= 4) || q % 2)) throw new Error('Interrogation areas must be even numbers of at least 4 px.');
    const roi = o.roi || [0, 0, w, h], ia = o.windows[0];
    if (roi[2] < ia || roi[3] < ia) throw new Error('The analysis region is smaller than the first interrogation window (' + ia + ' px).');
    return ensembleGrid({ o, roi, w, h, u: null, v: null, done: null }, 0, o.step || ia / 2);
  }
  function ensembleSum(s) {
    const n = s.gx.count * s.gy.count;
    return { R: new Float32Array(n * s.ia * s.ia), corr: new Float64Array(n), used: new Uint32Array(n), masked: new Uint32Array(n), pairs: 0 };
  }
  function ensembleMerge(a, b) {
    for (const k of ['R', 'corr', 'used', 'masked']) for (let i = 0; i < a[k].length; i++) a[k][i] += b[k][i];
    a.pairs += b.pairs;
    return a;
  }
  function ensembleAdd(s, sum, a, b, mask) {
    if (a.w !== s.w || a.h !== s.h || b.w !== s.w || b.h !== s.h) throw new Error('All images must have the same size.');
    const { ia, step, gx, gy, roi, o } = s, P = ia / 2, w = roi[2] + 2 * P, h = roi[3] + 2 * P, nx = gx.count, ny = gy.count, N2 = ia * ia;
    const pa = padded(a, roi, P), A = pa.data, B = padded(b, roi, P, pa.value).data, cw = (nx - 1) * step + ia, ch = (ny - 1) * step + ia;
    const C = s.u && warp(makeSampler(B, w, h, o.deform), gx, gy, s.u, s.v, step, cw, ch);
    const correlate = makeCorrelator(ia, o.linearCorrelation && s.pass === o.windows.length - 1), wa = new Float64Array(N2), wb = new Float64Array(N2), R = new Float64Array(N2);
    sum.pairs++;
    for (let k = 0; k < nx * ny; k++) {
      const X = k % nx * step, Y = ((k / nx) | 0) * step, x0 = X + gx.first, y0 = Y + gy.first;
      if (mask && mask[Math.min(Math.round(y0) + roi[1], s.h - 1) * s.w + Math.min(Math.round(x0) + roi[0], s.w - 1)]) { sum.masked[k]++; continue; }
      let ma = 0, mb = 0;
      for (let y = 0; y < ia; y++) for (let x = 0; x < ia; x++) {
        const p = A[(y0 + y) * w + x0 + x], q = C ? C[(Y + y) * cw + X + x] : B[(y0 + y) * w + x0 + x];
        wa[y * ia + x] = p; wb[y * ia + x] = q; ma += p; mb += q;
      }
      if (mb !== mb) continue; // window left the image
      ma /= N2; mb /= N2;
      let ab = 0, aa = 0, bb = 0;
      for (let i = 0; i < N2; i++) { const p = wa[i] -= ma, q = wb[i] -= mb; ab += p * q; aa += p * p; bb += q * q; }
      if (!(aa * bb > 0)) continue; // no texture
      correlate(wa, wb, R);
      for (let i = 0, j = k * N2; i < N2; i++) sum.R[j + i] += R[i];
      sum.corr[k] += ab / Math.sqrt(aa * bb); sum.used[k]++;
    }
  }
  function ensembleEnd(s, sum) {
    const { ia, step, gx, gy, o, roi } = s, nx = gx.count, ny = gy.count, n = nx * ny, N2 = ia * ia, h = ia / 2;
    const u = new Float64Array(n).fill(NaN), v = new Float64Array(n).fill(NaN), type = new Uint8Array(n).fill(1), R = new Float64Array(N2), res = new Float64Array(3);
    for (let k = 0; k < n; k++) {
      if (sum.masked[k] === sum.pairs) { type[k] = 0; continue; }
      if (!sum.used[k]) continue;
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < N2; i++) { const q = R[i] = sum.R[k * N2 + i]; if (q < lo) lo = q; if (q > hi) hi = q; }
      if (!(hi > lo)) continue;
      for (let i = 0; i < N2; i++) R[i] = (R[i] - lo) * 255 / (hi - lo);
      if (o.noAutocorrelation) for (let y = 0; y < ia; y++) for (let x = 0; x < ia; x++) {
        const dx = x - h, dy = y - h;
        if (!s.u) { if (Math.abs(dx) < 2 && Math.abs(dy) < 2) R[y * ia + x] *= 1 - Math.exp(-(dx * dx + dy * dy) / 4.5); }
        else if (ia > 8) R[y * ia + x] *= Math.min(1, Math.max(0, 4.5 - Math.hypot(dx, dy)));
      }
      let p = 0;
      for (let i = 1; i < N2; i++) if (R[i] > R[p]) p = i;
      const px = p % ia, k0 = 255 / R[p];
      for (let i = 0; i < N2; i++) R[i] *= k0;
      subpixel(R, ia, px, (p - px) / ia, o.subpixel, res);
      u[k] = (s.u ? s.u[k] : 0) + res[0]; v[k] = (s.v ? s.v[k] : 0) + res[1];
    }
    if (s.pass === o.windows.length - 1) {
      return {
        ...s, done: {
          w: nx, h: ny, window: ia, step, x: s.xs.map(q => q + roi[0]), y: s.ys.map(q => q + roi[1]),
          u, v, corr: sum.corr.map((q, i) => sum.used[i] ? q / sum.used[i] : 0), type, pairs: sum.pairs, firstPassRejected: null
        }
      };
    }
    const f = validate(u, v, nx, ny, { stdThreshold: 4, medianThreshold: 1.5 });
    if (countNaN(f.u) === n) throw new Error('No valid vector was found in pass ' + (s.pass + 1) + '. A larger interrogation area is recommended.');
    const smooth = s.pass + 1 === o.windows.length - 1 ? undefined : 0.6, next = ensembleGrid(s, s.pass + 1, o.windows[s.pass + 1] / 2);
    const map = a => resample(smoothn(inpaint(a, nx, ny), nx, ny, smooth), s.xs, s.ys, next.xs, next.ys);
    return { ...next, u: map(f.u), v: map(f.v) };
  }

  /* ---------- Single frame, dual pulse ---------- */

  /*
   * Displacement between two light pulses recorded in one image. The first pass searches the
   * autocorrelation for the peak between dMin and dMax in the half plane of the main flow direction.
   * Later passes correlate two copies of the image that are moved by half the displacement each,
   * so smaller windows can be used. o: windows, step (last pass), dMin, dMax, direction [x, y] in image axes (y down).
   */
  function analyzeSingle(img, mask, o, progress) {
    const roi = o.roi || [0, 0, img.w, img.h], [rx, ry, W, H] = roi, windows = o.windows, passes = windows.length, [ex, ey] = o.direction;
    if (windows.some(q => !(q >= 8) || q % 2)) throw new Error('Interrogation areas must be even numbers of at least 8 px.');
    if (W < windows[0] || H < windows[0]) throw new Error('The analysis region is smaller than the first interrogation window (' + windows[0] + ' px).');
    if (!(o.dMax > o.dMin)) throw new Error('The largest displacement must be larger than the smallest displacement.');
    if (o.dMax > windows[0] / 2 - 2) throw new Error('The first interrogation area must be more than twice the largest displacement (at least ' + 2 * Math.ceil(o.dMax + 2) + ' px).');
    const P = Math.ceil(windows[0] / 2 + o.dMax), A = padded(img, roi, P).data, w = W + 2 * P, h = H + 2 * P, sample = makeSampler(A, w, h, o.deform), res = new Float64Array(3);
    let u = null, v = null, xs, ys, out;
    for (let pass = 0; pass < passes; pass++) {
      const ia = windows[pass], last = pass === passes - 1, step = last ? o.step : ia / 2, N2 = ia * ia, c = ia / 2;
      const count = N => Math.max(1, Math.floor((N - ia) / step) + 1), first = N => P + Math.floor((N - ia - (count(N) - 1) * step) / 2);
      const gx = { first: first(W), count: count(W) }, gy = { first: first(H), count: count(H) }, nx = gx.count, ny = gy.count, n = nx * ny;
      const nxs = Float64Array.from({ length: nx }, (_, i) => gx.first + i * step + c), nys = Float64Array.from({ length: ny }, (_, i) => gy.first + i * step + c);
      if (u) {
        const f = validate(u, v, xs.length, ys.length, { stdThreshold: 6, medianThreshold: 3 });
        if (countNaN(f.u) === f.u.length) throw new Error('No displacement was found. Check the displacement range, the main flow direction and the size of the interrogation area.');
        [u, v] = [f.u, f.v].map(a => resample(smoothn(inpaint(a, xs.length, ys.length), xs.length, ys.length, last ? undefined : 1), xs, ys, nxs, nys));
      }
      xs = nxs; ys = nys;
      const cw = (nx - 1) * step + ia, ch = (ny - 1) * step + ia, half = (a, q) => a.map(z => z * q);
      const I = u ? warp(sample, gx, gy, half(u, -0.5), half(v, -0.5), step, cw, ch) : null, J = u ? warp(sample, gx, gy, half(u, 0.5), half(v, 0.5), step, cw, ch) : null;
      const correlate = makeCorrelator(ia, false), wa = new Float64Array(N2), wb = new Float64Array(N2), R = new Float64Array(N2);
      const nu = new Float64Array(n).fill(NaN), nv = new Float64Array(n).fill(NaN), corr = new Float64Array(n), type = new Uint8Array(n).fill(1);
      for (let k = 0; k < n; k++) {
        const X = k % nx * step, Y = ((k / nx) | 0) * step;
        if (progress && k % nx === 0) progress((pass + k / n) / passes);
        if (mask && mask[Math.min(img.h - 1, Math.round(ys[(k / nx) | 0] - P + ry)) * img.w + Math.min(img.w - 1, Math.round(xs[k % nx] - P + rx))]) { type[k] = 0; continue; }
        let ma = 0, mb = 0;
        for (let y = 0; y < ia; y++) for (let x = 0; x < ia; x++) {
          const i = y * ia + x;
          wa[i] = I ? I[(Y + y) * cw + X + x] : A[(Y + y + gy.first) * w + X + x + gx.first];
          wb[i] = J ? J[(Y + y) * cw + X + x] : wa[i];
          ma += wa[i]; mb += wb[i];
        }
        if (ma !== ma || mb !== mb) continue;
        ma /= N2; mb /= N2;
        let ab = 0, aa = 0, bb = 0;
        for (let i = 0; i < N2; i++) { const p = wa[i] -= ma, q = wb[i] -= mb; ab += p * q; aa += p * p; bb += q * q; }
        if (!(aa * bb > 0)) continue;
        correlate(wa, wb, R);
        let lo = Infinity, best = -1;
        for (let i = 0; i < N2; i++) if (R[i] < lo) lo = R[i];
        // Only local maxima count, so the flank of the central peak is not taken for a displacement
        const limit = u ? Math.min(c - 2, Math.max(2, Math.min(ia / 3, Math.hypot(u[k], v[k]) / 2))) : 0;
        for (let y = 1; y < ia - 1; y++) for (let x = 1; x < ia - 1; x++) {
          const dx = x - c, dy = y - c, i = y * ia + x, q = R[i];
          if (best >= 0 && q <= R[best]) continue;
          if (u) { if (dx * dx + dy * dy > limit * limit) continue; } else {
            const d = Math.hypot(dx, dy);
            if (d < o.dMin - 0.5 || d > o.dMax + 0.5 || !(dx * ex + dy * ey > 0)) continue;
          }
          if (q < R[i - 1] || q < R[i + 1] || q < R[i - ia] || q < R[i + ia] || q < R[i - ia - 1] || q < R[i - ia + 1] || q < R[i + ia - 1] || q < R[i + ia + 1]) continue;
          best = i;
        }
        if (best < 0) continue;
        corr[k] = u ? ab / Math.sqrt(aa * bb) : R[best] / R[c * ia + c];
        for (let i = 0; i < N2; i++) R[i] = R[i] - lo + 1e-12;
        subpixel(R, ia, best % ia, (best / ia) | 0, o.subpixel, res);
        const du = (u ? u[k] : 0) + res[0], dv = (v ? v[k] : 0) + res[1], d = Math.hypot(du, dv);
        if (d < o.dMin - 1 || d > o.dMax + 1) continue;
        nu[k] = du; nv[k] = dv;
      }
      u = nu; v = nv; out = { w: nx, h: ny, window: ia, step, corr, type };
    }
    return { ...out, x: xs.map(q => q - P + rx), y: ys.map(q => q - P + ry), u, v, firstPassRejected: null };
  }

  /* ---------- Particle streaks ---------- */

  /*
   * Finds particle streaks and measures the path length during the exposure. A streak is a line of length L
   * blurred by the particle image. The second moments of its brightness are L^2/12 + s^2 along and s^2 across the
   * line (s: width of the particle image), so L follows without the particle diameter that the visible length includes.
   * o: threshold (above the background, 0 to 1, null = automatic), minLength, maxLength, diameter (px), direction [x, y], roi.
   */
  function findStreaks(img, mask, o) {
    const { w, h, data } = img, [rx, ry, W, H] = o.roi || [0, 0, w, h], [ex, ey] = o.direction, D = o.diameter;
    // Local background: mean brightness around each pixel, first with all pixels, then without the streaks
    const size = 2 * Math.round(Math.max(24, 1.5 * D)) + 1, thin = a => a.length > 2e5 ? a.filter((_, i) => i % 7 === 0) : a;
    let back = boxMean(data, w, h, size, true), signal = data.map((q, i) => q - back[i]);
    const middle = percentile(thin(signal), 0.5), noise = 1.4826 * percentile(thin(signal).map(q => Math.abs(q - middle)), 0.5);
    const threshold = o.threshold ?? Math.max(4 * noise, 0.2 * percentile(thin(signal), 0.998), 0.004);
    const free = dilate(signal.map(q => q > threshold ? 1 : 0), w, h, Math.max(2, 1.2 * D)).map(q => 1 - q), share = boxMean(free, w, h, size, true);
    back = boxMean(data.map((q, i) => free[i] ? q : 0), w, h, size, true).map((q, i) => share[i] > 0.02 ? q / share[i] : back[i]);
    signal = data.map((q, i) => q - back[i]);
    const label = new Int32Array(w * h), out = { x: [], y: [], u: [], v: [], width: [] }, rejected = { border: 0, length: 0, overlap: 0 }, stack = [];
    const margin = Math.max(2, Math.ceil(D * 0.8));
    let id = 0;
    const parts = [];
    for (let y = ry; y < ry + H; y++) for (let x = rx; x < rx + W; x++) {
      const i = y * w + x;
      if (label[i] || !(signal[i] > threshold) || (mask && mask[i])) continue;
      const c = { id: ++id, n: 0, x0: x, x1: x, y0: y, y1: y, cut: false };
      label[i] = id; stack.push(i);
      while (stack.length) {
        const p = stack.pop(), a = p % w, b = (p - a) / w;
        c.n++; c.x0 = Math.min(c.x0, a); c.x1 = Math.max(c.x1, a); c.y0 = Math.min(c.y0, b); c.y1 = Math.max(c.y1, b);
        if (a <= rx || b <= ry || a >= rx + W - 1 || b >= ry + H - 1) c.cut = true;
        for (let q = Math.max(ry, b - 1); q <= Math.min(ry + H - 1, b + 1); q++) for (let r = Math.max(rx, a - 1); r <= Math.min(rx + W - 1, a + 1); r++) {
          const j = q * w + r;
          if (mask && mask[j]) { c.cut = true; continue; }
          if (!label[j] && signal[j] > threshold) { label[j] = id; stack.push(j); }
        }
      }
      parts.push(c);
    }
    for (const c of parts) {
      if (c.n < 4) continue;
      if (c.cut) { rejected.border++; continue; }
      // Pixels of the streak and of a margin around it, without pixels next to other streaks
      const x0 = Math.max(0, c.x0 - margin), x1 = Math.min(w - 1, c.x1 + margin), y0 = Math.max(0, c.y0 - margin), y1 = Math.min(h - 1, c.y1 + margin), bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      const own = new Uint8Array(bw * bh), other = new Uint8Array(bw * bh);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const l = label[y * w + x], j = (y - y0) * bw + x - x0; if (l === c.id) own[j] = 1; else if (l) other[j] = 1; }
      const near = distance2(own, bw, bh), foreign = distance2(other, bw, bh);
      const moments = use => {
        let m = 0, sx = 0, sy = 0, xx = 0, yy = 0, xy = 0;
        for (let j = 0; j < own.length; j++) {
          if (!own[j] && (near[j] > margin * margin || foreign[j] <= near[j])) continue;
          const x = j % bw, y = (j / bw) | 0, q = signal[(y0 + y) * w + x0 + x];
          if (use && !use(x, y)) continue;
          m += q; sx += q * x; sy += q * y; xx += q * x * x; yy += q * y * y; xy += q * x * y;
        }
        const cx = sx / m, cy = sy / m, a = xx / m - cx * cx, b = yy / m - cy * cy, d = xy / m - cx * cy, r = Math.hypot((a - b) / 2, d);
        return { cx, cy, big: (a + b) / 2 + r, small: (a + b) / 2 - r, angle: Math.atan2(2 * d, a - b) / 2 };
      };
      let m = moments();
      const L0 = Math.sqrt(12 * (m.big - m.small));
      if (!(L0 > 0)) { rejected.length++; continue; }
      // Second evaluation in a box along the streak, which leaves out most of the noise
      const ca = Math.cos(m.angle), sa = Math.sin(m.angle), a0 = L0 / 2 + D, b0 = 1.2 * D, k = m;
      m = moments((x, y) => { const p = (x - k.cx) * ca + (y - k.cy) * sa, q = (y - k.cy) * ca - (x - k.cx) * sa; return Math.abs(p) <= a0 && Math.abs(q) <= b0; });
      const L = Math.sqrt(12 * (m.big - m.small)), width = 4 * Math.sqrt(Math.max(0, m.small));
      if (!(L >= o.minLength && L <= o.maxLength)) { rejected.length++; continue; }
      // Crossing or touching streaks are wider or larger than one streak
      if (k.small > (0.6 * D) ** 2 || width > 1.8 * D || c.n > 2.2 * D * (L + 2 * D)) { rejected.overlap++; continue; }
      const s = Math.cos(m.angle) * ex + Math.sin(m.angle) * ey < 0 ? -1 : 1;
      out.x.push(x0 + m.cx); out.y.push(y0 + m.cy); out.u.push(s * L * Math.cos(m.angle)); out.v.push(s * L * Math.sin(m.angle)); out.width.push(width);
    }
    return { ...Object.fromEntries(Object.entries(out).map(([q, a]) => [q, Float64Array.from(a)])), rejected, threshold };
  }

  /*
   * Streaks on a regular grid. Every node is a fit of the streaks within the radius, with Gaussian weights:
   * a plane with six or more streaks, otherwise the mean. o: see findStreaks, spacing and radius in px.
   */
  function analyzeStreaks(img, mask, o) {
    const t = findStreaks(img, mask, o), [rx, ry, W, H] = o.roi || [0, 0, img.w, img.h], g = o.spacing, R = o.radius, w = Math.max(1, Math.floor(W / g)), h = Math.max(1, Math.floor(H / g)), n = w * h;
    if (!t.x.length) throw new Error('No streak was found. Check the brightness threshold, the streak lengths and the particle diameter.');
    const x = Float64Array.from({ length: w }, (_, i) => rx + (W - (w - 1) * g) / 2 + i * g - 0.5), y = Float64Array.from({ length: h }, (_, i) => ry + (H - (h - 1) * g) / 2 + i * g - 0.5);
    const u = new Float64Array(n).fill(NaN), v = new Float64Array(n).fill(NaN), sigU = new Float32Array(n).fill(NaN), sigV = new Float32Array(n).fill(NaN), type = new Uint8Array(n).fill(1);
    const cells = new Map(), cell = (a, b) => Math.floor(a / R) + ',' + Math.floor(b / R);
    t.x.forEach((q, i) => { const k = cell(q, t.y[i]); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(i); });
    for (let k = 0; k < n; k++) {
      const X = x[k % w], Y = y[(k / w) | 0];
      if (mask && mask[Math.min(img.h - 1, Math.round(Y)) * img.w + Math.min(img.w - 1, Math.round(X))]) { type[k] = 0; continue; }
      let list = [];
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) for (const i of cells.get(cell(X + a * R, Y + b * R)) || []) if (Math.hypot(t.x[i] - X, t.y[i] - Y) <= R) list.push(i);
      // Single wrong streaks: distance from the median in both components
      if (list.length > 3) {
        const mid = a => percentile(Float64Array.from(list, i => a[i]), 0.5), mu = mid(t.u), mv = mid(t.v), e = Float64Array.from(list, i => Math.hypot(t.u[i] - mu, t.v[i] - mv)), lim = 4 * percentile(e, 0.5) + 0.5;
        list = list.filter((_, i) => e[i] <= lim);
      }
      if (!list.length) continue;
      const weight = list.map(i => Math.exp(-2 * ((t.x[i] - X) ** 2 + (t.y[i] - Y) ** 2) / (R * R))), fit = localFit(list.map(i => [(t.x[i] - X) / R, (t.y[i] - Y) / R]), weight);
      [[t.u, u, sigU], [t.v, v, sigV]].forEach(([a, z, s]) => { const f = fit(list.map(i => a[i])); z[k] = f.value; s[k] = f.sigma; });
    }
    return { w, h, window: g, step: g, x, y, u, v, corr: new Float64Array(n).fill(NaN), sigU, sigV, type, tx: t.x, ty: t.y, tu: t.u, tv: t.v, tw: t.width, rejected: t.rejected, firstPassRejected: null };
  }
  /* Weighted plane (or mean) at the origin and its standard error from the scatter of the values. */
  function localFit(p, weight) {
    const n = p.length, S = weight.reduce((a, b) => a + b, 0);
    let c = weight.map(q => q / S), terms = 1;
    if (n >= 6) {
      const M = [0, 0, 0, 0, 0, 0]; // sums of w, wx, wy, wxx, wxy, wyy
      p.forEach(([x, y], i) => [1, x, y, x * x, x * y, y * y].forEach((q, j) => { M[j] += weight[i] * q; }));
      const [a, b, d, e, f, g] = M, A = e * g - f * f, B = d * f - b * g, C = b * f - d * e, det = a * A + b * B + d * C;
      if (det > 1e-3 * a * a * a) { c = p.map(([x, y], i) => weight[i] * (A + B * x + C * y) / det); terms = 3; }
    }
    return z => {
      const value = z.reduce((s, q, i) => s + q * c[i], 0);
      if (n < terms + 3) return { value, sigma: NaN };
      let r = z.map(q => q - value);
      if (terms === 3) { // residuals of the plane, slopes from the weighted moments around the fitted value
        let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0;
        p.forEach(([x, y], i) => { const q = weight[i]; xx += q * x * x; xy += q * x * y; yy += q * y * y; xz += q * x * r[i]; yz += q * y * r[i]; });
        const D = xx * yy - xy * xy, sx = (xz * yy - yz * xy) / D, sy = (yz * xx - xz * xy) / D;
        r = r.map((q, i) => q - sx * p[i][0] - sy * p[i][1]);
      }
      const v = r.reduce((s, q) => s + q * q, 0) / (n - terms);
      return { value, sigma: Math.sqrt(v * c.reduce((s, q) => s + q * q, 0)) };
    };
  }

  /* One frame in the selected measurement mode: "dual" (two images), "single" (two pulses in one image) or "streak". */
  function process(mode, a, b, mask, o, progress) {
    return mode === 'single' ? analyzeSingle(a, mask, o, progress) : mode === 'streak' ? analyzeStreaks(a, mask, o) : analyze(a, b, mask, o, progress);
  }

  /* ---------- Image quality ---------- */

  /*
   * Particle image diameter (px, where the brightness falls to 1/e^2), noise, number of particles and brightness.
   * The diameter follows from the autocorrelation at shifts of one and two pixels, which contain no noise.
   */
  function imageQuality(img, roi) {
    const [rx, ry, w, h] = roi || [0, 0, img.w, img.h], n = w * h, d = new Float64Array(n);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[y * w + x] = img.data[(y + ry) * img.w + x + rx];
    const top = percentile(d, 0.998), full = d.reduce((s, q) => s + (q >= 0.996 ? 1 : 0), 0) / n, back = boxMean(d, w, h, 33, true), z = d.map((q, i) => q - back[i]);
    let c0 = 0, c1 = 0, c2 = 0;
    for (let y = 0; y < h - 2; y++) for (let x = 0; x < w - 2; x++) {
      const i = y * w + x, q = z[i];
      c0 += q * q; c1 += q * (z[i + 1] + z[i + w]) / 2; c2 += q * (z[i + 2] + z[i + 2 * w]) / 2;
    }
    const m = (w - 2) * (h - 2), clean = c1 > 0 && c2 > 0 && c1 > c2, sigma2 = clean ? 1.5 / Math.log(c1 / c2) : NaN;
    const noise = clean ? Math.sqrt(Math.max(0, c0 - c1 * Math.cbrt(c1 / c2)) / m) : Math.sqrt(c0 / m);
    // Particles: local maxima clearly above the noise
    const g = separable(z, w, h, gaussKernel(3, 0.8)), limit = Math.max(4 * noise * 0.45, 0.12 * percentile(g, 0.998)), peaks = [];
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x, q = g[i];
      if (q > limit && q > g[i - 1] && q >= g[i + 1] && q > g[i - w] && q >= g[i + w] && q > g[i - w - 1] && q > g[i - w + 1] && q >= g[i + w - 1] && q >= g[i + w + 1]) peaks.push(z[i]);
    }
    const peak = peaks.length ? percentile(Float64Array.from(peaks), 0.5) : 0;
    return { diameter: clean ? Math.sqrt(8 * sigma2) : 1.5, // smaller than about 2 px without a measurable shape
 noise, density: peaks.length / n, brightness: top, saturated: full, contrast: noise > 0 ? peak / noise : Infinity };
  }

  /* ---------- Automatic masks ---------- */

  /* Squared distance to the nearest marked pixel (Felzenszwalb and Huttenlocher 2012). */
  function distance2(m, w, h) {
    const F = 1e12, d = Float64Array.from(m, q => q ? 0 : F), N = Math.max(w, h), f = new Float64Array(N), v = new Int32Array(N), z = new Float64Array(N + 1);
    const line = (s, t, n) => {
      for (let i = 0; i < n; i++) f[i] = d[s + i * t];
      let k = 0; v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
      for (let q = 1; q < n; q++) {
        let x;
        while ((x = (f[q] + q * q - f[v[k]] - v[k] * v[k]) / (2 * q - 2 * v[k])) <= z[k]) k--;
        v[++k] = q; z[k] = x; z[k + 1] = Infinity;
      }
      for (let q = 0, j = 0; q < n; q++) { while (z[j + 1] < q) j++; d[s + q * t] = (q - v[j]) * (q - v[j]) + f[v[j]]; }
    };
    for (let x = 0; x < w; x++) line(x, w, h);
    for (let y = 0; y < h; y++) line(y * w, 1, w);
    return d;
  }
  const dilate = (m, w, h, r) => Uint8Array.from(distance2(m, w, h), q => q <= r * r ? 1 : 0);
  const invert = m => m.map(q => q ? 0 : 1);
  const erode = (m, w, h, r) => invert(dilate(invert(m), w, h, r));
  /* Mean over a square neighborhood. Pixels outside the image count as zero, or are left out with edge = true. */
  function boxMean(a, w, h, size, edge) {
    const S = new Float64Array((w + 1) * (h + 1)), o = new Float64Array(w * h), r = size >> 1;
    for (let y = 0; y < h; y++) for (let x = 0, s = 0; x < w; x++) { s += a[y * w + x]; S[(y + 1) * (w + 1) + x + 1] = S[y * (w + 1) + x + 1] + s; }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r) * (w + 1), y1 = Math.min(h, y + r + 1) * (w + 1);
      o[y * w + x] = (S[y1 + x1] - S[y0 + x1] - S[y1 + x0] + S[y0 + x0]) / (edge ? (x1 - x0) * (y1 - y0) / (w + 1) : size * size);
    }
    return o;
  }
  /* Changes connected regions of equal value for which test(area, touchesBorder) is true. */
  function regions(m, w, h, value, eight, test) {
    const seen = new Uint8Array(w * h), o = m.slice(), stack = [];
    for (let i = 0; i < seen.length; i++) if (!seen[i] && m[i] === value) {
      const list = [i]; seen[i] = 1; stack.push(i);
      let border = false;
      while (stack.length) {
        const p = stack.pop(), x = p % w, y = (p - x) / w;
        if (!x || !y || x === w - 1 || y === h - 1) border = true;
        for (let b = Math.max(0, y - 1); b <= Math.min(h - 1, y + 1); b++) for (let a = Math.max(0, x - 1); a <= Math.min(w - 1, x + 1); a++) {
          const q = b * w + a;
          if (seen[q] || m[q] !== value || (!eight && a !== x && b !== y)) continue;
          seen[q] = 1; stack.push(q); list.push(q);
        }
      }
      if (test(list.length, border)) for (const q of list) o[q] = 1 - value;
    }
    return o;
  }
  /*
   * Mask of one image pair, after the mask generator of PIVlab. o: thresholds bright, dark, contrast (0 to 1, null = off),
   * median (px, odd), smooth (opening radius), grow (px, negative = shrink), minArea (px), fill (holes).
   */
  function autoMask(a, b, o) {
    const { w, h } = a, n = w * h, out = new Uint8Array(n), size = Math.max(1, o.median || 1) | 1, mean = a.data.map((q, i) => (q + b.data[i]) / 2);
    // For a binary image the median equals the majority
    const majority = m => size > 1 ? Uint8Array.from(boxMean(m, w, h, size), q => q > 0.5 ? 1 : 0) : m;
    const finish = m => {
      if (o.smooth > 0) m = dilate(erode(m, w, h, o.smooth), w, h, o.smooth);
      if (o.grow > 0) m = dilate(m, w, h, o.grow);
      if (o.grow < 0) m = erode(m, w, h, -o.grow);
      if (o.minArea > 1) m = regions(m, w, h, 1, true, area => area < o.minArea);
      if (o.fill) m = regions(m, w, h, 0, false, (area, border) => !border);
      for (let i = 0; i < n; i++) out[i] |= m[i];
    };
    if (o.bright !== null) finish(majority(Uint8Array.from(mean, q => q > o.bright ? 1 : 0)));
    if (o.dark !== null) finish(invert(majority(Uint8Array.from(mean, q => q > o.dark ? 1 : 0))));
    if (o.contrast !== null) {
      let top = 0;
      for (const q of mean) if (q > top) top = q;
      const g = new Float64Array(n);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x, p = x < w - 1 ? i : i - 1, q = y < h - 1 ? i : i - w;
        g[i] = (Math.abs(mean[p + 1] - mean[p]) + Math.abs(mean[q + w] - mean[q])) / 2 / (top || 1);
      }
      finish(Uint8Array.from(boxMean(g, w, h, 15, true), q => q > o.contrast ? 0 : 1));
    }
    return out;
  }

  /* ---------- Image enhancement ---------- */

  function separable(src, w, h, k) {
    const r = k.length >> 1, t = new Float64Array(w * h), o = new Float64Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) s += k[i + r] * src[y * w + Math.min(Math.max(x + i, 0), w - 1)];
      t[y * w + x] = s;
    }
    for (let y = 0; y < h; y++) for (let i = -r; i <= r; i++) {
      const q = Math.min(Math.max(y + i, 0), h - 1) * w, c = k[i + r];
      for (let x = 0; x < w; x++) o[y * w + x] += c * t[q + x];
    }
    return o;
  }
  function gaussKernel(size, sigma) {
    size = Math.max(1, Math.round(size)) | 1;
    const r = size >> 1, k = Float64Array.from({ length: size }, (_, i) => Math.exp(-((i - r) * (i - r)) / (2 * sigma * sigma)));
    const s = k.reduce((p, q) => p + q, 0);
    return k.map(q => q / s);
  }

  /* Contrast limited adaptive histogram equalization. */
  function clahe(src, w, h, size, clip) {
    const tx = Math.max(2, Math.round(w / size)), ty = Math.max(2, Math.round(h / size)), bins = 256;
    const tw = Math.ceil(w / tx), th = Math.ceil(h / ty), np = tw * th, maps = new Float64Array(tx * ty * bins);
    const minClip = Math.ceil(np / bins), limit = minClip + Math.round(clip * (np - minClip));
    const ref = (i, n) => i < n ? i : Math.max(0, 2 * n - 1 - i);
    const bin = q => Math.min(bins - 1, Math.max(0, Math.round(q * (bins - 1))));
    for (let j = 0; j < ty; j++) for (let i = 0; i < tx; i++) {
      const hist = new Float64Array(bins);
      for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) hist[bin(src[ref(j * th + y, h) * w + ref(i * tw + x, w)])]++;
      let excess = 0;
      for (let q = 0; q < bins; q++) if (hist[q] > limit) { excess += hist[q] - limit; hist[q] = limit; }
      for (let guard = 0; excess > 1e-6 && guard < 50; guard++) {
        let open = 0;
        for (let q = 0; q < bins; q++) if (hist[q] < limit) open++;
        if (!open) break;
        const add = excess / open;
        excess = 0;
        for (let q = 0; q < bins; q++) if (hist[q] < limit) { hist[q] += add; if (hist[q] > limit) { excess += hist[q] - limit; hist[q] = limit; } }
      }
      let c = 0;
      for (let q = 0; q < bins; q++) { c += hist[q]; maps[(j * tx + i) * bins + q] = Math.min(1, c / np); }
    }
    const out = new Float64Array(w * h);
    for (let y = 0; y < h; y++) {
      const gy = (y + 0.5) / th - 0.5, j0 = Math.floor(gy), fy = gy - j0;
      const a = Math.min(Math.max(j0, 0), ty - 1) * tx, b = Math.min(Math.max(j0 + 1, 0), ty - 1) * tx;
      for (let x = 0; x < w; x++) {
        const gx = (x + 0.5) / tw - 0.5, i0 = Math.floor(gx), fx = gx - i0, q = bin(src[y * w + x]);
        const c = Math.min(Math.max(i0, 0), tx - 1), d = Math.min(Math.max(i0 + 1, 0), tx - 1);
        out[y * w + x] = (maps[(a + c) * bins + q] * (1 - fx) + maps[(a + d) * bins + q] * fx) * (1 - fy) +
          (maps[(b + c) * bins + q] * (1 - fx) + maps[(b + d) * bins + q] * fx) * fy;
      }
    }
    return out;
  }

  /*
   * o: { roi, background, stretch, cap, clahe, claheSize, highpass, highpassSize, denoise, denoiseSize }
   * The order of the steps follows PIVlab_preproc.
   */
  function preprocess(img, o) {
    const [rx, ry, w, h] = o.roi || [0, 0, img.w, img.h];
    let d = new Float64Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y + ry) * img.w + x + rx;
      d[y * w + x] = o.background ? Math.max(0, img.data[i] - o.background[i]) : img.data[i];
    }
    if (o.stretch) {
      const lo = percentile(d, 0.01), hi = percentile(d, 0.99);
      if (hi > lo) d = d.map(q => Math.min(1, Math.max(0, (q - lo) / (hi - lo))));
    }
    if (o.cap) {
      const lim = percentile(d, 0.5) + 2 * meanStd(d).std;
      d = d.map(q => Math.min(q, lim));
    }
    if (o.clahe) d = clahe(d, w, h, o.claheSize, 0.01);
    if (o.highpass) {
      const g = separable(d, w, h, gaussKernel(o.highpassSize, o.highpassSize));
      d = d.map((q, i) => Math.max(0, q - g[i]));
    }
    if (o.denoise) {
      const box = gaussKernel(o.denoiseSize, 1e6), m = separable(d, w, h, box), m2 = separable(d.map(q => q * q), w, h, box);
      const va = m2.map((q, i) => Math.max(0, q - m[i] * m[i])), noise = meanStd(va).mean;
      d = d.map((q, i) => m[i] + Math.max(0, va[i] - noise) / Math.max(va[i], noise, 1e-12) * (q - m[i]));
      d = separable(d, w, h, gaussKernel(o.denoiseSize, o.denoiseSize / 2));
    }
    const out = Float32Array.from(img.data);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[(y + ry) * img.w + x + rx] = d[y * w + x];
    return { w: img.w, h: img.h, data: out };
  }

  /* ---------- Derived quantities ---------- */

  /*
   * Converts a displacement field to physical quantities.
   * c: { scale: meters per pixel, dt: seconds, yUp, height: image height in pixels, origin: [x, y] in pixels }
   * With scale = dt = 1 the results are in pixels and frames.
   * Positive vorticity is counterclockwise rotation as seen in the image, for either axis choice.
   */
  function derive(f, c) {
    const { w, h } = f, n = w * h, k = c.scale / c.dt, sy = c.yUp ? -1 : 1, o = c.origin || [0, c.yUp ? c.height - 1 : 0];
    const r = { w, h, type: f.type, corr: f.corr };
    r.x = Float64Array.from(f.x, q => (q - o[0]) * c.scale);
    r.y = Float64Array.from(f.y, q => sy * (q - o[1]) * c.scale);
    r.u = f.u.map(q => q * k); r.v = f.v.map(q => sy * q * k);
    const dx = w > 1 ? r.x[1] - r.x[0] : 1, dy = h > 1 ? r.y[1] - r.y[0] : 1;
    for (const q of ['speed', 'vorticity', 'divergence', 'shear', 'strain', 'q', 'angle']) r[q] = new Float64Array(n);
    const gx = (a, x, y) => { const p = Math.max(x - 1, 0), q = Math.min(x + 1, w - 1); return q > p ? (a[y * w + q] - a[y * w + p]) / ((q - p) * dx) : 0; };
    const gy = (a, x, y) => { const p = Math.max(y - 1, 0), q = Math.min(y + 1, h - 1); return q > p ? (a[q * w + x] - a[p * w + x]) / ((q - p) * dy) : 0; };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, ux = gx(r.u, x, y), uy = gy(r.u, x, y), vx = gx(r.v, x, y), vy = gy(r.v, x, y);
      r.speed[i] = Math.hypot(r.u[i], r.v[i]);
      r.angle[i] = Math.atan2(r.v[i], r.u[i]) * 180 / Math.PI;
      r.vorticity[i] = -sy * (vx - uy);
      r.divergence[i] = ux + vy;
      r.strain[i] = ux - vy;
      r.shear[i] = Math.sqrt(2 * (ux * ux + vy * vy) + (uy + vx) * (uy + vx));
      r.q[i] = 0.5 * (0.5 * (vx - uy) * (vx - uy) - ux * ux - vy * vy - 0.5 * (uy + vx) * (uy + vx));
    }
    if (f.sigU) {
      r.uncU = Float64Array.from(f.sigU, q => q * k); r.uncV = Float64Array.from(f.sigV, q => q * k);
      r.unc = r.uncU.map((q, i) => Math.hypot(q, r.uncV[i]));
    }
    return r;
  }

  /* Time average of validated fields that share one grid. Nodes without data stay NaN. */
  function average(fields) {
    const f = fields[0], n = f.w * f.h, u = new Float64Array(n), v = new Float64Array(n), c = new Float64Array(n), m = new Float64Array(n);
    for (const g of fields) for (let i = 0; i < n; i++) if (g.u[i] === g.u[i]) { u[i] += g.u[i]; v[i] += g.v[i]; c[i] += g.corr[i]; m[i]++; }
    for (let i = 0; i < n; i++) { u[i] = m[i] ? u[i] / m[i] : NaN; v[i] = m[i] ? v[i] / m[i] : NaN; c[i] = m[i] ? c[i] / m[i] : 0; }
    const varU = new Float64Array(n).fill(NaN), varV = new Float64Array(n).fill(NaN);
    for (let i = 0; i < n; i++) if (m[i] > 1) {
      let a = 0, b = 0;
      for (const g of fields) if (g.u[i] === g.u[i]) { a += (g.u[i] - u[i]) ** 2; b += (g.v[i] - v[i]) ** 2; }
      varU[i] = a / (m[i] - 1); varV[i] = b / (m[i] - 1);
    }
    return { w: f.w, h: f.h, x: f.x, y: f.y, u, v, varU, varV, corr: c, type: Uint8Array.from(m, q => q ? 1 : 0),
      sigU: varU.map((q, i) => Math.sqrt(q / m[i])), sigV: varV.map((q, i) => Math.sqrt(q / m[i])) }; // standard uncertainty of the mean
  }

  /* ---------- Synthetic image pair with a known flow ---------- */

  function synthetic(o) {
    const { w, h, flow } = o, density = o.density || 0.03, d = o.diameter || 2.5, noise = o.noise || 0;
    let s = (o.seed || 1) >>> 0;
    const rnd = () => { s = (s + 0x6D2B79F5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const a = new Float32Array(w * h), b = new Float32Array(w * h), pad = Math.max(20, o.pad || 0);
    const put = (img, x, y, I) => {
      const r = Math.ceil(d * 1.5);
      for (let j = Math.max(0, Math.round(y) - r); j <= Math.min(h - 1, Math.round(y) + r); j++)
        for (let i = Math.max(0, Math.round(x) - r); i <= Math.min(w - 1, Math.round(x) + r); i++)
          img[j * w + i] += I * Math.exp(-8 * ((i - x) * (i - x) + (j - y) * (j - y)) / (d * d));
    };
    // Particle that moves at constant speed during the exposure
    const erf = q => { const t = 1 / (1 + 0.3275911 * Math.abs(q)), e = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-q * q); return q < 0 ? -e : e; };
    const line = (img, x, y, u, v, I) => {
      const L = Math.hypot(u, v) || 1e-9, cx = u / L, cy = v / L, k = Math.sqrt(8) / d, rx = Math.ceil(Math.abs(u) / 2 + 1.5 * d), ry = Math.ceil(Math.abs(v) / 2 + 1.5 * d);
      for (let j = Math.max(0, Math.round(y) - ry); j <= Math.min(h - 1, Math.round(y) + ry); j++) for (let i = Math.max(0, Math.round(x) - rx); i <= Math.min(w - 1, Math.round(x) + rx); i++) {
        const p = (i - x) * cx + (j - y) * cy, q = (j - y) * cx - (i - x) * cy;
        img[j * w + i] += I * Math.exp(-k * k * q * q) * (erf(k * (p + L / 2)) - erf(k * (p - L / 2))) / 2;
      }
    };
    const count = Math.round(density * (w + 2 * pad) * (h + 2 * pad));
    for (let p = 0; p < count; p++) {
      const x = rnd() * (w + 2 * pad) - pad, y = rnd() * (h + 2 * pad) - pad, I = 0.3 + 0.6 * rnd();
      const [u, v] = flow(x, y);
      if (o.kind === 'single') { put(a, x - u / 2, y - v / 2, I); put(a, x + u / 2, y + v / 2, I); }
      else if (o.kind === 'streak') line(a, x, y, u, v, I);
      else { put(a, x, y, I); put(b, x + u, y + v, I); }
    }
    for (const img of [a, b]) for (let i = 0; i < img.length; i++) img[i] = Math.round(255 * Math.min(1, Math.max(0, img[i] + noise * (rnd() + rnd() + rnd() - 1.5)))) / 255;
    return { a: { w, h, data: a }, b: { w, h, data: b } };
  }

  return { imageQuality, process, analyzeSingle, findStreaks, analyzeStreaks, ensembleStart, ensembleSum, ensembleAdd, ensembleMerge, ensembleEnd, autoMask, inPolygon, autoLimits, fillFromNeighbors, analyze, validateField, validate, preprocess, derive, average, synthetic, inpaint, medfilt, smoothn, resample, percentile, meanStd, makeCorrelator };
});
