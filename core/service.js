/*
 * Saath — marketplace service layer. Pure business logic over a small store
 * interface, so the same code runs on the Node server (SQLite store) and in
 * the browser demo (memory store).
 *
 * store: insert(t,row) get(t,id) find(t,where,pred?) update(t,id,patch) tx(fn)
 * payments: createOrder, verifySignature, refund, payout  (all async)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine'), require('./extras'), require('./schoolrun'));
  else root.SaathService = factory(root.SaathEngine, root.SaathExtras, root.SaathSchoolRun);
})(typeof self !== 'undefined' ? self : this, function (E, Extras, SchoolRun) {
  'use strict';

  class AppError extends Error {
    constructor(status, code, message) { super(message); this.status = status; this.code = code; }
  }
  const fail = (s, c, m) => { throw new AppError(s, c, m); };
  const must = (cond, s, c, m) => { if (!cond) fail(s, c, m); };

  function createService({ store, payments, kyc, traffic, notify, transit = null, metro = null, now = () => Date.now(), id, randomDigits, randomToken, exposeOtp = false, appUrl = '', payMode = 'direct', weather = null, trains = null, flights = null, calls = null, rail = null, hotspots = [], adminToken = null }) {
    // payMode 'direct' (default, the BlaBlaCar India model): rider pays the driver in cash or UPI at the end of the trip, no platform fee, no escrow.
    // payMode 'online': rider prepays through the gateway into escrow (Razorpay), released to the driver's wallet when the trip completes.
    const DIRECT = payMode !== 'online';
    const S = store;
    const DAY = 864e5;
    let H = {};          // hooks filled in by core/extras.js (commute, circles, travel, trip experience)
    const api = {};      // late-bound service API for extras

    // ---------- helpers ----------
    const user = uid => S.get('users', uid) || fail(401, 'NO_USER', 'Please sign in again');
    const rideOr404 = rid => S.get('rides', rid) || fail(404, 'NO_RIDE', 'Ride not found');
    const bookingOr404 = bid => S.get('bookings', bid) || fail(404, 'NO_BOOKING', 'Booking not found');
    const publicUser = u => u && ({
      id: u.id, name: u.name, verified: !!u.verified, phoneVerified: !!u.verified, idVerified: !!u.id_verified, gender: u.gender || null, lateCancels: u.late_cancels || 0,
      rating: u.rating_count ? Math.round((u.rating_sum / u.rating_count) * 10) / 10 : null,
      ratingCount: u.rating_count || 0, trips: u.trips || 0, since: u.created_at, ...(H.userExtra ? H.userExtra(u) : {})
    });
    const vehicleView = v => v && ({ id: v.id, model: v.model, plate: v.plate, color: v.color, seats: v.seats, fuel: v.fuel, verified: !!v.verified, selfDeclared: !!v.self_declared, registrationType: v.reg_type || null, vehicleClass: v.vehicle_class || null, ownerRelation: v.owner_relation || null });
    const token = () => (randomToken ? randomToken() : randomDigits(8) + randomDigits(8));
    const shareUrl = t => `${appUrl}#trip-${t}`;
    // Loose name match for KYC: any shared word of 3+ letters ("B. Charan Naik" ~ "BHUKYA CHARAN NAIK").
    const words = n => new Set(String(n || '').toUpperCase().replace(/[^A-Z ]/g, ' ').split(/\s+/).filter(w => w.length >= 3));
    const nameMatch = (a, b) => { const A = words(a); return [...words(b)].some(w => A.has(w)); };
    async function send(to, text, kind) {
      if (!notify || !to) return;
      const r = await notify.send({ to, text, kind });
      S.insert('notifications', { id: id('ntf'), to_phone: to, kind, text, created_at: now(), provider_ref: r?.id || null });
    }
    // Safe public meeting point: a metro station within 800 m (CCTV, staff), else the busiest bus stop.
    const meet = code => metro?.meetAt(code) || (transit?.meetAt(code) ? { ...transit.meetAt(code), kind: 'bus' } : null);
    const contactsOf = u => (Array.isArray(u?.contacts) ? u.contacts : []);

    // Double-entry ledger: every posting must net to zero.
    function post(ref, memo, lines) {
      const sum = lines.reduce((a, l) => a + l[1], 0);
      must(sum === 0, 500, 'LEDGER', 'Unbalanced ledger posting');
      const at = now();
      for (const [account, amount] of lines) if (amount) S.insert('ledger', { id: id('led'), account, amount, ref, memo, created_at: at });
    }
    const balance = account => S.find('ledger', { account }).reduce((a, l) => a + l.amount, 0);

    function logDemand(from, to, slot, kind) {
      S.insert('demand', { id: id('dem'), corridor: E.corridor(from, to), slot, kind, created_at: now() });
    }
    function demandFor(corr, slot) {
      const w = E.CFG.DEMAND_WINDOW_MIN * 6e4, since = now() - 7 * DAY;
      return S.find('demand', { corridor: corr }, d => d.created_at >= since && Math.abs(d.slot - slot) <= w)
        .reduce((a, d) => a + (d.kind === 'book' ? 2 : 1), 0);
    }
    function supplyFor(corr, slot) {
      const w = E.CFG.DEMAND_WINDOW_MIN * 6e4;
      return S.find('rides', { status: 'scheduled' }, r => E.corridor(r.origin, r.dest) === corr && Math.abs(r.depart_at - slot) <= w)
        .reduce((a, r) => a + r.seats_left, 0);
    }
    function quoteFor(ride, m, from, to) {
      const v = S.get('vehicles', ride.vehicle_id);
      const corr = E.corridor(from, to);
      const q = E.quote({
        segmentKm: m.segmentKm, fuel: v?.fuel, departAt: ride.depart_at,
        demand: demandFor(corr, ride.depart_at), supply: supplyFor(corr, ride.depart_at),
        fixedFare: ride.price_mode === 'fixed' ? Math.round(ride.fixed_fare_per_km * m.segmentKm / 100) * 100 : null
      });
      return DIRECT ? { ...q, fee: 0, total: q.fare } : q;
    }

    function expireHolds() {
      const t = now();
      for (const b of S.find('bookings', { status: 'pending_payment' }, b => b.hold_until < t)) {
        S.tx(() => {
          S.update('bookings', b.id, { status: 'expired' });
          const r = S.get('rides', b.ride_id);
          if (r) S.update('rides', r.id, { seats_left: r.seats_left + b.seats });
        });
      }
    }

    function rideCard(r, extra = {}) {
      const d = S.get('users', r.driver_id), v = S.get('vehicles', r.vehicle_id);
      return {
        id: r.id, origin: r.origin, dest: r.dest, via: r.via || [], departAt: r.depart_at,
        seatsTotal: r.seats_total, seatsLeft: r.seats_left, distanceKm: r.distance_km, status: r.status,
        womenOnly: !!r.women_only, notes: r.notes || '', priceMode: r.price_mode,
        driver: publicUser(d), vehicle: vehicleView(v), ...extra
      };
    }

    // ---------- auth ----------
    async function requestOtp({ phone }) {
      must(/^[6-9]\d{9}$/.test(String(phone || '')), 400, 'PHONE', 'Enter a valid 10-digit Indian mobile number');
      const code = randomDigits(6);
      const existing = S.get('otps', phone);
      const row = { id: phone, code, expires_at: now() + 5 * 6e4, attempts: 0 };
      existing ? S.update('otps', phone, row) : S.insert('otps', row);
      // Production: send via SMS gateway (MSG91 / Twilio). Dev & demo return the code.
      return { sent: true, ...(exposeOtp ? { devCode: code } : {}) };
    }

    async function verifyOtp({ phone, code, name }) {
      const o = S.get('otps', phone);
      must(o && o.expires_at > now(), 400, 'OTP_EXPIRED', 'Code expired — request a new one');
      must(o.attempts < 5, 429, 'OTP_LOCKED', 'Too many attempts — request a new code');
      if (o.code !== String(code)) { S.update('otps', phone, { attempts: o.attempts + 1 }); fail(400, 'OTP_WRONG', 'Incorrect code'); }
      S.update('otps', phone, { expires_at: 0 });
      let u = S.find('users', { phone })[0];
      if (!u) {
        u = { id: id('usr'), phone, name: (name || '').trim() || 'Saath member', verified: 1, created_at: now(), rating_sum: 0, rating_count: 0, trips: 0, co2_g: 0, km_shared: 0, gender: null, email: null };
        S.insert('users', u);
      }
      return { user: await me(u.id), isNew: !u.trips && !S.find('vehicles', { user_id: u.id }).length };
    }

    async function me(uid) {
      const u = user(uid);
      return { ...publicUser(u), phone: u.phone, email: u.email, co2SavedG: u.co2_g || 0, kmShared: u.km_shared || 0, wallet: balance('user:' + uid), vehicles: S.find('vehicles', { user_id: uid }).map(vehicleView),
        licenceVerified: !!u.dl_verified, licenceMasked: u.dl_number ? u.dl_number.slice(0, 4) + '•••••••' + u.dl_number.slice(-4) : null,
        contacts: contactsOf(u), autoShare: !!u.auto_share, upi: u.upi || null, commute: u.commute || null, prefs: u.prefs || {}, lang: u.lang || null,
        circles: H.memberships ? H.memberships(uid).map(c => S.get('circles', c)).filter(Boolean).map(c => ({ id: c.id, name: c.name, kind: c.kind })) : [], idVerified: !!u.id_verified, idDoc: u.id_verified ? { type: u.id_doc_type, last4: u.id_last4 } : null, payMode: DIRECT ? 'direct' : 'online' };
    }

    async function updateProfile(uid, { name, email, gender, contacts, autoShare, upi, prefs, lang }) {
      user(uid);
      const patch = {};
      if (contacts != null) {
        must(Array.isArray(contacts) && contacts.length <= 3, 400, 'CONTACTS', 'Add up to 3 emergency contacts');
        patch.contacts = contacts.map(c => ({ name: String(c.name || '').trim().slice(0, 40), phone: String(c.phone || '').replace(/\D/g, '').slice(-10) }))
          .filter(c => c.name || c.phone);
        for (const c of patch.contacts) must(c.name.length >= 2 && /^[6-9]\d{9}$/.test(c.phone), 400, 'CONTACTS', 'Each contact needs a name and a 10-digit mobile number');
      }
      if (prefs != null) patch.prefs = { ...(user(uid).prefs || {}), ...H.cleanPrefs(prefs) };
      if (lang != null) { must(['en', 'te', 'hi', 'ur'].includes(lang), 400, 'LANG', 'Unsupported language'); patch.lang = lang; }
      if (upi != null) { const x = String(upi).trim(); must(!x || /^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(x), 400, 'UPI', 'Enter a valid UPI ID, e.g. name@okhdfc'); patch.upi = x || null; }
      if (autoShare != null) patch.auto_share = autoShare ? 1 : 0;
      if (name != null) { must(String(name).trim().length >= 2, 400, 'NAME', 'Name is too short'); patch.name = String(name).trim().slice(0, 60); }
      if (email != null) patch.email = String(email).slice(0, 120);
      if (gender != null) { must(['female', 'male', 'other', ''].includes(gender), 400, 'GENDER', 'Invalid value'); patch.gender = gender || null; }
      S.update('users', uid, patch);
      return me(uid);
    }

    // ---------- trust: the BlaBlaCar model ----------
    // Everyone signs in with a verified mobile number. Government ID is OPTIONAL and earns a "Verified ID" badge
    // (production: DigiLocker consent flow through a KYC vendor, paid per check only for members who opt in).
    // Trust then comes from ratings, reviews, trip count and reliability, not from a regulator-grade licence/RC check.
    const ID_DOCS = { aadhaar: /^\d{12}$/, pan: /^[A-Z]{5}\d{4}[A-Z]$/, dl: /^[A-Z]{2}\d{13}$/, passport: /^[A-Z]\d{7}$/, voter: /^[A-Z]{3}\d{7}$/ };
    async function verifyId(uid, { docType, docNumber }) {
      const u = user(uid);
      const n = String(docNumber || '').toUpperCase().replace(/[\s-]/g, '');
      must(ID_DOCS[docType], 400, 'DOC_TYPE', 'Choose Aadhaar, PAN, driving licence, passport or voter ID');
      must(ID_DOCS[docType].test(n), 400, 'DOC_NUMBER', 'That number does not look right for this document');
      if (kyc?.verifyId) {
        const r = await kyc.verifyId({ docType, docNumber: n, expectedName: u.name });
        must(r?.verified, 400, 'ID_NOT_VERIFIED', 'We could not verify this document');
        must(!r.name || nameMatch(r.name, u.name), 400, 'ID_NAME', `The document is in the name of ${r.name}. Update your profile name to match.`);
      }
      // Only the type and last 4 characters are kept; the full number is never stored.
      S.update('users', uid, { id_verified: 1, id_doc_type: docType, id_last4: n.slice(-4) });
      return me(uid);
    }
    // Kept for members who want to show a licence too; not required to drive.
    async function verifyLicence(uid, { dlNumber }) { return verifyId(uid, { docType: 'dl', docNumber: dlNumber }); }

    // Cars are self-declared, as on BlaBlaCar: the driver confirms it is their own private (white-plate) car.
    async function addVehicle(uid, { plate, seats, model, color, fuel, privateCar }) {
      const u = user(uid);
      plate = String(plate || '').toUpperCase().replace(/[\s-]/g, '');
      must(/^([A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}|\d{2}BH\d{4}[A-Z]{1,2})$/.test(plate), 400, 'PLATE', 'Enter a valid registration number, e.g. TS09EA1234');
      must(privateCar === true || privateCar === 'on' || privateCar === 'true', 400, 'DECLARATION', 'Confirm this is your own private car, not a taxi or commercial vehicle');
      must(String(model || '').trim().length >= 2, 400, 'MODEL', 'Enter the car model, e.g. Hyundai i20');
      must(S.find('vehicles', { user_id: uid }).length < E.CFG.MAX_VEHICLES, 400, 'MAX_VEHICLES', 'You can add up to 2 cars');
      must(!S.find('vehicles', { plate }).length, 409, 'PLATE_USED', 'This car is already on Saath');
      seats = Number(seats); must(seats >= 1 && seats <= 6, 400, 'SEATS', 'Seats must be 1–6');
      const v = {
        id: id('veh'), user_id: uid, plate, seats, model: String(model).trim().slice(0, 40), color: String(color || '').trim().slice(0, 20) || 'White',
        fuel: E.RUN_COST[fuel] ? fuel : 'petrol', verified: 0, self_declared: 1, declared_at: now(), reg_type: 'self-declared private', created_at: now()
      };
      S.insert('vehicles', v);
      return vehicleView(v);
    }

    // ---------- driver: offer a ride ----------
    function validateRoute({ origin, dest, via = [] }) {
      must(E.BY_CODE[origin] && E.BY_CODE[dest], 400, 'ROUTE', 'Choose start and destination');
      must(origin !== dest, 400, 'ROUTE', 'Start and destination must differ');
      via = (via || []).filter(c => E.BY_CODE[c] && c !== origin && c !== dest).slice(0, 4);
      return via;
    }

    async function suggestPrice(uid, { origin, dest, via, departAt, vehicleId }) {
      user(uid);
      via = validateRoute({ origin, dest, via });
      const v = S.get('vehicles', vehicleId);
      const km = E.routeKm([origin, ...via, dest]);
      const corr = E.corridor(origin, dest);
      const q = E.quote({ segmentKm: km, fuel: v?.fuel, departAt: Number(departAt), demand: demandFor(corr, Number(departAt)), supply: supplyFor(corr, Number(departAt)) });
      return { distanceKm: km, ...q, perKm: Math.round(q.fare / km) };
    }

    async function createRide(uid, b) {
      const u = user(uid);
      const via = validateRoute(b);
      const v = S.get('vehicles', b.vehicleId);
      must(v && v.user_id === uid, 400, 'VEHICLE', 'Add or choose your vehicle');
      must(v.self_declared || v.verified, 403, 'NOT_PRIVATE', 'Confirm this is your own private car before offering rides');
      const departAt = Number(b.departAt);
      // Anti-commercial guardrails: a commuter drives out and back, not all day.
      const mine = S.find('rides', { driver_id: uid }, r => r.status !== 'cancelled');
      const dayStart = new Date(departAt); dayStart.setHours(0, 0, 0, 0);
      must(mine.filter(r => r.depart_at >= +dayStart && r.depart_at < +dayStart + DAY).length < E.CFG.MAX_RIDES_PER_DAY, 429, 'DAILY_LIMIT', `Saath allows ${E.CFG.MAX_RIDES_PER_DAY} rides a day per driver — enough for a commute there and back`);
      must(mine.filter(r => Math.abs(r.depart_at - departAt) < 3.5 * DAY).length < E.CFG.MAX_RIDES_PER_WEEK, 429, 'WEEKLY_LIMIT', `Saath allows ${E.CFG.MAX_RIDES_PER_WEEK} rides a week per driver`);
      must(departAt > now() + 5 * 6e4 && departAt < now() + 14 * DAY, 400, 'TIME', 'Departure must be between 5 minutes and 14 days from now');
      const seats = Number(b.seats); must(seats >= 1 && seats <= v.seats, 400, 'SEATS', `Offer 1–${v.seats} seats`);
      const clash = S.find('rides', { driver_id: uid }, r => ['scheduled', 'ongoing'].includes(r.status) && Math.abs(r.depart_at - departAt) < 60 * 6e4);
      must(!clash.length, 409, 'CLASH', 'You already have a ride within an hour of this time');
      if (b.womenOnly) must(u.gender === 'female', 400, 'WOMEN_ONLY', 'Women-only rides can be offered by women drivers');
      if (b.circleId) must(H.memberships(uid).includes(b.circleId), 403, 'CIRCLE', 'You can only share with circles you belong to');
      const autoMin = b.autoAcceptMin === undefined ? null : b.autoAcceptMin === 'all' || b.autoAcceptMin === null || b.autoAcceptMin === '' ? null : Math.min(5, Math.max(3, Number(b.autoAcceptMin)));
      const km = E.routeKm([b.origin, ...via, b.dest]);
      let fixedPerKm = null;
      if (b.priceMode === 'fixed') {
        const q = E.quote({ segmentKm: km, fuel: v.fuel, departAt });
        const fare = Math.min(q.ceil, Math.max(q.floor, Math.round(Number(b.fixedFare))));
        must(Number.isFinite(fare), 400, 'FARE', 'Enter a fare');
        fixedPerKm = fare / km;
      }
      const r = {
        id: id('ride'), driver_id: uid, vehicle_id: v.id, origin: b.origin, dest: b.dest, via,
        depart_at: departAt, seats_total: seats, seats_left: seats, distance_km: km,
        price_mode: fixedPerKm ? 'fixed' : 'market', fixed_fare_per_km: fixedPerKm,
        women_only: b.womenOnly ? 1 : 0, notes: String(b.notes || '').slice(0, 200), status: 'scheduled', created_at: now(),
        circle_id: b.circleId || null, circle_only: b.circleId && b.circleOnly ? 1 : 0, max_detour_km: b.maxDetourKm ? Math.min(2.5, Math.max(0.3, Number(b.maxDetourKm))) : null,
        auto_accept_min: Number.isFinite(autoMin) ? autoMin : null, pickup_note: String(b.pickupNote || '').slice(0, 80), plan_id: b.planId || null
      };
      S.insert('rides', r);
      await H.onRidePublished(r);
      return rideCard(r);
    }

    // ---------- rider: search & book ----------
    // Traffic-aware pickup and drop times (Google Routes API when configured, else the congestion model).
    const tCache = new Map();
    async function trafficFor(from, to, via, at) {
      const k = [from, to, (via || []).join(','), Math.round(at / 9e5)].join('|');
      const hit = tCache.get(k);
      if (hit && hit.exp > now()) return H.adjustTraffic ? H.adjustTraffic(hit.v, from, to, via, at) : hit.v;
      let v;
      try { v = await traffic.estimate({ from, to, via, departAt: Math.max(at, now()) }); }
      catch { const km = E.routeKm([from, ...(via || []), to]), t = E.trafficModel(from, to, at); v = { source: 'model', distanceKm: km, freeMin: E.freeFlowMin(km), durationMin: Math.round(E.freeFlowMin(km) * t.factor), factor: t.factor, level: t.level }; }
      tCache.set(k, { v, exp: now() + (v.source === 'google' ? 5 : 10) * 6e4 }); // live answers kept 5 min
      if (tCache.size > 2000) tCache.clear();
      return H.adjustTraffic ? H.adjustTraffic(v, from, to, via, at) : v;
    }
    async function timing(r, m, from, to) {
      // Driver's leg from their start to your pickup: live from Google when configured.
      let pickupAt;
      if (r.origin === from) pickupAt = r.depart_at;
      else if (traffic.name === 'google') { const leg = await trafficFor(r.origin, from, [], r.depart_at); pickupAt = r.depart_at + leg.durationMin * 6e4; }
      else { const lead = E.trafficModel(r.origin, from, r.depart_at).factor; pickupAt = r.depart_at + Math.round(m.pickupEtaMin * 0.75 * lead) * 6e4; }
      const t = await trafficFor(from, to, [], pickupAt);
      return { pickupAt, dropAt: pickupAt + t.durationMin * 6e4, meetPickup: meet(from), meetDrop: meet(to), traffic: { level: t.level, factor: t.factor, durationMin: t.durationMin, delayMin: Math.max(0, t.durationMin - t.freeMin), source: t.source } };
    }
    async function routeTraffic(uid, { from, to, via, at }) {
      user(uid);
      via = String(via || '').split(',').filter(c => E.BY_CODE[c]);
      must(E.BY_CODE[from] && E.BY_CODE[to], 400, 'ROUTE', 'Choose a route');
      return trafficFor(from, to, via, Number(at) || now());
    }

    async function search(uid, { from, to, after, seats = 1, windowHrs = 3 }) {
      const u = uid ? user(uid) : { gender: null };
      seats = Math.max(1, Number(seats) || 1); windowHrs = Math.min(12, Number(windowHrs) || 3);
      must(E.BY_CODE[from] && E.BY_CODE[to] && from !== to, 400, 'ROUTE', 'Choose where you are going');
      expireHolds();
      after = Number(after) || now();
      const until = after + windowHrs * 36e5;
      logDemand(from, to, after, 'search');
      const out = [];
      for (const r of S.find('rides', { status: 'scheduled' }, r => r.depart_at >= after - 30 * 6e4 && r.depart_at <= until && r.depart_at > now())) {
        if (r.driver_id === uid || r.seats_left < seats) continue;
        if (r.women_only && u.gender !== 'female') continue;
        const m = E.match(r, from, to);
        if (!m || !H.visible(r, uid, m)) continue;
        const q = quoteFor(r, m, from, to);
        out.push(H.decorateRide(rideCard(r, { match: m, quote: q, ...(await timing(r, m, from, to)) }), uid));
      }
      out.sort((a, b) => a.pickupAt - b.pickupAt);
      const combos = metro?.available ? await comboSearch(uid, { from, to, after, until, seats, u }) : [];
      const alerts = await H.travelAlerts(from, to, [], after);
      const mmts = rail?.available ? rail.mmtsOption(from, to, after) : null;
      return { from, to, alerts, mmts, results: out, combos, bus: transit?.busOption(from, to) || null, metro: metro?.metroOption(from, to, after) || null, transit: transit?.available ? { attribution: transit.attribution } : null, market: { level: out[0]?.quote.level || 'balanced', supplySeats: out.reduce((a, r) => a + r.seatsLeft, 0) } };
    }

    // Car + Metro: a shared car for the part the Metro does not cover (first or last mile, or a cross-town gap).
    async function comboSearch(uid, { from, to, after, until, seats, u }) {
      const direct = metro.metroOption(from, to, after);
      const hubs = E.LOCALITIES.filter(l => l.code !== from && l.code !== to && metro.meetAt(l.code, 0.6));
      const rides = S.find('rides', { status: 'scheduled' }, r => r.depart_at >= after - 30 * 6e4 && r.depart_at <= until && r.depart_at > now())
        .filter(r => r.driver_id !== uid && r.seats_left >= seats && !(r.women_only && u.gender !== 'female') && H.visible(r, uid, null));
      const cands = [];
      for (const r of rides) for (const h of hubs) {
        const m1 = E.match(r, from, h.code);            // car first, then Metro
        if (m1) { const mo = metro.metroOption(h.code, to, after); if (mo && mo.rideMin >= 6 && mo.from.walkMin <= 8 && m1.segmentKm >= 2) cands.push({ r, m: m1, carFrom: from, carTo: h.code, mo, order: 'car-metro' }); }
        const m2 = E.match(r, h.code, to);              // Metro first, then car
        if (m2) { const mo = metro.metroOption(from, h.code, after); if (mo && mo.rideMin >= 6 && mo.to.walkMin <= 8 && m2.segmentKm >= 2) cands.push({ r, m: m2, carFrom: h.code, carTo: to, mo, order: 'metro-car' }); }
      }
      const out = [];
      for (const c of cands) {
        const t = await timing(c.r, c.m, c.carFrom, c.carTo);
        let start, arrive;
        if (c.order === 'car-metro') { start = t.pickupAt; arrive = t.dropAt + (c.mo.totalMin) * 6e4; }
        else { start = t.pickupAt - c.mo.totalMin * 6e4; arrive = t.dropAt; if (start < after - 15 * 6e4) continue; }
        const q = quoteFor(c.r, c.m, c.carFrom, c.carTo);
        out.push({ ride: H.decorateRide(rideCard(c.r, { match: c.m, quote: q, ...t }), uid), order: c.order, carFrom: c.carFrom, carTo: c.carTo, hub: E.BY_CODE[c.order === 'car-metro' ? c.carTo : c.carFrom].name,
          metro: c.mo, startAt: start, arriveAt: arrive, totalMin: Math.round((arrive - start) / 6e4), price: q.total + (c.mo.fare || 0) * 100, carFare: q.total, metroFare: c.mo.fare, carKm: c.m.segmentKm });
      }
      // one best option per ride, fastest first; keep only ones that beat the Metro alone or fill a gap it can't
      const best = new Map();
      for (const o of out.sort((a, b) => a.arriveAt - b.arriveAt)) if (!best.has(o.ride.id)) best.set(o.ride.id, o);
      return [...best.values()].filter(o => !direct || o.totalMin < direct.totalMin + 5).slice(0, 3);
    }

    async function getRide(uid, rideId, { from, to } = {}) {
      if (uid) user(uid);
      const r = rideOr404(rideId);
      const extra = {};
      if (from && to) {
        const m = E.match(r, from, to);
        if (m) Object.assign(extra, { match: m, quote: quoteFor(r, m, from, to), ...(await timing(r, m, from, to)) });
      }
      return H.decorateRide(rideCard(r, extra), uid);
    }

    async function createBooking(uid, { rideId, from, to, seats = 1 }) {
      const u = user(uid);
      expireHolds();
      seats = Number(seats);
      must(seats >= 1 && seats <= 4, 400, 'SEATS', 'Book 1–4 seats');
      const r = rideOr404(rideId);
      must(r.status === 'scheduled' && r.depart_at > now(), 409, 'RIDE_CLOSED', 'This ride is no longer taking bookings');
      must(r.driver_id !== uid, 400, 'OWN_RIDE', 'You cannot book your own ride');
      if (r.women_only) must(u.gender === 'female', 403, 'WOMEN_ONLY', 'This ride is for women only');
      must(H.visible(r, uid, null), 403, 'CIRCLE', 'This ride is only for members of a Saath Circle');
      const dup = S.find('bookings', { ride_id: rideId, rider_id: uid }, b => ['pending_payment', 'requested', 'confirmed', 'boarded'].includes(b.status));
      must(!dup.length, 409, 'DUPLICATE', 'You already have a booking on this ride');
      const m = E.match(r, from, to);
      must(m, 400, 'NO_MATCH', 'This ride does not pass your pickup and drop');
      must(r.seats_left >= seats, 409, 'SOLD_OUT', 'Not enough seats left');
      const q = quoteFor(r, m, from, to);
      const b = {
        id: id('bkg'), ride_id: rideId, rider_id: uid, seats, pickup: from, drop: to, segment_km: m.segmentKm,
        fare_per_seat: q.fare, fare: q.fare * seats, fee: q.fee * seats, amount: q.total * seats, multiplier: q.multiplier,
        status: 'pending_payment', hold_until: now() + E.CFG.HOLD_MIN * 6e4, otp: randomDigits(4),
        pickup_at: r.depart_at + m.pickupEtaMin * 6e4, created_at: now()
      };
      if (DIRECT) Object.assign(b, { status: 'confirmed', hold_until: null, share_token: token(), pay_mode: 'direct' });
      const approval = DIRECT && H.needsApproval(r, u);
      if (approval) Object.assign(b, { status: 'requested', request_until: Math.max(now() + 5 * 6e4, Math.min(now() + 30 * 6e4, r.depart_at - 10 * 6e4)) });
      S.tx(() => { S.insert('bookings', b); S.update('rides', r.id, { seats_left: r.seats_left - seats }); });
      if (DIRECT) {
        const d = S.get('users', r.driver_id);
        const rt = u.rating_count ? (u.rating_sum / u.rating_count).toFixed(1) + '★' : 'new rider';
        await send(d.phone, approval
          ? `Saath: ${u.name} (${rt}) asks for ${seats} seat${seats > 1 ? 's' : ''} (${E.BY_CODE[from].name} → ${E.BY_CODE[to].name}). Accept or decline in the app.`
          : `Saath: ${u.name} booked ${seats} seat${seats > 1 ? 's' : ''} (${E.BY_CODE[from].name} → ${E.BY_CODE[to].name}). Collect ₹${Math.round(b.amount / 100)} at the end of the trip.`, 'booking');
        logDemand(from, to, r.depart_at, 'book');
        return { booking: bookingView(b), order: null };
      }
      const order = await payments.createOrder({ amount: b.amount, receipt: b.id, notes: { ride: r.id, rider: uid } });
      S.insert('payments', { id: id('pay'), booking_id: b.id, provider: order.provider, order_id: order.id, payment_id: null, amount: b.amount, status: 'created', created_at: now() });
      logDemand(from, to, r.depart_at, 'book');
      return { booking: bookingView(b), order };
    }

    function capture(pay, paymentId) {
      const b = S.get('bookings', pay.booking_id);
      if (pay.status === 'captured') return b;
      must(b.status === 'pending_payment', 409, 'HOLD_EXPIRED', 'Seat hold expired — the payment will be refunded');
      S.tx(() => {
        S.update('payments', pay.id, { status: 'captured', payment_id: paymentId });
        S.update('bookings', b.id, { status: 'confirmed', hold_until: null, share_token: token() });
        // Rider's money: gateway -> escrow (fare) + platform (service fee)
        post(b.id, 'Booking paid', [['gateway', -b.amount], ['escrow', b.fare], ['platform', b.fee]]);
      });
      return S.get('bookings', b.id);
    }

    async function confirmPayment(uid, { bookingId, orderId, paymentId, signature }) {
      expireHolds();
      const b = bookingOr404(bookingId);
      must(b.rider_id === uid, 403, 'FORBIDDEN', 'Not your booking');
      const pay = S.find('payments', { booking_id: bookingId, order_id: orderId })[0];
      must(pay, 404, 'NO_PAYMENT', 'Payment order not found');
      must(await payments.verifySignature({ orderId, paymentId, signature }), 400, 'BAD_SIGNATURE', 'Payment could not be verified');
      if (b.status === 'expired' && pay.status !== 'captured') {
        S.update('payments', pay.id, { status: 'refunded', payment_id: paymentId });
        await payments.refund({ paymentId, amount: pay.amount });
        fail(409, 'HOLD_EXPIRED', 'Seat hold expired — your payment has been refunded');
      }
      return bookingView(capture(pay, paymentId));
    }

    // Gateway webhook (server-side source of truth; idempotent).
    async function handleWebhook(evt) {
      const p = evt?.payload?.payment?.entity;
      if (evt?.event === 'payment.captured' && p) {
        const pay = S.find('payments', { order_id: p.order_id })[0];
        if (pay && pay.status === 'created') { try { capture(pay, p.id); } catch (e) { if (e.code !== 'HOLD_EXPIRED') throw e; await payments.refund({ paymentId: p.id, amount: pay.amount }); S.update('payments', pay.id, { status: 'refunded' }); } }
      }
      if (evt?.event === 'payment.failed' && p) {
        const pay = S.find('payments', { order_id: p.order_id })[0];
        if (pay && pay.status === 'created') S.update('payments', pay.id, { status: 'failed' });
      }
      return { ok: true };
    }

    function bookingView(b) {
      const r = S.get('rides', b.ride_id);
      return {
        id: b.id, status: b.status, seats: b.seats, pickup: b.pickup, drop: b.drop, segmentKm: b.segment_km,
        farePerSeat: b.fare_per_seat, fare: b.fare, fee: b.fee, amount: b.amount, multiplier: b.multiplier,
        holdUntil: b.hold_until, pickupAt: b.pickup_at, otp: ['confirmed', 'boarded'].includes(b.status) ? b.otp : null,
        meetPickup: meet(b.pickup), refund: b.refund || 0, rated: !!b.rated_driver, ride: r && rideCard(r), createdAt: b.created_at,
        match: r ? E.match(r, b.pickup, b.drop) : null, dropAt: b.pickup_at + Math.round(b.segment_km / 22 * 36e5),
        shareToken: ['confirmed', 'boarded', 'completed'].includes(b.status) ? b.share_token : null,
        boardedBy: b.boarded_by || null, sosAt: b.sos_at || null,
        payMode: b.pay_mode || 'online', paidAt: b.paid_at || null, payMethod: b.pay_method || null, ...(H.bookingExtra ? H.bookingExtra(b, b.rider_id) : {}),
        payTo: b.pay_mode === 'direct' && r ? (u => ({ name: u.name, upi: u.upi || null }))(S.get('users', r.driver_id)) : null,
        live: r && ['ongoing'].includes(r.status) ? { lat: r.last_lat, lng: r.last_lng, at: r.last_at, deviationKm: r.deviation_km || 0 } : null
      };
    }

    async function cancelBooking(uid, bookingId) {
      const b = bookingOr404(bookingId);
      must(b.rider_id === uid, 403, 'FORBIDDEN', 'Not your booking');
      const r = S.get('rides', b.ride_id);
      if (b.status === 'pending_payment' || b.status === 'requested') {
        S.tx(() => { S.update('bookings', b.id, { status: 'cancelled', cancelled_by: 'rider' }); S.update('rides', r.id, { seats_left: r.seats_left + b.seats }); });
        return bookingView(S.get('bookings', b.id));
      }
      must(b.status === 'confirmed' && r.status === 'scheduled', 409, 'NOT_CANCELLABLE', 'This booking can no longer be cancelled');
      if (b.pay_mode === 'direct') {
        // Nothing was paid, so nothing to refund. Late cancellations (under 2 h) are counted and shown on the profile.
        const late = r.depart_at - now() < 2 * 36e5, ru = S.get('users', uid);
        S.tx(() => {
          S.update('bookings', b.id, { status: 'cancelled', refund: 0, cancelled_by: 'rider' });
          S.update('rides', r.id, { seats_left: r.seats_left + b.seats });
          if (late) S.update('users', uid, { late_cancels: (ru.late_cancels || 0) + 1 });
        });
        await send(S.get('users', r.driver_id).phone, `Saath: ${ru.name} cancelled their seat on your ${new Date(r.depart_at).toTimeString().slice(0, 5)} ride.`, 'booking_cancelled');
        return bookingView(S.get('bookings', b.id));
      }
      const share = E.refundShare({ by: 'rider', departAt: r.depart_at, now: now() });
      const refundFare = Math.round(b.fare * share.fare), keptFare = b.fare - refundFare;
      await refundBooking(b, refundFare, 0, 'Rider cancelled');
      S.tx(() => {
        // Driver is compensated with the non-refunded part of the fare.
        if (keptFare) post(b.id, 'Late cancellation compensation', [['escrow', -keptFare], ['user:' + r.driver_id, keptFare]]);
        S.update('bookings', b.id, { status: 'cancelled', refund: refundFare });
        S.update('rides', r.id, { seats_left: r.seats_left + b.seats });
      });
      return bookingView(S.get('bookings', b.id));
    }

    async function refundBooking(b, fromEscrow, fromPlatform, memo) {
      const amt = fromEscrow + fromPlatform;
      if (!amt) return;
      const pay = S.find('payments', { booking_id: b.id, status: 'captured' })[0];
      if (pay) await payments.refund({ paymentId: pay.payment_id, amount: amt });
      post(b.id, memo + ' — refund', [['escrow', -fromEscrow], ['platform', -fromPlatform], ['gateway', amt]]);
    }

    async function cancelRide(uid, rideId) {
      const r = rideOr404(rideId);
      must(r.driver_id === uid, 403, 'FORBIDDEN', 'Not your ride');
      must(r.status === 'scheduled', 409, 'NOT_CANCELLABLE', 'Only scheduled rides can be cancelled');
      const late = r.depart_at - now() < 2 * 36e5;
      let hadRiders = false;
      for (const b of S.find('bookings', { ride_id: r.id })) {
        if (['confirmed', 'requested'].includes(b.status) && b.pay_mode === 'direct') {
          hadRiders = true; S.update('bookings', b.id, { status: 'cancelled', refund: 0, cancelled_by: 'driver' });
          continue;
        }
        if (b.status === 'confirmed') { await refundBooking(b, b.fare, b.fee, 'Driver cancelled'); S.update('bookings', b.id, { status: 'cancelled', refund: b.amount }); }
        if (b.status === 'pending_payment') S.update('bookings', b.id, { status: 'cancelled' });
      }
      if (late && hadRiders) S.update('users', uid, { late_cancels: (user(uid).late_cancels || 0) + 1 });
      S.update('rides', r.id, { status: 'cancelled' });
      await H.onDriverCancelled(r);
      return rideCard(S.get('rides', r.id));
    }

    async function myTrips(uid) {
      user(uid);
      return S.find('bookings', { rider_id: uid }, b => b.status !== 'expired').sort((a, b) => b.pickup_at - a.pickup_at).map(bookingView);
    }

    async function myDrives(uid) {
      user(uid);
      return S.find('rides', { driver_id: uid }).sort((a, b) => b.depart_at - a.depart_at).map(r => rideCard(r, {
        passengers: S.find('bookings', { ride_id: r.id }, b => ['requested', 'confirmed', 'boarded', 'completed', 'no_show'].includes(b.status)).map(b => ({
          requestUntil: b.status === 'requested' ? b.request_until : null, unread: S.find('messages', { booking_id: b.id, read: 0 }, m => m.from_id !== uid).length,
          bookingId: b.id, status: b.status, boardedBy: b.boarded_by || null, meetPickup: meet(b.pickup), seats: b.seats, pickup: b.pickup, drop: b.drop, pickupAt: b.pickup_at, fare: b.fare, amount: b.amount, payMode: b.pay_mode || 'online', paidAt: b.paid_at || null, payMethod: b.pay_method || null, rated: !!b.rated_rider,
          rider: { ...publicUser(S.get('users', b.rider_id)), phoneMasked: '******' + (S.get('users', b.rider_id)?.phone || '').slice(-4) }
        })),
        earnings: S.find('bookings', { ride_id: r.id }, b => ['confirmed', 'boarded', 'completed'].includes(b.status)).reduce((a, b) => a + b.fare, 0),
        live: r.status === 'ongoing' ? { lat: r.last_lat, lng: r.last_lng, at: r.last_at, deviationKm: r.deviation_km || 0 } : null
      }));
    }

    async function startRide(uid, rideId) {
      const r = rideOr404(rideId);
      must(r.driver_id === uid, 403, 'FORBIDDEN', 'Not your ride');
      must(r.status === 'scheduled', 409, 'STATE', 'Ride already started or closed');
      must(r.depart_at - now() < 45 * 6e4, 409, 'TOO_EARLY', 'You can start up to 45 minutes before departure');
      S.update('rides', r.id, { status: 'ongoing', started_at: now(), board_code: token().slice(0, 10) });
      const d = S.get('users', uid), v = S.get('vehicles', r.vehicle_id);
      for (const b of S.find('bookings', { ride_id: r.id, status: 'confirmed' })) {
        const ru = S.get('users', b.rider_id);
        await send(ru.phone, `Saath: ${d.name} has started the trip in ${v.color} ${v.model} ${v.plate}. Scan the QR on the driver's phone when you board.`, 'trip_started');
        if (ru.auto_share) for (const c of contactsOf(ru)) await send(c.phone, `${ru.name.split(' ')[0]} is taking a Saath carpool with ${d.name} (${v.model}, ${v.plate}). Follow the trip live: ${shareUrl(b.share_token)}`, 'auto_share');
      }
      return rideCard(S.get('rides', r.id));
    }

    async function boardRider(uid, bookingId, otp) {
      const b = bookingOr404(bookingId), r = S.get('rides', b.ride_id);
      must(r.driver_id === uid, 403, 'FORBIDDEN', 'Not your ride');
      must(r.status === 'ongoing', 409, 'STATE', 'Start the ride first');
      must(b.status === 'confirmed', 409, 'STATE', 'Rider is not awaiting pickup');
      must(String(otp) === b.otp, 400, 'OTP_WRONG', 'Boarding code does not match');
      S.update('bookings', b.id, { status: 'boarded', boarded_at: now(), boarded_by: 'driver_code' });
      return { ok: true };
    }

    async function completeRide(uid, rideId) {
      const r = rideOr404(rideId);
      must(r.driver_id === uid, 403, 'FORBIDDEN', 'Not your ride');
      must(r.status === 'ongoing', 409, 'STATE', 'Ride is not in progress');
      let paid = 0, riders = 0;
      S.tx(() => {
        for (const b of S.find('bookings', { ride_id: r.id })) {
          if (b.status === 'boarded') {
            if (b.pay_mode !== 'direct') post(b.id, 'Ride completed — fare released', [['escrow', -b.fare], ['user:' + uid, b.fare]]);
            S.update('bookings', b.id, { status: 'completed' });
            const ru = S.get('users', b.rider_id);
            S.update('users', ru.id, { trips: (ru.trips || 0) + 1, co2_g: (ru.co2_g || 0) + E.co2SavedG(b.segment_km) * b.seats, km_shared: Math.round(((ru.km_shared || 0) + b.segment_km * b.seats) * 10) / 10 });
            paid += b.fare; riders += b.seats;
          } else if (b.status === 'requested') {
            S.update('bookings', b.id, { status: 'cancelled', cancelled_by: 'request_expired' });
          } else if (b.status === 'confirmed' && b.pay_mode === 'direct') {
            S.update('bookings', b.id, { status: 'no_show' });
          } else if (b.status === 'confirmed') {
            // No-show: driver keeps half the fare, rest is refunded later by the refund job.
            const half = Math.round(b.fare / 2);
            post(b.id, 'Rider no-show — compensation', [['escrow', -half], ['user:' + uid, half]]);
            S.update('bookings', b.id, { status: 'no_show', refund_due: b.fare - half });
            paid += half;
          }
        }
        const d = S.get('users', uid);
        S.update('users', uid, { trips: (d.trips || 0) + 1, co2_g: (d.co2_g || 0) + E.co2SavedG(r.distance_km) * Math.min(riders, 1) });
        S.update('rides', r.id, { status: 'completed', completed_at: now() });
      });
      for (const b of S.find('bookings', { ride_id: r.id, status: 'no_show' }, b => b.refund_due)) {
        await refundBooking(b, b.refund_due, 0, 'No-show');
        S.update('bookings', b.id, { refund: b.refund_due, refund_due: 0 });
      }
      await H.onRideCompleted(S.get('rides', r.id));
      return { ride: rideCard(S.get('rides', r.id)), paidToWallet: DIRECT ? 0 : paid, toCollect: DIRECT ? paid : 0 };
    }

    // Direct payment: either side records that the fare was paid (cash or UPI straight to the driver).
    async function markPaid(uid, bookingId, { method } = {}) {
      const b = bookingOr404(bookingId), r = S.get('rides', b.ride_id);
      must(b.rider_id === uid || r.driver_id === uid, 403, 'FORBIDDEN', 'Not your booking');
      must(b.pay_mode === 'direct', 400, 'NOT_DIRECT', 'This booking was paid online');
      must(['boarded', 'completed'].includes(b.status), 409, 'STATE', 'You can mark the fare paid once the rider is on board');
      must(['cash', 'upi'].includes(method), 400, 'METHOD', 'Choose cash or UPI');
      if (!b.paid_at) S.update('bookings', b.id, { paid_at: now(), pay_method: method, paid_by: uid === b.rider_id ? 'rider' : 'driver' });
      return bookingView(S.get('bookings', b.id));
    }

    async function rate(uid, bookingId, { stars, comment }) {
      const b = bookingOr404(bookingId), r = S.get('rides', b.ride_id);
      stars = Math.round(Number(stars)); must(stars >= 1 && stars <= 5, 400, 'STARS', 'Rate 1–5 stars');
      must(b.status === 'completed', 409, 'STATE', 'You can rate after the trip');
      let target, flag;
      if (b.rider_id === uid) { target = r.driver_id; flag = 'rated_driver'; }
      else if (r.driver_id === uid) { target = b.rider_id; flag = 'rated_rider'; }
      else fail(403, 'FORBIDDEN', 'Not your trip');
      must(!b[flag], 409, 'RATED', 'Already rated');
      const t = S.get('users', target);
      S.tx(() => {
        S.insert('ratings', { id: id('rat'), booking_id: b.id, from_id: uid, to_id: target, stars, comment: String(comment || '').slice(0, 300), created_at: now() });
        S.update('users', target, { rating_sum: (t.rating_sum || 0) + stars, rating_count: (t.rating_count || 0) + 1 });
        S.update('bookings', b.id, { [flag]: 1 });
      });
      return { ok: true };
    }

    // ---------- safety: QR boarding, live location, deviation alerts, SOS, trip sharing ----------
    const QR_PREFIX = 'SAATH1';
    async function boardQr(uid, rideId) {
      const r = rideOr404(rideId);
      must(r.driver_id === uid, 403, 'FORBIDDEN', 'Not your ride');
      must(r.status === 'ongoing' && r.board_code, 409, 'STATE', 'Start the trip to show the boarding QR');
      const v = S.get('vehicles', r.vehicle_id);
      return { payload: `${QR_PREFIX}:${r.id}:${r.board_code}`, plate: v.plate };
    }
    // Rider scans the QR on the driver's phone: proves both are in the right car, then boards.
    async function scanBoard(uid, bookingId, { code }) {
      const b = bookingOr404(bookingId);
      must(b.rider_id === uid, 403, 'FORBIDDEN', 'Not your booking');
      const r = S.get('rides', b.ride_id), v = S.get('vehicles', r.vehicle_id), d = S.get('users', r.driver_id);
      const [pfx, rid, codeIn] = String(code || '').trim().split(':');
      must(pfx === QR_PREFIX && rid, 400, 'QR_INVALID', 'This is not a Saath boarding QR');
      must(rid === r.id, 409, 'WRONG_CAR', 'Wrong car! This QR belongs to a different Saath ride. Do not board — check the number plate.');
      must(r.status === 'ongoing', 409, 'STATE', 'The driver has not started this trip yet');
      must(codeIn === r.board_code, 400, 'QR_EXPIRED', 'This QR has expired — ask the driver to refresh it');
      if (b.status === 'confirmed') S.update('bookings', b.id, { status: 'boarded', boarded_at: now(), boarded_by: 'rider_scan' });
      else must(b.status === 'boarded', 409, 'STATE', 'This booking is not awaiting pickup');
      await send(d.phone, `Saath: ${S.get('users', uid).name} has boarded (QR verified).`, 'boarded');
      return { ok: true, plate: v.plate, vehicle: `${v.color} ${v.model}`, driver: d.name };
    }

    async function postLocation(uid, { rideId, bookingId, lat, lng }) {
      lat = Number(lat); lng = Number(lng);
      must(Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180, 400, 'LOCATION', 'Invalid location');
      let r, by;
      if (bookingId) { const b = bookingOr404(bookingId); must(b.rider_id === uid, 403, 'FORBIDDEN', 'Not your booking'); r = S.get('rides', b.ride_id); by = 'rider'; }
      else { r = rideOr404(rideId); must(r.driver_id === uid, 403, 'FORBIDDEN', 'Not your ride'); by = 'driver'; }
      must(r.status === 'ongoing', 409, 'STATE', 'Trip is not in progress');
      const dev = E.distToRoute(r, lat, lng);
      S.update('rides', r.id, { last_lat: lat, last_lng: lng, last_at: now(), last_by: by, deviation_km: dev });
      let alerted = false;
      if (dev > E.CFG.DEVIATION_KM && (!r.deviation_alert_at || now() - r.deviation_alert_at > 10 * 6e4)) {
        alerted = true;
        S.update('rides', r.id, { deviation_alert_at: now() });
        S.insert('alerts', { id: id('alr'), ride_id: r.id, kind: 'route_deviation', detail: `${dev} km off route`, lat, lng, created_at: now() });
        const d = S.get('users', r.driver_id);
        for (const b of S.find('bookings', { ride_id: r.id, status: 'boarded' })) {
          const ru = S.get('users', b.rider_id);
          await send(ru.phone, `Saath safety: your car is ${dev} km away from the planned route. Are you safe? Open the app to share your trip or press SOS.`, 'deviation');
          if (ru.auto_share) for (const c of contactsOf(ru)) await send(c.phone, `Saath alert: ${ru.name.split(' ')[0]}'s car (${d.name}) is ${dev} km off its planned route. Live trip: ${shareUrl(b.share_token)}`, 'deviation');
        }
      }
      if (by === 'driver') await H.onDriverLocation(S.get('rides', r.id), lat, lng);
      return { ok: true, deviationKm: dev, alert: alerted };
    }

    async function sos(uid, bookingId, { lat, lng } = {}) {
      const b = bookingOr404(bookingId);
      const r = S.get('rides', b.ride_id);
      must(b.rider_id === uid || r.driver_id === uid, 403, 'FORBIDDEN', 'Not your trip');
      const u = S.get('users', uid), d = S.get('users', r.driver_id), v = S.get('vehicles', r.vehicle_id);
      const where = Number.isFinite(Number(lat)) ? `${Number(lat).toFixed(5)},${Number(lng).toFixed(5)}` : (r.last_lat ? `${r.last_lat.toFixed(5)},${r.last_lng.toFixed(5)}` : 'unknown');
      const inc = { id: id('sos'), booking_id: b.id, ride_id: r.id, raised_by: uid, location: where, status: 'open', created_at: now() };
      S.insert('incidents', inc);
      S.update('bookings', b.id, { sos_at: now() });
      const link = shareUrl(b.share_token);
      const text = `SOS from ${u.name} on Saath. Car: ${v.color} ${v.model} ${v.plate}, driver ${d.name}. Last location: https://maps.google.com/?q=${where}. Live trip: ${link}`;
      for (const c of contactsOf(u)) await send(c.phone, text, 'sos');
      await send('SAFETY_DESK', text, 'sos');
      return { incidentId: inc.id, contactsAlerted: contactsOf(u).length, emergency: '112', shareUrl: link };
    }

    // Public, no-login trip view for whoever the rider shares the link with.
    async function sharedTrip(tok) {
      must(/^[a-z0-9]{12,40}$/i.test(String(tok || '')), 404, 'NO_TRIP', 'Trip link not found');
      const b = S.find('bookings', { share_token: tok })[0];
      must(b, 404, 'NO_TRIP', 'Trip link not found');
      const r = S.get('rides', b.ride_id), d = S.get('users', r.driver_id), v = S.get('vehicles', r.vehicle_id), ru = S.get('users', b.rider_id);
      const ended = r.completed_at && now() - r.completed_at > 6 * 36e5;
      must(!ended, 410, 'EXPIRED', 'This trip ended more than 6 hours ago');
      return {
        rider: ru.name.split(' ')[0], status: b.status, rideStatus: r.status, pickup: b.pickup, drop: b.drop, pickupAt: b.pickup_at, boardedAt: b.boarded_at || null,
        route: [r.origin, ...(r.via || []), r.dest], driver: { name: d.name, rating: publicUser(d).rating, idVerified: !!d.id_verified },
        vehicle: { model: v.model, color: v.color, plate: v.plate, privateVerified: v.reg_type === 'non-transport', selfDeclared: !!v.self_declared },
        live: r.last_at ? { lat: r.last_lat, lng: r.last_lng, at: r.last_at, by: r.last_by } : null,
        deviationKm: r.status === 'ongoing' ? r.deviation_km || 0 : 0, sos: !!b.sos_at, completedAt: r.completed_at || null
      };
    }

    // ---------- wallet & payouts ----------
    async function wallet(uid) {
      user(uid);
      const acct = 'user:' + uid;
      return {
        balance: balance(acct),
        entries: S.find('ledger', { account: acct }).sort((a, b) => b.created_at - a.created_at).slice(0, 50).map(l => ({ id: l.id, amount: l.amount, memo: l.memo, ref: l.ref, at: l.created_at })),
        payouts: S.find('payouts', { user_id: uid }).sort((a, b) => b.created_at - a.created_at)
      };
    }

    async function withdraw(uid, { amount, upi }) {
      user(uid);
      amount = Math.round(Number(amount));
      must(/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(String(upi || '')), 400, 'UPI', 'Enter a valid UPI ID, e.g. name@okhdfc');
      must(amount >= 5000, 400, 'MIN', 'Minimum withdrawal is ₹50');
      must(amount <= balance('user:' + uid), 400, 'BALANCE', 'Amount is more than your wallet balance');
      const p = { id: id('pout'), user_id: uid, amount, upi, status: 'processing', created_at: now() };
      S.tx(() => { S.insert('payouts', p); post(p.id, 'Withdrawal to ' + upi, [['user:' + uid, -amount], ['payout', amount]]); });
      const res = await payments.payout({ amount, upi, ref: p.id });
      S.update('payouts', p.id, { status: res.status || 'processed', provider_ref: res.id });
      return S.get('payouts', p.id);
    }

    // ---------- marketplace insight ----------
    async function market() {
      const t = now(), slot = t + 36e5;
      const corridors = {};
      for (const r of S.find('rides', { status: 'scheduled' }, r => r.depart_at > t && r.depart_at < t + DAY)) {
        const c = E.corridor(r.origin, r.dest); (corridors[c] ||= { corridor: c, seats: 0, rides: 0, demand: 0 });
        corridors[c].seats += r.seats_left; corridors[c].rides++;
      }
      for (const d of S.find('demand', {}, d => d.created_at > t - DAY)) { (corridors[d.corridor] ||= { corridor: d.corridor, seats: 0, rides: 0, demand: 0 }).demand++; }
      const list = Object.values(corridors).map(c => ({ ...c, multiplier: E.marketMultiplier({ demand: c.demand, supply: c.seats, peak: E.isPeak(slot) }) })).sort((a, b) => (b.demand + b.seats) - (a.demand + a.seats));
      const done = S.find('bookings', { status: 'completed' });
      // cars leaving in the next hour (start point + initials), for "neighbours leaving near you"
      const leaving = S.find('rides', { status: 'scheduled' }, r => r.depart_at > t && r.depart_at < t + 36e5).slice(0, 60)
        .map(r => ({ origin: r.origin, via: r.via || [], departAt: r.depart_at, initials: (S.get('users', r.driver_id)?.name || '?').split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase(), seats: r.seats_left }));
      return {
        leaving,
        corridors: list.slice(0, 12),
        totals: {
          liveRides: S.find('rides', { status: 'scheduled' }, r => r.depart_at > t).length,
          seatsShared: done.reduce((a, b) => a + b.seats, 0),
          co2SavedKg: Math.round(done.reduce((a, b) => a + E.co2SavedG(b.segment_km) * b.seats, 0) / 1000),
          carsOffRoad: done.reduce((a, b) => a + b.seats, 0)
        }
      };
    }

    const X = Extras.createExtras({ S, api, now, id, user, rideOr404, bookingOr404, rideCard, bookingView, publicUser, send, meet, contactsOf, shareUrl, must, fail, metro, transit, rail, token, randomDigits, exposeOtp, adminToken, hotspots,
      providers: { weather, trains, flights, calls } });
    H = X.hooks;
    const SR = SchoolRun.createSchoolRun({ S, now, id, user, must, fail, send, randomDigits, exposeOtp });
    async function tick() { expireHolds(); await X.hooks.tick(); await SR.tick(); return { ok: true }; }
    return Object.assign(api, X.api, SR.api, {
      tick, requestOtp, verifyOtp, me, updateProfile, addVehicle, suggestPrice, createRide, search, getRide,
      createBooking, confirmPayment, handleWebhook, cancelBooking, cancelRide, myTrips, myDrives,
      startRide, boardRider, completeRide, rate, wallet, withdraw, market, expireHolds,
      verifyLicence, verifyId, markPaid, routeTraffic, boardQr, scanBoard, postLocation, sos, sharedTrip,
      localities: async () => ({ zones: E.ZONES, localities: E.LOCALITIES, metroLines: metro?.available ? metro.lines() : [], metroStations: metro?.available ? metro.stations.map(s => ({ id: s.id, name: s.name, lat: s.lat, lng: s.lng, lines: s.lines })) : [], metroAttribution: metro?.attribution || null, mmts: rail?.available ? { stations: rail.stations.map(s => ({ name: s.name, lat: s.lat, lng: s.lng })), attribution: rail.attribution } : null })
    });
  }

  return { createService, AppError };
});
