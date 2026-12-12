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

  return function seed(store, { now, id }) {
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
    // Recent searches, so the market multiplier has history to work from.
    const pick = z => E.LOCALITIES.find(l => l.zone === z).code;
    for (const [a, b, n] of CORR_DEMAND) for (let i = 0; i < n; i++) {
      store.insert('demand', { id: id('dem'), corridor: E.corridor(pick(a), pick(b)), slot: t + ((i % 6) / 2) * 36e5 + (a === 'WIT' ? 9 * 36e5 : 0), kind: 'search', created_at: t - (i % 5) * 36e5 });
    }
    return users.map(x => x.u);
  };
});
