/*
 * Development / demo providers with the same interfaces as the production adapters in server/:
 *  - kyc:     driving licence + vehicle RC (Vahan) lookups
 *  - traffic: congestion-aware ETA (production: Google Routes API)
 *  - notify:  SMS / WhatsApp to emergency contacts (production: MSG91 / Gupshup / Twilio)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine'));
  else root.SaathMockProviders = factory(root.SaathEngine);
})(typeof self !== 'undefined' ? self : this, function (E) {
  'use strict';

  // Sample registry. Transport (yellow-plate) vehicles are refused; try one in the demo.
  const COMMERCIAL = {
    TS08UC5678: { vehicleClass: 'Motor Cab (LMV-TR)', permit: 'All India Tourist Permit', ownerName: 'Sri Sai Travels', model: 'Maruti Dzire Tour S', fuel: 'cng', color: 'White' },
    TS09UB1234: { vehicleClass: 'Motor Cab (LMV-TR)', permit: 'Contract Carriage', ownerName: 'R. Kumar', model: 'Toyota Etios', fuel: 'diesel', color: 'White' },
    TS07UA4321: { vehicleClass: 'Maxi Cab', permit: 'Contract Carriage', ownerName: 'Fleet Mobility Pvt Ltd', model: 'Maruti Ertiga Tour', fuel: 'cng', color: 'Silver' }
  };
  const OTHER_OWNER = { TS10AB9999: 'K. Lakshmi Devi' };

  function kyc() {
    return {
      name: 'mock',
      async verifyLicence({ dlNumber, dob, expectedName }) {
        const dl = String(dlNumber || '').toUpperCase().replace(/[\s-]/g, '');
        if (!/^[A-Z]{2}\d{13}$/.test(dl)) return { found: false };
        return { found: true, dlNumber: dl, name: expectedName, dob, validTill: '2041-05-31', classes: ['MCWG', 'LMV'], status: 'ACTIVE' };
      },
      // Production: DigiLocker consent flow via a KYC vendor; the mock accepts any well-formed number.
      async verifyId({ docType, docNumber, expectedName }) { return { verified: true, docType, name: expectedName }; },
      async lookupRC({ plate, expectedOwner }) {
        if (COMMERCIAL[plate]) return { found: true, plate, registrationType: 'transport', ...COMMERCIAL[plate], insuranceUpto: '2027-03-31', fitnessUpto: '2027-03-31', status: 'ACTIVE' };
        return { found: true, plate, registrationType: 'non-transport', vehicleClass: 'Motor Car (LMV)', permit: null, ownerName: OTHER_OWNER[plate] || expectedOwner, model: null, fuel: null, color: null, insuranceUpto: '2027-08-31', status: 'ACTIVE' };
      }
    };
  }

  function traffic() {
    return {
      name: 'model',
      async estimate({ from, to, via = [], departAt }) {
        const km = E.routeKm([from, ...via, to]);
        const t = E.trafficModel(from, to, departAt);
        const free = E.freeFlowMin(km);
        return { source: 'model', distanceKm: km, freeMin: free, durationMin: Math.round(free * t.factor), factor: t.factor, level: t.level, polyline: null };
      }
    };
  }

  function notify(log) {
    return { name: 'mock', async send({ to, text, kind }) { const m = { to, text, kind, at: Date.now() }; log && log(m); return { id: 'msg_' + Math.random().toString(36).slice(2, 9), ...m }; } };
  }

  // Weather for rain mode. The demo can switch rain on to see the effect; production uses Open-Meteo (server/providers.js).
  function weather(state = { mmPerHr: 0 }) {
    return { name: 'mock', state, async now() { return { mmPerHr: state.mmPerHr, raining: state.mmPerHr >= 0.3, source: 'mock' }; } };
  }
  const hash = s => [...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  // Train running status (production: a licensed NTES/IRCTC data vendor). Mock: deterministic times for any train number.
  function trains(clock = () => Date.now()) {
    return { name: 'mock', async status({ trainNo, station }) {
      const h = hash(trainNo + station), t = clock();
      const sched = Math.round((t + (20 + h % 240) * 6e4) / 3e5) * 3e5, delay = h % 3 === 0 ? 0 : (h % 37);
      return { trainNo, name: `Train ${trainNo}`, station, scheduled: sched, expected: sched + delay * 6e4, delayMin: delay, platform: 1 + h % 10, source: 'mock' };
    } };
  }
  // Flight status (production: an aviation data API). Mock: deterministic.
  function flights(clock = () => Date.now()) {
    return { name: 'mock', async status({ flightNo, at }) {
      const h = hash(flightNo); const sched = at || Math.round((clock() + (90 + h % 300) * 6e4) / 3e5) * 3e5, delay = h % 4 === 0 ? 0 : h % 41;
      return { flightNo, scheduled: sched, expected: sched + delay * 6e4, delayMin: delay, terminal: 'T1', source: 'mock' };
    } };
  }
  // Masked calling (production: Exotel / Knowlarity click-to-call bridge). Neither side sees the other's number.
  function calls() {
    return { name: 'mock', async connect({ ref }) { return { mode: 'bridge', proxyNumber: '+91 40 4' + String(hash(ref) % 1e7).padStart(7, '0'), sessionId: 'call_' + hash(ref + Date.now()).toString(36) }; } };
  }

  return { kyc, traffic, notify, weather, trains, flights, calls, COMMERCIAL };
});
