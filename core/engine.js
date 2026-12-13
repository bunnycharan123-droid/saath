/*
 * Saath — shared marketplace engine (runs on the server and in the browser).
 * Localities, distances, route matching, dynamic cost-share pricing, CO2.
 * All money is in paise (integer). All distances in km.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SaathEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---- Hyderabad localities, grouped into demand zones -------------------
  const ZONES = {
    WIT: 'West IT corridor', NW: 'Kukatpally–Miyapur', CEN: 'Central',
    SEC: 'Secunderabad & North', EAST: 'East', OLD: 'Old City', SOUTH: 'Airport & South'
  };
  const L = [
    ['HTC', 'HITEC City', 17.4435, 78.3772, 'WIT'], ['GCB', 'Gachibowli', 17.4401, 78.3489, 'WIT'],
    ['MDP', 'Madhapur', 17.4483, 78.3915, 'WIT'], ['KDP', 'Kondapur', 17.4700, 78.3570, 'WIT'],
    ['FND', 'Financial District', 17.4156, 78.3410, 'WIT'], ['NKG', 'Nanakramguda', 17.4180, 78.3600, 'WIT'],
    ['KKP', 'Kokapet', 17.3940, 78.3360, 'WIT'], ['MNK', 'Manikonda', 17.4048, 78.3860, 'WIT'],
    ['KPY', 'Kukatpally', 17.4948, 78.3996, 'NW'], ['KPH', 'KPHB Colony', 17.4840, 78.3890, 'NW'],
    ['MYP', 'Miyapur', 17.4968, 78.3614, 'NW'], ['LGP', 'Lingampally', 17.4840, 78.3170, 'NW'],
    ['BCP', 'Bachupally', 17.5440, 78.3640, 'NW'],
    ['AMP', 'Ameerpet', 17.4375, 78.4483, 'CEN'], ['BGP', 'Begumpet', 17.4440, 78.4670, 'CEN'],
    ['BJH', 'Banjara Hills', 17.4126, 78.4392, 'CEN'], ['JBH', 'Jubilee Hills', 17.4325, 78.4073, 'CEN'],
    ['PJG', 'Panjagutta', 17.4260, 78.4500, 'CEN'], ['MHP', 'Mehdipatnam', 17.3950, 78.4400, 'CEN'],
    ['SRN', 'SR Nagar', 17.4420, 78.4390, 'CEN'],
    ['SC', 'Secunderabad', 17.4399, 78.4983, 'SEC'], ['TNK', 'Tarnaka', 17.4280, 78.5390, 'SEC'],
    ['MKG', 'Malkajgiri', 17.4500, 78.5300, 'SEC'], ['ALW', 'Alwal', 17.5030, 78.5100, 'SEC'],
    ['KMP', 'Kompally', 17.5360, 78.4870, 'SEC'], ['LLG', 'Lalaguda', 17.4330, 78.5170, 'SEC'],
    ['UPL', 'Uppal', 17.4058, 78.5591, 'EAST'], ['LBN', 'LB Nagar', 17.3457, 78.5522, 'EAST'],
    ['DSN', 'Dilsukhnagar', 17.3688, 78.5247, 'EAST'], ['HBG', 'Habsiguda', 17.4180, 78.5430, 'EAST'],
    ['CHM', 'Charminar', 17.3616, 78.4747, 'OLD'], ['ABD', 'Abids', 17.3930, 78.4760, 'OLD'],
    ['KTI', 'Koti', 17.3850, 78.4860, 'OLD'],
    ['KCG', 'Kacheguda Station', 17.3895, 78.4999, 'CEN'], ['HYB', 'Nampally (Hyderabad Station)', 17.3922, 78.4677, 'CEN'],
    ['RGI', 'RGI Airport', 17.2403, 78.4294, 'SOUTH'], ['ATP', 'Attapur', 17.3700, 78.4290, 'SOUTH'],
    ['RJN', 'Rajendranagar', 17.3220, 78.4030, 'SOUTH']
  ];
  const LOCALITIES = L.map(([code, name, lat, lng, zone]) => ({ code, name, lat, lng, zone }));
  const BY_CODE = Object.fromEntries(LOCALITIES.map(l => [l.code, l]));

  // ---- Economics ---------------------------------------------------------
  // Running cost per km (fuel + wear) in paise. Cost-sharing only: riders
  // together can never pay more than the car's running cost for the trip x CAP.
  const RUN_COST = { petrol: 950, diesel: 800, cng: 550, ev: 350 };
  const CFG = {
    ROAD_FACTOR: 1.32,          // straight line -> road km in Hyderabad
    MAX_PICKUP_KM: 2.5,         // max driver detour to a pickup/drop
    SHARE_DIVISOR: 3,           // base seat share of running cost
    MIN_FARE: 3000,             // ₹30 minimum per seat
    FLOOR: 0.8, CEIL: 1.6,      // market multiplier band
    SERVICE_FEE_PCT: 0.07, SERVICE_FEE_MIN: 500, // rider-side platform fee
    CO2_G_PER_KM: 121,          // avg Indian car, g CO2/km (one car off the road)
    PEAK: [[8 * 60, 10 * 60 + 30], [17 * 60 + 30, 20 * 60 + 30]],
    DEMAND_WINDOW_MIN: 90,
    HOLD_MIN: 10,               // seat hold while payment is pending
    FREE_FLOW_KMPH: 32,         // Hyderabad free-flow average for ETA
    MAX_RIDES_PER_DAY: 2,       // commute out + back: keeps it carpooling, not cab work
    MAX_RIDES_PER_WEEK: 10,
    DEVIATION_KM: 1.5,          // off-route distance that triggers a safety alert
    MAX_VEHICLES: 2
  };

  const rad = d => d * Math.PI / 180;
  function haversine(a, b) {
    const R = 6371, dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  const roadKm = (a, b) => haversine(a, b) * CFG.ROAD_FACTOR;

  function routePoints(ride) {
    return [ride.origin, ...(ride.via || []), ride.dest].map(c => BY_CODE[c]).filter(Boolean);
  }
  function routeKm(codes) {
    const pts = codes.map(c => BY_CODE[c]);
    let km = 0;
    for (let i = 1; i < pts.length; i++) km += roadKm(pts[i - 1], pts[i]);
    return Math.round(km * 10) / 10;
  }

  // Project point p onto the route polyline; returns distance (km) to the
  // route and the position along the route (km from origin).
  function project(points, p) {
    const kx = 111.32 * Math.cos(rad(p.lat)), ky = 110.57; // local planar approx
    const xy = q => [q.lng * kx, q.lat * ky];
    const P = xy(p);
    let best = { d: Infinity, along: 0 }, acc = 0;
    for (let i = 1; i < points.length; i++) {
      const A = xy(points[i - 1]), B = xy(points[i]);
      const ab = [B[0] - A[0], B[1] - A[1]], ap = [P[0] - A[0], P[1] - A[1]];
      const len2 = ab[0] ** 2 + ab[1] ** 2 || 1e-9;
      const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1]) / len2));
      const C = [A[0] + t * ab[0], A[1] + t * ab[1]];
      const d = Math.hypot(P[0] - C[0], P[1] - C[1]);
      const segLen = Math.sqrt(len2);
      if (d < best.d) best = { d, along: acc + t * segLen };
      acc += segLen;
    }
    return best;
  }

  // Does a ride serve from -> to? Returns match info or null.
  function match(ride, fromCode, toCode) {
    const pts = routePoints(ride), from = BY_CODE[fromCode], to = BY_CODE[toCode];
    if (!from || !to || pts.length < 2) return null;
    const a = project(pts, from), b = project(pts, to);
    if (a.d > CFG.MAX_PICKUP_KM || b.d > CFG.MAX_PICKUP_KM || b.along <= a.along) return null;
    const segKm = Math.max(1, (b.along - a.along) * CFG.ROAD_FACTOR);
    return {
      pickupDetourKm: Math.round(a.d * 10) / 10,
      dropDetourKm: Math.round(b.d * 10) / 10,
      segmentKm: Math.round(segKm * 10) / 10,
      // minutes after departure that the driver reaches the pickup (~24 km/h city avg)
      pickupEtaMin: Math.round((a.along * CFG.ROAD_FACTOR / 24) * 60),
      // where the rider's stretch sits on the driver's route (0 = driver's start, 1 = driver's end), for the route ribbon
      ...(() => { const stops = pts.map(q => project(pts, q).along), tot = stops[stops.length - 1] || 1, f = x => Math.round(Math.min(1, Math.max(0, x / tot)) * 1000) / 1000;
        return { pickupFrac: f(a.along), dropFrac: f(b.along), stopFracs: stops.map(f) }; })()
    };
  }

  const minutesOfDay = ts => { const d = new Date(ts); return d.getHours() * 60 + d.getMinutes(); };
  const isPeak = ts => { const m = minutesOfDay(ts); return CFG.PEAK.some(([s, e]) => m >= s && m <= e); };
  const corridor = (from, to) => `${BY_CODE[from]?.zone}>${BY_CODE[to]?.zone}`;

  /*
   * Market multiplier from demand vs supply in the same corridor and time
   * window. demand = recent searches + bookings for the corridor around this
   * hour; supply = open seats on rides in the corridor around this time.
   */
  function marketMultiplier({ demand, supply, peak }) {
    const ratio = (demand + 1) / (supply + 1);
    let m = 1 + 0.32 * Math.log(ratio);
    if (peak) m += 0.08;
    return Math.max(CFG.FLOOR, Math.min(CFG.CEIL, Math.round(m * 100) / 100));
  }

  function baseSeatFare(segmentKm, fuel = 'petrol') {
    const cost = (RUN_COST[fuel] || RUN_COST.petrol) * segmentKm;
    return Math.max(CFG.MIN_FARE, Math.round(cost / CFG.SHARE_DIVISOR / 100) * 100);
  }

  // Full quote for one seat. Fixed-price rides still respect the band.
  function quote({ segmentKm, fuel, demand = 0, supply = 0, departAt, fixedFare = null }) {
    const base = baseSeatFare(segmentKm, fuel);
    const mult = marketMultiplier({ demand, supply, peak: isPeak(departAt) });
    const floor = Math.round(base * CFG.FLOOR / 100) * 100, ceil = Math.round(base * CFG.CEIL / 100) * 100;
    let fare = fixedFare != null ? Math.min(ceil, Math.max(floor, fixedFare)) : Math.round(base * mult / 100) * 100;
    fare = Math.max(CFG.MIN_FARE, fare);
    const fee = Math.max(CFG.SERVICE_FEE_MIN, Math.round(fare * CFG.SERVICE_FEE_PCT / 100) * 100);
    const level = mult >= 1.25 ? 'high' : mult <= 0.92 ? 'low' : 'balanced';
    return { base, multiplier: fixedFare != null ? 1 : mult, fare, fee, total: fare + fee, floor, ceil, level, mode: fixedFare != null ? 'fixed' : 'market' };
  }

  /*
   * Fallback congestion model (used when Google Routes API is not configured):
   * time-of-day profile, heavier into the IT corridor in the morning and out of it in the evening.
   */
  function trafficModel(fromCode, toCode, ts) {
    const m = minutesOfDay(ts), day = new Date(ts).getDay(), weekend = day === 0 || day === 6;
    const bump = (c, w) => Math.exp(-(((m - c) / w) ** 2));
    let f = 1.05 + (weekend ? 0.35 : 0.75) * bump(9 * 60 + 30, 75) + (weekend ? 0.45 : 0.85) * bump(18 * 60 + 45, 90) + 0.2 * bump(13 * 60 + 30, 90);
    const a = BY_CODE[fromCode]?.zone, b = BY_CODE[toCode]?.zone;
    if (!weekend && b === 'WIT' && m < 13 * 60) f += 0.25;
    if (!weekend && a === 'WIT' && m >= 16 * 60) f += 0.25;
    if (m < 6 * 60 || m > 23 * 60) f = 1;
    f = Math.round(f * 100) / 100;
    return { factor: f, level: trafficLevel(f) };
  }
  const trafficLevel = f => (f >= 1.9 ? 'severe' : f >= 1.5 ? 'heavy' : f >= 1.2 ? 'moderate' : 'light');
  const freeFlowMin = km => Math.round((km / CFG.FREE_FLOW_KMPH) * 60);

  // Distance (km) from a live GPS point to the ride's planned route.
  function distToRoute(ride, lat, lng) { return Math.round(project(routePoints(ride), { lat, lng }).d * 100) / 100; }

  const co2SavedG = km => Math.round(km * CFG.CO2_G_PER_KM);

  // Cancellation policy -> share of fare refunded to the rider.
  function refundShare({ by, departAt, now }) {
    if (by === 'driver') return { fare: 1, fee: 1 };
    const hrs = (departAt - now) / 36e5;
    if (hrs >= 2) return { fare: 1, fee: 0 };
    if (hrs >= 0.25) return { fare: 0.5, fee: 0 };
    return { fare: 0, fee: 0 };
  }

  return { trafficModel, trafficLevel, freeFlowMin, distToRoute, ZONES, LOCALITIES, BY_CODE, RUN_COST, CFG, haversine, roadKm, routeKm, routePoints, project, match, isPeak, corridor, marketMultiplier, baseSeatFare, quote, co2SavedG, refundShare };
});
