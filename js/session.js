/* Session files (.bpiv): images, settings and results in one compressed file.
   Layout after decompression: "BPIV0001", header length (uint32), header (JSON), then the data blocks in header order. */
'use strict';
const Session = (() => {
  const MAGIC = 'BPIV0001', types = { Float64Array, Float32Array, Uint8Array };
  const fields = ['x', 'y', 'u', 'v', 'u2', 'v2', 'corr', 'sigU', 'sigV', 'type', 'tx', 'ty', 'tu', 'tv', 'tw'];
  const tracks = /^t[xyuvw]$/; // single streaks, any number
  const needed = 'A current version of Chrome, Edge, Firefox or Safari is needed for session files.';

  async function pack(meta, raw, ensemble, frames) {
    if (typeof CompressionStream === 'undefined') throw new Error(needed);
    const blocks = [], header = { ...meta, results: [], images: [] };
    for (const [pair, r] of [...raw.entries(), ['ensemble', ensemble]]) {
      if (!r) continue;
      const e = { pair, pairs: r.pairs, w: r.w, h: r.h, window: r.window, step: r.step, firstPassRejected: r.firstPassRejected, arrays: [] };
      for (const k of fields) if (r[k]) { e.arrays.push([k, r[k].constructor.name, r[k].length]); blocks.push(r[k]); }
      header.results.push(e);
    }
    if (frames) {
      const done = new Set();
      for (const f of frames) {
        if (f.image) { header.images.push({ kind: 'gray', name: f.name, w: f.image.w, h: f.image.h, size: f.image.data.byteLength }); blocks.push(f.image.data); continue; }
        const file = await f.file();
        if (done.has(file)) continue; // several pages of one file
        done.add(file);
        header.images.push({ kind: 'file', name: file.name, type: file.type, size: file.size }); blocks.push(file);
      }
    }
    const json = new TextEncoder().encode(JSON.stringify(header));
    const all = new Blob([MAGIC, new Uint8Array(new Uint32Array([json.length]).buffer), json, ...blocks]);
    return new Response(all.stream().pipeThrough(new CompressionStream('gzip'))).blob();
  }

  async function unpack(file) {
    if (typeof DecompressionStream === 'undefined') throw new Error(needed);
    const wrong = new Error('This file is not a complete session of this program.');
    try {
      const all = await new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).blob();
      if (await all.slice(0, 8).text() !== MAGIC) throw wrong;
      const n = new Uint32Array(await all.slice(8, 12).arrayBuffer())[0], header = JSON.parse(await all.slice(12, 12 + n).text());
      let at = 12 + n;
      const take = size => { if (!(size >= 0) || at + size > all.size) throw wrong; at += size; return all.slice(at - size, at); };
      let ensemble = null;
      const raw = [], files = [], memory = [], count = q => Number.isInteger(q) && q > 0;
      for (const e of header.results) {
        const r = { w: e.w, h: e.h, window: e.window, step: e.step, firstPassRejected: e.firstPassRejected };
        if (!count(r.w) || !count(r.h) || (e.pair !== 'ensemble' && !(Number.isInteger(e.pair) && e.pair >= 0 && e.pair < header.frames.length))) throw wrong;
        for (const [k, type, length] of e.arrays) {
          if (!fields.includes(k) || !Object.hasOwn(types, type) || (tracks.test(k) ? !(Number.isInteger(length) && length >= 0 && length === (r.tx || { length }).length) : length !== (k === 'x' ? r.w : k === 'y' ? r.h : r.w * r.h))) throw wrong;
          r[k] = new types[type](await take(length * types[type].BYTES_PER_ELEMENT).arrayBuffer());
        }
        if (['x', 'y', 'u', 'v', 'corr', 'type'].some(k => !r[k])) throw wrong;
        if (e.pair === 'ensemble') ensemble = { ...r, pairs: e.pairs | 0 }; else raw[e.pair] = r;
      }
      for (const e of header.images) {
        const b = take(e.size);
        if (e.kind === 'file') files.push(new File([b], e.name, { type: e.type }));
        else { const data = new Float32Array(await b.arrayBuffer()); if (data.length !== e.w * e.h) throw wrong; memory.push([e.name, { w: e.w, h: e.h, data }]); }
      }
      let frames;
      if (files.length || memory.length) frames = files.length ? await Images.fromFiles(files) : Images.fromMemory(memory);
      else {
        const { w, h } = header.size;
        if (!count(w) || !count(h)) throw wrong;
        frames = header.frames.map(name => ({ name: String(name), missing: true, load: async () => ({ w, h, data: new Float32Array(w * h) }) }));
      }
      if (frames.length !== header.frames.length) throw wrong;
      return { header, raw, ensemble, frames };
    } catch (e) { console.error(e); throw wrong; }
  }
  return { pack, unpack };
})();
