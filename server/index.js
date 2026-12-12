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
  const JWT_SECRET = env.JWT_SECRET || (prod ? null : 'dev-only-secret-change-me');
  if (!JWT_SECRET) throw new Error('JWT_SECRET is required in production');

  const payments = env.RAZORPAY_KEY_ID
    ? providers.razorpay({ keyId: env.RAZORPAY_KEY_ID, keySecret: env.RAZORPAY_KEY_SECRET, webhookSecret: env.RAZORPAY_WEBHOOK_SECRET, payoutAccount: env.RAZORPAYX_ACCOUNT })
    : providers.mock();
  if (prod && payments.name === 'mock') throw new Error('Configure Razorpay keys for production');

  const store = opts.store || createSqliteStore(env.DB_FILE || path.join(__dirname, '..', 'data', 'saath.db'));
  const now = opts.now || (() => Date.now());
  const id = p => `${p}_${crypto.randomBytes(8).toString('hex')}`;
  const randomDigits = n => String(crypto.randomInt(0, 10 ** n)).padStart(n, '0');
  const { traffic, kyc, notify } = { ...services.fromEnv(env), ...(opts.providers || {}) };
  if (prod && (kyc.name === 'mock')) throw new Error('Configure KYC_API_BASE for licence and RC verification in production');
  const randomToken = () => crypto.randomBytes(12).toString('hex');
  const svc = createService({ store, payments, kyc, traffic, notify, transit, metro, now, id, randomDigits, randomToken, exposeOtp: !prod, appUrl: env.APP_URL || '', payMode: env.PAYMENT_MODE || 'direct' });

  if (env.SEED !== 'false' && !store.find('users', {}).length) seed(store, { now, id });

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
  app.get('/api/health', (req, res) => res.json({ ok: true, provider: payments.name }));
  app.get('/api/config', (req, res) => res.json({ payMode: (env.PAYMENT_MODE || 'direct') === 'online' ? 'online' : 'direct', provider: payments.name, razorpayKeyId: env.RAZORPAY_KEY_ID || null, googleMapsKey: env.GOOGLE_MAPS_BROWSER_KEY || null, traffic: traffic.name, kyc: kyc.name, transit: transit.available ? { feedVersion: transit.feedVersion, attribution: transit.attribution } : null, demo: !prod }));

  for (const [method, p, auth, handler] of routes) {
    if (p === '/payments/mock/pay' && payments.name !== 'mock') continue;
    app[method.toLowerCase()]('/api' + p, async (req, res) => {
      try {
        let uid = null;
        if (auth) { uid = verify((req.get('authorization') || '').replace(/^Bearer /, '')); if (!uid) throw new AppError(401, 'AUTH', 'Please sign in'); }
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
  app.get('/vendor/jsQR.js', (req, res) => res.sendFile(require.resolve('jsqr/dist/jsQR.js')));
  app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));

  const timer = setInterval(() => svc.expireHolds(), 60e3); timer.unref();
  return { app, svc, store, payments };
}

if (require.main === module) {
  require('node:fs').mkdirSync(path.join(__dirname, '..', 'data'), { recursive: true });
  const { app, payments } = createApp();
  const port = Number(process.env.PORT) || 8080;
  app.listen(port, () => console.log(`Saath running on http://localhost:${port}  (payments: ${payments.name})`));
}

module.exports = { createApp };
