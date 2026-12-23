/* Image input: decoding of PNG, JPEG, BMP, WebP and TIFF files to gray images scaled 0..1. */
'use strict';
const Images = (() => {
  const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
  const isTiff = f => /\.tiff?$/i.test(f.name);

  async function decodeBitmap(blob) {
    const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none' });
    const { width: w, height: h } = bmp;
    const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0);
    const p = g.getImageData(0, 0, w, h).data, d = new Float32Array(w * h);
    for (let i = 0, j = 0; i < d.length; i++, j += 4) {
      d[i] = p[j] === p[j + 1] && p[j] === p[j + 2] ? p[j] / 255 : Math.round(0.2989 * p[j] + 0.587 * p[j + 1] + 0.114 * p[j + 2]) / 255;
    }
    return { w, h, data: d };
  }

  function decodeTiffPage(buf, ifd, set) {
    UTIF.decodeImage(buf, ifd);
    const w = ifd.width, h = ifd.height, n = w * h, d = new Float32Array(n);
    const bits = (ifd.t258 || [1])[0], samples = (ifd.t277 || [1])[0], photo = (ifd.t262 || [1])[0];
    if ((photo === 0 || photo === 1) && samples === 1 && (bits === 8 || bits === 16)) {
      const raw = ifd.data;
      if (bits === 8) for (let i = 0; i < n; i++) d[i] = raw[i] / 255;
      else {
        // The decoder returns 16-bit samples in little-endian order
        const v = new Uint16Array(n);
        for (let i = 0; i < n; i++) v[i] = raw[2 * i] | raw[2 * i + 1] << 8;
        if (!set.max16) {
          // Cameras often store 10, 12 or 14 bit data in 16 bit files
          let m = 0;
          for (let i = 0; i < n; i++) if (v[i] > m) m = v[i];
          set.max16 = m < 1024 ? 1023 : m < 4096 ? 4095 : m < 16384 ? 16383 : 65535;
        }
        for (let i = 0; i < n; i++) d[i] = Math.min(1, v[i] / set.max16);
      }
      if (photo === 0) for (let i = 0; i < n; i++) d[i] = 1 - d[i];
    } else {
      const p = UTIF.toRGBA8(ifd);
      for (let i = 0, j = 0; i < n; i++, j += 4) d[i] = (0.2989 * p[j] + 0.587 * p[j + 1] + 0.114 * p[j + 2]) / 255;
    }
    ifd.data = null;
    return { w, h, data: d };
  }

  /* Turns files into a list of { name, file(), load() }. Pixels are decoded only when needed. */
  async function fromFiles(files) {
    const list = [...files].sort((a, b) => natural.compare(a.name, b.name)), set = {}, frames = [];
    for (const f of list) {
      if (isTiff(f)) {
        const pages = UTIF.decode(await f.arrayBuffer()).filter(p => p.t256 && p.t257);
        pages.forEach((_, i) => frames.push({
          file: async () => f,
          name: pages.length > 1 ? f.name + ' [' + (i + 1) + ']' : f.name,
          load: async () => {
            const buf = await f.arrayBuffer(), ifds = UTIF.decode(buf).filter(p => p.t256 && p.t257);
            return decodeTiffPage(buf, ifds[i], set);
          }
        }));
      } else if (/^image\//.test(f.type) || /\.(png|jpe?g|bmp|webp)$/i.test(f.name)) {
        frames.push({ name: f.name, file: async () => f, load: () => decodeBitmap(f) });
      }
    }
    return frames;
  }

  const fromUrls = urls => urls.map(u => {
    const name = u.split('/').pop();
    const file = async () => { const r = await fetch(u); if (!r.ok) throw new Error('The example image ' + u + ' could not be loaded.'); return new File([await r.blob()], name, { type: 'image/png' }); };
    return { name, file, load: async () => decodeBitmap(await file()) };
  });
  const fromMemory = list => list.map(([name, image]) => ({ name, image, load: async () => image }));

  /* Keeps the most recently used decoded frames in memory. */
  function cached(frames, size = 6) {
    const lru = new Map();
    return i => {
      let p = lru.get(i);
      if (p) lru.delete(i);
      else { p = frames[i].load(); p.catch(() => lru.delete(i)); }
      lru.set(i, p);
      if (lru.size > size) lru.delete(lru.keys().next().value);
      return p;
    };
  }
  return { fromFiles, fromUrls, fromMemory, cached };
})();
