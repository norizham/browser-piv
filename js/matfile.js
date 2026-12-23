/* Writer for MATLAB files (MAT-file level 5). Variable names follow the MAT export of PIVlab.
   Values: number, text, { w, h, data } (matrix stored by rows), an array (cell column), or null (empty). */
'use strict';
const MatFile = (() => {
  const INT8 = 1, INT32 = 5, UINT16 = 4, UINT32 = 6, DOUBLE = 9, MATRIX = 14;
  const join = parts => ({ parts, size: parts.reduce((s, p) => s + p.byteLength, 0) });
  function element(type, data) {
    const pad = (8 - data.byteLength % 8) % 8;
    return [new Uint32Array([type, data.byteLength]), data, ...(pad ? [new Uint8Array(pad)] : [])];
  }
  function matrix(kind, dims, name, body) {
    const o = join([...element(UINT32, new Uint32Array([kind, 0])), ...element(INT32, new Int32Array(dims)), ...element(INT8, new TextEncoder().encode(name)), ...body]);
    return [new Uint32Array([MATRIX, o.size]), ...o.parts];
  }
  function write(name, v) {
    if (Array.isArray(v)) return matrix(1, [v.length, 1], name, v.flatMap(q => write('', q)));
    if (typeof v === 'string') return matrix(4, [v ? 1 : 0, v.length], name, element(UINT16, Uint16Array.from(v, c => c.charCodeAt(0))));
    if (typeof v === 'number') return matrix(6, [1, 1], name, element(DOUBLE, new Float64Array([v])));
    if (!v) return matrix(6, [0, 0], name, element(DOUBLE, new Float64Array(0)));
    const { w, h, data } = v, c = new Float64Array(w * h); // MATLAB stores columns
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) c[x * h + y] = data[y * w + x];
    return matrix(6, [h, w], name, element(DOUBLE, c));
  }
  function file(variables) {
    const head = new Uint8Array(128).fill(32);
    head.set(new TextEncoder().encode('MATLAB 5.0 MAT-file, created by ' + ABOUT.name).subarray(0, 116));
    head.fill(0, 116, 124); head.set([0, 1, 73, 77], 124);
    return new Blob([head, ...Object.entries(variables).flatMap(([k, v]) => write(k, v))], { type: 'application/octet-stream' });
  }
  return { file };
})();
