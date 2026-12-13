// Saath API server.  `npm start`  →  http://localhost:8080
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { createService, AppError } = require('../core/service');
const routes = require('../core/routes');
const seed = require('../core/seed');
const { createSqliteStore } = require('./sqlite-store');
const providers = require('./payments');
const services = require('./providers');
const transit = require('../core/transit');
const metro = require('../core/metro');

function loadEnv() {
  try {
    for (const line of require('node:fs').readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* no .env */ }
}

function createApp(opts = {}) {
  loadEnv();
  const env = { ...process.env, ...opts.env };
  const prod = env.NODE_ENV === 'production';
  // DEMO_MODE: a public demo — sign-in codes shown on screen (no SMS needed), WhatsApp simulator on, sample rides kept topped up.
  const demo = env.DEMO_MODE === 'true';
  const JWT_SECRET = env.JWT_SECRET || (prod ? null : 'dev-only-secret-change-me');
  if (!JWT_SECRET) throw new Error('JWT_SECRET is required in production');

  const payments = env.RAZORPAY_KEY_ID
    ? providers.razorpay({ keyId: env.RAZORPAY_KEY_ID, keySecret: env.RAZORPAY_KEY_SECRET, webhookSecret: env.RAZORPAY_WEBHOOK_SECRET, payoutAccount: env.RAZORPAYX_ACCOUNT })
    : providers.mock();
  if (prod && !demo && env.PAYMENT_MODE === 'online' && payments.name === 'mock') throw new Error('Configure Razorpay keys for PAYMENT_MODE=online');

  const store = opts.store || createSqliteStore(env.DB_FILE || path.join(__dirname, '..', 'data', 'saath.db'));
  const now = opts.now || (() => Date.now());
  const id = p => `${p}_${crypto.randomBytes(8).toString('hex')}`;
  const randomDigits = n => String(crypto.randomInt(0, 10 ** n)).padStart(n, '0');
  const { traffic, kyc, notify, weather, trains, flights, calls } = { ...services.fromEnv(env), ...(opts.providers || {}) };
  const rail = require('../core/rail');
  const hotspots = (() => { try { return require(env.HOTSPOTS_FILE || '../core/hotspots-data'); } catch { return []; } })();
  const randomToken = () => crypto.randomBytes(12).toString('hex');
  const svc = createService({ store, payments, kyc, traffic, notify, transit, metro, now, id, randomDigits, randomToken, exposeOtp: !prod || demo, appUrl: env.APP_URL || '', payMode: env.PAYMENT_MODE || 'direct', weather, trains, flights, calls, rail, hotspots, adminToken: env.ADMIN_TOKEN || null });

  if (env.SEED !== 'false' && !store.find('users', {}).length) seed(store, { now, id });
  if (demo) seed.schoolRun(store, { now, id });

  // ---- tokens (HS256 JWT) ----
  const b64 = s => Buffer.from(s).toString('base64url');
  const sign = data => crypto.createHmac('sha256', JWT_SECRET).update(data).digest('base64url');
  const issue = uid => { const h = b64('{"alg":"HS256","typ":"JWT"}'), p = b64(JSON.stringify({ sub: uid, iat: Math.floor(now() / 1000), exp: Math.floor(now() / 1000) + 30 * 86400 })); return `${h}.${p}.${sign(h + '.' + p)}`; };
  const verify = tok => {
    const [h, p, s] = String(tok || '').split('.');
    if (!h || !p || !s || sign(h + '.' + p).length !== s.length || !crypto.timingSafeEqual(Buffer.from(sign(h + '.' + p)), Buffer.from(s))) return null;
    const c = JSON.parse(Buffer.from(p, 'base64url').toString());
    return c.exp * 1000 > now() ? c.sub : null;
  };

  // ---- tiny rate limiter for auth endpoints ----
  const hits = new Map();
  const limit = (key, max, winMs) => { const t = now(), arr = (hits.get(key) || []).filter(x => t - x < winMs); arr.push(t); hits.set(key, arr); return arr.length <= max; };

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' }); next(); });

  // Webhook needs the raw body for signature verification — mount before JSON parser.
  app.post('/api/webhooks/razorpay', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
    const raw = req.body.toString('utf8');
    if (!payments.verifyWebhook(raw, req.get('x-razorpay-signature'))) return res.status(400).json({ error: { code: 'BAD_SIGNATURE', message: 'Invalid webhook signature' } });
    try { res.json(await svc.handleWebhook(JSON.parse(raw))); } catch (e) { console.error(e); res.status(500).json({ error: { code: 'WEBHOOK', message: 'Failed' } }); }
  });

  app.use(express.json({ limit: '100kb' }));
  // WhatsApp Cloud API webhook verification + message normalisation. Messages must carry the shared secret
  // (X-Saath-Webhook header from your gateway, or Meta's verify flow) — otherwise anyone could book as anyone.
  app.get('/api/whatsapp/inbound', (req, res) => (req.query['hub.verify_token'] && req.query['hub.verify_token'] === env.WHATSAPP_VERIFY_TOKEN ? res.send(String(req.query['hub.challenge'] || '')) : res.sendStatus(403)));
  const whatsappBody = req => {
    if (!env.WHATSAPP_WEBHOOK_SECRET || req.get('x-saath-webhook') !== env.WHATSAPP_WEBHOOK_SECRET) {
      if ((prod && !demo) || env.WHATSAPP_WEBHOOK_SECRET) throw new AppError(403, 'FORBIDDEN', 'Webhook secret missing');
    }
    const m = req.body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
    return m ? { from: m.from, text: m.text?.body || m.button?.text || '' } : req.body;
  };
  app.get('/api/health', (req, res) => res.json({ ok: true, provider: payments.name }));
  app.get('/api/config', (req, res) => res.json({ waSim: !prod || demo, whatsappNumber: env.WHATSAPP_NUMBER || null, payMode: (env.PAYMENT_MODE || 'direct') === 'online' ? 'online' : 'direct', provider: payments.name, razorpayKeyId: env.RAZORPAY_KEY_ID || null, googleMapsKey: env.GOOGLE_MAPS_BROWSER_KEY || null, traffic: traffic.name, liveTraffic: traffic.name === 'google', kyc: kyc.name, transit: transit.available ? { feedVersion: transit.feedVersion, attribution: transit.attribution } : null, demo: !prod || demo }));

  for (const [method, p, auth, handler] of routes) {
    if (p === '/payments/mock/pay' && payments.name !== 'mock') continue;
    app[method.toLowerCase()]('/api' + p, async (req, res) => {
      try {
        let uid = null;
        const bearer = (req.get('authorization') || '').replace(/^Bearer /, '');
        if (auth) { uid = verify(bearer); if (!uid) throw new AppError(401, 'AUTH', 'Please sign in'); }
        else if (bearer) uid = verify(bearer); // optional sign-in: guests can browse rides
        if (p === '/whatsapp/inbound') req.body = whatsappBody(req);
        if (p === '/admin/events') req.body = { ...req.body, adminKey: req.get('x-admin-token') };
        if (p.startsWith('/auth/') && !limit(req.ip + p, 10, 10 * 60e3)) throw new AppError(429, 'RATE', 'Too many attempts, try again in a few minutes');
        const out = await handler(svc, { uid, params: req.params, query: req.query, body: req.body || {}, payments });
        if (p === '/auth/verify') out.token = issue(out.user.id);
        res.json(out);
      } catch (e) {
        const status = e.status || 500;
        if (status >= 500) console.error(e);
        res.status(status).json({ error: { code: e.code || 'ERROR', message: status >= 500 && prod ? 'Something went wrong' : e.message } });
      }
    });
  }
  app.use('/api', (req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No such endpoint' } }));
  app.get('/vendor/qrcode.js', (req, res) => res.sendFile(require.resolve('qrcode-generator/qrcode.js')));
  app.get('/vendor/nlu.js', (req, res) => res.sendFile(path.join(__dirname, '..', 'core', 'nlu.js')));
  app.get('/vendor/jsQR.js', (req, res) => res.sendFile(require.resolve('jsqr/dist/jsQR.js')));
  app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));

  const timer = setInterval(() => { svc.tick().catch(e => console.error('tick', e)); if (demo) seed.topUp(store, { now, id }); }, 60e3); timer.unref();
  if (demo) seed.topUp(store, { now, id });
  return { app, svc, store, payments };
}

if (require.main === module) {
  require('node:fs').mkdirSync(path.join(__dirname, '..', 'data'), { recursive: true });
  const { app, payments } = createApp();
  const port = Number(process.env.PORT) || 8080;
  app.listen(port, () => console.log(`Saath running on http://localhost:${port}  (payments: ${payments.name})`));
}

module.exports = { createApp };
