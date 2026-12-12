/* In-browser backend for the hosted demo: same service + routes as the server, memory store, mock payments. */
(function () {
  'use strict';
  const store = SaathMemoryStore();
  let n = 0;
  const rnd = k => Array.from(crypto.getRandomValues(new Uint8Array(k)), b => b % 10).join('');
  const id = p => `${p}_${Date.now().toString(36)}${(n++).toString(36)}${rnd(4)}`;
  const sig = s => { let x = 2166136261; for (const c of s) x = Math.imul(x ^ c.charCodeAt(0), 16777619); return 'sig_' + (x >>> 0).toString(16); };
  const payments = {
    name: 'mock',
    async createOrder({ amount }) { return { id: 'order_demo_' + rnd(10), amount, currency: 'INR', provider: 'mock' }; },
    mockPay(orderId) { const paymentId = 'pay_demo_' + rnd(10); return { orderId, paymentId, signature: sig(orderId + '|' + paymentId) }; },
    async verifySignature({ orderId, paymentId, signature }) { return sig(orderId + '|' + paymentId) === signature; },
    async refund() { return { id: 'rfnd_demo_' + rnd(6) }; },
    async payout({ ref }) { return { id: 'pout_' + ref, status: 'processed' }; }
  };
  const now = () => Date.now();
  const P = SaathMockProviders;
  const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
  const inbox = [];
  const wx = P.weather({ mmPerHr: 0 });
  // Demo-only sample flood points and event, clearly labelled — production loads the official GHMC/HYDRAA list.
  const hotspots = [{ name: 'Demo flood point A', lat: 17.4290, lng: 78.4510, sample: true }, { name: 'Demo flood point B', lat: 17.4480, lng: 78.3830, sample: true }, { name: 'Demo flood point C', lat: 17.4400, lng: 78.4980, sample: true }];
  const svc = SaathService.createService({ store, payments, transit: window.SaathTransit, metro: window.SaathMetro, rail: window.SaathRail, kyc: P.kyc(), traffic: P.traffic(),
    notify: P.notify(m => { inbox.push(m); if (inbox.length > 200) inbox.shift(); console.info('[demo notify]', m.kind, m.to, m.text); }),
    weather: wx, trains: P.trains(now), flights: P.flights(now), calls: P.calls(), hotspots, adminToken: 'demo',
    now, id, randomDigits: rnd, randomToken, exposeOtp: true, appUrl: location.href.split('#')[0] });
  SaathSeed(store, { now, id });
  svc.addEvent(null, { name: 'Demo event: cricket match', place: 'Uppal stadium', lat: 17.4065, lng: 78.5505, radiusKm: 2.5, startsAt: now() + 60 * 6e4, endsAt: now() + 5 * 36e5, factor: 1.35, adminKey: 'demo' });
  setInterval(() => svc.tick().catch(() => {}), 30e3);
  const compiled = SaathRoutes.map(([m, p, auth, h]) => ({ m, auth, h, re: new RegExp('^' + p.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$') }));
  window.SaathDemoBackend = {
    config: { provider: 'mock', demo: true, payMode: 'direct' },
    setRain(mm) { wx.state.mmPerHr = mm; },
    inbox(phone) { return inbox.filter(m => !phone || m.to === phone).slice(-30); },
    async request(method, path, body, token) {
      const [p, qs] = path.split('?');
      const r = compiled.find(x => x.m === method && x.re.test(p));
      if (!r) throw Object.assign(new Error('No such endpoint'), { status: 404 });
      if (r.auth && !(token && store.get('users', token))) throw Object.assign(new Error('Please sign in'), { status: 401 });
      await new Promise(res => setTimeout(res, 60)); // feel of a network
      const out = await r.h(svc, { uid: token, params: p.match(r.re).groups || {}, query: Object.fromEntries(new URLSearchParams(qs || '')), body: body || {}, payments });
      if (p === '/auth/verify') out.token = out.user.id;
      return JSON.parse(JSON.stringify(out));
    }
  };
})();
