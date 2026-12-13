# Saath for Android

GitHub Actions (`.github/workflows/android.yml`) builds `saath.apk` on every push to `main` and attaches it to the **app-latest** release.

The app currently packages the full demo (it runs on the phone, no server needed). To point it at a live server instead, set `server.url` in `capacitor.config.json` to your deployed address (e.g. `https://saath.example.in`) and push.

Local build: `node scripts/build-demo.js`, then in `mobile/`: `npm install`, copy `../dist/saath-demo.html` to `www/index.html`, `npx cap add android`, `npx cap sync android`, `cd android && ./gradlew assembleDebug`.


## Live server

The app opens the live Saath server (`server.url` in `capacitor.config.json`), so bookings made on phones are shared with the website. If the server can't be reached (for example on a network that blocks `*.up.railway.app`), it falls back to the built-in offline demo (`errorPath`).
