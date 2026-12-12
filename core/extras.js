/*
 * Saath — commute, community and travel features layered on the core service.
 *   Commute mode · recurring seats · drive plans · Saath Circles · leaderboard · never-stranded backup
 *   ride requests & demand alerts · driver controls (auto-accept, max detour) · fuel covered · savings card
 *   live car ETA · ride preferences · chat · masked calls · reminders · reached-home check · reliability
 *   rain mode & events · train and flight pickups · MMTS · WhatsApp booking (English/Telugu/Hindi/Urdu)
 * Runs on the server and in the browser demo, over the same store interface as service.js.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine'), require('./nlu'));
  else root.SaathExtras = factory(root.SaathEngine, root.SaathNlu);
})(typeof self !== 'undefined' ? self : this, function (E, NLU) {
  'use strict';

  function createExtras(ctx) {
    const { S, api, now, id, user, rideOr404, bookingOr404, rideCard, bookingView, publicUser, send, meet, contactsOf, shareUrl, must, fail, metro, transit, rail, token, randomDigits, exposeOtp, adminToken } = ctx;
    const P = ctx.providers || {};
    const DAY = 864e5, MIN = 6e4;
    const ACTIVE = ['requested', 'confirmed', 'boarded'];
    const first = n => String(n || '').split(' ')[0];
    const nm = c => E.BY_CODE[c]?.name || c;
    const hm = ts => { const d = new Date(ts); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
    const isTime = s => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ''));
    const at = (dayTs, hhmm) => { const d = new Date(dayTs); const [h, m] = hhmm.split(':').map(Number); return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).getTime(); };
    const ratingOf = u => (u?.rating_count ? u.rating_sum / u.rating_count : null);
    const cleanDays = d => [...new Set((Array.isArray(d) ? d : [1, 2, 3, 4, 5]).map(Number).filter(x => x >= 0 && x <= 6))].sort();
    const place = c => { must(E.BY_CODE[c], 400, 'PLACE', 'Choose a place from the list'); return c; };

    // ======================= reliability & preferences =======================
    const PREF_KEYS = { talk: ['quiet', 'chatty', 'any'], music: ['off', 'low', 'any'], ac: [true, false], smoke: [false], luggage: ['small', 'boot'], pets: [true, false] };
    function cleanPrefs(p = {}) {
      const out = {};
      for (const [k, allowed] of Object.entries(PREF_KEYS)) if (p[k] !== undefined) { const v = p[k] === 'true' ? true : p[k] === 'false' ? false : p[k]; if (allowed.includes(v)) out[k] = v; }
      if (p.reachedCheck !== undefined) out.reachedCheck = ['night', 'always', 'off'].includes(p.reachedCheck) ? p.reachedCheck : 'night';
      return out;
    }
    function reliability(uid) {
      const rides = S.find('rides', { driver_id: uid }, r => r.status === 'completed' && r.started_at);
      const onTime = rides.filter(r => r.started_at - r.depart_at <= 10 * MIN).length;
      const rb = S.find('bookings', { rider_id: uid }, b => ['completed', 'no_show'].includes(b.status));
      const noShows = rb.filter(b => b.status === 'no_show').length;
      const u = S.get('users', uid) || {};
      const badges = [];
      if (rides.length >= 3 && onTime / rides.length >= 0.9) badges.push('on_time');
      if (rides.length + rb.length >= 3 && noShows === 0 && (u.late_cancels || 0) <= 1) badges.push('reliable');
      return { onTimePct: rides.length ? Math.round(onTime / rides.length * 100) : null, drives: rides.length, rides: rb.length, noShows, badges };
    }
    const userExtra = u => ({ prefs: u.prefs || {}, badges: reliability(u.id).badges });

    // ======================= Saath Circles =======================
    const memberships = uid => S.find('members', { user_id: uid, status: 'active' }).map(m => m.circle_id);
    const circleView = (c, uid) => c && ({ id: c.id, name: c.name, kind: c.kind, domain: c.kind === 'office' ? c.domain : null, members: S.find('members', { circle_id: c.id, status: 'active' }).length,
      mine: !!(uid && S.find('members', { circle_id: c.id, user_id: uid, status: 'active' }).length), code: uid && c.owner_id === uid ? c.code : undefined });
    function sharedCircles(a, b) {
      if (!a || !b) return [];
      const B = new Set(memberships(b));
      return memberships(a).filter(c => B.has(c)).map(c => S.get('circles', c)).filter(Boolean).map(c => ({ id: c.id, name: c.name, kind: c.kind }));
    }
    async function createCircle(uid, { name, kind, domain }) {
      const u = user(uid);
      name = String(name || '').trim().slice(0, 60);
      must(name.length >= 3, 400, 'NAME', 'Give the circle a name');
      must(['office', 'society', 'women'].includes(kind), 400, 'KIND', 'Choose office, society or women-only');
      const c = { id: id('cir'), name, kind, owner_id: uid, created_at: now() };
      if (kind === 'office') {
        domain = String(domain || '').trim().toLowerCase().replace(/^@/, '');
        must(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain), 400, 'DOMAIN', 'Enter your office email domain, e.g. acme.in');
        must(!/^(gmail|yahoo|outlook|hotmail|rediffmail|icloud|proton(mail)?)\./.test(domain), 400, 'DOMAIN', 'Use your office email domain, not a personal email provider');
        must(!S.find('circles', { kind: 'office', domain }).length, 409, 'EXISTS', 'A circle for this office already exists — join it instead');
        c.domain = domain;
      }
      if (kind === 'women') must(u.gender === 'female', 403, 'WOMEN_ONLY', 'Women-only circles can be started by women members');
      if (kind === 'society') c.code = randomDigits(6);
      S.insert('circles', c);
      if (kind !== 'office') S.insert('members', { id: id('mem'), circle_id: c.id, user_id: uid, status: 'active', joined_at: now() });
      return circleView(S.get('circles', c.id), uid);
    }
    async function joinCircle(uid, { circleId, email, code }) {
      const u = user(uid), c = S.get('circles', circleId) || fail(404, 'NO_CIRCLE', 'Circle not found');
      const ex = S.find('members', { circle_id: c.id, user_id: uid })[0];
      if (ex?.status === 'active') return circleView(c, uid);
      if (c.kind === 'society') {
        must(String(code || '') === c.code, 400, 'CODE', 'That invite code is not right — ask a member of your society');
      } else if (c.kind === 'women') {
        must(u.gender === 'female', 403, 'WOMEN_ONLY', 'This circle is for women members');
      } else {
        email = String(email || '').trim().toLowerCase();
        must(email.endsWith('@' + c.domain), 400, 'EMAIL', `Use your @${c.domain} office email`);
        const otp = randomDigits(6);
        const row = { circle_id: c.id, user_id: uid, status: 'pending', email, otp, otp_until: now() + 15 * MIN };
        ex ? S.update('members', ex.id, row) : S.insert('members', { id: id('mem'), ...row });
        await send(email, `Your Saath code to join ${c.name} is ${otp}. It expires in 15 minutes.`, 'email_otp');
        return { pending: true, circle: circleView(c, uid), ...(exposeOtp ? { devCode: otp } : {}) };
      }
      ex ? S.update('members', ex.id, { status: 'active', joined_at: now() }) : S.insert('members', { id: id('mem'), circle_id: c.id, user_id: uid, status: 'active', joined_at: now() });
      return circleView(S.get('circles', c.id), uid);
    }
    async function verifyCircle(uid, { circleId, code }) {
      user(uid);
      const m = S.find('members', { circle_id: circleId, user_id: uid })[0];
      must(m && m.status === 'pending', 400, 'NO_PENDING', 'Start by entering your office email');
      must(m.otp_until > now(), 400, 'OTP_EXPIRED', 'Code expired — enter your email again');
      must(String(code) === m.otp, 400, 'OTP_WRONG', 'Incorrect code');
      S.update('members', m.id, { status: 'active', joined_at: now(), otp: null, verified_email: m.email });
      return circleView(S.get('circles', circleId), uid);
    }
    async function leaveCircle(uid, circleId) {
      for (const m of S.find('members', { circle_id: circleId, user_id: uid })) S.update('members', m.id, { status: 'left' });
      return { ok: true };
    }
    async function listCircles(uid, { q } = {}) {
      q = String(q || '').toLowerCase().trim();
      const mine = uid ? memberships(uid) : [];
      const all = S.find('circles', {});
      const pick = all.filter(c => mine.includes(c.id) || (c.kind !== 'society' && (!q || c.name.toLowerCase().includes(q) || (c.domain || '').includes(q))) || (c.kind === 'society' && /^\d{6}$/.test(q) && c.code === q));
      return { circles: pick.map(c => circleView(c, uid)).sort((a, b) => b.mine - a.mine || b.members - a.members).slice(0, 30), leaderboard: (await leaderboard()).slice(0, 10) };
    }
    async function leaderboard() {
      const since = now() - 30 * DAY;
      const done = S.find('bookings', { status: 'completed' }, b => (b.completed_at || b.pickup_at) >= since);
      const rows = [];
      for (const c of S.find('circles', {})) {
        const mem = new Set(S.find('members', { circle_id: c.id, status: 'active' }).map(m => m.user_id));
        if (!mem.size) continue;
        let seats = 0, km = 0;
        for (const b of done) { const r = S.get('rides', b.ride_id); if (mem.has(b.rider_id) || (r && mem.has(r.driver_id))) { seats += b.seats; km += b.segment_km * b.seats; } }
        rows.push({ id: c.id, name: c.name, kind: c.kind, members: mem.size, seats, km: Math.round(km), co2Kg: Math.round(E.co2SavedG(km) / 100) / 10 });
      }
      return rows.sort((a, b) => b.co2Kg - a.co2Kg || b.members - a.members);
    }

    // ======================= search hooks =======================
    function visible(r, uid, m) {
      if (r.circle_only && r.circle_id && !(uid && memberships(uid).includes(r.circle_id))) return false;
      if (m && r.max_detour_km && (m.pickupDetourKm > r.max_detour_km || m.dropDetourKm > r.max_detour_km)) return false;
      return true;
    }
    function decorateRide(card, uid) {
      const r = S.get('rides', card.id);
      const c = r?.circle_id ? S.get('circles', r.circle_id) : null;
      return { ...card, sameCircles: uid ? sharedCircles(uid, card.driver.id) : [], circle: c ? { id: c.id, name: c.name, kind: c.kind, only: !!r.circle_only } : null,
        pickupNote: r?.pickup_note || '', autoAccept: r?.auto_accept_min ? { min: r.auto_accept_min } : null, maxDetourKm: r?.max_detour_km || null };
    }

    // ======================= rain, waterlogging, events =======================
    let wx = { v: { mmPerHr: 0, raining: false, source: 'none' }, exp: 0 };
    async function weatherNow() {
      if ((wx.exp > now() && P.weather?.name !== 'mock') || !P.weather) return wx.v;
      try { wx = { v: await P.weather.now(), exp: now() + 10 * MIN }; } catch { wx = { v: { mmPerHr: 0, raining: false, source: 'unavailable' }, exp: now() + 5 * MIN }; }
      return wx.v;
    }
    const rainFactor = mm => (mm >= 7.5 ? 1.45 : mm >= 2.5 ? 1.3 : mm >= 0.3 ? 1.12 : 1);
    function hotspotsNear(codes) {
      const H = ctx.hotspots || [];
      if (!H.length || codes.length < 2) return [];
      const ride = { origin: codes[0], via: codes.slice(1, -1), dest: codes[codes.length - 1] };
      return H.filter(h => E.distToRoute(ride, h.lat, h.lng) <= 0.8);
    }
    function eventsNear(codes, ts) {
      const pts = codes.map(c => E.BY_CODE[c]).filter(Boolean);
      return S.find('events', {}, e => e.starts_at - 2 * 36e5 <= ts && e.ends_at + 36e5 >= ts)
        .filter(e => pts.some(p => E.haversine(p, e) <= (e.radius_km || 2)) || (codes.length > 1 && E.distToRoute({ origin: codes[0], via: codes.slice(1, -1), dest: codes[codes.length - 1] }, e.lat, e.lng) <= (e.radius_km || 2)));
    }
    async function travelAlerts(from, to, via = [], ts = now()) {
      const codes = [from, ...(via || []), to], out = [];
      const w = Math.abs(ts - now()) < 3 * 36e5 ? await weatherNow() : { raining: false };
      if (w.raining) {
        out.push({ kind: 'rain', level: w.mmPerHr >= 7.5 ? 'heavy' : w.mmPerHr >= 2.5 ? 'moderate' : 'light', text: `Rain in Hyderabad (${w.mmPerHr} mm/h) — travel times include extra time.` });
        for (const h of hotspotsNear(codes).slice(0, 3)) out.push({ kind: 'flood', text: `${h.name} on this route often floods in heavy rain${h.sample ? ' (sample data)' : ''}.` });
      }
      for (const e of eventsNear(codes, ts)) out.push({ kind: 'event', text: `${e.name} ${hm(e.starts_at)}–${hm(e.ends_at)}: expect delays near ${e.place || 'the venue'}.` });
      return out;
    }
    async function adjustTraffic(v, from, to, via, ts) {
      let f = 1;
      if (Math.abs(ts - now()) < 3 * 36e5) { const w = await weatherNow(); f *= rainFactor(w.mmPerHr); }
      for (const e of eventsNear([from, ...(via || []), to], ts)) f *= e.factor || 1.25;
      if (f === 1) return v;
      const factor = Math.round(v.factor * f * 100) / 100;
      return { ...v, factor, durationMin: Math.round(v.freeMin * factor), level: E.trafficLevel(factor), adjusted: true };
    }
    async function addEvent(uid, { name, place, lat, lng, radiusKm, startsAt, endsAt, factor, adminKey }) {
      must(adminToken && adminKey === adminToken, 403, 'ADMIN', 'Admin only');
      lat = Number(lat); lng = Number(lng);
      must(String(name || '').trim() && Number.isFinite(lat) && Number.isFinite(lng), 400, 'EVENT', 'Name and location are required');
      const e = { id: id('evt'), name: String(name).slice(0, 80), place: String(place || '').slice(0, 80), lat, lng, radius_km: Number(radiusKm) || 2, starts_at: Number(startsAt), ends_at: Number(endsAt), factor: Math.min(2, Math.max(1, Number(factor) || 1.3)), created_at: now() };
      must(e.ends_at > e.starts_at, 400, 'TIME', 'End must be after start');
      S.insert('events', e); return e;
    }
    async function listEvents() { return S.find('events', {}, e => e.ends_at > now()).sort((a, b) => a.starts_at - b.starts_at); }
    async function weather() { return { ...(await weatherNow()), hotspots: (ctx.hotspots || []).length }; }

    // ======================= commute mode =======================
    async function setCommute(uid, b) {
      user(uid);
      const c = { home: place(b.home), office: place(b.office), leaveAt: b.leaveAt, returnAt: b.returnAt, days: cleanDays(b.days) };
      must(c.home !== c.office, 400, 'PLACE', 'Home and office must be different');
      must(isTime(c.leaveAt) && isTime(c.returnAt), 400, 'TIME', 'Choose when you usually leave');
      S.update('users', uid, { commute: c });
      return c;
    }
    function nextLeg(c, t = now()) {
      if (!c) return null;
      for (let d = 0; d < 8; d++) {
        const day = t + d * DAY, dow = new Date(day).getDay();
        if (!c.days.includes(dow)) continue;
        const go = at(day, c.leaveAt), back = at(day, c.returnAt);
        if (go + 75 * MIN > t) return { dir: 'to_office', from: c.home, to: c.office, at: go };
        if (back + 90 * MIN > t) return { dir: 'to_home', from: c.office, to: c.home, at: back };
      }
      return null;
    }
    async function commuteToday(uid) {
      const u = user(uid), c = u.commute;
      if (!c) return { commute: null };
      const leg = nextLeg(c);
      if (!leg) return { commute: c, leg: null };
      const res = await api.search(uid, { from: leg.from, to: leg.to, after: Math.max(now(), leg.at - 40 * MIN), windowHrs: 1.5 });
      const near = res.results.filter(r => Math.abs(r.pickupAt - leg.at) <= 45 * MIN).sort((a, b) => Math.abs(a.pickupAt - leg.at) - Math.abs(b.pickupAt - leg.at));
      const booked = S.find('bookings', { rider_id: uid }, b => ACTIVE.includes(b.status) && Math.abs(b.pickup_at - leg.at) <= 90 * MIN).map(bookingView)[0] || null;
      const subs = S.find('subs', { rider_id: uid, active: 1 });
      const plans = S.find('plans', { driver_id: uid, active: 1 });
      const plan = plans.find(p => p.origin === leg.from && p.dest === leg.to) || plans.find(p => E.corridor(p.origin, p.dest) === E.corridor(leg.from, leg.to)) || null;
      const planRide = plan ? S.find('rides', { driver_id: uid, plan_id: plan.id }, r => ['scheduled', 'ongoing'].includes(r.status) && Math.abs(r.depart_at - at(leg.at, plan.time)) < 3 * 36e5)[0] : null;
      return { commute: c, leg, booked, rides: near.slice(0, 3), metro: res.metro, combos: (res.combos || []).slice(0, 1), bus: res.bus, alerts: res.alerts || [],
        subscriptions: subs.length, drivePlan: plan ? planView(plan) : null, drivePublished: planRide ? rideCard(planRide) : null,
        demand: plan ? demandFor(plan) : null };
    }

    // ======================= recurring seats (rider) =======================
    async function subscribe(uid, { rideId, from, to, days }) {
      user(uid);
      const r = rideOr404(rideId);
      must(r.driver_id !== uid, 400, 'OWN_RIDE', 'You cannot subscribe to your own ride');
      must(E.match(r, from, to), 400, 'NO_MATCH', 'This ride does not pass your pickup and drop');
      const time = hm(r.depart_at), d = cleanDays(days || user(uid).commute?.days || [new Date(r.depart_at).getDay()]);
      const ex = S.find('subs', { rider_id: uid, driver_id: r.driver_id, from, to, active: 1 })[0];
      const sub = ex ? { ...ex, days: d, time } : { id: id('sub'), rider_id: uid, driver_id: r.driver_id, from, to, time, days: d, seats: 1, active: 1, created_at: now() };
      ex ? S.update('subs', ex.id, { days: d, time }) : S.insert('subs', sub);
      if (!S.find('bookings', { ride_id: r.id, rider_id: uid }, b => ACTIVE.includes(b.status)).length && r.seats_left > 0 && r.status === 'scheduled') {
        try { await api.createBooking(uid, { rideId: r.id, from, to, seats: 1 }); } catch { /* still subscribed for the next days */ }
      }
      return subView(S.get('subs', sub.id));
    }
    const subView = s => s && ({ id: s.id, driver: publicUser(S.get('users', s.driver_id)), from: s.from, to: s.to, time: s.time, days: s.days, active: !!s.active });
    async function mySubs(uid) { user(uid); return S.find('subs', { rider_id: uid, active: 1 }).map(subView); }
    async function unsubscribe(uid, subId) { const s = S.get('subs', subId); must(s && s.rider_id === uid, 404, 'NO_SUB', 'Not found'); S.update('subs', subId, { active: 0 }); return { ok: true }; }

    // ======================= drive plans (driver) =======================
    const planView = p => p && ({ id: p.id, vehicleId: p.vehicle_id, origin: p.origin, dest: p.dest, via: p.via || [], time: p.time, days: p.days, seats: p.seats, circleId: p.circle_id || null, circleOnly: !!p.circle_only,
      maxDetourKm: p.max_detour_km || null, autoAcceptMin: p.auto_accept_min ?? 4.5, womenOnly: !!p.women_only, notes: p.notes || '', pickupNote: p.pickup_note || '', autoPublish: !!p.auto_publish, subscribers: S.find('subs', { driver_id: p.driver_id, active: 1 }).length });
    async function savePlan(uid, b) {
      user(uid);
      const v = S.get('vehicles', b.vehicleId);
      must(v && v.user_id === uid, 400, 'VEHICLE', 'Choose your car');
      const via = (b.via || []).filter(c => E.BY_CODE[c]).slice(0, 4);
      const p = {
        driver_id: uid, vehicle_id: v.id, origin: place(b.origin), dest: place(b.dest), via, time: b.time, days: cleanDays(b.days),
        seats: Math.min(v.seats, Math.max(1, Number(b.seats) || 3)), circle_id: b.circleId || null, circle_only: b.circleOnly ? 1 : 0,
        max_detour_km: b.maxDetourKm ? Math.min(2.5, Math.max(0.3, Number(b.maxDetourKm))) : null,
        auto_accept_min: b.autoAcceptMin === null || b.autoAcceptMin === 'all' ? null : Math.min(5, Math.max(3, Number(b.autoAcceptMin ?? 4.5))),
        women_only: b.womenOnly ? 1 : 0, notes: String(b.notes || '').slice(0, 200), pickup_note: String(b.pickupNote || '').slice(0, 80), auto_publish: b.autoPublish ? 1 : 0, active: 1
      };
      must(p.origin !== p.dest, 400, 'ROUTE', 'Start and destination must differ');
      must(isTime(p.time), 400, 'TIME', 'Choose your usual departure time');
      if (p.circle_id) must(memberships(uid).includes(p.circle_id), 403, 'CIRCLE', 'You can only share with circles you belong to');
      const ex = b.id ? S.get('plans', b.id) : null;
      if (ex) { must(ex.driver_id === uid, 403, 'FORBIDDEN', 'Not your plan'); S.update('plans', ex.id, p); return planView(S.get('plans', ex.id)); }
      const row = { id: id('pln'), ...p, published: [], created_at: now() };
      S.insert('plans', row);
      return planView(row);
    }
    async function myPlans(uid) { user(uid); return S.find('plans', { driver_id: uid, active: 1 }).map(planView); }
    async function deletePlan(uid, planId) { const p = S.get('plans', planId); must(p && p.driver_id === uid, 404, 'NO_PLAN', 'Not found'); S.update('plans', planId, { active: 0 }); return { ok: true }; }
    function nextPlanDeparture(p, t = now()) {
      for (let d = 0; d < 8; d++) { const day = t + d * DAY; if (!p.days.includes(new Date(day).getDay())) continue; const dep = at(day, p.time); if (dep > t + 6 * MIN) return dep; }
      return null;
    }
    async function publishPlan(uid, planId, { departAt } = {}) {
      const p = S.get('plans', planId); must(p && p.driver_id === uid && p.active, 404, 'NO_PLAN', 'Not found');
      const dep = Number(departAt) || nextPlanDeparture(p);
      must(dep, 400, 'TIME', 'No upcoming day for this plan');
      const r = await api.createRide(uid, { vehicleId: p.vehicle_id, origin: p.origin, dest: p.dest, via: p.via, departAt: dep, seats: p.seats, womenOnly: !!p.women_only, notes: p.notes,
        circleId: p.circle_id, circleOnly: !!p.circle_only, maxDetourKm: p.max_detour_km, autoAcceptMin: p.auto_accept_min ?? 'all', pickupNote: p.pickup_note, planId: p.id });
      S.update('plans', p.id, { published: [...(p.published || []).slice(-20), new Date(dep).toDateString()] });
      return r;
    }

    // ======================= ride requests & demand alerts =======================
    async function requestRide(uid, { from, to, at: when, seats = 1 }) {
      user(uid); place(from); place(to); must(from !== to, 400, 'ROUTE', 'Choose where you are going');
      when = Number(when) || now();
      must(when > now() - 15 * MIN && when < now() + 7 * DAY, 400, 'TIME', 'Choose a time in the next week');
      const dup = S.find('requests', { rider_id: uid, from, to, status: 'open' }, q => Math.abs(q.at - when) < 60 * MIN)[0];
      if (dup) return requestView(dup);
      const q = { id: id('req'), rider_id: uid, from, to, at: when, seats: Math.min(4, Math.max(1, Number(seats) || 1)), status: 'open', created_at: now() };
      S.insert('requests', q);
      await nudgeDrivers(q);
      return requestView(q);
    }
    const requestView = q => q && ({ id: q.id, from: q.from, to: q.to, at: q.at, seats: q.seats, status: q.status, matchedRideId: q.ride_id || null });
    async function myRequests(uid) { user(uid); return S.find('requests', { rider_id: uid }, q => q.status === 'open' && q.at > now() - 30 * MIN).map(requestView); }
    async function cancelRequest(uid, reqId) { const q = S.get('requests', reqId); must(q && q.rider_id === uid, 404, 'NO_REQUEST', 'Not found'); S.update('requests', reqId, { status: 'cancelled' }); return { ok: true }; }
    function planPasses(p, from, to) { return E.match({ origin: p.origin, via: p.via || [], dest: p.dest }, from, to); }
    function demandFor(p) {
      const dep = nextPlanDeparture(p, now() - 30 * MIN) || now();
      const reqs = S.find('requests', { status: 'open' }, q => q.rider_id !== p.driver_id && Math.abs(q.at - dep) <= 75 * MIN && planPasses(p, q.from, q.to));
      return { departAt: dep, requests: reqs.length, riders: reqs.reduce((a, q) => a + q.seats, 0), corridor: `${nm(p.origin)} → ${nm(p.dest)}` };
    }
    async function nudgeDrivers(q) {
      const dayKey = new Date(q.at).toDateString();
      for (const p of S.find('plans', { active: 1 }, p => p.driver_id !== q.rider_id)) {
        const dep = nextPlanDeparture(p, q.at - 3 * 36e5);
        if (!dep || Math.abs(dep - q.at) > 75 * MIN || !planPasses(p, q.from, q.to)) continue;
        if (S.find('rides', { plan_id: p.id }, r => r.status === 'scheduled' && new Date(r.depart_at).toDateString() === dayKey).length) continue;
        const key = `${p.id}|${dayKey}`;
        if (S.find('nudges', { key }).length) continue;
        S.insert('nudges', { id: id('ndg'), key, created_at: now() });
        const d = demandFor(p), drv = S.get('users', p.driver_id);
        await send(drv.phone, `Saath: ${d.riders} rider${d.riders > 1 ? 's' : ''} want ${d.corridor} around ${hm(q.at)}. Publish your drive in one tap.`, 'demand');
      }
    }
    async function demandForDriver(uid) {
      user(uid);
      return S.find('plans', { driver_id: uid, active: 1 }).map(p => ({ planId: p.id, ...demandFor(p) }));
    }

    // ======================= booking hooks: approval, subscriptions, requests =======================
    function needsApproval(r, rider) {
      if (r.auto_accept_min == null) return false;
      const rt = ratingOf(rider);
      return rt == null || rt < r.auto_accept_min;
    }
    async function onRidePublished(r) {
      const dow = new Date(r.depart_at).getDay(), t = hm(r.depart_at);
      const mins = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
      for (const s of S.find('subs', { driver_id: r.driver_id, active: 1 }, s => s.days.includes(dow) && Math.abs(mins(s.time) - mins(t)) <= 45)) {
        const cur = S.get('rides', r.id); if (cur.seats_left < 1) break;
        if (!E.match(cur, s.from, s.to)) continue;
        try {
          const res = await api.createBooking(s.rider_id, { rideId: r.id, from: s.from, to: s.to, seats: 1, auto: true });
          await send(S.get('users', s.rider_id).phone, `Saath: booked your regular seat with ${first(S.get('users', r.driver_id).name)} — ${nm(s.from)} → ${nm(s.to)}, ${hm(res.booking.pickupAt)}.`, 'recurring');
        } catch { /* duplicate or full */ }
      }
      for (const q of S.find('requests', { status: 'open' }, q => Math.abs(q.at - r.depart_at) <= 90 * MIN && q.rider_id !== r.driver_id)) {
        if (!E.match(r, q.from, q.to)) continue;
        S.update('requests', q.id, { status: 'matched', ride_id: r.id });
        await send(S.get('users', q.rider_id).phone, `Saath: a car is now going ${nm(q.from)} → ${nm(q.to)} at ${hm(r.depart_at)} with ${first(S.get('users', r.driver_id).name)}. Open Saath to book.`, 'request_matched');
      }
    }
    async function decideRequest(uid, bookingId, { accept }) {
      const b = bookingOr404(bookingId), r = S.get('rides', b.ride_id);
      must(r.driver_id === uid, 403, 'FORBIDDEN', 'Not your ride');
      must(b.status === 'requested', 409, 'STATE', 'This request was already handled');
      const ru = S.get('users', b.rider_id), d = S.get('users', uid);
      if (accept === true || accept === 'true') {
        S.update('bookings', b.id, { status: 'confirmed', decided_at: now() });
        await send(ru.phone, `Saath: ${first(d.name)} accepted your seat — ${nm(b.pickup)} at ${hm(b.pickup_at)}.`, 'request_accepted');
      } else {
        S.tx(() => { S.update('bookings', b.id, { status: 'cancelled', cancelled_by: 'driver_declined', decided_at: now() }); S.update('rides', r.id, { seats_left: S.get('rides', r.id).seats_left + b.seats }); });
        await send(ru.phone, `Saath: ${first(d.name)} can't take this request. Open Saath — we've lined up other cars, Metro and bus for you.`, 'request_declined');
      }
      return bookingView(S.get('bookings', b.id));
    }

    // ======================= never stranded =======================
    async function backupFor(uid, bookingId) {
      const b = bookingOr404(bookingId);
      must(b.rider_id === uid, 403, 'FORBIDDEN', 'Not your booking');
      const after = Math.max(now(), b.pickup_at - 20 * MIN);
      const res = await api.search(uid, { from: b.pickup, to: b.drop, after, windowHrs: 2, seats: b.seats });
      const cars = res.results.filter(r => r.id !== b.ride_id).slice(0, 3);
      const mm = rail?.available ? rail.mmtsOption(b.pickup, b.drop, after) : null;
      return { from: b.pickup, to: b.drop, after, cars, combos: (res.combos || []).filter(c => c.ride.id !== b.ride_id).slice(0, 2), metro: res.metro, bus: res.bus, mmts: mm, alerts: res.alerts || [] };
    }
    async function onDriverCancelled(r) {
      for (const b of S.find('bookings', { ride_id: r.id }, b => b.status === 'cancelled' && b.cancelled_by === 'driver' && !b.stranded_notified)) {
        S.update('bookings', b.id, { stranded_notified: 1 });
        const opts = await backupFor(b.rider_id, b.id).catch(() => null);
        const best = opts?.cars[0] ? `${first(opts.cars[0].driver.name)} at ${hm(opts.cars[0].pickupAt)}` : opts?.metro ? `Metro from ${opts.metro.from.name}` : opts?.bus ? `bus ${opts.bus.routes[0]}` : null;
        await send(S.get('users', b.rider_id).phone, `Saath: your driver cancelled. ${best ? `Next best: ${best}. ` : ''}Open Saath for all options — you won't be stranded.`, 'stranded');
      }
    }

    // ======================= driver money: fuel covered =======================
    async function fuelCovered(uid, { month } = {}) {
      user(uid);
      const d = month ? new Date(month + '-01T00:00:00') : new Date(now());
      const m0 = new Date(d.getFullYear(), d.getMonth(), 1).getTime(), m1 = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
      const rides = S.find('rides', { driver_id: uid, status: 'completed' }, r => r.depart_at >= m0 && r.depart_at < m1);
      let km = 0, cost = 0, collected = 0, riders = 0;
      for (const r of rides) {
        const v = S.get('vehicles', r.vehicle_id);
        km += r.distance_km; cost += r.distance_km * (E.RUN_COST[v?.fuel] || E.RUN_COST.petrol);
        for (const b of S.find('bookings', { ride_id: r.id, status: 'completed' })) { collected += b.amount; riders += b.seats; }
      }
      return { month: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, drives: rides.length, riders, km: Math.round(km), runningCost: Math.round(cost), collected, pct: cost ? Math.round(collected / cost * 100) : 0 };
    }
    async function savings(uid, { month } = {}) {
      const u = user(uid);
      const d = month ? new Date(month + '-01T00:00:00') : new Date(now());
      const m0 = new Date(d.getFullYear(), d.getMonth(), 1).getTime(), m1 = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
      const bs = S.find('bookings', { rider_id: uid, status: 'completed' }, b => b.pickup_at >= m0 && b.pickup_at < m1);
      const km = bs.reduce((a, b) => a + b.segment_km, 0), paid = bs.reduce((a, b) => a + b.amount, 0);
      const ownCar = Math.round(km * E.RUN_COST.petrol);
      const drive = await fuelCovered(uid, { month });
      const co2 = E.co2SavedG(km) + E.co2SavedG(drive.km) * (drive.riders ? 1 : 0);
      return { name: first(u.name), month: drive.month, rides: bs.length, km: Math.round(km), paid, ownCarCost: ownCar, saved: Math.max(0, ownCar - paid), drive, co2Kg: Math.round(co2 / 100) / 10, carsOffRoad: bs.length + drive.riders };
    }

    // ======================= trip experience =======================
    function pickupPoint(b) { const m = meet(b.pickup); return m ? { lat: m.lat, lng: m.lng } : E.BY_CODE[b.pickup]; }
    async function onDriverLocation(r, lat, lng) {
      const v = S.get('vehicles', r.vehicle_id), d = S.get('users', r.driver_id);
      for (const b of S.find('bookings', { ride_id: r.id, status: 'confirmed' })) {
        const p = pickupPoint(b); if (!p) continue;
        const km = Math.round(E.haversine({ lat, lng }, p) * 1.3 * 10) / 10;
        const eta = Math.max(0, Math.round(km / 22 * E.trafficModel(r.origin, b.pickup, now()).factor * 60));
        const patch = { car_km: km, car_eta_min: eta, car_eta_at: now() };
        const ru = S.get('users', b.rider_id), m = meet(b.pickup);
        const where = m ? `${m.name}${m.entrance ? ', ' + m.entrance : ''}` : nm(b.pickup);
        if (km <= 0.25 && !b.arrived_alerted) { patch.arrived_alerted = 1; await send(ru.phone, `Saath: your car has arrived — ${v.color} ${v.model} ${v.plate}, ${first(d.name)}. ${where}.`, 'car_arrived'); }
        else if (eta <= 3 && !b.eta_alerted) { patch.eta_alerted = 1; await send(ru.phone, `Saath: ${first(d.name)} is about ${Math.max(1, eta)} min away — ${v.color} ${v.model} ${v.plate}. Meet at ${where}.`, 'car_near'); }
        S.update('bookings', b.id, patch);
      }
    }
    const TEMPLATES = ['at_pickup', 'late_2', 'coming', 'wait', 'cant_find', 'here_gate'];
    const TEMPLATE_TEXT = { at_pickup: "I'm at the pickup point", late_2: 'Running 2 min late', coming: 'On my way', wait: 'Please wait, coming', cant_find: "Can't find you — please call through Saath", here_gate: "I'm at the Metro entrance" };
    function participant(uid, b) { const r = S.get('rides', b.ride_id); must(b.rider_id === uid || r.driver_id === uid, 403, 'FORBIDDEN', 'Not your trip'); return r; }
    async function sendMessage(uid, bookingId, { text, template }) {
      const b = bookingOr404(bookingId), r = participant(uid, b);
      must(['requested', 'confirmed', 'boarded', 'completed'].includes(b.status), 409, 'STATE', 'Chat is closed for this booking');
      text = template ? TEMPLATE_TEXT[template] : String(text || '').trim();
      must(text && text.length <= 300, 400, 'TEXT', 'Write a short message');
      const recent = S.find('messages', { booking_id: b.id, from_id: uid }, m => m.at > now() - MIN).length;
      must(recent < 8, 429, 'RATE', 'Slow down a little');
      const msg = { id: id('msg'), booking_id: b.id, from_id: uid, text, template: template || null, at: now(), read: 0 };
      S.insert('messages', msg);
      const to = uid === b.rider_id ? S.get('users', r.driver_id) : S.get('users', b.rider_id);
      await send(to.phone, `Saath · ${first(S.get('users', uid).name)}: ${text}`, 'chat');
      return messagesFor(uid, b);
    }
    function messagesFor(uid, b) {
      return S.find('messages', { booking_id: b.id }).sort((x, y) => x.at - y.at).map(m => ({ id: m.id, mine: m.from_id === uid, text: m.text, template: m.template, at: m.at }));
    }
    async function listMessages(uid, bookingId) {
      const b = bookingOr404(bookingId); participant(uid, b);
      for (const m of S.find('messages', { booking_id: b.id, read: 0 }, m => m.from_id !== uid)) S.update('messages', m.id, { read: 1 });
      return { messages: messagesFor(uid, b), templates: TEMPLATES };
    }
    const unread = (uid, bookingId) => S.find('messages', { booking_id: bookingId, read: 0 }, m => m.from_id !== uid).length;
    async function callConnect(uid, bookingId) {
      const b = bookingOr404(bookingId), r = participant(uid, b);
      must(['confirmed', 'boarded', 'completed'].includes(b.status), 409, 'STATE', 'Calling opens once the booking is confirmed');
      must(now() > b.pickup_at - 90 * MIN && now() < (r.completed_at || b.pickup_at + 4 * 36e5) + 60 * MIN, 409, 'WINDOW', 'Calling opens 90 minutes before pickup and closes an hour after the trip');
      const me_ = S.get('users', uid), other = uid === b.rider_id ? S.get('users', r.driver_id) : S.get('users', b.rider_id);
      must(P.calls, 503, 'NO_CALLS', 'Calling is not available');
      const c = await P.calls.connect({ from: me_.phone, to: other.phone, ref: b.id });
      S.insert('calls', { id: id('cal'), booking_id: b.id, from_id: uid, session: c.sessionId || null, at: now() });
      return { mode: c.mode || 'bridge', proxyNumber: c.proxyNumber || null, otherName: first(other.name) };
    }
    async function onMyWay(uid, bookingId) {
      const b = bookingOr404(bookingId), r = participant(uid, b);
      if (uid === b.rider_id) { S.update('bookings', b.id, { rider_otw_at: now() }); await send(S.get('users', r.driver_id).phone, `Saath: ${first(S.get('users', uid).name)} is on the way to the pickup.`, 'on_my_way'); }
      return { ok: true };
    }
    async function driverLeaving(uid, rideId) {
      const r = rideOr404(rideId); must(r.driver_id === uid, 403, 'FORBIDDEN', 'Not your ride');
      S.update('rides', r.id, { leaving_at: now() });
      for (const b of S.find('bookings', { ride_id: r.id, status: 'confirmed' })) await send(S.get('users', b.rider_id).phone, `Saath: ${first(S.get('users', uid).name)} is leaving now. Pickup around ${hm(b.pickup_at)}.`, 'driver_leaving');
      return { ok: true };
    }
    async function onRideCompleted(r) {
      for (const b of S.find('bookings', { ride_id: r.id, status: 'completed' })) {
        const ru = S.get('users', b.rider_id), mode = ru.prefs?.reachedCheck || 'night';
        const dropAt = now(), h = new Date(dropAt).getHours();
        S.update('bookings', b.id, { completed_at: dropAt });
        if (mode === 'always' || (mode === 'night' && (h >= 21 || h < 6))) S.update('bookings', b.id, { home_check_due: dropAt + 20 * MIN });
      }
    }
    async function reachedHome(uid, bookingId) {
      const b = bookingOr404(bookingId); must(b.rider_id === uid, 403, 'FORBIDDEN', 'Not your booking');
      S.update('bookings', b.id, { home_ok_at: now() });
      return bookingView(S.get('bookings', b.id));
    }
    function bookingExtra(b, uid) {
      return {
        carEta: b.status === 'confirmed' && b.car_eta_at && now() - b.car_eta_at < 3 * MIN ? { min: b.car_eta_min, km: b.car_km } : null,
        homeCheck: b.home_check_due ? { due: b.home_check_due, ok: !!b.home_ok_at, alerted: !!b.home_alerted_at } : null,
        cancelledBy: b.cancelled_by || null, stranded: ['driver', 'driver_declined', 'request_expired'].includes(b.cancelled_by),
        requestExpires: b.status === 'requested' ? b.request_until : null, unread: uid ? unread(uid, b.id) : 0,
        subscribed: !!S.find('subs', { rider_id: b.rider_id, active: 1 }, s => s.driver_id === S.get('rides', b.ride_id)?.driver_id && s.from === b.pickup && s.to === b.drop).length
      };
    }

    // ======================= trains, flights, MMTS =======================
    const STATIONS = { SC: 'Secunderabad', KCG: 'Kacheguda', HYB: 'Nampally (Hyderabad)', LGP: 'Lingampally' };
    async function trainPickup(uid, { trainNo, station, to }) {
      must(/^\d{5}$/.test(String(trainNo || '')), 400, 'TRAIN', 'Enter the 5-digit train number');
      must(STATIONS[station], 400, 'STATION', 'Choose Secunderabad, Kacheguda, Nampally or Lingampally');
      must(P.trains, 503, 'NO_TRAINS', 'Train status is not available');
      const st = await P.trains.status({ trainNo, station });
      const ready = (st.expected || st.scheduled) + 15 * MIN;
      const out = { train: st, station, stationName: STATIONS[station], readyAt: ready };
      if (to) { place(to); const res = await api.search(uid, { from: station, to, after: ready, windowHrs: 2 }); Object.assign(out, { to, rides: res.results.slice(0, 4), metro: res.metro, bus: res.bus, combos: (res.combos || []).slice(0, 2), mmts: rail?.available ? rail.mmtsOption(station, to, ready) : null }); }
      return out;
    }
    async function airportTrip(uid, { direction, place: p, flightAt, flightNo, intl }) {
      place(p); must(['to', 'from'].includes(direction), 400, 'DIRECTION', 'Going to or coming from the airport?');
      let t = Number(flightAt) || null, status = null;
      if (flightNo && P.flights) { try { status = await P.flights.status({ flightNo: String(flightNo).toUpperCase().replace(/\s+/g, ''), at: t }); t = status.expected || status.scheduled || t; } catch { status = null; } }
      must(t && t > now() - 2 * 36e5, 400, 'TIME', 'Enter your flight time');
      const buffer = (intl === true || intl === 'true') ? 180 : 120;
      if (direction === 'to') {
        const arriveBy = t - buffer * MIN;
        const res = await api.search(uid, { from: p, to: 'RGI', after: Math.max(now(), arriveBy - 3 * 36e5), windowHrs: 3 });
        const ok = res.results.filter(r => r.dropAt <= arriveBy).sort((a, b) => b.dropAt - a.dropAt);
        return { direction, flight: status, flightAt: t, arriveBy, bufferMin: buffer, rides: ok.slice(0, 4), tooLate: res.results.filter(r => r.dropAt > arriveBy).length, bus: res.bus };
      }
      const readyAt = t + ((intl === true || intl === 'true') ? 60 : 30) * MIN;
      const res = await api.search(uid, { from: 'RGI', to: p, after: readyAt, windowHrs: 2.5 });
      return { direction, flight: status, flightAt: t, readyAt, rides: res.results.slice(0, 4), bus: res.bus };
    }

    // ======================= WhatsApp booking =======================
    const WA = {
      en: { help: 'Hi! Send where you are going, e.g. "KPHB to Hitec 9am". Reply "trips" for your bookings or "cancel" to cancel the next one.', none: 'No cars on that route around then yet. I have noted your request and will message you when one is published.', pick: 'Reply 1, 2 or 3 to book:', booked: 'Booked ✅', code: 'Boarding code', pay: 'Pay the driver in cash or UPI at the end', notrips: 'You have no upcoming trips.', cancelled: 'Cancelled your seat.', which: 'Where are you going? e.g. "Ameerpet to Hitec 6pm"', metro: 'Or Metro', bus: 'Or TGSRTC bus', track: 'Track and share' },
      te: { help: 'నమస్కారం! మీరు ఎక్కడికి వెళ్తున్నారో పంపండి, ఉదా. "కూకట్‌పల్లి నుండి హైటెక్ సిటీ ఉదయం 9". బుకింగ్స్ కోసం "trips", రద్దు చేయడానికి "cancel" పంపండి.', none: 'ఆ సమయంలో ఈ మార్గంలో కార్లు ఇంకా లేవు. మీ అభ్యర్థన నమోదు చేశాం — కారు వచ్చినప్పుడు తెలియజేస్తాం.', pick: 'బుక్ చేయడానికి 1, 2 లేదా 3 పంపండి:', booked: 'బుక్ అయింది ✅', code: 'బోర్డింగ్ కోడ్', pay: 'ప్రయాణం చివర డ్రైవర్‌కు నగదు లేదా UPI ద్వారా చెల్లించండి', notrips: 'మీకు రాబోయే ప్రయాణాలు లేవు.', cancelled: 'మీ సీటు రద్దు చేయబడింది.', which: 'మీరు ఎక్కడికి వెళ్తున్నారు? ఉదా. "అమీర్‌పేట్ నుండి హైటెక్ సిటీ సాయంత్రం 6"', metro: 'లేదా మెట్రో', bus: 'లేదా TGSRTC బస్సు', track: 'ట్రాక్ చేసి షేర్ చేయండి' },
      hi: { help: 'नमस्ते! बताइए कहाँ जाना है, जैसे "अमीरपेट से हाईटेक सिटी सुबह 9 बजे"। अपनी बुकिंग के लिए "trips" और रद्द करने के लिए "cancel" भेजें।', none: 'उस समय इस रास्ते पर अभी कोई कार नहीं है। आपका अनुरोध दर्ज कर लिया है — कार मिलते ही बताएँगे।', pick: 'बुक करने के लिए 1, 2 या 3 भेजें:', booked: 'बुक हो गया ✅', code: 'बोर्डिंग कोड', pay: 'यात्रा के अंत में ड्राइवर को नकद या UPI से भुगतान करें', notrips: 'आपकी कोई आने वाली यात्रा नहीं है।', cancelled: 'आपकी सीट रद्द कर दी गई।', which: 'कहाँ जाना है? जैसे "अमीरपेट से हाईटेक सिटी शाम 6 बजे"', metro: 'या मेट्रो', bus: 'या TGSRTC बस', track: 'ट्रैक और शेयर करें' },
      ur: { help: 'السلام علیکم! بتائیں کہاں جانا ہے، جیسے "امیر پیٹ سے ہائی ٹیک سٹی صبح 9 بجے"۔ بکنگ کے لیے "trips" اور منسوخی کے لیے "cancel" بھیجیں۔', none: 'اس وقت اس راستے پر ابھی کوئی کار نہیں۔ آپ کی درخواست درج ہو گئی ہے — کار ملتے ہی بتائیں گے۔', pick: 'بک کرنے کے لیے 1، 2 یا 3 بھیجیں:', booked: 'بک ہو گیا ✅', code: 'بورڈنگ کوڈ', pay: 'سفر کے آخر میں ڈرائیور کو نقد یا UPI سے ادائیگی کریں', notrips: 'آپ کا کوئی آنے والا سفر نہیں۔', cancelled: 'آپ کی سیٹ منسوخ کر دی گئی۔', which: 'کہاں جانا ہے؟ جیسے "امیر پیٹ سے ہائی ٹیک سٹی شام 6 بجے"', metro: 'یا میٹرو', bus: 'یا TGSRTC بس', track: 'ٹریک اور شیئر کریں' }
    };
    async function whatsappInbound({ from, text }) {
      const phone = String(from || '').replace(/\D/g, '').slice(-10);
      must(/^[6-9]\d{9}$/.test(phone), 400, 'PHONE', 'Unknown sender');
      text = String(text || '').slice(0, 300);
      let sess = S.get('wa', phone);
      if (!sess) { sess = { id: phone, lang: 'en', options: [], updated_at: now() }; S.insert('wa', sess); }
      // The WhatsApp number is itself verified by WhatsApp: create the member on first use.
      let u = S.find('users', { phone })[0];
      if (!u) { u = { id: id('usr'), phone, name: 'Saath member', verified: 1, created_at: now(), rating_sum: 0, rating_count: 0, trips: 0, co2_g: 0, km_shared: 0, gender: null, email: null, via: 'whatsapp' }; S.insert('users', u); }
      const detected = NLU.detectLang(text); const lang = /^[\d\s]+$/.test(text) || /^[a-z\s]{1,10}$/i.test(text.trim()) && sess.lang !== 'en' ? sess.lang : detected;
      const L = WA[lang] || WA.en;
      const c = u.commute || {};
      const p = NLU.parse(text, { places: E.LOCALITIES, now: now(), home: c.home, office: c.office });
      const reply = async msg => { S.update('wa', phone, { lang, updated_at: now() }); await send(phone, msg, 'whatsapp'); return { reply: msg, lang }; };
      if (p.intent === 'help') return reply(L.help);
      if (p.intent === 'trips' || p.intent === 'cancel') {
        const up = S.find('bookings', { rider_id: u.id }, b => ACTIVE.includes(b.status)).sort((a, b) => a.pickup_at - b.pickup_at);
        if (!up.length) return reply(L.notrips);
        if (p.intent === 'cancel') { const b = up[(p.choice || 1) - 1] || up[0]; await api.cancelBooking(u.id, b.id); return reply(`${L.cancelled} ${nm(b.pickup)} → ${nm(b.drop)}, ${hm(b.pickup_at)}`); }
        return reply(up.map((b, i) => `${i + 1}. ${nm(b.pickup)} → ${nm(b.drop)} · ${hm(b.pickup_at)} · ${first(S.get('users', S.get('rides', b.ride_id).driver_id).name)} · ${L.code} ${b.otp}`).join('\n'));
      }
      if (p.intent === 'choose') {
        const o = (sess.options || [])[p.choice - 1];
        if (!o) return reply(L.which);
        const res = await api.createBooking(u.id, { rideId: o.rideId, from: o.from, to: o.to, seats: o.seats || 1 });
        const b = res.booking, r = b.ride, m = b.meetPickup;
        S.update('wa', phone, { options: [] });
        return reply(`${L.booked} ${first(r.driver.name)} · ${r.vehicle.color} ${r.vehicle.model} ${r.vehicle.plate}\n${hm(b.pickupAt)} · ${m ? m.name + (m.entrance ? ', ' + m.entrance : '') : nm(b.pickup)} → ${nm(b.drop)}\n${L.code}: ${b.otp}\n₹${Math.round(b.amount / 100)} — ${L.pay}${b.shareToken ? `\n${L.track}: ${shareUrl(b.shareToken)}` : ''}`);
      }
      if (!p.from || !p.to) return reply(L.which);
      const when = p.at || now();
      const res = await api.search(u.id, { from: p.from, to: p.to, after: Math.max(now(), when - 20 * MIN), windowHrs: 2, seats: p.seats });
      const top = res.results.sort((a, b) => Math.abs(a.pickupAt - when) - Math.abs(b.pickupAt - when)).slice(0, 3);
      if (!top.length) {
        await requestRide(u.id, { from: p.from, to: p.to, at: when, seats: p.seats }).catch(() => null);
        const alt = res.metro ? `\n${L.metro}: ${res.metro.from.name} → ${res.metro.to.name}, ~${res.metro.totalMin} min, ₹${res.metro.fare ?? ''}` : res.bus ? `\n${L.bus} ${res.bus.routes.slice(0, 2).join(', ')}, ~${res.bus.minutes} min` : '';
        return reply(L.none + alt);
      }
      S.update('wa', phone, { options: top.map(r => ({ rideId: r.id, from: p.from, to: p.to, seats: p.seats })) });
      const lines = top.map((r, i) => `${i + 1}. ${hm(r.pickupAt)} · ${first(r.driver.name)} ${r.driver.rating ? '★' + r.driver.rating : ''} · ${r.vehicle.model} · ₹${Math.round(r.quote.total * p.seats / 100)}`);
      const alt = res.metro ? `\n${L.metro}: ${res.metro.from.name} → ${res.metro.to.name}, ~${res.metro.totalMin} min` : '';
      return reply(`${nm(p.from)} → ${nm(p.to)}\n${lines.join('\n')}\n${L.pick}${alt}`);
    }

    // ======================= background tick (every minute) =======================
    async function tick() {
      const t = now();
      // seat requests not answered in time
      for (const b of S.find('bookings', { status: 'requested' }, b => b.request_until && b.request_until < t)) {
        const r = S.get('rides', b.ride_id);
        S.tx(() => { S.update('bookings', b.id, { status: 'cancelled', cancelled_by: 'request_expired' }); S.update('rides', r.id, { seats_left: S.get('rides', r.id).seats_left + b.seats }); });
        await send(S.get('users', b.rider_id).phone, 'Saath: the driver did not respond in time. Open Saath — other cars, Metro and bus are lined up for you.', 'request_expired');
      }
      // 15-minute pickup reminders
      for (const b of S.find('bookings', { status: 'confirmed' }, b => !b.reminded_at && b.pickup_at - t <= 15 * MIN && b.pickup_at > t)) {
        S.update('bookings', b.id, { reminded_at: t });
        const r = S.get('rides', b.ride_id), d = S.get('users', r.driver_id), v = S.get('vehicles', r.vehicle_id), m = meet(b.pickup);
        await send(S.get('users', b.rider_id).phone, `Saath: pickup in ${Math.max(1, Math.round((b.pickup_at - t) / MIN))} min at ${m ? m.name + (m.entrance ? ', ' + m.entrance : '') : nm(b.pickup)} — ${v.color} ${v.model} ${v.plate} (${first(d.name)}).`, 'reminder');
        await send(d.phone, `Saath: ${first(S.get('users', b.rider_id).name)} is waiting at ${m ? m.name : nm(b.pickup)} around ${hm(b.pickup_at)}.`, 'reminder');
      }
      // reached-home checks that were not confirmed
      for (const b of S.find('bookings', { status: 'completed' }, b => b.home_check_due && b.home_check_due < t && !b.home_ok_at && !b.home_alerted_at)) {
        S.update('bookings', b.id, { home_alerted_at: t });
        const ru = S.get('users', b.rider_id), r = S.get('rides', b.ride_id), v = S.get('vehicles', r.vehicle_id), d = S.get('users', r.driver_id);
        const text = `Saath check-in: ${first(ru.name)} has not confirmed reaching home after a late Saath trip (${nm(b.pickup)} → ${nm(b.drop)}, dropped ${hm(b.completed_at)}, car ${v.plate}, driver ${d.name}). Please call them. Trip: ${shareUrl(b.share_token)}`;
        for (const c of contactsOf(ru)) await send(c.phone, text, 'reached_home');
        await send('SAFETY_DESK', text, 'reached_home');
      }
      // auto-publish drive plans for the next 20 hours
      for (const p of S.find('plans', { active: 1, auto_publish: 1 })) {
        const dep = nextPlanDeparture(p, t);
        if (!dep || dep - t > 20 * 36e5 || (p.published || []).includes(new Date(dep).toDateString())) continue;
        try { await publishPlan(p.driver_id, p.id, { departAt: dep }); } catch (e) { S.update('plans', p.id, { published: [...(p.published || []), new Date(dep).toDateString()], last_error: e.message }); }
      }
    }

    return {
      hooks: { userExtra, visible, decorateRide, needsApproval, onRidePublished, onDriverCancelled, onDriverLocation, onRideCompleted, bookingExtra, adjustTraffic, travelAlerts, cleanPrefs, memberships, tick },
      api: {
        setCommute, commuteToday, subscribe, mySubs, unsubscribe, savePlan, myPlans, deletePlan, publishPlan,
        createCircle, joinCircle, verifyCircle, leaveCircle, listCircles, leaderboard,
        requestRide, myRequests, cancelRequest, demandForDriver, decideRequest, backupFor,
        fuelCovered, savings, sendMessage, listMessages, callConnect, onMyWay, driverLeaving, reachedHome,
        travelAlerts, weather, addEvent, listEvents, trainPickup, airportTrip, whatsappInbound, reliability: async (uid, who) => reliability(who || uid), tick
      }
    };
  }

  return { createExtras };
});
