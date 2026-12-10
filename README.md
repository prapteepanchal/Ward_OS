# WardOS — IoMT Ward Monitoring

WardOS streams vitals from wearable bands (ESP32 → MQTT) to a **local server** inside the hospital. The server stores the readings, detects abnormal values, manages alerts and serves separate, easy-to-use screens for the hospital administrator, nurses, doctors and patients. Everything runs on the hospital network with no internet dependency.

```
Band (ESP32) ──MQTT──► Broker (Mosquitto or tools/broker.js, :1883 / ws :9001/mqtt)
                          │  wearable/data (raw)   wardos/cleaned/vitals (cleaned)
                          ▼
            WardOS server (Node, server/)  ── SQLite (data/wardos.db)
              MqttClientManager → validatePayload → StateStore → AlertEngine
                          │  Server-Sent Events, filtered per user
                          ▼
   Admin console · Nurse station · Doctor workspace · Patient portal (browser)
```

## Two ways to run it

Requires **Node.js 22.13+** (uses the built-in `node:sqlite`; no native build tools).

```bash
npm install
```

### Demo, for pitching (sample data and simulated bands)

```bash
npm run demo
```

Open http://localhost:8080. All readings are labelled **Simulated**.

#### Demo logins

> **Demo only.** These accounts exist only in the demo data (`server/seed/demo_seed.json`). A real hospital install starts empty and creates its own accounts.

On the sign-in page, choose **Hospital staff** and enter the staff ID and password. WardOS opens the right screen for each account.

| Who | Staff ID | Password | Opens |
|---|---|---|---|
| Hospital administrator | `admin` | `Demo-Admin-2026` | Admin console (staff, wards, bands, activity log) |
| Nurse, ICU | `nurse.icu` | `Demo-ICU-Nurse-2026` | ICU ward, 10 patients |
| Nurse, Ward 3B | `nurse.ward3b` | `Demo-W3B-Nurse-2026` | Ward 3B, free beds for trying admissions |
| Doctor | `dr.mehta` | `Demo-Doctor-Mehta-26` | Her 7 patients |
| Doctor | `dr.iyer` | `Demo-Doctor-Iyer-26` | His 7 patients |

**Patients:** choose **Patient** and type a full name. In the demo the access code can be left empty.

| Patient | Access code |
|---|---|
| John Doe | `JD7-K4M` |
| Jane Smith | `JS2-P8Q` |
| Emily Davis | `ED4-H6N` |
| Priya Nair | `PN1-C5V` |

The other demo patients' codes are in `server/seed/demo_seed.json`.

### Real hospital install (empty, production mode)

1. Copy `.env.example` to `.env` and set `WARDOS_MODE=production`, `HOST=0.0.0.0` and the broker address.
2. Start Mosquitto (or `npm run broker`) with a WebSocket listener on 9001.
3. Start WardOS:

   ```bash
   npm start
   ```

4. The server window prints a **one-time setup code**. The same code is saved in `data/FIRST-RUN-SETUP-CODE.txt`.
5. Open WardOS in a browser. The setup wizard asks for:
   - the setup code
   - the hospital name
   - the **hospital administrator** account
   - the first ward
6. The administrator then adds staff and wards and registers bands (see below).

In production mode, WardOS:
- never loads demo data
- rejects simulated readings
- refuses name-only patient sign-in

Tests:

```bash
npm test
```

## Who does what

| Role | Created by | Sees | Can do |
|---|---|---|---|
| **Administrator** | The setup wizard (first one), then other admins | Staff, wards, beds, bands, activity log. **No patient names or readings.** | Add staff (one at a time or from a CSV spreadsheet), give out setup codes, switch accounts off/on, choose who may admit patients, add wards/beds, register bands |
| **Nurse** | Administrator | Patients in their ward(s) | Monitor, acknowledge alerts, notes, request doctor, code blue, **admit/discharge and print patient cards** (if allowed), put bands on patients, reports |
| **Doctor** | Administrator | Patients they are in charge of | Review, acknowledge and resolve alerts, raw-vs-cleaned signal, reports; admit patients if allowed |
| **Patient** | Nurse, at admission | Only themself | Their own readings, trends and band status, in plain language |

### New staff: first sign-in
1. The administrator adds the person, and WardOS creates a **staff ID** and an **8-digit setup code** (valid 72 hours, single use).
2. The administrator prints the **welcome slip**.
3. On the sign-in page, the staff member chooses **First time here? Set up my account**, types the ID and the code, and chooses their own password. The administrator never knows it.
4. Forgotten password: the administrator makes a **new setup code**, and the old password stops working.
5. Someone leaves: the administrator **switches the account off**. Their records and history stay.

### Patients: admission and access card
1. The nurse chooses **Admit a patient**. WardOS first checks there's a free bed.
2. **Step 1:** search by hospital patient ID (UHID), ABHA number or name. A returning patient is linked to their earlier stays; otherwise the nurse adds a **new patient**.
3. **Step 2:** bed, doctor in charge, reason.
4. WardOS shows the patient's access code with a **Print access card** button. The card has the code, simple instructions, and a QR code that opens the sign-in page. The QR contains only the address, never the name or the code.
5. The access code stops working at discharge. A lost card can be reprinted, and the old code is then cancelled.

### Data kept over time
- **Person** = the permanent patient identity (hospital ID / ABHA).
- **Admission** = one stay (bed, dates, doctor).
- Readings, alerts and notes belong to an admission, and every stay of the same person stays linked (patient record → **Stays** tab).
- Staff accounts, admissions and the activity log are never deleted. Accounts are only switched off.

## Easy to use

- **Text size control** (A / A+ / A++) on every screen, remembered per computer.
- Staff don't choose a role when signing in. WardOS knows from their account.
- Plain words, step-by-step forms, and an explanation under each field.

## Status & alert rules

- **Patient status priority:** Removed → Offline → Critical → Warning → Stable. Status is always shown as a word plus a distinct shape, not colour alone.
- **Thresholds** (`shared/config.js`, configurable; monitoring alerts, not diagnoses):
  - Warning: HR < 50 or > 120, SpO₂ < 92, Temp > 38.0
  - Critical: HR < 40 or > 140, SpO₂ < 90, Temp < 35 or > 39
- **Alert lifecycle:** NEW → ACKNOWLEDGED → RESOLVED.
  - One open alert exists per patient and condition.
  - A critical alert stays until a person acknowledges it.
  - Resolving is refused while the condition is still active.
- **Connectivity states are kept separate:**
  - server unreachable
  - MQTT broker down
  - device offline
  - sensor removed
  - raw mode (no cleaned telemetry)

## Reports

Valid `.xlsx` files (Summary, Vital readings, Abnormal readings, Alerts) are generated by the local server from stored data. Earlier stays can be exported from the **Stays** tab. If the server is unreachable, the browser builds the report from its offline cache and marks it **INCOMPLETE**.

## Project layout

```
server/   HTTP API, auth, access control, SQLite + migrations, admin & setup API,
          ingest pipeline, live stream
shared/   Code shared by server & browser: config, payload validation, StateStore,
          AlertEngine, MqttClientManager, DeviceRegistry, XLSX writer, report layout
app/      Browser modules: shell, views, admission, printing, live store, UI kit
admin/ nurse/ doctor/ patient/   Role pages
index.html setup.html            Sign-in and first-run setup
tools/    Local MQTT broker, telemetry simulator, demo launcher
test/     node:test suites
docs/     Audit and design notes
```

## Not done yet

The next steps from the hospital-installation plan:
- data-retention settings and nightly backups with a tested restore
- band-network lockdown
- a "no cleaning service" setting
- an installation guide for hospital IT
