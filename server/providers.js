// Production adapters for traffic, KYC and messaging. Each falls back to the mock in core/mock-providers.js
// when its keys are not configured, so the app runs end to end in development.
const E = require('../core/engine');
const mocks = require('../core/mock-providers');

// ---- Live traffic: Google Routes API (computeRoutes, TRAFFIC_AWARE) ----
// https://developers.google.com/maps/documentation/routes/compute_route_directions
function googleTraffic({ serverKey }) {
  const sec = d => Number(String(d || '0s').replace('s', '')) || 0;
  const ll = c => ({ location: { latLng: { latitude: E.BY_CODE[c].lat, longitude: E.BY_CODE[c].lng } } });
  return {
    name: 'google',
    async estimate({ from, to, via = [], departAt }) {
      const body = {
        origin: ll(from), destination: ll(to), intermediates: via.map(ll), travelMode: 'DRIVE', routingPreference: 'TRAFFIC_AWARE',
        // departureTime must not be in the past; omit it for "now"
        ...(departAt > Date.now() + 60e3 ? { departureTime: new Date(departAt).toISOString() } : {})
      };
      const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': serverKey, 'X-Goog-FieldMask': 'routes.duration,routes.staticDuration,routes.distanceMeters,routes.polyline.encodedPolyline' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(4000)
      });
      const j = await res.json();
      const r = j.routes?.[0];
      if (!res.ok || !r) throw new Error(j.error?.message || 'Routes API error');
      const dur = sec(r.duration) / 60, stat = sec(r.staticDuration) / 60 || dur;
      const factor = Math.round((dur / stat) * 100) / 100;
      return { source: 'google', distanceKm: Math.round(r.distanceMeters / 100) / 10, freeMin: Math.round(stat), durationMin: Math.round(dur), factor, level: E.trafficLevel(factor), polyline: r.polyline?.encodedPolyline || null };
    }
  };
}

// ---- KYC: driving licence (Sarathi) + vehicle RC (Vahan) through a licensed verification API vendor ----
// Vendors such as Surepass, IDfy, Signzy or Gridlines expose Vahan/Sarathi lookups. Set KYC_API_BASE/KYC_API_TOKEN
// and adjust the two mapping functions below to the vendor's response format (field names differ by vendor).
function httpKyc({ base, token }) {
  async function post(path, body) {
    const res = await fetch(base + path, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    const j = await res.json().catch(() => ({}));
    if (res.status === 404 || res.status === 422) return null;
    if (!res.ok) throw Object.assign(new Error('Verification service unavailable, try again'), { status: 502, code: 'KYC_DOWN' });
    return j.data || j.result || j;
  }
  return {
    name: 'http',
    async verifyLicence({ dlNumber, dob }) {
      const d = await post('/driving-license', { id_number: dlNumber, dob });
      if (!d) return { found: false };
      return { found: true, dlNumber, name: d.name, dob: d.dob, validTill: d.doe || d.valid_till || null, classes: d.vehicle_classes || [], status: (d.status || 'ACTIVE').toUpperCase() };
    },
    // Optional ID badge. Vendor endpoints follow the common Indian KYC API shape (pan, aadhaar-validation, driving-license, passport, voter-id).
    async verifyId({ docType, docNumber }) {
      const path = { pan: '/pan', aadhaar: '/aadhaar-validation', dl: '/driving-license', passport: '/passport', voter: '/voter-id' }[docType];
      const d = await post(path, { id_number: docNumber });
      return d ? { verified: d.valid !== false, name: d.name || d.full_name || null } : { verified: false };
    },
    async lookupRC({ plate }) {
      const d = await post('/rc-full', { id_number: plate });
      if (!d) return { found: false };
      const cls = d.vehicle_category_description || d.vehicle_class || d.vehicle_category || '';
      const transport = /transport|commercial|cab|taxi|goods|-tr\b|maxi/i.test(cls) || /^(yes|true|y)$/i.test(String(d.is_commercial || '')) || !!d.permit_type;
      return {
        found: true, plate, registrationType: transport ? 'transport' : 'non-transport', vehicleClass: cls, permit: d.permit_type || null,
        ownerName: d.owner_name, model: [d.maker_description, d.maker_model].filter(Boolean).join(' ') || null,
        fuel: { PETROL: 'petrol', DIESEL: 'diesel', CNG: 'cng', 'PETROL/CNG': 'cng', ELECTRIC: 'ev', 'ELECTRIC(BOV)': 'ev' }[String(d.fuel_type || '').toUpperCase()] || null,
        color: d.color || null, insuranceUpto: d.insurance_upto || null, status: d.blacklist_status ? 'BLACKLISTED' : 'ACTIVE'
      };
    }
  };
}

// ---- Messaging: POSTs {to, text, kind} to your SMS/WhatsApp gateway (MSG91, Gupshup, Twilio...). DLT templates needed in India. ----
function webhookNotify({ url, token, safetyDesk }) {
  return {
    name: 'webhook',
    async send({ to, text, kind }) {
      const dest = to === 'SAFETY_DESK' ? safetyDesk : to;
      if (!dest) return { id: null };
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify({ to: dest, text, kind }) });
      return { id: res.headers.get('x-message-id') || String(res.status) };
    }
  };
}

function fromEnv(env) {
  return {
    traffic: env.GOOGLE_MAPS_SERVER_KEY ? googleTraffic({ serverKey: env.GOOGLE_MAPS_SERVER_KEY }) : mocks.traffic(),
    kyc: env.KYC_API_BASE ? httpKyc({ base: env.KYC_API_BASE, token: env.KYC_API_TOKEN }) : mocks.kyc(),
    notify: env.SMS_WEBHOOK_URL ? webhookNotify({ url: env.SMS_WEBHOOK_URL, token: env.SMS_WEBHOOK_TOKEN, safetyDesk: env.SAFETY_DESK_PHONE }) : mocks.notify(m => console.log(`[notify:${m.kind}] → ${m.to}: ${m.text}`))
  };
}

module.exports = { fromEnv, googleTraffic, httpKyc, webhookNotify };
