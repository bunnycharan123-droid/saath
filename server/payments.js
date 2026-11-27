// Payment providers. Razorpay for production (UPI, cards, netbanking, wallets);
// a signed mock for local development and CI. Both expose the same interface.
const crypto = require('node:crypto');

const hmac = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

function razorpay({ keyId, keySecret, webhookSecret, payoutAccount }) {
  const auth = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
  async function call(path, body, base = 'https://api.razorpay.com/v1') {
    const res = await fetch(base + path, { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = await res.json();
    if (!res.ok) throw Object.assign(new Error(json?.error?.description || 'Payment gateway error'), { status: 502, code: 'GATEWAY' });
    return json;
  }
  return {
    name: 'razorpay',
    async createOrder({ amount, receipt, notes }) {
      const o = await call('/orders', { amount, currency: 'INR', receipt, notes, payment_capture: 1 });
      return { id: o.id, amount: o.amount, currency: o.currency, provider: 'razorpay', keyId };
    },
    // Razorpay Checkout returns razorpay_signature = HMAC_SHA256(order_id|payment_id, key_secret)
    async verifySignature({ orderId, paymentId, signature }) { return safeEq(hmac(keySecret, `${orderId}|${paymentId}`), signature); },
    verifyWebhook(rawBody, signature) { return !!webhookSecret && safeEq(hmac(webhookSecret, rawBody), signature || ''); },
    async refund({ paymentId, amount }) { return call(`/payments/${paymentId}/refund`, { amount, speed: 'optimum' }); },
    // RazorpayX payouts to the driver's UPI VPA (requires a RazorpayX account).
    async payout({ amount, upi, ref }) {
      if (!payoutAccount) return { id: 'manual_' + ref, status: 'queued' };
      const p = await call('/payouts', { account_number: payoutAccount, amount, currency: 'INR', mode: 'UPI', purpose: 'payout', reference_id: ref, fund_account: { account_type: 'vpa', vpa: { address: upi }, contact: { name: ref, type: 'vendor' } }, queue_if_low_balance: true });
      return { id: p.id, status: p.status };
    }
  };
}

function mock({ secret = 'saath_mock_secret' } = {}) {
  const orders = new Map();
  return {
    name: 'mock',
    async createOrder({ amount, receipt }) {
      const id = 'order_mock_' + crypto.randomBytes(6).toString('hex');
      orders.set(id, { amount, receipt });
      return { id, amount, currency: 'INR', provider: 'mock' };
    },
    // Simulates the hosted checkout: returns what Razorpay Checkout would hand the app.
    mockPay(orderId) {
      if (!orders.has(orderId)) throw Object.assign(new Error('Unknown order'), { status: 404, code: 'NO_ORDER' });
      const paymentId = 'pay_mock_' + crypto.randomBytes(6).toString('hex');
      return { orderId, paymentId, signature: hmac(secret, `${orderId}|${paymentId}`) };
    },
    async verifySignature({ orderId, paymentId, signature }) { return safeEq(hmac(secret, `${orderId}|${paymentId}`), signature || ''); },
    verifyWebhook(rawBody, signature) { return safeEq(hmac(secret, rawBody), signature || ''); },
    async refund({ paymentId, amount }) { return { id: 'rfnd_mock_' + crypto.randomBytes(4).toString('hex'), paymentId, amount }; },
    async payout({ ref }) { return { id: 'pout_mock_' + ref, status: 'processed' }; }
  };
}

module.exports = { razorpay, mock, hmac };
