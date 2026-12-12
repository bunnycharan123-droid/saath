/*
 * MMTS suburban rail layer, built from an MMTS GTFS timetable (scripts/import-mmts.js -> core/mmts-data.js).
 *  - mmtsOption(from, to, at): the next MMTS train from a station near `from` to one near `to`, with real departure/arrival times
 *  - meetAt(code): an MMTS station within walking distance, as a public pickup point
 * Switched off until a timetable is imported (the public 2019-20 feed is out of date; load SCR's current timetable).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    let D = null; try { D = require(process.env.SAATH_MMTS_DATA || './mmts-data'); } catch { D = null; }
    module.exports = factory(require('./engine'), D);
  } else root.SaathRail = factory(root.SaathEngine, root.SaathMmtsData);
})(typeof self !== 'undefined' ? self : this, function (E, D) {
  'use strict';
  if (!D || !D.stations || !D.trips || !D.trips.length) return { available: false, mmtsOption: () => null, meetAt: () => null, stations: [] };
  const WALK_KMPH = 4.5, MAX_WALK_KM = 1.5;
  const near = p => D.stations.map((s, i) => ({ s, i, d: E.haversine(p, s) * 1.25 })).sort((a, b) => a.d - b.d)[0];
  const hhmm = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.round(m) % 60).padStart(2, '0')}`;
  function mmtsOption(from, to, at = Date.now()) {
    const A = E.BY_CODE[from], B = E.BY_CODE[to]; if (!A || !B) return null;
    const a = near(A), b = near(B);
    if (a.d > MAX_WALK_KM || b.d > MAX_WALK_KM || a.i === b.i) return null;
    const d = new Date(at), m0 = d.getHours() * 60 + d.getMinutes();
    const walkA = Math.round(a.d / WALK_KMPH * 60), walkB = Math.round(b.d / WALK_KMPH * 60);
    let best = null, count = 0;
    for (const t of D.trips) {
      const ia = t.stops.findIndex(x => x[0] === a.i); if (ia < 0) continue;
      const ib = t.stops.findIndex((x, k) => k > ia && x[0] === b.i); if (ib < 0) continue;
      count++;
      const dep = t.stops[ia][1], arr = t.stops[ib][1];
      if (dep < m0 + walkA) continue;
      if (!best || arr < best.arr) best = { t, dep, arr };
    }
    if (!best) return count ? { none: true, from: { name: D.stations[a.i].name }, to: { name: D.stations[b.i].name }, trainsPerDay: count, attribution: D.attribution } : null;
    return {
      from: { name: D.stations[a.i].name, walkMin: walkA }, to: { name: D.stations[b.i].name, walkMin: walkB },
      trainNo: best.t.no, depart: hhmm(best.dep), arrive: hhmm(best.arr), rideMin: Math.round(best.arr - best.dep),
      totalMin: Math.round(best.arr - m0 + walkB), trainsPerDay: count, feedVersion: D.feedVersion, attribution: D.attribution
    };
  }
  function meetAt(code, maxKm = 0.6) {
    const L = E.BY_CODE[code]; if (!L) return null;
    const n = near(L);
    return n.d <= maxKm ? { name: n.s.name + ' MMTS Station', lat: n.s.lat, lng: n.s.lng, kind: 'mmts', walkMin: Math.round(n.d / WALK_KMPH * 60) } : null;
  }
  return { available: true, mmtsOption, meetAt, stations: D.stations, attribution: D.attribution, feedVersion: D.feedVersion };
});
