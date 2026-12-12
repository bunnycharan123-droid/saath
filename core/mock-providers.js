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

  return { kyc, traffic, notify, COMMERCIAL };
});
