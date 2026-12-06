// Hyderabad Metro layer, using the real HMRL GTFS import in core/metro-data.js.
const test = require('node:test');
const assert = require('node:assert');
const M = require('../core/metro');
const E = require('../core/engine');

test('journeys use the right lines, interchanges and HMRL fares', () => {
  const at = new Date('2026-12-07T09:00:00+05:30').getTime();
  const a = M.metroOption('KPY', 'HTC', at);
  assert.deepStrictEqual(a.lines.map(l => l.key), ['RED', 'BLUE']);
  assert.strictEqual(a.changeAt, 'Ameerpet');
  assert.ok(a.fare > 0 && a.rideMin > 20 && a.everyMin <= 6);
  const b = M.metroOption('DSN', 'KTI', at);
  assert.strictEqual(b.changeAt, 'Mahatma Gandhi Bus Station');
  assert.strictEqual(M.metroOption('GCB', 'SC', at), null, 'no station within walking distance of Gachibowli');
});
test('metro stations become meeting points and places', () => {
  assert.strictEqual(M.meetAt('AMP').name, 'Ameerpet Metro Station');
  assert.ok(E.LOCALITIES.some(l => l.source === 'metro' && l.name === 'Paradise Metro'));
  assert.strictEqual(M.lines().length, 3);
});
