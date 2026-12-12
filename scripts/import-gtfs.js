// Import TGSRTC GTFS (General Transit Feed Specification) into Saath.
//   node scripts/import-gtfs.js path/to/Telangana_opendata_gtfs_TGSRTC_*.zip
// Writes core/transit-data.js with, for Hyderabad only:
//   pairs  - for every ordered pair of Saath localities: weekday bus trips, peak trips, top routes, median minutes
//   pick   - the best-served public bus stops near each locality (safe, well-known pickup points)
//   hubs   - busy bus-stop clusters away from existing localities (extra pickup/drop places)
// Licence: TGSRTC open data terms - attribute "Contains data provided by TGSRTC".
const fs = require('node:fs'), path = require('node:path');
const AdmZip = require('adm-zip');
const E = require('../core/engine');

const zipPath = process.argv[2];
const outPath = process.argv[3] || path.join(__dirname, '..', 'core', 'transit-data.js');
if (!zipPath) { console.error('usage: node scripts/import-gtfs.js <gtfs.zip>'); process.exit(1); }
const zip = new AdmZip(zipPath);
const entry = n => zip.getEntries().find(e => e.entryName.endsWith(n));

// Line-by-line CSV reader over the raw buffer (stop_times.txt can be hundreds of MB)
function splitCsv(line) {
  if (line.indexOf('"') < 0) return line.split(',');
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur); return out;
}
function* rows(name) {
  const e = entry(name); if (!e) return;
  const buf = e.getData();
  let start = 0, header = null;
  while (start < buf.length) {
    let nl = buf.indexOf(10, start); if (nl < 0) nl = buf.length;
    let line = buf.toString('utf8', start, nl); start = nl + 1;
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (!header) { header = splitCsv(line.replace(/^\uFEFF/, '')).map(h => h.trim()); continue; }
    if (!line) continue;
    const r = splitCsv(line), o = {};
    for (let k = 0; k < header.length; k++) o[header[k]] = (r[k] ?? '').trim();
    yield o;
  }
}

const hav = (a, b, c, d) => E.haversine({ lat: a, lng: b }, { lat: c, lng: d });
const LOCS = E.LOCALITIES;
const BBOX = { lat0: 17.20, lat1: 17.62, lng0: 78.20, lng1: 78.72 };
const mins = t => { const m = /^(\d+):(\d+)/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };

console.time('gtfs');
const stops = new Map();
for (const s of rows('stops.txt')) {
  const lat = +s.stop_lat, lng = +s.stop_lon;
  if (lat >= BBOX.lat0 && lat <= BBOX.lat1 && lng >= BBOX.lng0 && lng <= BBOX.lng1) {
    let best = null, bd = 1e9; for (const L of LOCS) { const d = hav(lat, lng, L.lat, L.lng); if (d < bd) { bd = d; best = L.code; } }
    stops.set(s.stop_id, { id: s.stop_id, name: s.stop_name, lat, lng, loc: bd <= 1.2 ? best : null, trips: 0 });
  }
}
const weekday = new Set(); let anyCal = false;
for (const c of rows('calendar.txt')) { anyCal = true; if (c.monday === '1' || c.tuesday === '1') weekday.add(c.service_id); }
const routes = new Map(); for (const r of rows('routes.txt')) routes.set(r.route_id, r.route_short_name || r.route_long_name || r.route_id);
const tripRoute = new Map(); let tripsAll = 0;
for (const t of rows('trips.txt')) { tripsAll++; if (!anyCal || weekday.has(t.service_id)) tripRoute.set(t.trip_id, routes.get(t.route_id) || t.route_id); }

// Group stop_times by trip (only Hyderabad stops on weekday trips)
const byTrip = new Map();
for (const st of rows('stop_times.txt')) {
  if (!tripRoute.has(st.trip_id)) continue;
  const s = stops.get(st.stop_id); if (!s) continue;
  let a = byTrip.get(st.trip_id); if (!a) byTrip.set(st.trip_id, (a = []));
  a.push([+st.stop_sequence, s, mins(st.departure_time || st.arrival_time)]);
}
const pairs = new Map();
for (const [tid, list] of byTrip) {
  list.sort((x, y) => x[0] - y[0]);
  const seen = new Set();
  for (const [, s] of list) if (!seen.has(s.id)) { seen.add(s.id); s.trips++; }
  const seq = [];
  for (const [, s, t] of list) {
    if (!s.loc || t == null) continue;
    if (seq.length && seq[seq.length - 1][0] === s.loc) continue;
    if (seq.some(x => x[0] === s.loc)) continue;
    seq.push([s.loc, t]);
  }
  const rn = tripRoute.get(tid);
  for (let i = 0; i < seq.length; i++) for (let j = i + 1; j < seq.length; j++) {
    const [a, ta] = seq[i], [b, tb] = seq[j]; if (tb < ta) continue;
    const k = a + '>' + b; let p = pairs.get(k);
    if (!p) pairs.set(k, (p = { n: 0, am: 0, pm: 0, r: new Map(), tt: [], first: 1e9, last: -1 }));
    p.n++; p.r.set(rn, (p.r.get(rn) || 0) + 1); p.tt.push(tb - ta);
    const m = ta % 1440; if (m >= 450 && m <= 630) p.am++; if (m >= 1020 && m <= 1230) p.pm++;
    p.first = Math.min(p.first, ta); p.last = Math.max(p.last, ta);
  }
}
const median = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const outPairs = {};
for (const [k, p] of pairs) outPairs[k] = [p.n, p.am, p.pm, [...p.r].sort((x, y) => y[1] - x[1]).slice(0, 6).map(x => x[0]), median(p.tt), p.first, p.last];

// Stop clusters by name
const clusters = new Map();
for (const s of stops.values()) {
  // "KPHB Twd Koti" and "KPHB Twd Miyapur" are the two sides of one stop: cluster them
  const clean = s.name.replace(/\s+(twd|towards)\b.*$/i, '').replace(/[\s,.-]+$/, '').trim();
  const key = clean.toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
  let c = clusters.get(key); if (!c) clusters.set(key, (c = { name: clean, lat: 0, lng: 0, n: 0, trips: 0 }));
  c.lat += s.lat; c.lng += s.lng; c.n++; c.trips += s.trips;
}
const cl = [...clusters.values()].map(c => ({ name: c.name, lat: +(c.lat / c.n).toFixed(5), lng: +(c.lng / c.n).toFixed(5), trips: c.trips })).sort((a, b) => b.trips - a.trips);
const pick = {};
for (const L of LOCS) pick[L.code] = cl.filter(c => hav(L.lat, L.lng, c.lat, c.lng) <= 1.2).slice(0, 3).map(c => [c.name, c.lat, c.lng, c.trips]);
const hubs = [];
for (const c of cl) {
  if (c.trips < 50 || hubs.length >= 45) break;
  if (LOCS.some(L => hav(c.lat, c.lng, L.lat, L.lng) < 2.2) || hubs.some(h => hav(c.lat, c.lng, h[1], h[2]) < 2.2)) continue;
  hubs.push([c.name, c.lat, c.lng, c.trips]);
}
const feed = [...rows('feed_info.txt')][0] || {};
const data = {
  source: 'TGSRTC GTFS (Telangana Open Data)', attribution: 'Contains data provided by TGSRTC',
  feedVersion: feed.feed_version || null, feedStart: feed.feed_start_date || null, feedEnd: feed.feed_end_date || null,
  generatedAt: new Date().toISOString(),
  summary: { routes: routes.size, tripsAll, tripsWeekday: tripRoute.size, hydStops: stops.size, hydTrips: byTrip.size, pairs: Object.keys(outPairs).length },
  pairs: outPairs, pick, hubs
};
fs.writeFileSync(outPath,
  `/* Generated by scripts/import-gtfs.js — ${data.attribution}. Do not edit. */\n(function (root, d) { if (typeof module === 'object' && module.exports) module.exports = d; else root.SaathTransitData = d; })(typeof self !== 'undefined' ? self : this, ${JSON.stringify(data)});\n`);
console.timeEnd('gtfs');
console.log(data.summary, 'hubs', hubs.length);
