/* Figure files: a drawing context that writes SVG, and PNG files that carry their resolution. */
'use strict';
const Figure = (() => {
  const n = v => String(+v.toFixed(2)), esc = t => String(t).replace(/[&<>"]/g, c => '&#' + c.charCodeAt(0) + ';');
  const paint = (name, c) => /^#[0-9a-f]{8}$/i.test(c) ? name + '="' + c.slice(0, 7) + '" ' + name + '-opacity="' + n(parseInt(c.slice(7), 16) / 255) + '"' : name + '="' + c + '"';

  /* The part of the canvas context that the figures use. raster: image pixels per drawing unit. */
  class SvgContext {
    constructor(w, h, raster) {
      Object.assign(this, { w, h, raster, out: [], defs: [], d: '', stack: [], clipId: '', turn: '', fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter', globalAlpha: 1, font: '10px sans-serif', textAlign: 'left', textBaseline: 'alphabetic', imageSmoothingEnabled: true });
      this.ruler = document.createElement('canvas').getContext('2d');
    }
    add(tag, a, body) {
      const more = (this.globalAlpha < 1 ? ' opacity="' + n(this.globalAlpha) + '"' : '') + (this.clipId ? ' clip-path="url(#' + this.clipId + ')"' : '') + (this.turn ? ' transform="' + this.turn.trim() + '"' : '');
      this.out.push('<' + tag + ' ' + a + more + (body === undefined ? '/>' : '>' + body + '</' + tag + '>'));
    }
    save() { this.stack.push({ clipId: this.clipId, turn: this.turn, globalAlpha: this.globalAlpha, fillStyle: this.fillStyle, strokeStyle: this.strokeStyle, lineWidth: this.lineWidth, font: this.font, textAlign: this.textAlign }); }
    restore() { Object.assign(this, this.stack.pop()); }
    translate(x, y) { this.turn += ' translate(' + n(x) + ' ' + n(y) + ')'; }
    rotate(a) { this.turn += ' rotate(' + n(a * 180 / Math.PI) + ')'; }
    beginPath() { this.d = ''; }
    moveTo(x, y) { this.d += 'M' + n(x) + ' ' + n(y); }
    lineTo(x, y) { this.d += (this.d ? 'L' : 'M') + n(x) + ' ' + n(y); }
    closePath() { this.d += 'Z'; }
    rect(x, y, w, h) { this.d += 'M' + n(x) + ' ' + n(y) + 'h' + n(w) + 'v' + n(h) + 'h' + n(-w) + 'Z'; }
    clip() { this.clipId = 'c' + (this.defs.length + 1); this.defs.push('<clipPath id="' + this.clipId + '"><path d="' + this.d + '"/></clipPath>'); }
    line() { return 'fill="none" ' + paint('stroke', this.strokeStyle) + ' stroke-width="' + n(this.lineWidth) + '" stroke-linecap="' + this.lineCap + '" stroke-linejoin="' + this.lineJoin + '"'; }
    stroke() { if (this.d) this.add('path', 'd="' + this.d + '" ' + this.line()); }
    fill() { if (this.d) this.add('path', 'd="' + this.d + '" ' + paint('fill', this.fillStyle)); }
    box(x, y, w, h) { return 'x="' + n(x) + '" y="' + n(y) + '" width="' + n(w) + '" height="' + n(h) + '" '; }
    fillRect(x, y, w, h) { this.add('rect', this.box(x, y, w, h) + paint('fill', this.fillStyle)); }
    strokeRect(x, y, w, h) { this.add('rect', this.box(x, y, w, h) + this.line()); }
    measureText(t) { this.ruler.font = this.font; return this.ruler.measureText(t); }
    fillText(t, x, y) {
      const [, size, family] = this.font.match(/([\d.]+)px (.*)/);
      this.add('text', 'x="' + n(x) + '" y="' + n(y + (this.textBaseline === 'middle' ? 0.35 * size : 0)) + '" font-family="' + esc(family) + '" font-size="' + n(+size) + '" text-anchor="' + { left: 'start', center: 'middle', right: 'end' }[this.textAlign] + '" ' + paint('fill', this.fillStyle), esc(t));
    }
    drawImage(img, x, y, w, h) {
      const c = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(w * this.raster)), height: Math.max(1, Math.round(h * this.raster)) }), g = c.getContext('2d');
      g.imageSmoothingEnabled = this.imageSmoothingEnabled;
      g.drawImage(img, 0, 0, c.width, c.height);
      const url = c.toDataURL('image/png');
      if (url.length < 50) throw new Error(tooLarge);
      this.add('image', this.box(x, y, w, h) + 'preserveAspectRatio="none" xlink:href="' + url + '"');
    }
    blob(mm) {
      return new Blob(['<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="' + n(mm) + 'mm" height="' + n(mm * this.h / this.w) + 'mm" viewBox="0 0 ' + n(this.w) + ' ' + n(this.h) + '">\n<defs>' + this.defs.join('') + '</defs>\n', this.out.join('\n'), '\n</svg>\n'], { type: 'image/svg+xml' });
    }
  }
  const tooLarge = 'The figure is too large for this browser. Select a smaller width or resolution.';

  /* Adds the resolution (pHYs chunk) behind the header of a PNG file. */
  async function png(canvas, dpi) {
    const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
    if (!blob) throw new Error(tooLarge);
    const b = new Uint8Array(21), v = new DataView(b.buffer);
    v.setUint32(0, 9); b.set([112, 72, 89, 115], 4);
    v.setUint32(8, Math.round(dpi / 0.0254)); v.setUint32(12, Math.round(dpi / 0.0254)); b[16] = 1;
    let crc = -1;
    for (let i = 4; i < 17; i++) { crc ^= b[i]; for (let k = 0; k < 8; k++) crc = crc & 1 ? crc >>> 1 ^ 0xEDB88320 : crc >>> 1; }
    v.setUint32(17, ~crc >>> 0);
    return new Blob([blob.slice(0, 33), b, blob.slice(33)], { type: 'image/png' });
  }
  return { SvgContext, png, tooLarge };
})();
