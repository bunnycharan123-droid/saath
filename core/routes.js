/* REST route table shared by the Express server and the in-browser demo backend. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SaathRoutes = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // [method, path, auth?, handler(svc, {uid, params, query, body, payments})]
  return [
    ['GET', '/localities', false, s => s.localities()],
    ['POST', '/auth/otp', false, (s, c) => s.requestOtp(c.body)],
    ['POST', '/auth/verify', false, (s, c) => s.verifyOtp(c.body)],
    ['GET', '/me', true, (s, c) => s.me(c.uid)],
    ['PATCH', '/me', true, (s, c) => s.updateProfile(c.uid, c.body)],
    ['POST', '/me/licence', true, (s, c) => s.verifyLicence(c.uid, c.body)],
    ['POST', '/me/id', true, (s, c) => s.verifyId(c.uid, c.body)],
    ['GET', '/traffic', true, (s, c) => s.routeTraffic(c.uid, c.query)],
    ['GET', '/share/:token', false, (s, c) => s.sharedTrip(c.params.token)],
    ['GET', '/rides/:id/board-qr', true, (s, c) => s.boardQr(c.uid, c.params.id)],
    ['POST', '/rides/:id/location', true, (s, c) => s.postLocation(c.uid, { ...c.body, rideId: c.params.id })],
    ['POST', '/bookings/:id/scan', true, (s, c) => s.scanBoard(c.uid, c.params.id, c.body)],
    ['POST', '/bookings/:id/location', true, (s, c) => s.postLocation(c.uid, { ...c.body, bookingId: c.params.id })],
    ['POST', '/bookings/:id/sos', true, (s, c) => s.sos(c.uid, c.params.id, c.body)],
    ['POST', '/vehicles', true, (s, c) => s.addVehicle(c.uid, c.body)],
    ['POST', '/rides/quote', true, (s, c) => s.suggestPrice(c.uid, c.body)],
    ['POST', '/rides', true, (s, c) => s.createRide(c.uid, c.body)],
    ['GET', '/rides/search', true, (s, c) => s.search(c.uid, c.query)],
    ['GET', '/rides/:id', true, (s, c) => s.getRide(c.uid, c.params.id, c.query)],
    ['POST', '/rides/:id/cancel', true, (s, c) => s.cancelRide(c.uid, c.params.id)],
    ['POST', '/rides/:id/start', true, (s, c) => s.startRide(c.uid, c.params.id)],
    ['POST', '/rides/:id/complete', true, (s, c) => s.completeRide(c.uid, c.params.id)],
    ['GET', '/drives', true, (s, c) => s.myDrives(c.uid)],
    ['GET', '/trips', true, (s, c) => s.myTrips(c.uid)],
    ['POST', '/bookings', true, (s, c) => s.createBooking(c.uid, c.body)],
    ['POST', '/bookings/:id/confirm', true, (s, c) => s.confirmPayment(c.uid, { ...c.body, bookingId: c.params.id })],
    ['POST', '/bookings/:id/cancel', true, (s, c) => s.cancelBooking(c.uid, c.params.id)],
    ['POST', '/bookings/:id/board', true, (s, c) => s.boardRider(c.uid, c.params.id, c.body.otp)],
    ['POST', '/bookings/:id/paid', true, (s, c) => s.markPaid(c.uid, c.params.id, c.body)],
    ['POST', '/bookings/:id/rate', true, (s, c) => s.rate(c.uid, c.params.id, c.body)],
    ['GET', '/wallet', true, (s, c) => s.wallet(c.uid)],
    ['POST', '/wallet/withdraw', true, (s, c) => s.withdraw(c.uid, c.body)],
    ['GET', '/market', false, s => s.market()],
    // Development checkout simulator (only mounted when the mock provider is active).
    ['POST', '/payments/mock/pay', true, async (s, c) => {
      if (!c.payments.mockPay) { const e = new Error('Not available'); e.status = 404; throw e; }
      return c.payments.mockPay(c.body.orderId);
    }]
  ];
});
