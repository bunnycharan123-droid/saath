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
| Providers | `server/providers.js`, `core/mock-providers.js` | Google Routes API traffic, Vahan/Sarathi KYC, SMS/WhatsApp messaging, with development mocks |
| Tests | `test/api.test.js` | Covers the whole money flow end to end (a forged signature is rejected, seat holds expire, refunds work, the ledger nets to zero), plus licence and RC checks with taxi rejection, QR boarding and wrong-car detection, deviation alerts, SOS, the share link and the daily ride cap |

## Private cars only: no taxis or cabs

Drivers must pass these checks before they can offer a ride:

1. **Driving licence (Sarathi):** the licence number and date of birth are verified. The licence must be valid, the name on it must match the profile, and one licence can be linked to only one account.
2. **Vehicle RC (Vahan):** the registration is looked up, and the app **refuses any transport/commercial registration**. That covers yellow-plate vehicles, Motor Cab or LMV-TR, Maxi Cab, and anything with a tourist or contract-carriage permit. Insurance must be current, the vehicle must not be blacklisted, and the RC owner must be the driver or a declared spouse, parent, child or sibling. A plate can be registered on only one account, and each driver can register up to 2 cars.
3. **Behaviour caps:** each driver can offer at most **2 rides a day** (out and back) and **10 a week**. Fares are capped at the cost-share band, so a full car only recovers its running cost and doing cab work through Saath doesn't pay.
4. Rides are shown only for verified private cars, and riders see a "Private registration checked on Vahan" badge.

## Live traffic (Google Maps)

- **Map:** with `GOOGLE_MAPS_BROWSER_KEY` set, the map becomes Google Maps with the live **TrafficLayer**: green, orange and red congestion on every road. Saath routes are drawn on top.
- **ETAs:** with `GOOGLE_MAPS_SERVER_KEY` set, every pickup-to-drop time uses the **Routes API with TRAFFIC_AWARE routing**. Results are cached per route for 15 minutes to control cost. Each ride shows its traffic level (light, moderate, heavy or severe), the delay against free-flow, and a traffic-aware drop time. Drivers see the traffic expected at the departure time they choose.
- **Without keys:** a built-in time-of-day congestion model for Hyderabad (morning into the IT corridor, evening out of it) is used instead.

## Safety

| Feature | How it works |
|---|---|
| **QR boarding** | When the trip starts, the driver's phone shows a one-trip QR code. The rider scans it with the camera, or a photo of it. If it is the wrong car, the app says so and tells them not to board. If it is right, the rider is marked on board, the plate is confirmed, and the driver is notified. The 4-digit code remains as a backup. |
| **Live trip sharing** | Each confirmed booking gets an unguessable link (`/#trip-…`) that the rider can share on WhatsApp. Anyone with the link sees the car, plate, driver, pickup and drop, and the live location, with no app or login needed. The page refreshes every 10 seconds, and the link expires 6 hours after the trip. |
| **Auto-share** | Riders save up to 3 emergency contacts. With auto-share on, those contacts get the trip link by SMS as soon as the trip starts. |
| **Route-deviation alerts** | The driver's (and rider's) phone posts GPS every 15 seconds. If the car goes more than 1.5 km off the published route, the rider is alerted, plus their contacts if auto-share is on. |
| **SOS** | One tap sends the rider's location, the car number, the driver's details and the live link to their emergency contacts and the Saath safety desk. It also opens a one-tap call to **112**. |
| **Women-only rides** | Women drivers can restrict a ride to women riders. |

## Hyderabad Metro data (HMRL GTFS) — loaded

The real HMRL feed (version of 1 December 2026: 57 stations, Red, Green and Blue lines, 2,840 trips, the full fare table and the track shapes) is imported into `core/metro-data.js`. HMRL's terms allow commercial and non-commercial use **with the attribution "Contains data provided by Hyderabad Metro Rail Ltd."**, which the app shows wherever the data appears.

```bash
node scripts/import-metro.js Telangana_opendata_gtfs_hmrl_01_December_2026.zip   # regenerate core/metro-data.js
```

What the app does with it:
- **Metro option on every search:** nearest stations at both ends (within a 1.6 km walk), the lines, the interchange (Ameerpet, MGBS, or the Parade Ground walkway), how often trains run at peak and off-peak, time on the train, door-to-door time including walking and waiting, and the HMRL fare.
- **Safe meeting points:** if a metro station is within 800 m, pickup and drop happen outside it, because stations are CCTV-covered and staffed. Otherwise the app uses the busiest TGSRTC stop.
- **More places:** 23 stations away from the built-in localities (Paradise, Nagole, RTC Cross Roads and others) are added as pickup and drop places.
- **Map:** the three lines are drawn in their official colours, with stations shown when you zoom in.

## TGSRTC bus data (GTFS)

Saath uses TGSRTC's open GTFS feed (stops, routes, trips and timetables), published under the Telangana Open Data policy. TGSRTC's terms allow commercial and non-commercial use **with the attribution "Contains data provided by TGSRTC"**, which the app shows wherever the data appears. Saath must not suggest it is endorsed by TGSRTC.

```bash
node scripts/import-gtfs.js Telangana_opendata_gtfs_TGSRTC_25_September_2026.zip   # writes core/transit-data.js
```

What the app does with it:
- **Bus alternative:** search results show direct TGSRTC routes between pickup and drop, how often they run at peak, the typical bus travel time, and the first and last bus. Routes with no direct bus are marked as gaps that a shared car can fill.
- **Safe meeting points:** each locality's busiest TGSRTC stop becomes the suggested pickup and drop point. These are public, well-known places, and the drop is shown to the driver.
- **More places to pick from:** busy bus hubs that are more than 2.2 km from any built-in locality are added as extra places riders can choose.
- **Planning:** `transitGap()` flags corridors with thin bus service (no direct bus, or one less often than every 20 minutes at peak). That's where to recruit drivers first.

The feed is refreshed monthly. Re-request it from https://www.tgsrtc.telangana.gov.in/open-data and run the importer again.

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

`POST auth/otp` · `POST auth/verify` · `GET|PATCH me` · `POST me/licence` · `POST vehicles` · `GET traffic?from&to&via&at` · `GET rides/:id/board-qr` · `POST rides/:id/location` · `POST bookings/:id/scan|location|sos` · `GET share/:token` · `POST rides/quote` · `POST rides` · `GET rides/search?from&to&after&seats` · `GET rides/:id?from&to` · `POST rides/:id/start|complete|cancel` · `GET drives` · `GET trips` · `POST bookings` · `POST bookings/:id/confirm|cancel|board|rate` · `GET wallet` · `POST wallet/withdraw` · `GET market` · `POST webhooks/razorpay`

## Before going live

- **Regulation:** get a legal opinion and the Telangana Transport Department's position before launch. Carrying passengers in private (non-transport) cars through an app is regulated under the Motor Vehicles Act and the MoRTH Motor Vehicle Aggregator Guidelines, and it depends on state permission. The cost-share cap and the absence of driver profit are designed to support a carpooling (not taxi) position, but that has to be confirmed.
- **KYC:** verify driving licence and RC through Vahan/Sarathi APIs (via an API provider such as DigiLocker). Verify riders by Aadhaar-based eKYC or office email.
- **Maps:** add Places autocomplete so riders can use any address, not only the built-in localities. Google Maps keys are already supported.
- **KYC vendor:** set `KYC_API_BASE`/`KYC_API_TOKEN` and check the field mapping in `server/providers.js` against your vendor's Vahan/Sarathi response format.
- **SMS:** OTP, trip-share, deviation and SOS messages go to `SMS_WEBHOOK_URL` (MSG91, Gupshup and similar), which needs DLT template registration in India. Staff a safety desk number in `SAFETY_DESK_PHONE`.
- **Native app:** wrap the app (or rebuild it) as an Android/iOS app for background GPS during trips. Browsers stop location updates when the screen is off.
- **Infrastructure:** Postgres (replace `sqlite-store.js`), Redis for the rate limits, a job runner for hold expiry and refunds, and push notifications.
- **Payments:** Razorpay KYC for a marketplace, RazorpayX or Route for driver payouts, GST on the service fee, and TDS (194-O) review.
