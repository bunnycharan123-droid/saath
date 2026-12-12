/*
 * Public-transport layer built from TGSRTC's GTFS feed (scripts/import-gtfs.js -> core/transit-data.js).
 *  - busOption(from, to): direct TGSRTC bus service between two localities (routes, frequency, time)
 *  - meetAt(code): the best-served public bus stop near a locality — a safe, well-known pickup point
 *  - extra localities: busy bus hubs away from Saath's base localities are added as pickup/drop places
 * Attribution required by TGSRTC terms: "Contains data provided by TGSRTC".
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine'), require(process.env.SAATH_TRANSIT_DATA || './transit-data'));
  else root.SaathTransit = factory(root.SaathEngine, root.SaathTransitData);
})(typeof self !== 'undefined' ? self : this, function (E, D) {
  'use strict';
  const data = D && D.pairs ? D : { pairs: {}, pick: {}, hubs: [], summary: null };
  const title = s => String(s).toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()).replace(/\b(Mmts|Ts|Rtc|Jntu|Hitec|Ibs|Ecil|Bhel|Nit|Hcu|Kphb|Iiit|Mgbs|Jbs|Cbs|Idpl|Rgia|Lb|Sr|X)\b/gi, w => w.toUpperCase());

  // Register busy bus hubs as additional localities (zone = nearest base locality's zone).
  const base = E.LOCALITIES.slice();
  data.hubs.forEach((h, i) => {
    const code = 'T' + String(i + 1).padStart(2, '0');
    if (E.BY_CODE[code]) return;
    const near = base.reduce((b, l) => (E.haversine(l, { lat: h[1], lng: h[2] }) < E.haversine(b, { lat: h[1], lng: h[2] }) ? l : b));
    const loc = { code, name: title(h[0]).replace(/\s+(Bus Stop|Bs|X Roads?)$/i, m => m.replace(/Bs/i, '')), lat: h[1], lng: h[2], zone: near.zone, source: 'tgsrtc' };
    E.LOCALITIES.push(loc); E.BY_CODE[code] = loc;
  });

  function busOption(from, to) {
    const p = data.pairs[from + '>' + to];
    if (!p) return null;
    const [trips, am, pm, routes, minutes, first, last] = p;
    const peak = Math.max(am, pm);
    const hh = m => `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    return { trips, routes, minutes, peakEveryMin: peak ? Math.max(2, Math.round(180 / peak)) : null, offPeakEveryMin: trips ? Math.round(((last - first) || 600) / trips) : null, firstBus: hh(first), lastBus: hh(last), attribution: data.attribution };
  }
  function meetAt(code) {
    const s = (data.pick[code] || [])[0];
    return s ? { name: title(s[0]), lat: s[1], lng: s[2], busesPerDay: s[3] } : null;
  }
  // Corridors where buses are thin: useful for driver acquisition and city partnerships.
  function transitGap(from, to) { const b = busOption(from, to); return !b || (b.peakEveryMin || 99) > 20; }

  return { busOption, meetAt, transitGap, available: !!data.summary, summary: data.summary, attribution: data.attribution || 'Contains data provided by TGSRTC', feedVersion: data.feedVersion || null };
});
