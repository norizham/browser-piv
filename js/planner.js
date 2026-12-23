/* Experiment planner: measurement mode, times and settings from the camera, the view and the flow speed. */
'use strict';
const Planner = (() => {
  const cameras = { // name, image width and height (px), pixel size (um), highest frame rate (1/s)
    dmk287: ['The Imaging Source DMK 37BUX287', 720, 540, 6.9, 539],
    custom: ['Other camera', null, null, null, null]
  };
  const areas = [32, 48, 64, 96, 128, 192, 256];

  /*
   * i: w, h (px), fps (highest frame rate), view (m, width of the measured region), speed (m/s, largest),
   * diameter (px, particle image), light ("continuous" or "pulsed"), gap (s, shortest time between two exposures, or null).
   * Rules: movement of one quarter of the first area between images, blur below one pixel,
   * two pulses at least four particle diameters apart, streak paths of about ten particle diameters.
   */
  function plan(i) {
    const scale = i.view / i.w, perPx = scale / i.speed, limit = areas.filter(a => a <= Math.min(i.w, i.h) / 4).pop() || 32; // perPx: time for a movement of one pixel
    const area = d => areas.find(a => a >= 4 * d) || Math.ceil(d * 2) * 2;
    const shift = 1 / i.fps / perPx, target = 12, out = { scale, blur: perPx, shift, limit };

    // Consecutive frames: slower recording is suggested if the movement is small
    const fps = shift < 8 ? Math.max(1, i.fps * shift / 8) : i.fps, move = 1 / fps / perPx, w1 = area(Math.max(8, move));
    out.series = { ok: shift <= limit / 4, fps, move, exposure: Math.min(perPx, 1 / fps), window: w1 };

    // Two frames with one pulse each, at the end of the first and the start of the second exposure
    const dt = target * perPx;
    out.pair = { ok: i.light === 'pulsed' && i.gap !== null && i.gap <= dt, dt, move: target, window: area(target), pulse: perPx, known: i.gap !== null };

    const d2 = Math.max(target, 4 * i.diameter);
    out.single = { ok: i.light === 'pulsed', dt: d2 * perPx, move: d2, window: Math.max(64, area(d2)), min: 2 * i.diameter, max: Math.ceil(1.5 * d2), pulse: perPx };

    const L = 10 * i.diameter, longest = 1 / i.fps;
    out.streak = { ok: L * perPx <= longest, exposure: L * perPx, move: L, min: 2 * i.diameter, max: Math.ceil(1.6 * L) };

    out.best = out.series.ok ? 'series' : out.pair.ok ? 'pair' : out.single.ok ? 'single' : out.streak.ok ? 'streak' : null;
    return out;
  }
  return { cameras, plan };
})();
if (typeof module === 'object') module.exports = Planner;
