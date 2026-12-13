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
    ['GET', '/rides/search', false, (s, c) => s.search(c.uid, c.query)],
    ['GET', '/rides/:id', false, (s, c) => s.getRide(c.uid, c.params.id, c.query)],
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
    // commute mode, recurring seats, drive plans
    ['PUT', '/me/commute', true, (s, c) => s.setCommute(c.uid, c.body)],
    ['GET', '/commute', true, (s, c) => s.commuteToday(c.uid)],
    ['GET', '/subscriptions', true, (s, c) => s.mySubs(c.uid)],
    ['POST', '/subscriptions', true, (s, c) => s.subscribe(c.uid, c.body)],
    ['POST', '/subscriptions/:id/stop', true, (s, c) => s.unsubscribe(c.uid, c.params.id)],
    ['GET', '/plans', true, (s, c) => s.myPlans(c.uid)],
    ['POST', '/plans', true, (s, c) => s.savePlan(c.uid, c.body)],
    ['POST', '/plans/:id/publish', true, (s, c) => s.publishPlan(c.uid, c.params.id, c.body)],
    ['POST', '/plans/:id/delete', true, (s, c) => s.deletePlan(c.uid, c.params.id)],
    // Saath Circles
    ['GET', '/circles', false, (s, c) => s.listCircles(c.uid, c.query)],
    ['POST', '/circles', true, (s, c) => s.createCircle(c.uid, c.body)],
    ['POST', '/circles/:id/join', true, (s, c) => s.joinCircle(c.uid, { ...c.body, circleId: c.params.id })],
    ['POST', '/circles/:id/verify', true, (s, c) => s.verifyCircle(c.uid, { ...c.body, circleId: c.params.id })],
    ['POST', '/circles/:id/leave', true, (s, c) => s.leaveCircle(c.uid, c.params.id)],
    ['GET', '/leaderboard', false, s => s.leaderboard()],
    // School Run (society parents take turns driving children to school)
    ['GET', '/me/messages', true, (s, c) => s.myMessages(c.uid)],
    ['GET', '/school', true, (s, c) => s.schoolPools(c.uid)],
    ['POST', '/school/pools', true, (s, c) => s.schoolCreate(c.uid, c.body)],
    ['GET', '/school/pools/:id', true, (s, c) => s.schoolPool(c.uid, c.params.id)],
    ['POST', '/school/pools/:id/join', true, (s, c) => s.schoolJoin(c.uid, c.params.id, c.body)],
    ['POST', '/school/pools/:id/leave', true, (s, c) => s.schoolLeave(c.uid, c.params.id)],
    ['POST', '/school/pools/:id/day', true, (s, c) => s.schoolDay(c.uid, c.params.id, c.body)],
    ['POST', '/school/pools/:id/me', true, (s, c) => s.schoolMe(c.uid, c.params.id, c.body)],
    ['POST', '/school/pools/:id/practice', true, (s, c) => s.schoolPractice(c.uid, c.params.id)],
    ['GET', '/school/runs/:id', true, (s, c) => s.schoolRun(c.uid, c.params.id)],
    ['POST', '/school/runs/:id/start', true, (s, c) => s.schoolStart(c.uid, c.params.id)],
    ['POST', '/school/runs/:id/checkin', true, (s, c) => s.schoolCheckin(c.uid, c.params.id, c.body)],
    ['POST', '/school/runs/:id/location', true, (s, c) => s.schoolLocation(c.uid, c.params.id, c.body)],
    // demand, requests, approvals, backup
    ['POST', '/requests', true, (s, c) => s.requestRide(c.uid, c.body)],
    ['GET', '/requests', true, (s, c) => s.myRequests(c.uid)],
    ['POST', '/requests/:id/cancel', true, (s, c) => s.cancelRequest(c.uid, c.params.id)],
    ['GET', '/demand', true, (s, c) => s.demandForDriver(c.uid)],
    ['POST', '/bookings/:id/decide', true, (s, c) => s.decideRequest(c.uid, c.params.id, c.body)],
    ['GET', '/bookings/:id/backup', true, (s, c) => s.backupFor(c.uid, c.params.id)],
    // trip experience
    ['GET', '/bookings/:id/messages', true, (s, c) => s.listMessages(c.uid, c.params.id)],
    ['POST', '/bookings/:id/messages', true, (s, c) => s.sendMessage(c.uid, c.params.id, c.body)],
    ['POST', '/bookings/:id/call', true, (s, c) => s.callConnect(c.uid, c.params.id)],
    ['POST', '/bookings/:id/on-my-way', true, (s, c) => s.onMyWay(c.uid, c.params.id)],
    ['POST', '/bookings/:id/reached-home', true, (s, c) => s.reachedHome(c.uid, c.params.id)],
    ['POST', '/rides/:id/leaving', true, (s, c) => s.driverLeaving(c.uid, c.params.id)],
    // money and impact
    ['GET', '/fuel-covered', true, (s, c) => s.fuelCovered(c.uid, c.query)],
    ['GET', '/savings', true, (s, c) => s.savings(c.uid, c.query)],
    // smart travel
    ['GET', '/weather', false, s => s.weather()],
    ['GET', '/alerts', false, (s, c) => s.travelAlerts(c.query.from, c.query.to, [], Number(c.query.at) || undefined)],
    ['GET', '/events', false, s => s.listEvents()],
    ['POST', '/admin/events', false, (s, c) => s.addEvent(c.uid, c.body)],
    ['POST', '/trains/pickup', false, (s, c) => s.trainPickup(c.uid, c.body)],
    ['POST', '/airport', false, (s, c) => s.airportTrip(c.uid, c.body)],
    // WhatsApp (provider webhook; see server/index.js for signature checks)
    ['POST', '/whatsapp/inbound', false, (s, c) => s.whatsappInbound(c.body)],
    // Development checkout simulator (only mounted when the mock provider is active).
    ['POST', '/payments/mock/pay', true, async (s, c) => {
      if (!c.payments.mockPay) { const e = new Error('Not available'); e.status = 404; throw e; }
      return c.payments.mockPay(c.body.orderId);
    }]
  ];
});
