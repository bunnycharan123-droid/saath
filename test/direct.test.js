// Default BlaBlaCar-style model: phone sign-in, self-declared private car, optional ID badge,
// seat booked instantly, rider pays the driver in cash or UPI at the end, no platform fee.
const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../server/index');
const { createSqliteStore } = require('../server/sqlite-store');

let clock = new Date('2026-12-01T07:00:00+05:30').getTime();
const { app } = createApp({ store: createSqliteStore(':memory:'), now: () => clock, env: { SEED: 'true', WEATHER: 'off' } });
let server, base;
test.before(() => new Promise(r => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}/api`; r(); }); }));
test.after(() => server.close());

async function call(method, p, body, token) {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, ...(await res.json()) };
}
async function login(phone, name) {
  const o = await call('POST', '/auth/otp', { phone });
  return (await call('POST', '/auth/verify', { phone, code: o.devCode, name })).token;
}

test('drive with no licence check, book with no prepayment, pay the driver directly', async () => {
  const D = await login('9000000101', 'Direct Driver'), R = await login('9000000102', 'Direct Rider');
  const cfg = await (await fetch(base + '/config')).json();
  assert.strictEqual(cfg.payMode, 'direct');

  // Onboarding: phone only + self-declared private car. ID is optional.
  const veh = await call('POST', '/vehicles', { model: 'Hyundai Venue', plate: 'TS09XY4321', color: 'Grey', seats: 4, fuel: 'petrol', privateCar: true }, D);
  assert.ok(veh.selfDeclared);
  await call('PATCH', '/me', { upi: 'driver@okaxis' }, D);
  const badID = await call('POST', '/me/id', { docType: 'pan', docNumber: '1234' }, D);
  assert.strictEqual(badID.status, 400);
  const idOk = await call('POST', '/me/id', { docType: 'pan', docNumber: 'ABCDE1234F' }, D);
  assert.ok(idOk.idVerified); assert.deepStrictEqual(idOk.idDoc, { type: 'pan', last4: '234F' }, 'only last 4 kept');

  const ride = await call('POST', '/rides', { origin: 'KPY', dest: 'HTC', departAt: clock + 40 * 60e3, seats: 3, vehicleId: veh.id }, D);
  assert.strictEqual(ride.status, 'scheduled');

  // Search: no service fee.
  const s = await call('GET', `/rides/search?from=KPY&to=HTC&after=${clock}`, null, R);
  const hit = s.results.find(r => r.id === ride.id);
  assert.strictEqual(hit.quote.fee, 0); assert.strictEqual(hit.quote.total, hit.quote.fare);
  assert.ok(hit.driver.idVerified);

  // Booking is confirmed straight away; no payment order.
  const bk = await call('POST', '/bookings', { rideId: ride.id, from: 'KPY', to: 'HTC', seats: 2 }, R);
  assert.strictEqual(bk.order, null);
  assert.strictEqual(bk.booking.status, 'confirmed');
  assert.strictEqual(bk.booking.payMode, 'direct');
  assert.deepStrictEqual(bk.booking.payTo, { name: 'Direct Driver', upi: 'driver@okaxis' });
  assert.strictEqual(bk.booking.amount, hit.quote.fare * 2);

  // Too early to mark paid; trip runs; rider pays by UPI; driver collects.
  assert.strictEqual((await call('POST', `/bookings/${bk.booking.id}/paid`, { method: 'upi' }, R)).status, 409);
  clock += 10 * 60e3;
  await call('POST', `/rides/${ride.id}/start`, null, D);
  assert.strictEqual((await call('POST', `/bookings/${bk.booking.id}/board`, { otp: bk.booking.otp }, D)).ok, true);
  const paid = await call('POST', `/bookings/${bk.booking.id}/paid`, { method: 'upi' }, R);
  assert.ok(paid.paidAt); assert.strictEqual(paid.payMethod, 'upi');
  const done = await call('POST', `/rides/${ride.id}/complete`, null, D);
  assert.strictEqual(done.paidToWallet, 0); assert.strictEqual(done.toCollect, bk.booking.amount);
  const w = await call('GET', '/wallet', null, D);
  assert.strictEqual(w.balance, 0, 'no money passes through Saath');
});

test('cancelling costs nothing but late cancels show on the profile', async () => {
  const R = await login('9000000103', 'Flaky Rider');
  const s = await call('GET', `/rides/search?from=BJH&to=KMP&after=${clock}&windowHrs=12`, null, R);
  const r = s.results.find(x => !x.autoAccept); // a driver who accepts everyone, so the seat is confirmed at once
  const bk = await call('POST', '/bookings', { rideId: r.id, from: 'BJH', to: 'KMP', seats: 1 }, R);
  const before = (await call('GET', `/rides/${r.id}`, null, R)).seatsLeft;
  clock = r.departAt - 60 * 60e3; // 1 h before: late
  const c = await call('POST', `/bookings/${bk.booking.id}/cancel`, null, R);
  assert.strictEqual(c.status, 'cancelled'); assert.strictEqual(c.refund, 0);
  assert.strictEqual((await call('GET', `/rides/${r.id}`, null, R)).seatsLeft, before + 1);
  assert.strictEqual((await call('GET', '/me', null, R)).lateCancels, 1);
});
