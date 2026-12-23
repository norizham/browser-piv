/* Background analysis. "frame": enhancement and analysis of one frame, returns the raw vector field.
   "begin", "add", "end": correlation sum of an ensemble pass over the pairs given to this worker. */
'use strict';
importScripts('piv-core.js');
let state = null, sum = null;
onmessage = e => {
  const { cmd, a, b, mask, pre, preB, piv, mode } = e.data;
  try {
    if (cmd === 'begin') { state = e.data.state; sum = PIV.ensembleSum(state); return postMessage({ result: true }); }
    if (cmd === 'end') { const o = sum; sum = null; return postMessage({ result: o }, [o.R.buffer]); }
    const A = PIV.preprocess(a, pre), B = b && PIV.preprocess(b, preB || pre);
    if (cmd === 'add') { PIV.ensembleAdd(state, sum, A, B, mask); return postMessage({ result: true }); }
    let last = 0;
    postMessage({
      result: PIV.process(mode, A, B, mask, piv, f => {
        const t = Date.now();
        if (t - last > 80) { last = t; postMessage({ progress: f }); }
      })
    });
  } catch (err) {
    postMessage({ error: err.message || String(err) });
  }
};
