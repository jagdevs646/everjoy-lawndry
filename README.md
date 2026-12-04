# Everjoy Lawndry

One website that replaces the laundry register and the paper slip. Students register and keep a digital slip on their phone. Staff take and return laundry from a phone at the counter. Admin sets the rules and gets the reports.

See **[FEATURES.md](FEATURES.md)** for everything each role can do.

**Live:** https://everjoy-lawndry.onrender.com (Render, free plan).

## Download the app

| | |
|---|---|
| **Android** | [**Download the Android app (APK, 7 MB)**](https://everjoy-lawndry.onrender.com/download/everjoy-lawndry.apk). Open the file on the phone and allow "Install unknown apps" when asked. Android 7 or newer. |
| **iPhone** | Not on the App Store yet. Open [everjoy-lawndry.onrender.com](https://everjoy-lawndry.onrender.com) in Safari, tap **Share → Add to Home Screen**. |

Share this page with students and staff: **https://everjoy-lawndry.onrender.com/download** (step-by-step install help for both phones). The sign-in screen on the website links to it too.


## Interface languages

English, Hindi, Kannada, Telugu, Marathi, and Tamil are available on the web and in the shared Android and iOS screens.
Choose a language at sign-in, from the Office or Counter account menu, or from a student or customer profile. The selection is saved on that device.

To add another language, add its message catalog under `client/locales` and register its language code, native name, formatting locale, and text direction in `client/i18n.ts`. Retain named placeholders, such as `{card}`, in each translation. A missing translation uses the English source.

## Try it on your computer

Needs Node.js 24.

```bash
npm install
npm run dev
```

Open http://localhost:5173. The first run creates `data/lawndry.db` with **demo data**:

| Role | Sign in with | Password |
|---|---|---|
| Admin | `ADMIN` | `Everjoy@123` |
| Staff | `STAFF1` | `Everjoy@123` |
| Student (has orders) | `EJ2026001` | `Everjoy@123` |
| Student (waiting for approval) | `EJ2026007` | `Everjoy@123` |

To try it on a phone on the same Wi-Fi, open the "Network" address Vite prints (e.g. `http://192.168.1.20:5173`). The camera scanner only works over **https** or on localhost; typing the number always works.

To start fresh, stop the server and delete `data/lawndry.db*`.

## Commands

```bash
npm run dev     # website + API with demo data, auto-reload
npm test        # API tests, run on both SQLite and Postgres (in-memory)
npm run build   # type-check + build the website into dist/
npm start       # production: one server for website + API (no demo data)
npm run demo    # build, then run the production server with demo data
```

## Database: SQLite or Postgres

The server works with either engine, chosen by one setting:

| Setting | Engine | Use it for |
|---|---|---|
| `DATABASE_URL=postgres://…` | Postgres | Hosting on Render (free) with a free Neon database |
| *(not set)* | SQLite file `data/lawndry.db` (or `DB_PATH`) | This laptop, a college PC, any server with a real disk |

Complaint photos and the session signing key are stored in the database too, so nothing is lost when a host wipes its disk.

## Going live for free: Render + Neon

**Render** runs the server (website + API) for free. Its free disk is wiped on every restart, so the data lives in a free **Neon** Postgres database.

**One-time setup**
1. **Neon:** sign up at [neon.tech](https://neon.tech) (free), create a project (region: Singapore is closest to India), and copy its **connection string** (`postgresql://…sslmode=require`).
2. **Render:** open the `everjoy-lawndry` service → **Environment** → add `DATABASE_URL` = that connection string → **Save, rebuild and deploy**. You paste it yourself so the password never passes through anyone else.
3. Open the Render service URL. The first admin password is printed in Render → **Logs** ("First admin account → …"). Sign in as `ADMIN` and change it.

**Render settings** (already configured on the service):
- Build: `npm ci --include=dev && npm run build`
- Start: `npm start`
- Environment: `NODE_ENV=production`, `TRUST_PROXY=1`, `APP_TZ=Asia/Kolkata`. Do not set `DEMO` on Render: with `NODE_ENV=production` the server ignores it (demo accounts share a published password).
- To start with a clean database for real use, in the Neon console run `DROP SCHEMA public CASCADE; CREATE SCHEMA public;` and redeploy.
- Open security tasks that need the Render or Neon dashboards are listed in [SECURITY-TODO.md](SECURITY-TODO.md).

**Good to know about free tiers**
- Render's free server **sleeps after 15 minutes without visitors**. The next visit takes about a minute while it wakes. To keep it awake during counter hours, add a free monitor (e.g. UptimeRobot) that opens `https://<your-service>.onrender.com/api/health` every 10 minutes.
- Neon free gives 0.5 GB, enough for years of orders. Photos are shrunk on the phone before upload.
- Pushing to the `main` branch on GitHub redeploys Render automatically.

## Going live on your own server

1. Any machine with a disk: a VPS, or a PC at the college. SQLite needs nothing else. Set `DATABASE_URL` to use Postgres instead.
2. Environment: `NODE_ENV=production`. Optional: `ADMIN_PASSWORD` (first admin password, otherwise a random one is printed once), `JWT_SECRET` (otherwise a random key is generated and kept in the database), `PORT` (default 3001), `DB_PATH`, `APP_TZ` (default `Asia/Kolkata`), `TRUST_PROXY` (set when behind a proxy other than one on the same machine).
3. Run `npm ci --include=dev && npm run build && npm start`.
4. Put it behind **HTTPS** (Caddy or Nginx with Let's Encrypt). HTTPS is required for phone cameras and secure cookies.
5. Sign in as `ADMIN` and follow the setup checklist on the Overview page: add hostels, create staff, review rules.
6. **Backups**: Admin → Reports → *Download backup* weekly (a `.db` file on SQLite, a `.json` file on Postgres).

## Android and iPhone apps

Everjoy's existing and new features must work on the desktop website, mobile website, Android app, and iOS app. The [Capacitor](https://capacitorjs.com) 8 apps bundle the same React screens as the website and talk to the same Everjoy server. Layouts can adapt to the device while preserving the same actions and business rules.

Verify changes at desktop and phone browser widths and in the Android and iOS app builds. The website deploys on Render. Installed apps receive the changes through separately built and signed Android and iOS releases.

**Which server the app uses.** It is set in `.env.app` (`VITE_API_BASE`), currently `https://everjoy-lawndry.onrender.com`. With an `https://` address the app is **locked** to that server, so nobody can point a phone at a fake server to collect passwords. For testing against this laptop, set `http://<laptop Wi-Fi IP>:3001`: such test builds show **Laundry server → Change** on the sign-in screen. Rebuild the APK after changing it.

### Build the Android APK (Windows, no Android Studio)

Needs Java 21 and the Android SDK. On this PC they are at `D:\dev-tools\jdk21-extract\…` and `%LOCALAPPDATA%\Android\Sdk`. Elsewhere, set `JAVA_HOME` and `ANDROID_HOME`.

```bash
npm run app:apk
```

The APK appears in `release/everjoy-lawndry-<version>-debug.apk`. The first build downloads Gradle and the Android libraries (cached in `D:\dev-tools\gradle-home`).

**Publish a new version for download.** The Download page serves `downloads/everjoy-lawndry.apk` from the repo. Copy the new build over it, commit and push; Render serves it after the deploy:

```powershell
Copy-Item release\everjoy-lawndry-2.0.0-debug.apk downloads\everjoy-lawndry.apk; git add downloads; git commit -m "New Android app"; git push
```

The published APK is a debug build (signed with this PC's debug key, `%USERPROFILE%\.android\debug.keystore`). Keep using the same PC, or copy that key, so updates install over the old app. Switching to a release key later (see "Going live on Android") means everyone uninstalls once and installs the new APK.

### Try it on a phone with this laptop as the server

1. Run `npm run demo` on the laptop (it serves on port 3001 with demo data). When Windows asks, allow Node.js on **private networks**.
2. Connect the phone to the **same Wi-Fi** as the laptop.
3. Copy the APK to the phone (USB, Drive or WhatsApp), open it, and allow "Install unknown apps" when asked. Or, with USB debugging on: `adb install release/everjoy-lawndry-2.0.0-debug.apk`.
4. Sign in with a demo account from the table above.

If the laptop's Wi-Fi address changes, update it on the sign-in screen, or in `.env.app` before rebuilding.

### Going live on Android

1. Host the server on HTTPS (see "Going live" above) and put that address in `.env.app`, e.g. `VITE_API_BASE=https://laundry.youruniversity.edu`. With an `https://` address the build automatically turns off plain-HTTP (cleartext) and mixed-content access.
2. Create a signing key **once** and keep it and its password safe. Every future update must be signed with the same key:
   ```powershell
   & "D:\dev-tools\jdk21-extract\jdk-21.0.13.1+2\bin\keytool.exe" -genkeypair -v -keystore D:\keys\everjoy-release.jks -alias everjoy -keyalg RSA -keysize 2048 -validity 10000
   ```
3. Build a signed release:
   ```powershell
   $env:EJ_KEYSTORE="D:\keys\everjoy-release.jks"; $env:EJ_KEYSTORE_PASSWORD="<your password>"; npm run app:apk:release
   ```
   Use `npm run app:aab` instead to get the `.aab` file the Google Play Store needs (one-time $25 developer account).
4. For every new version, raise `versionCode` (and `versionName`) in `android/app/build.gradle`.

### iPhone (iOS)

The `ios/` project is ready (Swift Package Manager, no CocoaPods). Apple only allows iPhone apps to be built on a **Mac with Xcode**, and installing on phones needs an **Apple Developer account** ($99/year).

On a Mac:
1. `npm ci && npm run app:ios`
2. `npx cap open ios`. In Xcode, choose your team under *Signing & Capabilities*, plug in an iPhone and press Run.
3. To share with staff and students: *Product → Archive → Distribute → TestFlight* (testers install the TestFlight app), or publish on the App Store.

No Mac? A cloud Mac build service (e.g. Codemagic, or GitHub Actions macOS runners) can build and upload it to TestFlight.

**Same as Android, except screenshots.** The iPhone app runs the same screens and server. iOS does not let apps block screenshots, so the app's `PrivacyScreen` plugin (in `ios/App/App/SceneDelegate.swift`) instead covers the screen while it is recorded, mirrored or AirPlayed and in the app switcher, and shows a note after a screenshot of the slip QR, the ID QR or a confirmation code. Those change every 30 seconds anyway, so a screenshot is useless at the counter.

*Optional:* set `EJScreenshotShield` to `YES` in `ios/App/App/Info.plist` to make the whole app come out blank in screenshots and recordings. It relies on how iOS draws password fields, which has changed between iOS versions, so turn it on only after testing on real iPhones (old and new iOS): the app must still look and scroll normally, and only screenshots should be blank.

**First test on an iPhone** (none of the iOS-only parts have been run yet):
1. Sign in as a student; close and reopen the app: you stay signed in (Keychain).
2. Open a slip: the QR changes every 30 s. Take a screenshot: a note says it won't work. Start a screen recording: the screen is covered. Swipe to the app switcher: the slip is hidden.
3. At the counter (another phone or the website), take an order for that student: the code pop-up opens on the iPhone; the counter accepts the code. Do the same for a hand-over.
4. Staff on an iPhone: scan a slip QR with the camera (allow camera access), add a profile photo (allow photos).

### How the app signs in (for developers)

- The website uses an httpOnly cookie. The app runs on a different origin (`https://localhost` on Android, `capacitor://localhost` on iOS), where WebViews don't reliably keep cookies. So the app sends `x-ej-client: app`, receives the same signed token in the JSON reply, and sends it back as `Authorization: Bearer …`.
- The token is kept in the app's private storage (`@capacitor/preferences`), excluded from Android cloud backup and phone-to-phone transfer, and invalidated by any password change or reset.
- The server allows cross-origin requests only from the app origins (`APP_ORIGINS`, default `https://localhost,capacitor://localhost,http://localhost`) and never with cookies.

## How it is built

- `server/`: Express 5 + SQLite (`better-sqlite3`). Session is an httpOnly cookie, plus a custom header that blocks cross-site forms.
  - `rules.ts`: **the only place laundry rules live** (7 kg, monthly limits, pricing, handover checks). The counter's live check and the saved order use the same function.
  - `routes/public.ts` (sign-in, sign-up), `routes/student.ts`, `routes/ops.ts` (staff + admin counter work), `routes/admin.ts`.
  - `seed.ts`: first admin account; demo data only with `--demo`.
- `client/`: React 19 + Vite, no UI framework. `student.tsx`, `staff.tsx`, `admin.tsx`, shared pieces in `ops.tsx` and `ui.tsx`. Themes live in `client/styles/`. Staff, admin and the camera scanner load only for those roles, so students download less.
- `tests/api.test.ts`: covers registration and approval, the 7 kg limit, unique order numbers, double-tap protection, QR pickup and double-handover protection, monthly limits and charges, role security, password reset, complaints, notices and Excel export.

The first version (a larger "operating system" design with allowances, carry-forward and email sign-in) is kept in `archive/v1/` with its old database.
