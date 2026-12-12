// Import Hyderabad Metro Rail (HMRL) GTFS into Saath.
//   node scripts/import-metro.js path/to/Telangana_opendata_gtfs_hmrl_*.zip
// Writes core/metro-data.js: stations with lines, line shapes and colours, station-to-station
// running times, weekday peak/off-peak headways, and the HMRL fare matrix.
// Licence: HMRL open data terms — attribute "Contains data provided by Hyderabad Metro Rail Ltd."
const fs = require('node:fs'), path = require('node:path');
const AdmZip = require('adm-zip');
const zipPath = process.argv[2];
const outPath = process.argv[3] || path.join(__dirname, '..', 'core', 'metro-data.js');
if (!zipPath) { console.error('usage: node scripts/import-metro.js <hmrl-gtfs.zip> [out.js]'); process.exit(1); }
const zip = new AdmZip(zipPath);
function rows(name) {
  const e = zip.getEntries().find(x => x.entryName.endsWith(name)); if (!e) return [];
  const lines = e.getData().toString('utf8').replace(/^﻿/, '').split(/\r?\n/).filter(Boolean);
  const head = lines.shift().split(',').map(s => s.trim());
  return lines.map(l => { const v = l.split(','); return Object.fromEntries(head.map((h, i) => [h, (v[i] || '').trim()])); });
}
const mins = t => { const m = /^(\d+):(\d+):?(\d+)?/.exec(t || ''); return m ? +m[1] * 60 + +m[2] + (+m[3] || 0) / 60 : null; };

const stopsAll = rows('stops.txt');
const parentOf = Object.fromEntries(stopsAll.map(s => [s.stop_id, s.parent_station || s.stop_id]));
const stations = stopsAll.filter(s => s.location_type === '1').map(s => ({ id: s.stop_id, name: s.stop_name, lat: +(+s.stop_lat).toFixed(5), lng: +(+s.stop_lon).toFixed(5), zone: s.zone_id || s.stop_id, lines: [] }));
const byId = Object.fromEntries(stations.map(s => [s.id, s]));
// Station entrances (location_type 2): "Arm A Lift", "Arm B Combined Staircase & Escalator" — used as exact pickup points.
for (const e of stopsAll.filter(x => x.location_type === '2' && byId[x.parent_station])) {
  const nm = e.stop_name.replace(/^\S+\s+/, '').replace(/\s+/g, ' ').trim();
  const arm = (/Arm\s+([A-Z])/i.exec(nm) || [])[1] || null;
  (byId[e.parent_station].entrances ||= []).push({ arm, lift: /lift/i.test(nm), label: nm, lat: +(+e.stop_lat).toFixed(6), lng: +(+e.stop_lon).toFixed(6) });
}
const routes = rows('routes.txt');
const cal = rows('calendar.txt'); const weekday = new Set(cal.filter(c => c.monday === '1').map(c => c.service_id));
const trips = rows('trips.txt'); const tripInfo = Object.fromEntries(trips.map(t => [t.trip_id, t]));
const times = {};
for (const st of rows('stop_times.txt')) (times[st.trip_id] ||= []).push([+st.stop_sequence, parentOf[st.stop_id], mins(st.departure_time || st.arrival_time)]);
for (const k in times) times[k].sort((a, b) => a[0] - b[0]);

const lines = {};
for (const r of routes) {
  const key = r.route_id;
  const wk = trips.filter(t => t.route_id === key && weekday.has(t.service_id));
  // representative trip per direction: the one with most stops
  const rep = d => wk.filter(t => +t.direction_id === d).map(t => times[t.trip_id] || []).sort((a, b) => b.length - a.length)[0] || [];
  const r0 = rep(0);
  const t0 = r0.length ? r0[0][2] : 0;
  const offsets = {}; r0.forEach(([, sid, t]) => { offsets[sid] = Math.round((t - t0) * 10) / 10; if (byId[sid] && !byId[sid].lines.includes(key)) byId[sid].lines.push(key); });
  for (const [, sid] of rep(1)) if (byId[sid] && !byId[sid].lines.includes(key)) byId[sid].lines.push(key);
  // headways from departures at the first station, direction 0
  const deps = wk.filter(t => +t.direction_id === 0).map(t => (times[t.trip_id] || [])[0]?.[2]).filter(x => x != null).sort((a, b) => a - b);
  const inWin = (a, b) => deps.filter(x => x >= a && x < b).length;
  const peak = inWin(8 * 60, 10 * 60), off = inWin(12 * 60, 15 * 60);
  // shape, thinned to ~1 point per 150 m
  const shp = rows('shapes.txt').filter(s => s.shape_id === key + '1').sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence);
  const shape = []; let last = null;
  for (const s of shp) { const p = [+(+s.shape_pt_lat).toFixed(5), +(+s.shape_pt_lon).toFixed(5)]; if (!last || Math.hypot(p[0] - last[0], (p[1] - last[1]) * .95) > 0.0014) { shape.push(p); last = p; } }
  if (shp.length) shape.push([+(+shp[shp.length - 1].shape_pt_lat).toFixed(5), +(+shp[shp.length - 1].shape_pt_lon).toFixed(5)]);
  lines[key] = {
    name: { RED: 'Red Line', GREEN: 'Green Line', BLUE: 'Blue Line' }[key] || r.route_short_name, longName: r.route_long_name, color: '#' + (r.route_color || '666666'),
    first: deps.length ? deps[0] : null, last: deps.length ? deps[deps.length - 1] : null,
    peakEveryMin: peak ? Math.round(120 / peak * 10) / 10 : null, offPeakEveryMin: off ? Math.round(180 / off * 10) / 10 : null, offsets, shape
  };
}
const price = Object.fromEntries(rows('fare_attributes.txt').map(f => [f.fare_id, +f.price]));
const fares = {}; for (const r of rows('fare_rules.txt')) fares[r.origin_id + '>' + r.destination_id] = price[r.fare_id];
const feed = rows('feed_info.txt')[0] || {};
const data = {
  source: 'HMRL GTFS (Telangana Open Data)', attribution: 'Contains data provided by Hyderabad Metro Rail Ltd.',
  feedStart: feed.feed_start_date || null, generatedAt: new Date().toISOString(),
  stations, lines, fares
};
fs.writeFileSync(outPath, `/* Generated by scripts/import-metro.js — ${data.attribution} Do not edit. */\n(function (root, d) { if (typeof module === 'object' && module.exports) module.exports = d; else root.SaathMetroData = d; })(typeof self !== 'undefined' ? self : this, ${JSON.stringify(data)});\n`);
console.log('stations', stations.length, 'entrances', stations.reduce((a, s) => a + (s.entrances || []).length, 0), 'lines', Object.entries(lines).map(([k, l]) => `${k}: ${Object.keys(l.offsets).length} stns, peak every ${l.peakEveryMin} min, ${l.shape.length} shape pts`).join(' | '), 'fares', Object.keys(fares).length);
