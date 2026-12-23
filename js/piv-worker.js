/* Runs one image pair per message: enhancement, correlation, then posts the raw vector field. */
'use strict';
importScripts('piv-core.js');
onmessage = e => {
  const { id, a, b, mask, pre, preB, piv } = e.data;
  try {
    let last = 0;
    const r = PIV.analyze(PIV.preprocess(a, pre), PIV.preprocess(b, preB || pre), mask, piv, f => {
      const t = Date.now();
      if (t - last > 80) { last = t; postMessage({ id, progress: f }); }
    });
    postMessage({ id, result: r });
  } catch (err) {
    postMessage({ id, error: err.message || String(err) });
  }
};
