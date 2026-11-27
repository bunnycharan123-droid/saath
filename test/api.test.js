// End-to-end API test: sign up → offer ride → search → book → pay → board → complete → payout.
const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../server/index');
const { createSqliteStore } = require('../server/sqlite-store');
const E = require('../core/engine');

let clock = new Date('2026-12-01T07:00:00+05:30').getTime();
const { app, store } = createApp({ store: createSqliteStore(':memory:'), now: () => clock, env: { SEED: 'true', RAZORPAY_KEY_ID: '' } });
let server, base;
test.before(() => new Promise(r => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}/api`; r(); }); }));
test.after(() => server.close());

async function call(method, p, body, token) {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json();
  return { status: res.status, ...json };
}
async function login(phone, name) {
  const o = await call('POST', '/auth/otp', { phone });
  assert.ok(o.devCode);
  const v = await call('POST', '/auth/verify', { phone, code: o.devCode, name });
  assert.ok(v.token);
  return v;
}

test('pricing engine stays inside the cost-share band', () => {
  const lo = E.quote({ segmentKm: 20, fuel: 'petrol', demand: 0, supply: 40, departAt: clock });
  const hi = E.quote({ segmentKm: 20, fuel: 'petrol', demand: 200, supply: 1, departAt: clock });
  assert.ok(lo.fare >= lo.floor && hi.fare <= hi.ceil && hi.fare > lo.fare);
  assert.strictEqual(hi.level, 'high');
  assert.ok(E.match({ origin: 'KPY', via: ['KPH'], dest: 'HTC' }, 'KPH', 'HTC'));
  assert.strictEqual(E.match({ origin: 'KPY', via: [], dest: 'HTC' }, 'HTC', 'KPY'), null);
});

test('full ride, payment, escrow and payout lifecycle', async () => {
  const driver = await login('9123456780', 'Test Driver');
  const rider = await login('9123456781', 'Test Rider');
  const D = driver.token, R = rider.token;

  const veh = await call('POST', '/vehicles', { model: 'Maruti Swift', plate: 'TS 09 AB 1234', color: 'Red', seats: 4, fuel: 'petrol' }, D);
  assert.strictEqual(veh.plate, 'TS09AB1234');
  const departAt = clock + 40 * 60e3;
  const q = await call('POST', '/rides/quote', { origin: 'KPY', dest: 'GCB', via: ['KPH', 'HTC'], departAt, vehicleId: veh.id }, D);
  assert.ok(q.fare > 0 && q.distanceKm > 5);
  const ride = await call('POST', '/rides', { origin: 'KPY', dest: 'GCB', via: ['KPH', 'HTC'], departAt, seats: 3, vehicleId: veh.id }, D);
  assert.strictEqual(ride.status, 'scheduled');

  const s = await call('GET', `/rides/search?from=KPH&to=HTC&after=${clock}`, null, R);
  const hit = s.results.find(r => r.id === ride.id);
  assert.ok(hit, 'ride is found for a sub-segment');

  const bk = await call('POST', '/bookings', { rideId: ride.id, from: 'KPH', to: 'HTC', seats: 2 }, R);
  assert.strictEqual(bk.booking.status, 'pending_payment');
  assert.strictEqual(bk.booking.amount, (hit.quote.fare + hit.quote.fee) * 2);

  const bad = await call('POST', `/bookings/${bk.booking.id}/confirm`, { orderId: bk.order.id, paymentId: 'pay_x', signature: 'forged' }, R);
  assert.strictEqual(bad.status, 400);

  const paid = await call('POST', '/payments/mock/pay', { orderId: bk.order.id }, R);
  const conf = await call('POST', `/bookings/${bk.booking.id}/confirm`, { orderId: paid.orderId, paymentId: paid.paymentId, signature: paid.signature }, R);
  assert.strictEqual(conf.status, 'confirmed');
  assert.match(conf.otp, /^\d{4}$/);

  const escrow = () => store.find('ledger', { account: 'escrow' }).reduce((a, l) => a + l.amount, 0);
  assert.strictEqual(escrow(), conf.fare);

  assert.strictEqual((await call('POST', `/rides/${ride.id}/start`, null, D)).status, 'ongoing');
  assert.strictEqual((await call('POST', `/bookings/${bk.booking.id}/board`, { otp: '0000' === conf.otp ? '1111' : '0000' }, D)).status, 400);
  assert.ok((await call('POST', `/bookings/${bk.booking.id}/board`, { otp: conf.otp }, D)).ok);
  const done = await call('POST', `/rides/${ride.id}/complete`, null, D);
  assert.strictEqual(done.paidToWallet, conf.fare);
  assert.strictEqual(escrow(), 0);

  const w = await call('GET', '/wallet', null, D);
  assert.strictEqual(w.balance, conf.fare);
  assert.ok((await call('POST', `/bookings/${bk.booking.id}/rate`, { stars: 5 }, R)).ok);
  const out = await call('POST', '/wallet/withdraw', { amount: w.balance, upi: 'driver@okhdfc' }, D);
  if (out.status !== 'processed') console.log(out, w.balance);
  assert.strictEqual(out.status, 'processed');
  assert.strictEqual((await call('GET', '/wallet', null, D)).balance, 0);

  const all = store.find('ledger', {}).reduce((a, l) => a + l.amount, 0);
  assert.strictEqual(all, 0, 'ledger balances');
  const me = await call('GET', '/me', null, R);
  assert.ok(me.co2SavedG > 0);
});

test('cancellation refunds and seat hold expiry', async () => {
  const rider = await login('9123456782', 'Late Rider');
  const s = await call('GET', `/rides/search?from=KPY&to=HTC&after=${clock}&windowHrs=12`, null, rider.token);
  const r = s.results[0];
  const bk = await call('POST', '/bookings', { rideId: r.id, from: 'KPY', to: 'HTC', seats: 1 }, rider.token);
  const before = (await call('GET', `/rides/${r.id}`, null, rider.token)).seatsLeft;
  clock += 11 * 60e3; // hold expires
  const paid = await call('POST', '/payments/mock/pay', { orderId: bk.order.id }, rider.token);
  const late = await call('POST', `/bookings/${bk.booking.id}/confirm`, { ...paid }, rider.token);
  assert.strictEqual(late.status, 409);
  assert.strictEqual((await call('GET', `/rides/${r.id}`, null, rider.token)).seatsLeft, before + 1);

  const s2 = await call('GET', `/rides/search?from=HTC&to=KPY&after=${clock}&windowHrs=12`, null, rider.token);
  const r2 = s2.results[0];
  const b2 = await call('POST', '/bookings', { rideId: r2.id, from: 'HTC', to: 'KPY', seats: 1 }, rider.token);
  const p2 = await call('POST', '/payments/mock/pay', { orderId: b2.order.id }, rider.token);
  await call('POST', `/bookings/${b2.booking.id}/confirm`, { orderId: p2.orderId, paymentId: p2.paymentId, signature: p2.signature }, rider.token);
  const c = await call('POST', `/bookings/${b2.booking.id}/cancel`, null, rider.token);
  assert.strictEqual(c.status, 'cancelled');
  assert.strictEqual(c.refund, c.fare, 'full fare refund when >2h before departure');
});
