// TGSRTC GTFS importer + transit features, using a synthetic sample feed (not real TGSRTC data).
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const os = require('node:os'), path = require('node:path');
const dir = require('node:fs').mkdtempSync(path.join(os.tmpdir(), 'saath-gtfs-'));
const zip = path.join(dir, 'mini.zip'), out = path.join(dir, 'transit-data.js');
execFileSync(process.execPath, [path.join(__dirname, 'make-mini-gtfs.js'), zip]);
execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'import-gtfs.js'), zip, out]);
process.env.SAATH_TRANSIT_DATA = out;
const T = require('../core/transit');
const E = require('../core/engine');

test('imports weekday bus service between localities', () => {
  const b = T.busOption('KPY', 'HTC');
  assert.ok(b && b.routes.includes('216K') && b.minutes === 34 && b.peakEveryMin <= 10);
  assert.strictEqual(T.busOption('HTC', 'KPY'), null, 'direction matters');
  assert.strictEqual(T.summary.tripsWeekday, T.summary.tripsAll - 1, 'Sunday-only trip excluded');
});
test('public meeting points and new hub localities', () => {
  assert.strictEqual(T.meetAt('KPY').name, 'Kukatpally Bus Stop');
  const hub = E.LOCALITIES.find(l => l.source === 'tgsrtc');
  assert.ok(hub && hub.name === 'Ameenpur' && E.BY_CODE[hub.code]);
  assert.ok(!E.LOCALITIES.some(l => l.name.includes('Faraway')), 'stops outside Hyderabad ignored');
});
test('search shows the bus option and meeting point', async () => {
  const { createService } = require('../core/service');
  const mem = require('../core/memory-store')();
  const P = require('../core/mock-providers');
  let n = 0; const id = p => `${p}_${n++}`, rd = k => '1'.repeat(k);
  const svc = createService({ store: mem, payments: {}, kyc: P.kyc(), traffic: P.traffic(), notify: P.notify(), transit: T, now: () => Date.now(), id, randomDigits: rd, exposeOtp: true });
  require('../core/seed')(mem, { now: () => Date.now(), id });
  const o = await svc.requestOtp({ phone: '9811111111' });
  const { user } = await svc.verifyOtp({ phone: '9811111111', code: o.devCode, name: 'Test' });
  const s = await svc.search(user.id, { from: 'KPY', to: 'HTC', windowHrs: 12 });
  assert.ok(s.bus && s.transit);
  assert.ok(s.results.length && s.results[0].meetPickup.name === 'Kukatpally Bus Stop');
});
