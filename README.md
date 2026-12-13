# Saath: carpooling for Hyderabad commuters

Saath lets drivers who are already making a trip (for example Kukatpally to HITEC City at 8:40) publish the empty seats in their car. Riders whose pickup and drop lie along that route can book a seat. By default it works the way BlaBlaCar does in India: anyone signs in with their mobile number, drivers add their own private car without documents, the seat is booked instantly, and the rider pays the driver in cash or UPI at the end of the trip. Saath takes no fee and holds no money. A prepaid mode (Razorpay escrow, driver wallet, UPI payouts) is built in and can be switched on later with `PAYMENT_MODE=online`.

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
| Providers | `server/providers.js`, `core/mock-providers.js` | Google Routes API traffic, optional ID check, SMS/WhatsApp messaging, with development mocks |
| Tests | `test/*.test.js` | `direct.test.js` covers the default flow (no-document car, optional ID, instant booking, pay the driver, late-cancel record). `api.test.js` covers the prepaid mode end to end (a forged signature is rejected, seat holds expire, refunds work, the ledger nets to zero), plus QR boarding and wrong-car detection, deviation alerts, SOS, the share link and the daily ride cap |

## Onboarding and trust (the BlaBlaCar model)

There is no licence or RC check, so there is no per-driver verification cost and no regulator-grade KYC to run.

1. **Mobile number (OTP):** required for everyone. This is the only mandatory check.
2. **Self-declared private car:** the driver enters plate, model, colour and fuel, and ticks a declaration that it is their own private (white-plate) car, not a taxi or commercial vehicle. A plate can be on only one account; up to 2 cars per driver.
3. **Optional government ID:** Aadhaar, PAN, driving licence, passport or voter ID earns a "ID verified" badge that riders look for. Only the document type and last 4 characters are stored. In production this runs through DigiLocker or a KYC vendor, paid per check only for members who opt in (`KYC_API_BASE`).
4. **Reputation:** star ratings, trip count, and late cancellations (under 2 hours) shown on the profile.
5. **Behaviour caps that keep it carpooling, not cab work:** at most **2 rides a day** and **10 a week** per driver, and fares capped at a share of running cost.

## School Run

Parents in the same apartment society take turns driving their children to the same school — no money changes hands.

- **Trust from the society**, not KYC: only members of the society circle (joined with its invite code) can see or join its school runs and the children's first names.
- **Fair turns**: the driver earns one credit for every other family's child carried; each family uses one for every child someone else drives. Balances always add up to zero. The roster picks volunteers first, then the family with the fewest turns, and adds a second car when children outnumber seats.
- **Gate-to-gate handover**: the driver checks each child in (scanning the child's QR card, or a tap) and out at the drop. The parent gets a WhatsApp message at both points, a live location link while the run is on, and a late alert if a child is in the car but not dropped 75 minutes after the start.
- **Changes in one tap**: "I can't drive" (the next parent is asked and told), "I'll drive" (volunteer) and "My child is off" for any coming day. Tomorrow's driver is fixed at 6 pm and reminded.

## Deploy a live demo

Railway (or any Docker host): deploy this repo with the Dockerfile and set `NODE_ENV=production`, `DEMO_MODE=true`, `JWT_SECRET=<long random string>`, `TZ=Asia/Kolkata`. Mount a volume at `/data` to keep sign-ups and bookings across restarts. In demo mode anyone can sign in (the code is shown on screen), the sample drivers' rides are topped up every minute, and nothing is charged.

## Built for the daily commute

| Area | What it does |
|---|---|
| **Commute mode** | Save home, office and usual times once. The home screen shows your next leg ("To office · 08:40") with the best 1–2 cars and a one-tap **Book** button, or your booked seat. Drivers see their usual drive with **Publish** and how many riders want it. App shortcuts: *Book my commute*, *Publish my usual drive*. |
| **Recurring seats** | "Every weekday with Priya": you are booked automatically whenever that driver publishes a matching ride on your days. |
| **Usual drives** | Drivers save a drive (time, days, seats, settings) and publish it in one tap, or let Saath publish it automatically the evening before. |
| **Saath Circles** | Office circles (members verify their office email with a code), apartment-society circles (invite code) and women-only circles. Drivers share a ride with a circle first or only; riders see "Same office: Acme". A green leaderboard ranks circles by CO₂ saved over 30 days. |
| **Never stranded** | If a driver cancels, declines or doesn't respond, the rider immediately gets the next cars, Car + Metro, Metro, MMTS and bus options for the same trip, by SMS/WhatsApp and in the app. |
| **Rider demand alerts** | No car on a route? Riders request it. Drivers whose usual drive passes by get "3 riders want KPHB → HITEC around 09:00 — publish?" and requesters are told the moment a car is published. |
| **Driver controls** | Auto-accept riders rated 4.5★+ and approve the rest (the seat is held; unanswered requests expire and the rider gets backups). Maximum pickup detour. Pickup landmark note. "Fuel covered this month" card. |
| **Trip experience** | Live car ETA and "2 min away" / "arrived" alerts; Metro pickups name the exact station entrance from HMRL data ("Ameerpet Metro, Arm D (lift)"); ride preferences (quiet/chatty, AC, music, luggage); in-app chat with quick replies; masked calling; 15-minute pickup reminders; "I'm on my way" / "Leaving now"; late-night "Reached home?" check that alerts emergency contacts if unanswered; on-time and reliability badges. |
| **Smart travel** | Rain mode (live Open-Meteo rainfall adds time and warns about waterlogging points on the route); event alerts (cricket at Uppal, immersion days — added by an admin); train arrivals (enter the train number, Saath lines up a car from Secunderabad / Kacheguda / Nampally / Lingampally for the real arrival time); airport trips planned around your flight; MMTS trains with real departure times once a timetable is loaded. |
| **WhatsApp, voice, languages** | Book by WhatsApp in English, Telugu, Hindi or Urdu ("కూకట్‌పల్లి నుండి హైటెక్ సిటీ ఉదయం 9" → three options → reply "1"). Voice search. The app itself in English, తెలుగు, हिन्दी and اردو (right-to-left). Browse rides before signing in. Larger text, data-saver mode, and an installable app that opens offline. |
| **Your month** | A shareable card: money saved vs driving alone, CO₂, car trips taken off the road, and fuel covered for drivers. |

### Data you load (switched off until you do — the app never shows invented data)

- **MMTS timetable:** `node scripts/import-mmts.js <mmts-gtfs.zip>` → `core/mmts-data.js`. The public feed on Telangana Open Data dates from 2019–20; load SCR's current timetable.
- **Waterlogging points:** fill `core/hotspots-data.js` (or `HOTSPOTS_FILE`) from the GHMC / HYDRAA / Cyberabad / Malkajgiri lists published before each monsoon.
- **Events:** `POST /api/admin/events` with header `X-Admin-Token: $ADMIN_TOKEN`.
- **Metro entrances:** already loaded (531 entrances from the HMRL GTFS).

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

**Default, `PAYMENT_MODE=direct` (BlaBlaCar India model):**

```
Book     → seat confirmed instantly; no payment, no booking fee
Board    → rider scans the driver's QR (or gives the 4-digit code)
Pay      → rider pays the driver in cash, or by UPI from a QR/deep link to the driver's own UPI ID
           either side taps "paid by UPI" / "got cash" so the trip record is complete
Cancel   → free; cancellations within 2 h of departure are counted on the profile
No money ever passes through Saath, so there is no escrow, no gateway, no payout and no GST on fees.
```

**Optional, `PAYMENT_MODE=online` (prepaid escrow, for when you want to charge a fee):**

```
Book    → seat held 10 min, Razorpay order created
Pay     → signature verified (or webhook payment.captured)
          gateway −amount │ escrow +fare │ platform +fee
Complete→ escrow −fare │ driver wallet +fare
Withdraw→ driver wallet −x │ payout +x  (RazorpayX UPI)
Cancel  → rider ≥2h before: fare refunded (fee kept); ≥15 min: 50%; later: none, driver compensated
No-show → driver keeps 50%, rider refunded 50%
```

## API

All endpoints are under `/api` and use JSON. Send `Authorization: Bearer <token>` except on `auth/*`, `localities`, `market`, ride search and ride details (guests can browse), circles list, leaderboard, weather/alerts/events, trains and airport.

`POST auth/otp` · `POST auth/verify` · `GET|PATCH me` · `PUT me/commute` · `GET commute` · `GET|POST subscriptions` · `GET|POST plans` · `POST plans/:id/publish` · `GET|POST circles` · `POST circles/:id/join|verify|leave` · `GET leaderboard` · `GET|POST requests` · `GET demand` · `POST bookings/:id/decide` · `GET bookings/:id/backup` · `GET|POST bookings/:id/messages` · `POST bookings/:id/call|on-my-way|reached-home` · `POST rides/:id/leaving` · `GET fuel-covered|savings|weather|alerts|events` · `POST trains/pickup` · `POST airport` · `POST whatsapp/inbound` · `POST me/id` · `POST vehicles` · `GET traffic?from&to&via&at` · `GET rides/:id/board-qr` · `POST rides/:id/location` · `POST bookings/:id/scan|location|sos` · `GET share/:token` · `POST rides/quote` · `POST rides` · `GET rides/search?from&to&after&seats` · `GET rides/:id?from&to` · `POST rides/:id/start|complete|cancel` · `GET drives` · `GET trips` · `POST bookings` · `POST bookings/:id/confirm|cancel|board|paid|rate` · `GET wallet` · `POST wallet/withdraw` · `GET market` · `POST webhooks/razorpay`

## Before going live

- **Regulation:** get a legal opinion and the Telangana Transport Department's position before launch. Carrying passengers in private (non-transport) cars through an app is regulated under the Motor Vehicles Act and the MoRTH Motor Vehicle Aggregator Guidelines, and it depends on state permission. The cost-share cap and the absence of driver profit are designed to support a carpooling (not taxi) position, but that has to be confirmed.
- **ID badge:** connect DigiLocker or a KYC vendor for the optional ID badge (pay only per member who opts in).
- **Maps:** add Places autocomplete so riders can use any address, not only the built-in localities. Google Maps keys are already supported.
- **WhatsApp:** connect a WhatsApp Business number (Meta Cloud API or a BSP such as Gupshup). Point its webhook at `/api/whatsapp/inbound`, set `WHATSAPP_VERIFY_TOKEN` and `WHATSAPP_WEBHOOK_SECRET` (sent as `X-Saath-Webhook` by your gateway), and send replies through `SMS_WEBHOOK_URL`. Template messages need approval.
- **Train and flight status:** point `TRAIN_API_BASE` / `FLIGHT_API_BASE` at licensed data vendors (NTES has no public API). Without them a clearly labelled mock is used.
- **Masked calls:** set `CALL_BRIDGE_URL` to your Exotel/Knowlarity click-to-call bridge.
- **SMS:** OTP, trip-share, deviation and SOS messages go to `SMS_WEBHOOK_URL` (MSG91, Gupshup and similar), which needs DLT template registration in India. Staff a safety desk number in `SAFETY_DESK_PHONE`.
- **Native app:** wrap the app (or rebuild it) as an Android/iOS app for background GPS during trips. Browsers stop location updates when the screen is off.
- **Infrastructure:** Postgres (replace `sqlite-store.js`), Redis for the rate limits, a job runner for hold expiry and refunds, and push notifications.
- **Payments:** none needed in direct mode. If you later switch on `PAYMENT_MODE=online`: Razorpay marketplace KYC, RazorpayX or Route for driver payouts, GST on the service fee, and TDS (194-O) review.
