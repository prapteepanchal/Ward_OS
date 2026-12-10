// WardOS API + access-control tests (in-memory DB, demo seed, no broker)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";

process.env.WARDOS_DEMO = "1";
process.env.PATIENT_NAME_LOGIN = "1";

const { openDatabase } = await import("../server/db.js");
const { seedDemo } = await import("../server/seed.js");
const { createServer } = await import("../server/index.js");
const { config } = await import("../shared/config.js");

let server, monitoring, base;

before(async () => {
  const db = openDatabase(":memory:");
  seedDemo(db);
  ({ server, monitoring } = createServer({ db }));
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  monitoring.stateStore.setLinkLost(false);
});
after(() => server.close());

async function login(path, body) {
  const res = await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", "X-WardOS-Request": "1" }, body: JSON.stringify(body) });
  return { status: res.status, cookie: res.headers.get("set-cookie")?.split(";")[0] };
}
const get = (path, cookie) => fetch(base + path, { headers: { cookie } });

test("bad password rejected; the account decides the role", async () => {
  assert.equal((await login("/api/auth/login", { username: "nurse.icu", password: "nope" })).status, 401);
  const res = await fetch(base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json", "X-WardOS-Request": "1" }, body: JSON.stringify({ username: "nurse.icu", password: "Demo-ICU-Nurse-2026" }) });
  assert.equal((await res.json()).role, "nurse");
});

test("unauthenticated API access is refused", async () => {
  assert.equal((await fetch(base + "/api/patients")).status, 401);
});

test("CSRF header required for state changes", async () => {
  const res = await fetch(base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(res.status, 403);
});

test("server source and database are never served", async () => {
  for (const p of ["/server/auth.js", "/data/wardos.db", "/package.json", "/.env", "/server/seed/demo_seed.json"]) {
    assert.equal((await fetch(base + p)).status, 404, p);
  }
});

test("nurse sees only own ward; doctor only own patients", async () => {
  const nurse = await login("/api/auth/login", { role: "nurse", username: "nurse.icu", password: "Demo-ICU-Nurse-2026" });
  const np = await (await get("/api/patients", nurse.cookie)).json();
  assert.ok(np.length === 10 && np.every(p => p.wardId === "ICU"));
  assert.equal((await get("/api/patients/11", nurse.cookie)).status, 404, "W3B patient hidden from ICU nurse");

  const doc = await login("/api/auth/login", { role: "doctor", username: "dr.iyer", password: "Demo-Doctor-Iyer-26" });
  const dp = await (await get("/api/patients", doc.cookie)).json();
  assert.deepEqual(dp.map(p => p.mrn).sort(), ["PT-1003", "PT-1007", "PT-1008", "PT-1009", "PT-1010", "PT-2002", "PT-2003"]);
});

test("patient sees only themself, cannot export or read notes", async () => {
  const p = await login("/api/auth/patient-login", { name: "jane smith" });
  assert.equal(p.status, 200);
  const list = await (await get("/api/patients", p.cookie)).json();
  assert.deepEqual(list.map(x => x.name), ["Jane Smith"]);
  assert.equal((await get("/api/patients/1", p.cookie)).status, 404);
  assert.equal((await get(`/api/reports/patient/${list[0].id}`, p.cookie)).status, 403);
  assert.equal((await get(`/api/patients/${list[0].id}/notes`, p.cookie)).status, 403);
  assert.equal((await login("/api/auth/patient-login", { name: "Jane Smith", accessCode: "WRONG1" })).status, 401);
  assert.equal((await login("/api/auth/patient-login", { name: "Jane Smith", accessCode: "JS2-P8Q" })).status, 200);
});

test("telemetry -> alert -> nurse-scoped alert list -> xlsx report", async () => {
  monitoring.ingest(config.mqtt.cleanTopic, { device_id: 4, seq: 1, hr: "80", spo2: "86", temp: "37", emergency: "OK" });
  const nurse = await login("/api/auth/login", { role: "nurse", username: "nurse.icu", password: "Demo-ICU-Nurse-2026" });
  const alerts = await (await get("/api/alerts", nurse.cookie)).json();
  const a = alerts.find(x => x.mrn === "PT-1004" && x.severity === "CRITICAL");
  assert.ok(a, "critical SpO2 alert visible to ICU nurse");

  const other = await login("/api/auth/login", { role: "nurse", username: "nurse.ward3b", password: "Demo-W3B-Nurse-2026" });
  assert.equal((await (await get("/api/alerts", other.cookie)).json()).length, 0, "W3B nurse can't see ICU alerts");

  // Nurse can acknowledge but not resolve a critical alert
  const ack = await fetch(`${base}/api/alerts/${a.id}/acknowledge`, { method: "POST", headers: { cookie: nurse.cookie, "X-WardOS-Request": "1" } });
  assert.equal(ack.status, 200);
  const res = await fetch(`${base}/api/alerts/${a.id}/resolve`, { method: "POST", headers: { cookie: nurse.cookie, "X-WardOS-Request": "1", "Content-Type": "application/json" }, body: "{}" });
  assert.equal(res.status, 403);

  monitoring.flushReadings();
  const report = await get("/api/reports/patient/4?hours=1", nurse.cookie);
  assert.equal(report.status, 200);
  const bytes = new Uint8Array(await report.arrayBuffer());
  assert.equal(bytes[0], 0x50); assert.equal(bytes[1], 0x4b);    // ZIP "PK"
});

// ---------------------------------------------------------------- hospital admin

const post = (path, cookie, body = {}) => fetch(base + path, { method: "POST", headers: { cookie, "Content-Type": "application/json", "X-WardOS-Request": "1" }, body: JSON.stringify(body) });

test("admin manages staff but never sees patients", async () => {
  const admin = await login("/api/auth/login", { username: "admin", password: "Demo-Admin-2026" });
  assert.equal(admin.status, 200);
  assert.deepEqual(await (await get("/api/patients", admin.cookie)).json(), []);
  assert.equal((await get("/api/patients/1", admin.cookie)).status, 404);
  assert.equal((await get("/api/alerts", admin.cookie)).status, 200);
  assert.deepEqual(await (await get("/api/alerts", admin.cookie)).json(), []);
  const devices = await (await get("/api/devices", admin.cookie)).json();
  assert.ok(devices.length > 0 && devices.every(d => !d.patient || d.patient.name === undefined), "bands show ward/bed only");

  const nurse = await login("/api/auth/login", { username: "nurse.icu", password: "Demo-ICU-Nurse-2026" });
  assert.equal((await get("/api/admin/staff", nurse.cookie)).status, 403, "nurses can't manage staff");
});

test("new staff: setup code -> own password; switch off blocks sign-in", async () => {
  const admin = await login("/api/auth/login", { username: "admin", password: "Demo-Admin-2026" });
  const created = await (await post("/api/admin/staff", admin.cookie, { name: "Sunita Rao", role: "nurse", wardIds: ["ICU"] })).json();
  assert.equal(created.username, "sunita.rao");
  assert.match(created.setupCode, /^[0-9]{4}-[0-9]{4}$/);

  // Can't sign in before setting a password
  assert.equal((await login("/api/auth/login", { username: "sunita.rao", password: "anything123" })).status, 403);
  // Wrong code refused, weak password refused
  assert.equal((await post("/api/auth/activate", "", { username: "sunita.rao", setupCode: "0000-0000", password: "lovely morning tea" })).status, 401);
  assert.equal((await post("/api/auth/activate", "", { username: "sunita.rao", setupCode: created.setupCode, password: "short" })).status, 400);
  const act = await post("/api/auth/activate", "", { username: "sunita.rao", setupCode: created.setupCode, password: "lovely morning tea" });
  assert.equal(act.status, 200);
  // Code works only once
  assert.equal((await post("/api/auth/activate", "", { username: "sunita.rao", setupCode: created.setupCode, password: "another sunny day" })).status, 401);
  assert.equal((await login("/api/auth/login", { username: "sunita.rao", password: "lovely morning tea" })).status, 200);

  await post(`/api/admin/staff/${created.id}/deactivate`, admin.cookie);
  assert.equal((await login("/api/auth/login", { username: "sunita.rao", password: "lovely morning tea" })).status, 403);
});

test("only staff allowed to admit can admit; readmission links to the same person", async () => {
  const admin = await login("/api/auth/login", { username: "admin", password: "Demo-Admin-2026" });
  const nurse = await login("/api/auth/login", { username: "nurse.ward3b", password: "Demo-W3B-Nurse-2026" });
  const staff = await (await get("/api/admin/staff", admin.cookie)).json();
  const w3b = staff.find(s => s.username === "nurse.ward3b");
  const wards = await (await get("/api/wards", nurse.cookie)).json();
  const freeBed = wards[0].beds.find(b => !b.occupied);
  const doctors = await (await get("/api/doctors", nurse.cookie)).json();

  // Turn admitting off -> refused
  await post(`/api/admin/staff/${w3b.id}`, admin.cookie, { canAdmit: false });
  const refused = await post("/api/patients", nurse.cookie, { person: { name: "Lata Iyer", hospitalId: "UHID-777" }, wardId: "W3B", bedId: freeBed.id, doctorId: doctors[0].id });
  assert.equal(refused.status, 403);
  await post(`/api/admin/staff/${w3b.id}`, admin.cookie, { canAdmit: true });

  const first = await (await post("/api/patients", nurse.cookie, { person: { name: "Lata Iyer", hospitalId: "UHID-777" }, wardId: "W3B", bedId: freeBed.id, doctorId: doctors[0].id })).json();
  assert.ok(first.accessCode && first.card.patientId === "UHID-777");
  // Same person can't be admitted twice at once
  const found = await (await get("/api/persons/search?q=UHID-777", nurse.cookie)).json();
  assert.equal(found.length, 1);
  assert.ok(found[0].currentlyAdmitted);
  // Discharge, then readmit as the same person
  assert.equal((await post(`/api/patients/${first.id}/discharge`, nurse.cookie)).status, 200);
  const again = await (await post("/api/patients", nurse.cookie, { personId: found[0].id, wardId: "W3B", bedId: freeBed.id, doctorId: doctors[0].id })).json();
  const stays = await (await get(`/api/patients/${again.id}/admissions`, nurse.cookie)).json();
  assert.equal(stays.length, 2, "both stays linked");
  assert.ok(stays.some(s => s.current) && stays.some(s => !s.current && s.dischargedAt));
  // The new card's code signs the patient in
  assert.equal((await login("/api/auth/patient-login", { name: "Lata Iyer", accessCode: again.accessCode })).status, 200);
});
