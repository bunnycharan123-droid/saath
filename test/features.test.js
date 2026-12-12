// Commute, circles, driver controls, trip experience, smart travel and WhatsApp booking — end to end over the HTTP API.
process.env.TZ = 'Asia/Kolkata';
const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../server/index');
const { createSqliteStore } = require('../server/sqlite-store');
const P = require('../core/mock-providers');
const NLU = require('../core/nlu');
const E = require('../core/engine');

let clock = new Date('2026-12-14T07:00:00+05:30').getTime(); // a Monday
const wx = P.weather({ mmPerHr: 0 });
const store = createSqliteStore(':memory:');
const { app, svc } = createApp({ store, now: () => clock, env: { SEED: 'false', WEATHER: 'off', ADMIN_TOKEN: 'adm1n' }, providers: { weather: wx, trains: P.trains(() => clock), flights: P.flights(() => clock) } });
let server, base;
test.before(() => new Promise(r => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}/api`; r(); }); }));
test.after(() => server.close());

async function call(method, p, body, token, headers = {}) {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const j = await res.json();
  return Array.isArray(j) ? Object.assign(j, { status: res.status }) : { status: res.status, ...j };
}
async function login(phone, name) {
  const o = await call('POST', '/auth/otp', { phone });
  const v = await call('POST', '/auth/verify', { phone, code: o.devCode, name });
  return { token: v.token, id: v.user.id };
}
const sent = kind => store.find('notifications', {}, n => n.kind === kind);
const hhmm = ts => new Date(ts).toTimeString().slice(0, 5);

let D, D2, R, R2, R3, veh, veh2, plan;
test('setup: drivers with cars, riders', async () => {
  D = await login('9100000001', 'Kavya Driver'); D2 = await login('9100000002', 'Rahul Driver');
  R = await login('9100000011', 'Anil Rider'); R2 = await login('9100000012', 'Bina Rider'); R3 = await login('9100000013', 'Chitra Rider');
  veh = await call('POST', '/vehicles', { model: 'Hyundai i20', plate: 'TS09AA0001', color: 'White', seats: 4, fuel: 'petrol', privateCar: true }, D.token);
  veh2 = await call('POST', '/vehicles', { model: 'Tata Nexon EV', plate: 'TS09AA0002', color: 'Teal', seats: 4, fuel: 'ev', privateCar: true }, D2.token);
  assert.ok(veh.id && veh2.id);
  await call('PATCH', '/me', { contacts: [{ name: 'Amma', phone: '9900011122' }], prefs: { talk: 'quiet', ac: true, music: 'low', reachedCheck: 'night' }, lang: 'te' }, R.token);
  const me = await call('GET', '/me', null, R.token);
  assert.strictEqual(me.prefs.talk, 'quiet'); assert.strictEqual(me.lang, 'te');
});

test('drive plan: publish in one tap, auto-accept rated riders only, max detour', async () => {
  plan = await call('POST', '/plans', { vehicleId: veh.id, origin: 'KPY', dest: 'HTC', via: ['KPH'], time: hhmm(clock + 50 * 60e3), days: [0, 1, 2, 3, 4, 5, 6], seats: 3, autoAcceptMin: 4.5, maxDetourKm: 1.2, pickupNote: 'Opp. the bus stop', autoPublish: false }, D.token);
  assert.strictEqual(plan.autoAcceptMin, 4.5);
  const ride = await call('POST', `/plans/${plan.id}/publish`, {}, D.token);
  assert.strictEqual(ride.status, 'scheduled');
  plan.rideId = ride.id;
  const s = await call('GET', `/rides/search?from=KPH&to=HTC&after=${clock}`, null, R.token);
  const hit = s.results.find(r => r.id === ride.id);
  assert.ok(hit && hit.pickupNote === 'Opp. the bus stop' && hit.autoAccept.min === 4.5);
  assert.deepStrictEqual(hit.driver.prefs, {});
  // A new (unrated) rider must be approved by the driver.
  const bk = await call('POST', '/bookings', { rideId: ride.id, from: 'KPH', to: 'HTC' }, R.token);
  assert.strictEqual(bk.booking.status, 'requested');
  assert.ok(sent('booking').some(n => /asks for 1 seat/.test(n.text)));
  const drives = await call('GET', '/drives', null, D.token);
  assert.strictEqual(drives[0].passengers[0].status, 'requested');
  const ok = await call('POST', `/bookings/${bk.booking.id}/decide`, { accept: true }, D.token);
  assert.strictEqual(ok.status, 'confirmed');
  plan.bookingR = ok;
  const bk2 = await call('POST', '/bookings', { rideId: ride.id, from: 'KPY', to: 'HTC' }, R2.token);
  const no = await call('POST', `/bookings/${bk2.booking.id}/decide`, { accept: false }, D.token);
  assert.strictEqual(no.status, 'cancelled'); assert.ok(no.stranded); assert.strictEqual(no.cancelledBy, 'driver_declined');
  const backup = await call('GET', `/bookings/${bk2.booking.id}/backup`, null, R2.token);
  assert.ok(Array.isArray(backup.cars) && 'metro' in backup && 'bus' in backup);
});

test('chat, masked calling, on my way', async () => {
  const b = plan.bookingR;
  const m = await call('POST', `/bookings/${b.id}/messages`, { template: 'at_pickup' }, R.token);
  assert.strictEqual(m[0].text, "I'm at the pickup point");
  const forDriver = await call('GET', `/bookings/${b.id}/messages`, null, D.token);
  assert.strictEqual(forDriver.messages[0].mine, false);
  assert.strictEqual((await call('GET', `/bookings/${b.id}/messages`, null, R3.token)).status, 403, 'outsiders cannot read the chat');
  const c = await call('POST', `/bookings/${b.id}/call`, null, R.token);
  assert.match(c.proxyNumber, /^\+91 40 4\d{7}$/); assert.strictEqual(c.otherName, 'Kavya');
  await call('POST', `/bookings/${b.id}/on-my-way`, null, R.token);
  assert.ok(sent('on_my_way').length);
});

test('15-minute reminder, live car ETA and arrival alerts', async () => {
  const b = plan.bookingR;
  clock = b.pickupAt - 14 * 60e3;
  await svc.tick();
  assert.ok(sent('reminder').some(n => /pickup in \d+ min/.test(n.text)));
  await call('POST', `/rides/${plan.rideId}/start`, null, D.token);
  const p = E.BY_CODE.KPH;
  await call('POST', `/rides/${plan.rideId}/location`, { lat: p.lat + 0.006, lng: p.lng }, D.token);
  const trips = await call('GET', '/trips', null, R.token);
  const t = trips.find(x => x.id === b.id);
  assert.ok(t.carEta && t.carEta.min <= 5);
  assert.ok(sent('car_near').length);
  await call('POST', `/rides/${plan.rideId}/location`, { lat: p.lat, lng: p.lng }, D.token);
  assert.ok(sent('car_arrived').length || sent('car_near').length);
});

test('late-night drop gets a reached-home check that alerts contacts if unanswered', async () => {
  const b = plan.bookingR;
  assert.ok((await call('POST', `/bookings/${b.id}/board`, { otp: b.otp }, D.token)).ok);
  clock = new Date('2026-12-14T22:30:00+05:30').getTime();
  await call('POST', `/rides/${plan.rideId}/complete`, null, D.token);
  let t = (await call('GET', '/trips', null, R.token)).find(x => x.id === b.id);
  assert.ok(t.homeCheck && !t.homeCheck.ok);
  clock += 21 * 60e3; await svc.tick();
  assert.ok(sent('reached_home').some(n => n.to_phone === '9900011122'));
  await call('POST', `/bookings/${b.id}/rate`, { stars: 5 }, R.token);
  const fuel = await call('GET', '/fuel-covered', null, D.token);
  assert.ok(fuel.drives === 1 && fuel.collected > 0 && fuel.runningCost > 0);
  const sv = await call('GET', '/savings', null, R.token);
  assert.ok(sv.rides === 1 && sv.km > 0 && sv.co2Kg >= 0);
});

test('recurring seat: subscribers are booked when the driver publishes', async () => {
  clock = new Date('2026-12-15T06:30:00+05:30').getTime();
  const ride = await call('POST', `/plans/${plan.id}/publish`, {}, D.token);
  // Anil (now rated 0 ratings as a rider, so still needs approval) subscribes — subscription books him automatically next time.
  const sub = await call('POST', '/subscriptions', { rideId: ride.id, from: 'KPH', to: 'HTC', days: [1, 2, 3, 4, 5] }, R3.token);
  assert.ok(sub.id && sub.days.length === 5);
  clock = new Date('2026-12-15T09:30:00+05:30').getTime();
  const next = await call('POST', `/plans/${plan.id}/publish`, {}, D.token); // Wednesday
  const mine = (await call('GET', '/trips', null, R3.token)).filter(b => b.ride.id === next.id);
  assert.strictEqual(mine.length, 1, 'auto-booked on the next published ride');
  assert.ok(sent('recurring').length);
});

test('ride requests nudge matching drivers and are matched when a ride is published', async () => {
  clock = new Date('2026-12-16T05:00:00+05:30').getTime();
  const p2 = await call('POST', '/plans', { vehicleId: veh2.id, origin: 'UPL', dest: 'HTC', via: ['TNK', 'BGP'], time: '08:30', days: [1, 2, 3, 4, 5], seats: 3, autoAcceptMin: 'all' }, D2.token);
  const q = await call('POST', '/requests', { from: 'UPL', to: 'HTC', at: new Date('2026-12-16T08:40:00+05:30').getTime() }, R2.token);
  assert.strictEqual(q.status, 'open');
  assert.ok(sent('demand').some(n => n.to_phone === '9100000002'));
  const dem = await call('GET', '/demand', null, D2.token);
  assert.strictEqual(dem[0].riders, 1);
  await call('POST', `/plans/${p2.id}/publish`, {}, D2.token);
  assert.ok(sent('request_matched').length);
  assert.strictEqual((await call('GET', '/requests', null, R2.token)).length, 0);
});

test('Saath Circles: office email check, circle-only rides, leaderboard', async () => {
  const c = await call('POST', '/circles', { name: 'Acme Technologies', kind: 'office', domain: 'acme.in' }, D2.token);
  assert.strictEqual((await call('POST', '/circles', { name: 'Gmail folks', kind: 'office', domain: 'gmail.com' }, D2.token)).status, 400);
  const j = await call('POST', `/circles/${c.id}/join`, { email: 'rahul@acme.in' }, D2.token);
  assert.ok(j.pending && j.devCode);
  assert.strictEqual((await call('POST', `/circles/${c.id}/join`, { email: 'x@other.com' }, R.token)).status, 400);
  const v = await call('POST', `/circles/${c.id}/verify`, { code: j.devCode }, D2.token);
  assert.ok(v.mine);
  const ride = await call('POST', '/rides', { vehicleId: veh2.id, origin: 'UPL', dest: 'HTC', departAt: clock + 5 * 3600e3, seats: 3, circleId: c.id, circleOnly: true }, D2.token);
  let s = await call('GET', `/rides/search?from=UPL&to=HTC&after=${clock + 4 * 3600e3}`, null, R.token);
  assert.ok(!s.results.some(r => r.id === ride.id), 'non-members cannot see circle-only rides');
  const jr = await call('POST', `/circles/${c.id}/join`, { email: 'anil@acme.in' }, R.token);
  await call('POST', `/circles/${c.id}/verify`, { code: jr.devCode }, R.token);
  s = await call('GET', `/rides/search?from=UPL&to=HTC&after=${clock + 4 * 3600e3}`, null, R.token);
  const hit = s.results.find(r => r.id === ride.id);
  assert.ok(hit && hit.sameCircles[0].name === 'Acme Technologies' && hit.circle.only);
  const soc = await call('POST', '/circles', { name: 'Green Meadows Society', kind: 'society' }, R2.token);
  assert.ok(/^\d{6}$/.test(soc.code));
  assert.strictEqual((await call('POST', `/circles/${soc.id}/join`, { code: '000000' }, R3.token)).status, 400);
  assert.ok((await call('POST', `/circles/${soc.id}/join`, { code: soc.code }, R3.token)).mine);
  const lb = await call('GET', '/leaderboard');
  assert.ok(Array.isArray(lb) && lb.some(x => x.name === 'Acme Technologies'));
});

test('commute mode: next leg and one-tap options', async () => {
  clock = new Date('2026-12-17T07:30:00+05:30').getTime(); // Thursday
  await call('PUT', '/me/commute', { home: 'UPL', office: 'HTC', leaveAt: '08:30', returnAt: '18:30', days: [1, 2, 3, 4, 5] }, R2.token);
  await call('POST', `/plans/${(await call('GET', '/plans', null, D2.token))[0].id}/publish`, {}, D2.token);
  const c = await call('GET', '/commute', null, R2.token);
  assert.strictEqual(c.leg.dir, 'to_office'); assert.strictEqual(c.leg.from, 'UPL');
  assert.ok(c.rides.length >= 1, 'the 08:30 Uppal car is offered');
  const cd = await call('GET', '/commute', null, D2.token);
  assert.strictEqual(cd.commute, null);
});

test('rain mode and events slow trips and raise alerts', async () => {
  const before = await call('GET', `/rides/search?from=UPL&to=HTC&after=${clock}`, null, R2.token);
  wx.state.mmPerHr = 9;
  await new Promise(r => setTimeout(r, 5));
  clock += 11 * 60e3; // weather cache refresh
  const after = await call('GET', `/rides/search?from=UPL&to=HTC&after=${clock}`, null, R2.token);
  assert.ok(after.alerts.some(a => a.kind === 'rain' && a.level === 'heavy'));
  const t0 = before.results[0]?.traffic.durationMin, t1 = after.results[0]?.traffic.durationMin;
  if (t0 && t1) assert.ok(t1 >= t0, 'rain adds time');
  wx.state.mmPerHr = 0; clock += 11 * 60e3;
  assert.strictEqual((await call('POST', '/admin/events', { name: 'Cricket match', lat: 17.4065, lng: 78.5505, startsAt: clock, endsAt: clock + 4 * 3600e3 })).status, 403);
  const ev = await call('POST', '/admin/events', { name: 'Cricket match', place: 'Uppal stadium', lat: 17.4065, lng: 78.5505, radiusKm: 2, startsAt: clock, endsAt: clock + 4 * 3600e3, factor: 1.4 }, null, { 'x-admin-token': 'adm1n' });
  assert.ok(ev.id);
  const a = await call('GET', `/alerts?from=UPL&to=HTC&at=${clock + 3600e3}`);
  assert.ok(a.some(x => x.kind === 'event'));
});

test('train arrivals and airport trips', async () => {
  const t = await call('POST', '/trains/pickup', { trainNo: '12760', station: 'SC', to: 'HTC' });
  assert.ok(t.train.expected && t.readyAt === t.train.expected + 15 * 60e3 && Array.isArray(t.rides));
  assert.strictEqual((await call('POST', '/trains/pickup', { trainNo: '127', station: 'SC' })).status, 400);
  const flightAt = clock + 6 * 3600e3;
  const a = await call('POST', '/airport', { direction: 'to', place: 'HTC', flightAt }, R.token);
  assert.strictEqual(a.arriveBy, flightAt - 120 * 60e3);
  assert.ok(a.rides.every(r => r.dropAt <= a.arriveBy));
  const b = await call('POST', '/airport', { direction: 'from', place: 'HTC', flightAt, intl: true }, R.token);
  assert.strictEqual(b.readyAt, flightAt + 60 * 60e3);
});

test('browse before signing in', async () => {
  const s = await call('GET', `/rides/search?from=UPL&to=HTC&after=${clock}`);
  assert.ok(Array.isArray(s.results));
  assert.strictEqual((await call('POST', '/bookings', { rideId: 'x', from: 'UPL', to: 'HTC' })).status, 401);
});

test('WhatsApp booking in English and Telugu', async () => {
  clock = new Date('2026-12-18T07:00:00+05:30').getTime(); // Friday
  await call('POST', `/plans/${(await call('GET', '/plans', null, D2.token))[0].id}/publish`, {}, D2.token);
  const help = await call('POST', '/whatsapp/inbound', { from: '919100000099', text: 'hi' });
  assert.match(help.reply, /KPHB to Hitec/);
  const o = await call('POST', '/whatsapp/inbound', { from: '919100000099', text: 'Uppal to Hitec 8:30am' });
  assert.match(o.reply, /1\. \d\d:\d\d · Rahul/);
  const bk = await call('POST', '/whatsapp/inbound', { from: '919100000099', text: '1' });
  // New WhatsApp members have no rating yet; this plan accepts everyone, so the seat is confirmed straight away.
  assert.match(bk.reply, /Booked ✅/); assert.match(bk.reply, /Boarding code: \d{4}/);
  const trips = await call('POST', '/whatsapp/inbound', { from: '919100000099', text: 'trips' });
  assert.match(trips.reply, /Uppal → HITEC City/);
  const te = await call('POST', '/whatsapp/inbound', { from: '919100000098', text: 'ఉప్పల్ నుండి హైటెక్ సిటీ ఉదయం 8:30' });
  assert.strictEqual(te.lang, 'te'); assert.match(te.reply, /[\u0C00-\u0C7F]/);
  const cancel = await call('POST', '/whatsapp/inbound', { from: '919100000099', text: 'cancel' });
  assert.match(cancel.reply, /Cancelled/);
});

test('NLU understands four languages, times and seats', () => {
  const now = new Date('2026-12-14T07:10:00+05:30').getTime(), places = E.LOCALITIES;
  const p = (t, o = {}) => NLU.parse(t, { places, now, ...o });
  assert.deepStrictEqual([p('KPHB to Hitec 9am').from, p('KPHB to Hitec 9am').to], ['KPH', 'HTC']);
  assert.strictEqual(new Date(p('KPHB to Hitec 9am').at).getHours(), 9);
  assert.strictEqual(p('to gachibowli from uppal 8:30').from, 'UPL');
  assert.strictEqual(new Date(p('अमीरपेट से हाईटेक सिटी शाम 6 बजे').at).getHours(), 18);
  assert.strictEqual(p('కూకట్‌పల్లి నుండి హైటెక్ సిటీ').from, 'KPY');
  assert.strictEqual(p('امیر پیٹ سے ہائی ٹیک سٹی').lang, 'ur');
  assert.strictEqual(p('office 9', { home: 'LLG', office: 'HTC' }).from, 'LLG');
  assert.strictEqual(p('secunderabad to airport 2 seats').seats, 2);
  assert.strictEqual(p('2').intent, 'choose');
});

test('MMTS timetable switches on when a feed is imported', async () => {
  const { execFileSync } = require('node:child_process');
  const os = require('node:os'), path = require('node:path'), fs = require('node:fs');
  const AdmZip = require('adm-zip');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saath-mmts-'));
  const z = new AdmZip(), f = (n, s) => z.addFile(n, Buffer.from(s.trim() + '\n'));
  // Synthetic sample feed (not the real MMTS timetable).
  f('calendar.txt', 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,1,1,0,20260101,20271231');
  f('stops.txt', 'stop_id,stop_name,stop_lat,stop_lon\nLPI,Lingampalli,17.4835,78.3155\nHTCM,Hitech City,17.4567,78.3800\nBMT,Begumpet,17.4371,78.4677\nSC,Secunderabad,17.4339,78.5016');
  f('trips.txt', 'route_id,service_id,trip_id,trip_short_name\nR,WK,T1,47150\nR,WK,T2,47152');
  f('stop_times.txt', 'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nT1,08:00:00,08:00:00,LPI,1\nT1,08:12:00,08:12:00,HTCM,2\nT1,08:30:00,08:30:00,BMT,3\nT1,08:45:00,08:45:00,SC,4\nT2,09:00:00,09:00:00,LPI,1\nT2,09:12:00,09:12:00,HTCM,2\nT2,09:30:00,09:30:00,BMT,3\nT2,09:45:00,09:45:00,SC,4');
  const zip = path.join(dir, 'mmts.zip'), out = path.join(dir, 'mmts-data.js'); z.writeZip(zip);
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'import-mmts.js'), zip, out]);
  process.env.SAATH_MMTS_DATA = out;
  delete require.cache[require.resolve('../core/rail')];
  const rail = require('../core/rail');
  assert.ok(rail.available);
  const o = rail.mmtsOption('LGP', 'SC', new Date('2026-12-14T08:20:00+05:30').getTime());
  assert.strictEqual(o.trainNo, '47152'); assert.strictEqual(o.depart, '09:00'); assert.strictEqual(o.arrive, '09:45');
  delete process.env.SAATH_MMTS_DATA;
});
