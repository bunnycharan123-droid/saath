// SQLite-backed store (node:sqlite, built into Node 22+). Swap for Postgres in production:
// the service layer only uses insert / get / find / update / tx.
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = {
  circles: { name: 'TEXT', kind: 'TEXT', domain: 'TEXT', code: 'TEXT', owner_id: 'TEXT', created_at: 'INTEGER' },
  members: { circle_id: 'TEXT', user_id: 'TEXT', status: 'TEXT', email: 'TEXT', otp: 'TEXT', otp_until: 'INTEGER', verified_email: 'TEXT', joined_at: 'INTEGER' },
  subs: { rider_id: 'TEXT', driver_id: 'TEXT', from: 'TEXT', to: 'TEXT', time: 'TEXT', days: 'JSON', seats: 'INTEGER', active: 'INTEGER', created_at: 'INTEGER' },
  plans: { driver_id: 'TEXT', vehicle_id: 'TEXT', origin: 'TEXT', dest: 'TEXT', via: 'JSON', time: 'TEXT', days: 'JSON', seats: 'INTEGER', circle_id: 'TEXT', circle_only: 'INTEGER', max_detour_km: 'REAL', auto_accept_min: 'REAL', women_only: 'INTEGER', notes: 'TEXT', pickup_note: 'TEXT', auto_publish: 'INTEGER', active: 'INTEGER', published: 'JSON', last_error: 'TEXT', created_at: 'INTEGER' },
  requests: { rider_id: 'TEXT', from: 'TEXT', to: 'TEXT', at: 'INTEGER', seats: 'INTEGER', status: 'TEXT', ride_id: 'TEXT', created_at: 'INTEGER' },
  nudges: { key: 'TEXT', created_at: 'INTEGER' },
  messages: { booking_id: 'TEXT', from_id: 'TEXT', text: 'TEXT', template: 'TEXT', at: 'INTEGER', read: 'INTEGER' },
  calls: { booking_id: 'TEXT', from_id: 'TEXT', session: 'TEXT', at: 'INTEGER' },
  events: { name: 'TEXT', place: 'TEXT', lat: 'REAL', lng: 'REAL', radius_km: 'REAL', starts_at: 'INTEGER', ends_at: 'INTEGER', factor: 'REAL', created_at: 'INTEGER' },
  wa: { lang: 'TEXT', options: 'JSON', updated_at: 'INTEGER' },
  pools: { circle_id: 'TEXT', school: 'TEXT', area: 'TEXT', home: 'TEXT', direction: 'TEXT', time: 'TEXT', days: 'JSON', seats: 'INTEGER', created_by: 'TEXT', active: 'INTEGER', created_at: 'INTEGER' },
  poolmembers: { pool_id: 'TEXT', user_id: 'TEXT', kids: 'JSON', can_drive: 'INTEGER', seats: 'INTEGER', status: 'TEXT', kids_off: 'JSON', cant_drive: 'JSON', volunteer: 'JSON', joined_at: 'INTEGER' },
  runs: { pool_id: 'TEXT', date: 'TEXT', at: 'INTEGER', driver_id: 'TEXT', kids: 'JSON', events: 'JSON', status: 'TEXT', reminded_at: 'INTEGER', started_at: 'INTEGER', done_at: 'INTEGER', last_lat: 'REAL', last_lng: 'REAL', last_at: 'INTEGER', late_alerted: 'INTEGER', practice: 'INTEGER', created_at: 'INTEGER' },
  users: { phone: 'TEXT UNIQUE NOT NULL', name: 'TEXT', email: 'TEXT', gender: 'TEXT', verified: 'INTEGER', rating_sum: 'INTEGER', rating_count: 'INTEGER', trips: 'INTEGER', co2_g: 'INTEGER', km_shared: 'REAL', created_at: 'INTEGER', dl_verified: 'INTEGER', dl_number: 'TEXT', dl_name: 'TEXT', contacts: 'JSON', auto_share: 'INTEGER', id_verified: 'INTEGER', id_doc_type: 'TEXT', id_last4: 'TEXT', upi: 'TEXT', late_cancels: 'INTEGER' , commute: 'JSON', prefs: 'JSON', lang: 'TEXT', via: 'TEXT'},
  otps: { code: 'TEXT', expires_at: 'INTEGER', attempts: 'INTEGER' },
  vehicles: { user_id: 'TEXT', model: 'TEXT', plate: 'TEXT', color: 'TEXT', seats: 'INTEGER', fuel: 'TEXT', created_at: 'INTEGER', verified: 'INTEGER', reg_type: 'TEXT', vehicle_class: 'TEXT', owner_name: 'TEXT', owner_relation: 'TEXT', rc_checked_at: 'INTEGER', self_declared: 'INTEGER', declared_at: 'INTEGER' },
  rides: { driver_id: 'TEXT', vehicle_id: 'TEXT', origin: 'TEXT', dest: 'TEXT', via: 'JSON', depart_at: 'INTEGER', seats_total: 'INTEGER', seats_left: 'INTEGER', distance_km: 'REAL', price_mode: 'TEXT', fixed_fare_per_km: 'REAL', women_only: 'INTEGER', notes: 'TEXT', status: 'TEXT', created_at: 'INTEGER', started_at: 'INTEGER', completed_at: 'INTEGER', board_code: 'TEXT', last_lat: 'REAL', last_lng: 'REAL', last_at: 'INTEGER', last_by: 'TEXT', deviation_km: 'REAL', deviation_alert_at: 'INTEGER' , circle_id: 'TEXT', circle_only: 'INTEGER', max_detour_km: 'REAL', auto_accept_min: 'REAL', pickup_note: 'TEXT', plan_id: 'TEXT', leaving_at: 'INTEGER'},
  bookings: { ride_id: 'TEXT', rider_id: 'TEXT', seats: 'INTEGER', pickup: 'TEXT', drop: 'TEXT', segment_km: 'REAL', fare_per_seat: 'INTEGER', fare: 'INTEGER', fee: 'INTEGER', amount: 'INTEGER', multiplier: 'REAL', status: 'TEXT', hold_until: 'INTEGER', otp: 'TEXT', pickup_at: 'INTEGER', created_at: 'INTEGER', boarded_at: 'INTEGER', refund: 'INTEGER', refund_due: 'INTEGER', rated_driver: 'INTEGER', rated_rider: 'INTEGER', share_token: 'TEXT', boarded_by: 'TEXT', sos_at: 'INTEGER', pay_mode: 'TEXT', paid_at: 'INTEGER', pay_method: 'TEXT', paid_by: 'TEXT' , cancelled_by: 'TEXT', stranded_notified: 'INTEGER', request_until: 'INTEGER', decided_at: 'INTEGER', car_km: 'REAL', car_eta_min: 'INTEGER', car_eta_at: 'INTEGER', eta_alerted: 'INTEGER', arrived_alerted: 'INTEGER', reminded_at: 'INTEGER', rider_otw_at: 'INTEGER', completed_at: 'INTEGER', home_check_due: 'INTEGER', home_ok_at: 'INTEGER', home_alerted_at: 'INTEGER'},
  payments: { booking_id: 'TEXT', provider: 'TEXT', order_id: 'TEXT', payment_id: 'TEXT', amount: 'INTEGER', status: 'TEXT', created_at: 'INTEGER' },
  ledger: { account: 'TEXT', amount: 'INTEGER', ref: 'TEXT', memo: 'TEXT', created_at: 'INTEGER' },
  demand: { corridor: 'TEXT', slot: 'INTEGER', kind: 'TEXT', created_at: 'INTEGER' },
  ratings: { booking_id: 'TEXT', from_id: 'TEXT', to_id: 'TEXT', stars: 'INTEGER', comment: 'TEXT', created_at: 'INTEGER' },
  alerts: { ride_id: 'TEXT', kind: 'TEXT', detail: 'TEXT', lat: 'REAL', lng: 'REAL', created_at: 'INTEGER' },
  incidents: { booking_id: 'TEXT', ride_id: 'TEXT', raised_by: 'TEXT', location: 'TEXT', status: 'TEXT', created_at: 'INTEGER' },
  notifications: { to_phone: 'TEXT', kind: 'TEXT', text: 'TEXT', provider_ref: 'TEXT', created_at: 'INTEGER' },
  payouts: { user_id: 'TEXT', amount: 'INTEGER', upi: 'TEXT', status: 'TEXT', provider_ref: 'TEXT', created_at: 'INTEGER' }
};
const INDEXES = [
  'rides(status, depart_at)', 'rides(driver_id)', 'bookings(ride_id)', 'bookings(rider_id)', 'bookings(status)',
  'payments(booking_id)', 'payments(order_id)', 'ledger(account)', 'ledger(ref)', 'demand(corridor, created_at)', 'vehicles(user_id)', 'vehicles(plate)', 'payouts(user_id)', 'bookings(share_token)', 'users(dl_number)', 'alerts(ride_id)', 'incidents(booking_id)', 'members(user_id)', 'members(circle_id)', 'subs(driver_id)', 'plans(driver_id)', 'requests(status)', 'messages(booking_id)', 'nudges(key)', 'pools(circle_id)', 'poolmembers(pool_id)', 'poolmembers(user_id)', 'runs(pool_id, date)'
];

function createSqliteStore(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  for (const [t, cols] of Object.entries(SCHEMA)) {
    const defs = Object.entries(cols).map(([c, ty]) => `"${c}" ${ty === 'JSON' ? 'TEXT' : ty}`).join(', ');
    db.exec(`CREATE TABLE IF NOT EXISTS "${t}" (id TEXT PRIMARY KEY, ${defs})`);
  }
  for (const [t, cols] of Object.entries(SCHEMA)) { // add columns introduced after a DB was created
    const have = new Set(db.prepare(`PRAGMA table_info("${t}")`).all().map(c => c.name));
    for (const [c, ty] of Object.entries(cols)) if (!have.has(c)) db.exec(`ALTER TABLE "${t}" ADD COLUMN "${c}" ${ty === 'JSON' ? 'TEXT' : ty.replace(/ UNIQUE| NOT NULL/g, '')}`);
  }
  INDEXES.forEach((ix, i) => db.exec(`CREATE INDEX IF NOT EXISTS ix_${i} ON ${ix}`));

  const enc = (t, c, v) => (SCHEMA[t][c] === 'JSON' ? JSON.stringify(v ?? null) : typeof v === 'boolean' ? (v ? 1 : 0) : v ?? null);
  const dec = (t, row) => {
    if (!row) return null;
    const o = { ...row };
    for (const [c, ty] of Object.entries(SCHEMA[t])) if (ty === 'JSON' && o[c] != null) o[c] = JSON.parse(o[c]);
    return o;
  };
  const cols = (t, obj) => {
    const bad = Object.keys(obj).filter(k => k !== 'id' && !(k in SCHEMA[t]));
    if (bad.length) throw new Error(`Unknown column(s) ${bad.join(', ')} on ${t}`);
    return Object.keys(obj);
  };
  const cache = new Map();
  const stmt = sql => { let s = cache.get(sql); if (!s) { s = db.prepare(sql); cache.set(sql, s); } return s; };
  let depth = 0;

  return {
    db,
    insert(t, row) {
      const c = cols(t, row);
      stmt(`INSERT INTO "${t}" (${c.map(x => `"${x}"`).join(',')}) VALUES (${c.map(() => '?').join(',')})`).run(...c.map(k => enc(t, k, row[k])));
      return row;
    },
    get(t, id) { return dec(t, stmt(`SELECT * FROM "${t}" WHERE id = ?`).get(id)); },
    find(t, where = {}, pred) {
      const k = Object.keys(where);
      const sql = `SELECT * FROM "${t}"` + (k.length ? ' WHERE ' + k.map(x => `"${x}" = ?`).join(' AND ') : '');
      const rows = stmt(sql).all(...k.map(x => enc(t, x, where[x]))).map(r => dec(t, r));
      return pred ? rows.filter(pred) : rows;
    },
    update(t, id, patch) {
      const c = cols(t, patch).filter(x => x !== 'id');
      if (c.length) stmt(`UPDATE "${t}" SET ${c.map(x => `"${x}" = ?`).join(', ')} WHERE id = ?`).run(...c.map(k => enc(t, k, patch[k])), id);
      return this.get(t, id);
    },
    tx(fn) {
      const sp = 'sp' + depth;
      db.exec(depth ? `SAVEPOINT ${sp}` : 'BEGIN IMMEDIATE');
      depth++;
      try {
        const r = fn();
        depth--; db.exec(depth ? `RELEASE ${sp}` : 'COMMIT');
        return r;
      } catch (e) {
        depth--; db.exec(depth ? `ROLLBACK TO ${sp}; RELEASE ${sp}` : 'ROLLBACK');
        throw e;
      }
    }
  };
}

module.exports = { createSqliteStore, SCHEMA };
