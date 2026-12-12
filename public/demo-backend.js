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
  const svc = SaathService.createService({ store, payments, transit: window.SaathTransit, metro: window.SaathMetro, kyc: P.kyc(), traffic: P.traffic(), notify: P.notify(m => console.info('[demo notify]', m.kind, m.to, m.text)), now, id, randomDigits: rnd, randomToken, exposeOtp: true, appUrl: location.href.split('#')[0] });
  SaathSeed(store, { now, id });
  const compiled = SaathRoutes.map(([m, p, auth, h]) => ({ m, auth, h, re: new RegExp('^' + p.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$') }));
  window.SaathDemoBackend = {
    config: { provider: 'mock', demo: true, payMode: 'direct' },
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
