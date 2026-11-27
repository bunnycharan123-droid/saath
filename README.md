# Saath: carpooling for Hyderabad commuters

Saath lets drivers who are already making a trip (for example Kukatpally to HITEC City at 8:40) publish the empty seats in their car. Riders whose pickup and drop lie along that route can book a seat. The rider pays through Razorpay. The money is held in escrow and goes to the driver's wallet only after the trip is completed. Drivers withdraw their earnings to UPI.

The goal is fewer cars on the road. Every rider who shares a seat leaves a car at home, and the app tracks the km shared and the CO2 avoided.

## What's in the box

| Part | Where | What it does |
|---|---|---|
| Marketplace engine | `core/engine.js` | Hyderabad localities and demand zones, route matching (pickup and drop within 2.5 km of the driver's route, in the right order), dynamic cost-share pricing, CO2, cancellation policy |
| Service layer | `core/service.js` | All the business logic: OTP sign-in, profiles, vehicles, offering a ride, search, seat holds, bookings, payment verification, webhooks, cancellations and refunds, trip start, OTP boarding, completion, no-shows, ratings, wallet, payouts, market stats |
| Double-entry ledger | inside the service | Every rupee is posted as balanced entries across `gateway`, `escrow`, `platform`, `user:<id>` and `payout`, so the money can always be reconciled |
| REST API | `core/routes.js`, `server/index.js` | Express routes, HS256 JWT auth, rate limiting, security headers, webhook signature check |
| Database | `server/sqlite-store.js` | SQLite (built into Node 22), with indexes and transactions. The service only calls `insert/get/find/update/tx`, so moving to Postgres means replacing this one file |
| Payments | `server/payments.js` | Razorpay Orders, Checkout signature verification, refunds, webhooks, RazorpayX UPI payouts, plus a signed mock for development |
| Web app | `public/index.html` | Mobile-first app for riders and drivers with a live Hyderabad map |
| Demo build | `scripts/build-demo.js` | Bundles the same service into the page so the app runs without a server |
| Tests | `test/api.test.js` | Covers the whole money flow end to end: a forged signature is rejected, seat holds expire, refunds work, and the ledger nets to zero |

## Run it

```bash
npm install
cp .env.example .env      # optional; without Razorpay keys it uses the mock gateway
npm start                 # http://localhost:8080
npm test
npm run build:demo        # dist/saath-demo.html (needs no server)
```

In development the OTP is shown on screen. Sample drivers are seeded with rides over the next 36 hours. To try the driver side, sign in as `9800000001` (Priya). Her Kukatpally → HITEC ride is the next to leave.

## How pricing works (cost-share, demand-aware)

1. **Base share per seat** = car running cost per km × segment km ÷ 3. The running cost per km is ₹9.5 for petrol, ₹8 for diesel, ₹5.5 for CNG and ₹3.5 for EV, covering fuel and upkeep. The minimum is ₹30.
2. **Market multiplier** = 1 + 0.32·ln((demand+1)/(open seats+1)), plus 0.08 at peak hours (8–10:30 and 17:30–20:30).
   - Demand is the number of searches and bookings in the same zone-to-zone corridor (for example *Secunderabad → IT corridor*) within ±90 minutes over the last 7 days. A booking counts twice.
   - Supply is the open seats in that corridor in the same window.
3. The fare is held inside a **band of 0.8×–1.6× the base**. Drivers can choose market pricing or a fixed price, but a fixed price must also sit inside the band.
4. The rider also pays a **service fee** of 7%, with a minimum of ₹5. This fee is the platform's revenue. The driver gets the whole fare.

The band keeps fares in cost-sharing territory: a full car recovers roughly its running cost, not a taxi fare.

## Money flow

```
Book    → seat held 10 min, Razorpay order created
Pay     → signature verified (or webhook payment.captured)
          gateway −amount │ escrow +fare │ platform +fee
Board   → driver enters rider's 4-digit code
Complete→ escrow −fare │ driver wallet +fare
Withdraw→ driver wallet −x │ payout +x  (RazorpayX UPI)
Cancel  → rider ≥2h before: fare refunded (fee kept); ≥15 min: 50%; later: none, driver compensated
          driver cancels: everything refunded, including the fee
No-show → driver keeps 50%, rider refunded 50%
```

## API

All endpoints are under `/api` and use JSON. Send `Authorization: Bearer <token>` except on `auth/*`, `localities` and `market`.

`POST auth/otp` · `POST auth/verify` · `GET|PATCH me` · `POST vehicles` · `POST rides/quote` · `POST rides` · `GET rides/search?from&to&after&seats` · `GET rides/:id?from&to` · `POST rides/:id/start|complete|cancel` · `GET drives` · `GET trips` · `POST bookings` · `POST bookings/:id/confirm|cancel|board|rate` · `GET wallet` · `POST wallet/withdraw` · `GET market` · `POST webhooks/razorpay`

## Before going live

- **Regulation:** get a legal opinion and the Telangana Transport Department's position before launch. Carrying passengers in private (non-transport) cars through an app is regulated under the Motor Vehicles Act and the MoRTH Motor Vehicle Aggregator Guidelines, and it depends on state permission. The cost-share cap and the absence of driver profit are designed to support a carpooling (not taxi) position, but that has to be confirmed.
- **KYC:** verify driving licence and RC through Vahan/Sarathi APIs (via an API provider such as DigiLocker). Verify riders by Aadhaar-based eKYC or office email.
- **Maps:** switch from the built-in locality grid to geocoding and road routing from Google Maps or Ola Maps. Add live trip tracking and an SOS button that shares location with an emergency contact.
- **OTP SMS:** use MSG91 or a similar provider (needs DLT template registration in India).
- **Infrastructure:** Postgres (replace `sqlite-store.js`), Redis for the rate limits, a job runner for hold expiry and refunds, and push notifications.
- **Payments:** Razorpay KYC for a marketplace, RazorpayX or Route for driver payouts, GST on the service fee, and TDS (194-O) review.
