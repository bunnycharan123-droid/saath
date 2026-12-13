// School Run — society parents take turns driving children to school: roster, turns balance, handovers, alerts, privacy.
process.env.TZ = 'Asia/Kolkata';
const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../server/index');
const { createSqliteStore } = require('../server/sqlite-store');
const P = require('../core/mock-providers');

let clock = new Date('2026-12-13T19:00:00+05:30').getTime(); // Sunday evening
const store = createSqliteStore(':memory:');
const { app, svc } = createApp({ store, now: () => clock, env: { SEED: 'false', WEATHER: 'off' }, providers: { weather: P.weather({ mmPerHr: 0 }) } });
let server, base;
test.before(() => new Promise(r => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}/api`; r(); }); }));
test.after(() => server.close());

async function call(method, p, body, token) {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await res.json();
  return Array.isArray(j) ? Object.assign(j, { status: res.status }) : { status: res.status, ...j };
}
async function login(phone, name) {
  const o = await call('POST', '/auth/otp', { phone });
  const v = await call('POST', '/auth/verify', { phone, code: o.devCode, name });
  return { token: v.token, id: v.user.id, phone };
}
const msgs = (phone, kind) => store.find('notifications', {}, n => n.to_phone === phone && (!kind || n.kind === kind));

let A, B, C, OUT, soc, pool;
test('setup: three parents in one society, an outsider elsewhere', async () => {
  A = await login('9200000001', 'Asha Parent'); B = await login('9200000002', 'Bhanu Parent'); C = await login('9200000003', 'Chandra Parent'); OUT = await login('9200000009', 'Outsider');
  await call('POST', '/vehicles', { model: 'Maruti Ertiga', plate: 'TS09SR0001', color: 'Grey', seats: 6, fuel: 'cng', privateCar: true }, A.token);
  soc = await call('POST', '/circles', { name: 'Lake View Residency', kind: 'society' }, A.token);
  assert.strictEqual(soc.status, 200);
  for (const p of [B, C]) assert.strictEqual((await call('POST', `/circles/${soc.id}/join`, { code: soc.code }, p.token)).status, 200);
});

test('create a school run; only society members can see or join it', async () => {
  const bad = await call('POST', '/school/pools', { circleId: soc.id, school: 'Sunrise School', area: 'KDP', time: '07:40' }, OUT.token);
  assert.strictEqual(bad.status, 403);
  const p = await call('POST', '/school/pools', { circleId: soc.id, school: 'Sunrise School', area: 'KDP', home: 'MYP', time: '07:40', kids: [{ name: 'Riya', grade: 'Class 3' }], canDrive: true, seats: 4 }, A.token);
  assert.strictEqual(p.status, 200); assert.ok(p.joined);
  pool = p.pool;
  assert.strictEqual((await call('GET', `/school/pools/${pool.id}`, null, OUT.token)).status, 403);
  assert.strictEqual((await call('POST', `/school/pools/${pool.id}/join`, { kids: [{ name: 'Zed' }] }, OUT.token)).status, 403);
  const dup = await call('POST', '/school/pools', { circleId: soc.id, school: 'sunrise school', area: 'KDP', time: '07:40' }, B.token);
  assert.strictEqual(dup.status, 409);
  const noKid = await call('POST', `/school/pools/${pool.id}/join`, { kids: [] }, B.token);
  assert.strictEqual(noKid.status, 400);
  await call('POST', `/school/pools/${pool.id}/join`, { kids: [{ name: 'Sai', grade: 'Class 2' }, { name: 'Tara', grade: 'Class 5' }], canDrive: true }, B.token);
  const c = await call('POST', `/school/pools/${pool.id}/join`, { kids: [{ name: 'Uma', grade: 'Class 1' }], canDrive: false }, C.token);
  assert.strictEqual(c.families.length, 3);
  const list = await call('GET', '/school', null, OUT.token);
  assert.strictEqual(list.pools.length, 0, 'outsider sees no pools');
});

test("roster: next 5 school days, tomorrow's driver is fixed and reminded; a non-driver never drives", async () => {
  const d = await call('GET', `/school/pools/${pool.id}`, null, A.token);
  assert.strictEqual(d.roster.length, 5);
  assert.strictEqual(d.roster[0].date, '2026-12-14'); // Monday
  for (const day of d.roster) for (const car of day.cars) assert.notStrictEqual(car.driver.id, C.id);
  const mon = d.roster[0];
  assert.ok(mon.cars[0].runId, "tomorrow's run is fixed");
  assert.strictEqual(mon.cars[0].kids.length, 4);
  const driver = mon.cars[0].driver.id === A.id ? A : B;
  assert.strictEqual(msgs(driver.phone, 'school_turn').length, 1);
  // Turns alternate between the two drivers through the week.
  const drivers = d.roster.map(x => x.cars[0].driver.id);
  assert.ok(drivers.includes(A.id) && drivers.includes(B.id));
  // Kids (codes) are only shown to their own parent.
  assert.ok(d.me.kids[0].code.startsWith('SRK-'));
  assert.ok(!JSON.stringify(d.families).includes('SRK-'));
});

test("I can't drive: the next parent is asked and told", async () => {
  let d = await call('GET', `/school/pools/${pool.id}`, null, A.token);
  const mon = d.roster[0], drv = mon.cars[0].driver.id === A.id ? A : B, other = drv === A ? B : A;
  d = await call('POST', `/school/pools/${pool.id}/day`, { date: mon.date, cantDrive: true }, drv.token);
  assert.strictEqual(d.roster[0].cars[0].driver.id, other.id);
  assert.strictEqual(msgs(other.phone, 'school_turn').length >= 1, true);
  assert.strictEqual(msgs(drv.phone, 'school_change').length, 1);
  // Kids off: Uma stays home on Monday.
  d = await call('POST', `/school/pools/${pool.id}/day`, { date: mon.date, kidsOff: true }, C.token);
  assert.strictEqual(d.roster[0].cars[0].kids.length, 3);
  assert.ok(d.roster[0].myKidsOff);
});

let run, driver;
test('handover: start, scan a child in, tap-in, drop; parents get WhatsApp at each step', async () => {
  clock = new Date('2026-12-14T07:20:00+05:30').getTime();
  const home = await call('GET', '/school', null, A.token);
  const d = await call('GET', `/school/pools/${pool.id}`, null, A.token);
  run = d.runs.find(r => r.date === '2026-12-14');
  driver = run.driver.id === A.id ? A : B;
  const parentOfOther = driver === A ? B : A;
  assert.ok(home.today.length >= 1);
  // Only the driver can start; not too early.
  assert.strictEqual((await call('POST', `/school/runs/${run.id}/start`, null, C.token)).status, 403);
  let r = await call('POST', `/school/runs/${run.id}/start`, null, driver.token);
  assert.ok(r.startedAt); assert.strictEqual(r.kids.length, 3);
  assert.ok(msgs(parentOfOther.phone, 'school_start').length === 1);
  // Scan the other family's first child card.
  const otherKids = (await call('GET', `/school/pools/${pool.id}`, null, parentOfOther.token)).me.kids;
  r = await call('POST', `/school/runs/${run.id}/checkin`, { code: otherKids[0].code, stage: 'boarded' }, driver.token);
  assert.ok(r.kids.find(k => k.id === otherKids[0].id).boardedAt);
  assert.strictEqual(msgs(parentOfOther.phone, 'school_boarded').length, 1);
  assert.match(msgs(parentOfOther.phone, 'school_boarded')[0].text, /card scanned/);
  // Wrong card is refused; dropping before boarding is refused.
  assert.strictEqual((await call('POST', `/school/runs/${run.id}/checkin`, { code: 'SRK-00000000', stage: 'boarded' }, driver.token)).status, 400);
  const notIn = r.kids.find(k => !k.boardedAt);
  assert.strictEqual((await call('POST', `/school/runs/${run.id}/checkin`, { kidId: notIn.id, stage: 'dropped' }, driver.token)).status, 400);
  // Parent of the kid can watch the run; outsider cannot.
  assert.strictEqual((await call('GET', `/school/runs/${run.id}`, null, OUT.token)).status, 403);
  await call('POST', `/school/runs/${run.id}/location`, { lat: 17.49, lng: 78.35 }, driver.token);
  const watch = await call('GET', `/school/runs/${run.id}`, null, parentOfOther.token);
  assert.ok(watch.live && watch.live.lat === 17.49);
});

test('late-drop alert if a child is in the car but not marked dropped', async () => {
  clock = new Date('2026-12-14T09:10:00+05:30').getTime();
  await svc.tick();
  const parentOfOther = driver === A ? B : A;
  assert.strictEqual(msgs(parentOfOther.phone, 'school_late').length, 1);
  await svc.tick();
  assert.strictEqual(msgs(parentOfOther.phone, 'school_late').length, 1, 'alert sent once');
});

test('finish: all dropped closes the run and moves the turns balance', async () => {
  let r = await call('GET', `/school/runs/${run.id}`, null, driver.token);
  for (const k of r.kids.filter(k => !k.boardedAt)) r = await call('POST', `/school/runs/${run.id}/checkin`, { kidId: k.id, stage: 'boarded' }, driver.token);
  for (const k of r.kids) r = await call('POST', `/school/runs/${run.id}/checkin`, { kidId: k.id, stage: 'dropped' }, driver.token);
  assert.strictEqual(r.status, 'done');
  const d = await call('GET', `/school/pools/${pool.id}`, null, C.token);
  const bal = Object.fromEntries(d.families.map(f => [f.id, f.balance]));
  const carriedOthers = r.kids.filter(k => !k.mine).length;
  assert.strictEqual(bal[driver.id], carriedOthers);
  assert.strictEqual(Object.values(bal).reduce((a, b) => a + b, 0), 0, 'turns always balance to zero');
  assert.strictEqual(msgs(driver.phone, 'school_done').length, 1);
  // The parent who drove gets fewer turns next: Tuesday goes to the other driver.
  const tue = d.roster.find(x => x.date === '2026-12-15');
  assert.notStrictEqual(tue.cars[0].driver.id, driver.id);
});

test('capacity: more children than seats needs a second car', async () => {
  await call('POST', `/school/pools/${pool.id}/me`, { seats: 2 }, A.token);
  const d = await call('POST', `/school/pools/${pool.id}/me`, { seats: 2 }, B.token);
  const wed = d.roster.find(x => x.date === '2026-12-16');
  assert.strictEqual(wed.cars.length, 2);
  assert.strictEqual(wed.cars.reduce((a, c) => a + c.kids.length, 0), 4);
});
