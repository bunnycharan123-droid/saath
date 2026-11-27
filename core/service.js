/*
 * Saath — marketplace service layer. Pure business logic over a small store
 * interface, so the same code runs on the Node server (SQLite store) and in
 * the browser demo (memory store).
 *
 * store: insert(t,row) get(t,id) find(t,where,pred?) update(t,id,patch) tx(fn)
 * payments: createOrder, verifySignature, refund, payout  (all async)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine'));
  else root.SaathService = factory(root.SaathEngine);
})(typeof self !== 'undefined' ? self : this, function (E) {
  'use strict';

  class AppError extends Error {
    constructor(status, code, message) { super(message); this.status = status; this.code = code; }
  }
  const fail = (s, c, m) => { throw new AppError(s, c, m); };
  const must = (cond, s, c, m) => { if (!cond) fail(s, c, m); };

  function createService({ store, payments, now = () => Date.now(), id, randomDigits, exposeOtp = false }) {
    const S = store;
    const DAY = 864e5;

    // ---------- helpers ----------
    const user = uid => S.get('users', uid) || fail(401, 'NO_USER', 'Please sign in again');
    const rideOr404 = rid => S.get('rides', rid) || fail(404, 'NO_RIDE', 'Ride not found');
    const bookingOr404 = bid => S.get('bookings', bid) || fail(404, 'NO_BOOKING', 'Booking not found');
    const publicUser = u => u && ({
      id: u.id, name: u.name, verified: !!u.verified, gender: u.gender || null,
      rating: u.rating_count ? Math.round((u.rating_sum / u.rating_count) * 10) / 10 : null,
      ratingCount: u.rating_count || 0, trips: u.trips || 0, since: u.created_at
    });
    const vehicleView = v => v && ({ id: v.id, model: v.model, plate: v.plate, color: v.color, seats: v.seats, fuel: v.fuel });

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
      return E.quote({
        segmentKm: m.segmentKm, fuel: v?.fuel, departAt: ride.depart_at,
        demand: demandFor(corr, ride.depart_at), supply: supplyFor(corr, ride.depart_at),
        fixedFare: ride.price_mode === 'fixed' ? Math.round(ride.fixed_fare_per_km * m.segmentKm / 100) * 100 : null
      });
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
      return { ...publicUser(u), phone: u.phone, email: u.email, co2SavedG: u.co2_g || 0, kmShared: u.km_shared || 0, wallet: balance('user:' + uid), vehicles: S.find('vehicles', { user_id: uid }).map(vehicleView) };
    }

    async function updateProfile(uid, { name, email, gender }) {
      user(uid);
      const patch = {};
      if (name != null) { must(String(name).trim().length >= 2, 400, 'NAME', 'Name is too short'); patch.name = String(name).trim().slice(0, 60); }
      if (email != null) patch.email = String(email).slice(0, 120);
      if (gender != null) { must(['female', 'male', 'other', ''].includes(gender), 400, 'GENDER', 'Invalid value'); patch.gender = gender || null; }
      S.update('users', uid, patch);
      return me(uid);
    }

    async function addVehicle(uid, { model, plate, color, seats, fuel }) {
      user(uid);
      plate = String(plate || '').toUpperCase().replace(/\s+/g, '');
      must(String(model || '').trim().length >= 2, 400, 'MODEL', 'Enter the car model');
      must(/^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/.test(plate), 400, 'PLATE', 'Enter a valid registration number, e.g. TS09EA1234');
      seats = Number(seats); must(seats >= 1 && seats <= 6, 400, 'SEATS', 'Seats must be 1–6');
      must(E.RUN_COST[fuel], 400, 'FUEL', 'Choose a fuel type');
      const v = { id: id('veh'), user_id: uid, model: String(model).trim().slice(0, 40), plate, color: String(color || '').slice(0, 20), seats, fuel, created_at: now() };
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
      const departAt = Number(b.departAt);
      must(departAt > now() + 5 * 6e4 && departAt < now() + 14 * DAY, 400, 'TIME', 'Departure must be between 5 minutes and 14 days from now');
      const seats = Number(b.seats); must(seats >= 1 && seats <= v.seats, 400, 'SEATS', `Offer 1–${v.seats} seats`);
      const clash = S.find('rides', { driver_id: uid }, r => ['scheduled', 'ongoing'].includes(r.status) && Math.abs(r.depart_at - departAt) < 60 * 6e4);
      must(!clash.length, 409, 'CLASH', 'You already have a ride within an hour of this time');
      if (b.womenOnly) must(u.gender === 'female', 400, 'WOMEN_ONLY', 'Women-only rides can be offered by women drivers');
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
        women_only: b.womenOnly ? 1 : 0, notes: String(b.notes || '').slice(0, 200), status: 'scheduled', created_at: now()
      };
      S.insert('rides', r);
      return rideCard(r);
    }

    // ---------- rider: search & book ----------
    async function search(uid, { from, to, after, seats = 1, windowHrs = 3 }) {
      const u = user(uid);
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
        if (!m) continue;
        const q = quoteFor(r, m, from, to);
        out.push(rideCard(r, { match: m, quote: q, pickupAt: r.depart_at + m.pickupEtaMin * 6e4 }));
      }
      out.sort((a, b) => a.pickupAt - b.pickupAt);
      return { from, to, results: out, market: { level: out[0]?.quote.level || 'balanced', supplySeats: out.reduce((a, r) => a + r.seatsLeft, 0) } };
    }

    async function getRide(uid, rideId, { from, to } = {}) {
      user(uid);
      const r = rideOr404(rideId);
      const extra = {};
      if (from && to) {
        const m = E.match(r, from, to);
        if (m) Object.assign(extra, { match: m, quote: quoteFor(r, m, from, to), pickupAt: r.depart_at + m.pickupEtaMin * 6e4 });
      }
      return rideCard(r, extra);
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
      const dup = S.find('bookings', { ride_id: rideId, rider_id: uid }, b => ['pending_payment', 'confirmed'].includes(b.status));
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
      S.tx(() => { S.insert('bookings', b); S.update('rides', r.id, { seats_left: r.seats_left - seats }); });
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
        S.update('bookings', b.id, { status: 'confirmed', hold_until: null });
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
        holdUntil: b.hold_until, pickupAt: b.pickup_at, otp: ['confirmed'].includes(b.status) ? b.otp : null,
        refund: b.refund || 0, rated: !!b.rated_driver, ride: r && rideCard(r), createdAt: b.created_at
      };
    }

    async function cancelBooking(uid, bookingId) {
      const b = bookingOr404(bookingId);
      must(b.rider_id === uid, 403, 'FORBIDDEN', 'Not your booking');
      const r = S.get('rides', b.ride_id);
      if (b.status === 'pending_payment') {
        S.tx(() => { S.update('bookings', b.id, { status: 'cancelled' }); S.update('rides', r.id, { seats_left: r.seats_left + b.seats }); });
        return bookingView(S.get('bookings', b.id));
      }
      must(b.status === 'confirmed' && r.status === 'scheduled', 409, 'NOT_CANCELLABLE', 'This booking can no longer be cancelled');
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
      for (const b of S.find('bookings', { ride_id: r.id })) {
        if (b.status === 'confirmed') { await refundBooking(b, b.fare, b.fee, 'Driver cancelled'); S.update('bookings', b.id, { status: 'cancelled', refund: b.amount }); }
        if (b.status === 'pending_payment') S.update('bookings', b.id, { status: 'cancelled' });
      }
      S.update('rides', r.id, { status: 'cancelled' });
      return rideCard(S.get('rides', r.id));
    }

    async function myTrips(uid) {
      user(uid);
      return S.find('bookings', { rider_id: uid }, b => b.status !== 'expired').sort((a, b) => b.pickup_at - a.pickup_at).map(bookingView);
    }

    async function myDrives(uid) {
      user(uid);
      return S.find('rides', { driver_id: uid }).sort((a, b) => b.depart_at - a.depart_at).map(r => rideCard(r, {
        passengers: S.find('bookings', { ride_id: r.id }, b => ['confirmed', 'boarded', 'completed', 'no_show'].includes(b.status)).map(b => ({
          bookingId: b.id, status: b.status, seats: b.seats, pickup: b.pickup, drop: b.drop, pickupAt: b.pickup_at, fare: b.fare, rated: !!b.rated_rider,
          rider: { ...publicUser(S.get('users', b.rider_id)), phoneMasked: '******' + (S.get('users', b.rider_id)?.phone || '').slice(-4) }
        })),
        earnings: S.find('bookings', { ride_id: r.id }, b => ['confirmed', 'boarded', 'completed'].includes(b.status)).reduce((a, b) => a + b.fare, 0)
      }));
    }

    async function startRide(uid, rideId) {
      const r = rideOr404(rideId);
      must(r.driver_id === uid, 403, 'FORBIDDEN', 'Not your ride');
      must(r.status === 'scheduled', 409, 'STATE', 'Ride already started or closed');
      must(r.depart_at - now() < 45 * 6e4, 409, 'TOO_EARLY', 'You can start up to 45 minutes before departure');
      S.update('rides', r.id, { status: 'ongoing', started_at: now() });
      return rideCard(S.get('rides', r.id));
    }

    async function boardRider(uid, bookingId, otp) {
      const b = bookingOr404(bookingId), r = S.get('rides', b.ride_id);
      must(r.driver_id === uid, 403, 'FORBIDDEN', 'Not your ride');
      must(r.status === 'ongoing', 409, 'STATE', 'Start the ride first');
      must(b.status === 'confirmed', 409, 'STATE', 'Rider is not awaiting pickup');
      must(String(otp) === b.otp, 400, 'OTP_WRONG', 'Boarding code does not match');
      S.update('bookings', b.id, { status: 'boarded', boarded_at: now() });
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
            post(b.id, 'Ride completed — fare released', [['escrow', -b.fare], ['user:' + uid, b.fare]]);
            S.update('bookings', b.id, { status: 'completed' });
            const ru = S.get('users', b.rider_id);
            S.update('users', ru.id, { trips: (ru.trips || 0) + 1, co2_g: (ru.co2_g || 0) + E.co2SavedG(b.segment_km) * b.seats, km_shared: Math.round(((ru.km_shared || 0) + b.segment_km * b.seats) * 10) / 10 });
            paid += b.fare; riders += b.seats;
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
      return { ride: rideCard(S.get('rides', r.id)), paidToWallet: paid };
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
      return {
        corridors: list.slice(0, 12),
        totals: {
          liveRides: S.find('rides', { status: 'scheduled' }, r => r.depart_at > t).length,
          seatsShared: done.reduce((a, b) => a + b.seats, 0),
          co2SavedKg: Math.round(done.reduce((a, b) => a + E.co2SavedG(b.segment_km) * b.seats, 0) / 1000),
          carsOffRoad: done.reduce((a, b) => a + b.seats, 0)
        }
      };
    }

    return {
      requestOtp, verifyOtp, me, updateProfile, addVehicle, suggestPrice, createRide, search, getRide,
      createBooking, confirmPayment, handleWebhook, cancelBooking, cancelRide, myTrips, myDrives,
      startRide, boardRider, completeRide, rate, wallet, withdraw, market, expireHolds,
      localities: async () => ({ zones: E.ZONES, localities: E.LOCALITIES })
    };
  }

  return { createService, AppError };
});
