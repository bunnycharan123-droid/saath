/*
 * Hyderabad Metro layer from HMRL's GTFS feed (scripts/import-metro.js -> core/metro-data.js).
 *  - metroOption(from, to, at): nearest stations, line(s), interchange, ride + walk + wait time, fare, frequency
 *  - meetAt(code): a metro station close to a locality — CCTV-covered, staffed, easy to find
 *  - stations far from Saath's base localities are added as pickup/drop places
 *  - lines(): coloured line shapes for the map
 * Attribution required by HMRL terms: "Contains data provided by Hyderabad Metro Rail Ltd."
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine'), require(process.env.SAATH_METRO_DATA || './metro-data'));
  else root.SaathMetro = factory(root.SaathEngine, root.SaathMetroData);
})(typeof self !== 'undefined' ? self : this, function (E, D) {
  'use strict';
  if (!D || !D.stations) return { available: false, metroOption: () => null, meetAt: () => null, lines: () => [], stations: [] };
  const WALK_KMPH = 4.5, MAX_WALK_KM = 1.6, TRANSFER_MIN = 5;
  const S = Object.fromEntries(D.stations.map(s => [s.id, s]));
  const walkKm = (a, b) => E.haversine(a, b) * 1.25;
  // Interchanges: stations served by 2+ lines, plus the Parade Ground walkway (Blue <-> Green)
  const links = [];
  for (const s of D.stations) if (s.lines.length > 1) for (const a of s.lines) for (const b of s.lines) if (a !== b) links.push({ from: s.id, to: s.id, a, b, walk: 0 });
  const pg = D.stations.filter(s => /parade ground/i.test(s.name));
  for (const x of pg) for (const y of pg) if (x !== y) for (const a of x.lines) for (const b of y.lines) if (a !== b) links.push({ from: x.id, to: y.id, a, b, walk: 4 });

  const ride = (line, a, b) => { const o = D.lines[line]?.offsets; return o && o[a] != null && o[b] != null ? Math.abs(o[a] - o[b]) : null; };
  function journey(a, b) {
    let best = null;
    for (const la of S[a].lines) for (const lb of S[b].lines) {
      if (la === lb) { const t = ride(la, a, b); if (t != null && (!best || t < best.min)) best = { min: t, lines: [la], change: null }; continue; }
      for (const k of links) {
        if (k.a !== la || k.b !== lb) continue;
        const t1 = ride(la, a, k.from), t2 = ride(lb, k.to, b);
        if (t1 == null || t2 == null) continue;
        const t = t1 + t2 + TRANSFER_MIN + k.walk;
        if (!best || t < best.min) best = { min: t, lines: [la, lb], change: S[k.from].name + (k.from !== k.to ? ' → ' + S[k.to].name : '') };
      }
    }
    return best;
  }
  function nearest(p) {
    let best = null;
    for (const s of D.stations) { const d = walkKm(p, s); if (!best || d < best.d) best = { s, d }; }
    return best;
  }
  const isPeak = at => { const m = new Date(at).getHours() * 60 + new Date(at).getMinutes(); return (m >= 480 && m <= 630) || (m >= 1020 && m <= 1230); };
  const hhmm = m => m == null ? null : `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.floor(m % 60)).padStart(2, '0')}`;

  // Stations far from base localities become extra places (they are well-known landmarks).
  const base = E.LOCALITIES.slice();
  for (const s of D.stations) {
    const near = base.reduce((b, l) => (walkKm(l, s) < walkKm(b, s) ? l : b));
    if (walkKm(near, s) < 1.4) continue;
    const code = 'M_' + s.id;
    if (E.BY_CODE[code]) continue;
    const loc = { code, name: s.name + ' Metro', lat: s.lat, lng: s.lng, zone: near.zone, source: 'metro' };
    E.LOCALITIES.push(loc); E.BY_CODE[code] = loc;
  }

  // Interchange stations carry per-line fare zones (e.g. AME_R / AME_B): take the cheapest valid pair.
  function fareOf(a, b) {
    const zs = s => [s.zone || s.id, ...['_R', '_B', '_G'].map(x => (s.zone || s.id) + x)];
    const found = zs(a).flatMap(x => zs(b).map(y => D.fares[x + '>' + y])).filter(v => v != null);
    return found.length ? Math.min(...found) : null;
  }
  function metroOption(from, to, at = Date.now()) {
    const A = E.BY_CODE[from], B = E.BY_CODE[to];
    if (!A || !B) return null;
    const na = nearest(A), nb = nearest(B);
    if (na.d > MAX_WALK_KM || nb.d > MAX_WALK_KM || na.s.id === nb.s.id) return null;
    const j = journey(na.s.id, nb.s.id); if (!j) return null;
    const L = D.lines[j.lines[0]];
    const every = (isPeak(at) ? L.peakEveryMin : L.offPeakEveryMin) || L.peakEveryMin || 8;
    const walkA = Math.round(na.d / WALK_KMPH * 60), walkB = Math.round(nb.d / WALK_KMPH * 60);
    return {
      from: { id: na.s.id, name: na.s.name, walkMin: walkA, walkKm: Math.round(na.d * 10) / 10 },
      to: { id: nb.s.id, name: nb.s.name, walkMin: walkB, walkKm: Math.round(nb.d * 10) / 10 },
      lines: j.lines.map(k => ({ key: k, name: D.lines[k].name, color: D.lines[k].color })), changeAt: j.change,
      rideMin: Math.round(j.min), everyMin: Math.round(every), totalMin: Math.round(walkA + every / 2 + j.min + walkB),
      fare: fareOf(na.s, nb.s), firstTrain: hhmm(L.first), lastTrain: hhmm(L.last), attribution: D.attribution
    };
  }
  function meetAt(code, maxKm = 0.8) {
    const L = E.BY_CODE[code]; if (!L) return null;
    const n = nearest(L);
    if (n.d > maxKm) return null;
    // Exact entrance: the station arm nearest to where the rider is coming from (HMRL GTFS entrances).
    const es = n.s.entrances || [];
    const e = es.length ? es.reduce((b, x) => (walkKm(L, x) < walkKm(L, b) ? x : b)) : null;
    const lift = e && es.some(x => x.arm === e.arm && x.lift);
    return { name: n.s.name + ' Metro Station', station: n.s.name, entrance: e ? `Arm ${e.arm || ''}`.trim() + (lift ? ' (lift)' : '') : null,
      lat: e ? e.lat : n.s.lat, lng: e ? e.lng : n.s.lng, kind: 'metro', walkMin: Math.round(n.d / WALK_KMPH * 60) };
  }
  const lines = () => Object.entries(D.lines).map(([k, l]) => ({ key: k, name: l.name, color: l.color, shape: l.shape }));
  return { available: true, metroOption, meetAt, lines, stations: D.stations, attribution: D.attribution };
});
