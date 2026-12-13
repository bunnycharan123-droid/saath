/* Sample marketplace: Hyderabad commuters offering rides over the next 36 hours. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine'));
  else root.SaathSeed = factory(root.SaathEngine);
})(typeof self !== 'undefined' ? self : this, function (E) {
  'use strict';
  const DRIVERS = [
    ['9800000001', 'Priya Reddy', 'female', 'Hyundai i20', 'TS09EX4412', 'White', 4, 'petrol', 47, 52],
    ['9800000002', 'Arjun Varma', 'male', 'Tata Nexon EV', 'TS07GH2290', 'Teal', 4, 'ev', 61, 66],
    ['9800000003', 'Sana Fatima', 'female', 'Maruti Baleno', 'TS10FA7781', 'Silver', 3, 'petrol', 29, 31],
    ['9800000004', 'Kiran Kumar', 'male', 'Maruti Ertiga', 'TS08UB3105', 'Grey', 5, 'cng', 88, 97],
    ['9800000005', 'Meghana Rao', 'female', 'Honda City', 'TS09FK0907', 'Blue', 3, 'petrol', 40, 42],
    ['9800000006', 'Vikram Singh', 'male', 'Kia Seltos', 'TS11EZ5566', 'Black', 4, 'diesel', 112, 124],
    ['9800000007', 'Ravi Teja', 'male', 'Maruti Dzire', 'TS13EC8810', 'White', 4, 'cng', 73, 79],
    ['9800000008', 'Lakshmi N', 'female', 'MG ZS EV', 'TS09GB1212', 'Red', 4, 'ev', 22, 23]
  ];
  // [driverIdx, origin, via, dest, hoursFromNowOrClock, seats, notes, womenOnly]
  const RIDES = [
    [0, 'KPY', ['KPH'], 'HTC', 0.6, 3, 'Daily office commute, leave sharp on time', 0],
    [1, 'SC', ['BGP', 'AMP', 'JBH'], 'GCB', 0.9, 3, 'AC, music low. Office at DLF Gachibowli', 0],
    [2, 'MYP', ['KDP'], 'FND', 1.2, 2, 'Women only — going to Nanakramguda', 1],
    [3, 'UPL', ['TNK', 'SC', 'BGP'], 'MDP', 1.5, 4, 'Big car, space for laptop bags', 0],
    [4, 'DSN', ['KTI', 'ABD', 'BJH'], 'HTC', 2.0, 2, '', 0],
    [5, 'KMP', ['ALW', 'SC', 'BGP', 'PJG'], 'BJH', 2.5, 3, 'Via NH44, no smoking please', 0],
    [6, 'LBN', ['DSN', 'KTI', 'MHP'], 'GCB', 3.0, 3, 'Via PVNR Expressway', 0],
    [7, 'MNK', ['JBH', 'AMP'], 'SC', 1.0, 3, 'Going to Secunderabad station', 0],
    [0, 'HTC', ['KPH'], 'KPY', 9.5, 3, 'Return trip after office', 0],
    [1, 'GCB', ['JBH', 'AMP', 'BGP'], 'SC', 10, 3, '', 0],
    [3, 'MDP', ['BGP', 'SC', 'TNK'], 'UPL', 10.5, 4, 'Evening return', 0],
    [6, 'HTC', ['MHP'], 'RGI', 6, 3, 'Flight at night — airport drop', 0],
    [5, 'BJH', ['PJG', 'SC', 'ALW'], 'KMP', 11, 3, '', 0],
    [2, 'FND', ['KDP'], 'MYP', 10, 2, 'Women only', 1],
    [4, 'HTC', ['BJH', 'ABD'], 'DSN', 26, 2, 'Tomorrow evening', 0],
    [7, 'LLG', ['SC', 'BGP', 'AMP', 'JBH'], 'HTC', 24.5, 3, 'Tomorrow morning from Lalaguda', 0]
  ];
  const CORR_DEMAND = [['NW', 'WIT', 26], ['SEC', 'WIT', 18], ['EAST', 'WIT', 22], ['SEC', 'CEN', 6], ['WIT', 'SOUTH', 9], ['WIT', 'SEC', 12], ['WIT', 'NW', 15]];

  // Live demo: keep the sample drivers' trips rolling, so there are always cars to book in the next few hours.
  function topUp(store, { now, id }) {
    const t = now(); let added = 0;
    RIDES.forEach(([di, origin, via, dest, h, seats, notes, women], k) => {
      const d = store.find('users', { phone: DRIVERS[di][0] })[0]; if (!d) return;
      const v = store.find('vehicles', { user_id: d.id })[0]; if (!v) return;
      const live = store.find('rides', { driver_id: d.id, origin, dest }, r => r.status === 'scheduled' && r.depart_at > t + 10 * 6e4);
      if (live.length) return;
      const lead = 0.5 + ((h * 10 + k * 7) % 110) / 10; // 0.5–11.5 h ahead, spread across the day
      const depart = Math.round((t + lead * 36e5) / 3e5) * 3e5;
      store.insert('rides', { id: id('ride'), driver_id: d.id, vehicle_id: v.id, origin, dest, via, depart_at: depart, seats_total: seats, seats_left: seats, distance_km: E.routeKm([origin, ...via, dest]), price_mode: 'market', fixed_fare_per_km: null, women_only: women, notes, status: 'scheduled', created_at: t, auto_accept_min: k % 3 === 0 ? 4.5 : null });
      added++;
    });
    return added;
  }
  // School Run sample: four Green Meadows families take turns to Little Oaks School (fictional names).
  // Also run on its own (live demo servers created before this feature).
  function schoolRun(store, { now, id }) {
    const t = now(), meadows = store.find('circles', { kind: 'society', code: '482193' })[0];
    if (!meadows) return false;
    const existing = store.find('pools', { circle_id: meadows.id, school: 'Little Oaks School' })[0];
    if (existing) {
      // Earlier sample used 4 seats, which needed a second car for one child every day.
      if (existing.seats === 4) {
        store.update('pools', existing.id, { seats: 5 });
        for (const m of store.find('poolmembers', { pool_id: existing.id }, m => m.seats === 4)) store.update('poolmembers', m.id, { seats: 5 });
        for (const r of store.find('runs', { pool_id: existing.id, status: 'planned' })) store.update('runs', r.id, { status: 'cancelled' });
      }
      return false;
    }
    const byPhone = ['9800000001', '9800000002', '9800000003', '9800000004', '9800000005', '9800000006', '9800000007', '9800000008'].map(ph => ({ u: store.find('users', { phone: ph })[0] }));
    if ([3, 4, 5, 6].some(i => !byPhone[i].u)) return false;
    const users = byPhone;
    for (const i of [3, 4, 5, 6]) if (!store.find('members', { circle_id: meadows.id, user_id: users[i].u.id }).length) store.insert('members', { id: id('mem'), circle_id: meadows.id, user_id: users[i].u.id, status: 'active', joined_at: t - 30 * 864e5 });
    {
      const pad = n => String(n).padStart(2, '0'), ymd = ts => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
      const pool = { id: id('pool'), circle_id: meadows.id, school: 'Little Oaks School', area: 'KDP', home: 'MYP', direction: 'to_school', time: '07:45', days: [1, 2, 3, 4, 5], seats: 5, created_by: users[5].u.id, active: 1, created_at: t - 40 * 864e5 };
      store.insert('pools', pool);
      let n = 0; const kid = (name, grade) => ({ id: id('kid'), name, grade, code: 'SRK-' + String(10000000 + (++n) * 7919).slice(-8) });
      const fam = [[5, [kid('Aarav', 'Class 4')]], [6, [kid('Diya', 'Class 2'), kid('Kabir', 'Class 5')]], [3, [kid('Ishaan', 'Class 3')]], [4, [kid('Anaya', 'Class 4')]]];
      fam.forEach(([i, kids], k) => store.insert('poolmembers', { id: id('pm'), pool_id: pool.id, user_id: users[i].u.id, kids, can_drive: 1, seats: 5, status: 'active', kids_off: [], cant_drive: [], volunteer: [], joined_at: pool.created_at + k * 6e4 }));
      const all = fam.flatMap(([i, kids]) => kids.map(x => ({ kid_id: x.id, parent_id: users[i].u.id, name: x.name, grade: x.grade })));
      const rota = [5, 6, 3, 4, 6, 5, 4, 3, 6];
      let day = t - 15 * 864e5, k = 0;
      while (day < t - 864e5 && k < rota.length) {
        const dow = new Date(day).getDay();
        if (dow >= 1 && dow <= 5) {
          const d = new Date(day), at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 7, 45).getTime(), drv = users[rota[k++]].u.id;
          const events = all.flatMap((x, j) => [{ kid_id: x.kid_id, stage: 'boarded', at: at + j * 6e4, how: j % 2 ? 'tap' : 'scan' }, { kid_id: x.kid_id, stage: 'dropped', at: at + 22 * 6e4, how: 'tap' }]);
          store.insert('runs', { id: id('run'), pool_id: pool.id, date: ymd(day), at, driver_id: drv, kids: all, events, status: 'done', reminded_at: at - 13 * 36e5, started_at: at - 4 * 6e4, done_at: at + 23 * 6e4, created_at: at - 14 * 36e5 });
        }
        day += 864e5;
      }
    }
    return true;
  }
  function seed(store, { now, id }) {
    const t = now();
    const users = DRIVERS.map(([phone, name, gender, model, plate, color, seats, fuel, rs, rc]) => {
      const u = { id: id('usr'), phone, name, gender, email: null, verified: 1, id_verified: rc > 30 ? 1 : 0, id_doc_type: rc > 30 ? 'aadhaar' : null, id_last4: rc > 30 ? phone.slice(-4) : null, upi: name.split(' ')[0].toLowerCase() + '@okicici', contacts: [], auto_share: 0, rating_sum: Math.round(rc * (4.5 + (rs % 5) / 10)), rating_count: rc, trips: rc + 3, co2_g: rc * 2100, km_shared: rc * 17, created_at: t - 200 * 864e5 };
      store.insert('users', u);
      const v = { id: id('veh'), user_id: u.id, model, plate, color, seats, fuel, verified: 0, self_declared: 1, declared_at: t, reg_type: 'self-declared private', created_at: u.created_at };
      store.insert('vehicles', v);
      return { u, v };
    });
    for (const [di, origin, via, dest, h, seats, notes, women] of RIDES) {
      const { u, v } = users[di];
      const depart = Math.round((t + h * 36e5) / 3e5) * 3e5;
      store.insert('rides', { id: id('ride'), driver_id: u.id, vehicle_id: v.id, origin, dest, via, depart_at: depart, seats_total: seats, seats_left: seats, distance_km: E.routeKm([origin, ...via, dest]), price_mode: 'market', fixed_fare_per_km: null, women_only: women, notes, status: 'scheduled', created_at: t - 36e5 });
    }
    // Ride preferences, so riders can see what each car is like.
    const PREFS = [{ talk: 'quiet', ac: true, music: 'low', luggage: 'small' }, { talk: 'chatty', ac: true, music: 'any', luggage: 'boot' }, { talk: 'any', ac: true, music: 'off' }, { talk: 'quiet', ac: false, music: 'off', luggage: 'boot' }];
    users.forEach((x, i) => store.update('users', x.u.id, { prefs: PREFS[i % PREFS.length] }));
    // Usual drives (one tap to publish) for the first few drivers, from their first seeded ride.
    const hhmm = ts => { const d = new Date(ts); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
    for (const di of [0, 1, 4]) {
      const r = store.find('rides', { driver_id: users[di].u.id }).sort((a, b) => a.depart_at - b.depart_at)[0]; if (!r) continue;
      store.insert('plans', { id: id('pln'), driver_id: r.driver_id, vehicle_id: r.vehicle_id, origin: r.origin, dest: r.dest, via: r.via, time: hhmm(r.depart_at), days: [1, 2, 3, 4, 5], seats: r.seats_total, circle_id: null, circle_only: 0, max_detour_km: null, auto_accept_min: 4.5, women_only: r.women_only, notes: r.notes, pickup_note: '', auto_publish: 0, active: 1, published: [new Date(r.depart_at).toDateString()], created_at: t - 30 * 864e5 });
      store.update('rides', r.id, { auto_accept_min: 4.5 });
    }
    // Saath Circles (fictional sample names).
    const circle = (name, kind, extra, members) => { const c = { id: id('cir'), name, kind, owner_id: users[members[0]].u.id, created_at: t - 60 * 864e5, ...extra }; store.insert('circles', c); for (const i of members) store.insert('members', { id: id('mem'), circle_id: c.id, user_id: users[i].u.id, status: 'active', joined_at: t - 50 * 864e5 }); return c; };
    const acme = circle('Acme Technologies', 'office', { domain: 'acme.in' }, [1, 3]);
    const women = circle('Women commuters · IT corridor', 'women', {}, [0, 2, 4, 7]);
    const meadows = circle('Green Meadows Society', 'society', { code: '482193' }, [5, 6, 3, 4]);
    schoolRun(store, { now, id });
    for (const r of store.find('rides', { driver_id: users[2].u.id })) store.update('rides', r.id, { circle_id: women.id });
    for (const r of store.find('rides', { driver_id: users[1].u.id })) store.update('rides', r.id, { circle_id: acme.id });
    // Past shared trips within circles (last few weeks): drives the green leaderboard and reliability badges.
    const pairs = [[0, 2], [2, 4], [4, 7], [7, 0], [1, 3], [3, 1], [0, 4], [2, 7], [1, 3], [4, 0], [3, 1], [7, 2]];
    pairs.forEach(([di, ri], k) => {
      const drv = users[di], rider = users[ri];
      const tmpl = store.find('rides', { driver_id: drv.u.id })[0]; if (!tmpl) return;
      const dep = Math.round((t - (k + 1) * 2 * 864e5 - 3 * 36e5) / 3e5) * 3e5, km = E.routeKm([tmpl.origin, ...tmpl.via, tmpl.dest]);
      const rid = id('ride');
      store.insert('rides', { id: rid, driver_id: drv.u.id, vehicle_id: drv.v.id, origin: tmpl.origin, dest: tmpl.dest, via: tmpl.via, depart_at: dep, seats_total: 3, seats_left: 2, distance_km: km, price_mode: 'market', fixed_fare_per_km: null, women_only: 0, notes: '', status: 'completed', started_at: dep + 2 * 6e4, completed_at: dep + 50 * 6e4, created_at: dep - 864e5 });
      const q = E.quote({ segmentKm: km, fuel: drv.v.fuel, departAt: dep });
      store.insert('bookings', { id: id('bkg'), ride_id: rid, rider_id: rider.u.id, seats: 1, pickup: tmpl.origin, drop: tmpl.dest, segment_km: km, fare_per_seat: q.fare, fare: q.fare, fee: 0, amount: q.fare, multiplier: 1, status: 'completed', otp: '0000', pickup_at: dep, created_at: dep - 864e5, pay_mode: 'direct', paid_at: dep + 50 * 6e4, pay_method: k % 3 ? 'upi' : 'cash', paid_by: 'driver', completed_at: dep + 50 * 6e4, rated_driver: 1 });
    });
    // Recent searches, so the market multiplier has history to work from.
    const pick = z => E.LOCALITIES.find(l => l.zone === z).code;
    for (const [a, b, n] of CORR_DEMAND) for (let i = 0; i < n; i++) {
      store.insert('demand', { id: id('dem'), corridor: E.corridor(pick(a), pick(b)), slot: t + ((i % 6) / 2) * 36e5 + (a === 'WIT' ? 9 * 36e5 : 0), kind: 'search', created_at: t - (i % 5) * 36e5 });
    }
    return users.map(x => x.u);
  }
  seed.topUp = topUp;
  seed.schoolRun = schoolRun;
  return seed;
});
