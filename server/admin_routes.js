// ============================================================
// WardOS - Hospital administration API (admin role only)
//
// The hospital admin sets the system up and manages people:
// staff accounts, wards and beds, bands, settings, audit log.
// By design the admin sees NO patient vitals, names or notes.
// ============================================================

import fs from "node:fs";
import path from "node:path";
import { audit, transaction, getMeta, setMeta } from "./db.js";
import {
  hashSecret, verifySecret, verifyDummy, generateSetupCode, normalizeSetupCode, passwordProblem,
  createSession, sessionCookie, destroySessionsForUser, SETUP_CODE_HOURS, isThrottled, recordFailure, clearFailures
} from "./auth.js";
import { can } from "./access.js";
import { HttpError, readJson, sendJson, clientIp } from "./http.js";
import { serverConfig } from "./config.js";

const ROLES = ["nurse", "doctor", "admin"];
const UNUSABLE_PASSWORD = "!not-set";

function str(value, max = 200) {
  return String(value ?? "").trim().slice(0, max);
}

function requireAdmin(principal) {
  if (!principal) throw new HttpError(401, "UNAUTHENTICATED", "Please sign in");
  if (!can(principal, "admin.manage")) throw new HttpError(403, "FORBIDDEN", "Only the hospital administrator can do this");
}

function actor(p) {
  return { role: p.role, userId: p.userId, name: p.name };
}

/** "Dr. Kavya Mehta" -> "kavya.mehta" (unique). */
function suggestUsername(db, name) {
  const parts = String(name).toLowerCase().replace(/^dr\.?\s+/, "").normalize("NFKD").replace(/[^a-z\s]/g, "").split(/\s+/).filter(Boolean);
  const base = (parts.length > 1 ? `${parts[0]}.${parts[parts.length - 1]}` : parts[0] || "staff").slice(0, 30);
  let candidate = base;
  let n = 2;
  while (db.prepare("SELECT 1 FROM users WHERE username = ?").get(candidate)) candidate = `${base}${n++}`;
  return candidate;
}

function validUsername(u) {
  return /^[a-z0-9][a-z0-9._-]{2,39}$/i.test(u);
}

function newSetupCode() {
  const code = generateSetupCode();
  return { code, hash: hashSecret(code.replace(/\D/g, "")), expires: Date.now() + SETUP_CODE_HOURS * 3600000 };
}

function staffStatus(u) {
  if (!u.active) return "off";
  if (!u.password_set) return u.setup_code_expires && u.setup_code_expires < Date.now() ? "code-expired" : "waiting";
  return "active";
}

function staffRow(db, u) {
  return {
    id: u.id,
    name: u.display_name,
    username: u.username,
    role: u.role,
    title: u.title,
    employeeId: u.employee_id,
    canAdmit: !!u.can_admit,
    status: staffStatus(u),
    setupCodeExpires: u.password_set ? null : u.setup_code_expires,
    lastLoginAt: u.last_login_at,
    createdAt: u.created_at,
    wardIds: db.prepare("SELECT ward_id FROM user_wards WHERE user_id = ? ORDER BY ward_id").all(u.id).map(r => r.ward_id)
  };
}

/** Validate one staff entry (form or CSV row). Returns { value } or { error }. */
function validateStaff(db, input, { existingId = null, takenUsernames = new Set() } = {}) {
  const name = str(input.name, 120).replace(/\s+/g, " ");
  if (name.length < 2) return { error: "Name is missing" };
  const role = String(input.role ?? "").trim().toLowerCase();
  if (!ROLES.includes(role)) return { error: `Role must be nurse, doctor or admin (got “${str(input.role, 20)}”)` };

  let username = str(input.username, 40).toLowerCase();
  if (!username) {
    username = suggestUsername(db, name);
    while (takenUsernames.has(username)) username = `${username}x`;
  }
  if (!validUsername(username)) return { error: `Staff ID “${username}” can only use letters, numbers, dots and dashes (3-40 characters)` };
  const clash = db.prepare("SELECT id FROM users WHERE username = ?").get(username);
  if ((clash && clash.id !== existingId) || takenUsernames.has(username)) return { error: `Staff ID “${username}” is already used` };

  const wardList = Array.isArray(input.wardIds) ? input.wardIds : String(input.wards ?? "").split(/[;,|]/);
  const wardIds = [...new Set(wardList.map(w => String(w).trim().toUpperCase()).filter(Boolean))];
  for (const w of wardIds) {
    if (!db.prepare("SELECT 1 FROM wards WHERE id = ?").get(w)) return { error: `Ward “${w}” doesn't exist. Add it under Wards & beds first.` };
  }
  if (role === "nurse" && !wardIds.length) return { error: "A nurse needs at least one ward" };

  const canAdmitRaw = input.canAdmit ?? input.can_admit;
  const canAdmit = role === "admin" ? false
    : canAdmitRaw === undefined || canAdmitRaw === "" ? role === "nurse"
    : ["1", "true", "yes", "y"].includes(String(canAdmitRaw).toLowerCase()) || canAdmitRaw === true;

  return {
    value: {
      name, role, username,
      title: str(input.title, 80) || null,
      employeeId: str(input.employeeId ?? input.employee_id, 40) || null,
      wardIds: role === "admin" ? [] : wardIds,
      canAdmit
    }
  };
}

function insertStaff(db, v, createdBy) {
  const setup = newSetupCode();
  const r = db.prepare(`
    INSERT INTO users (username, display_name, role, title, employee_id, password_hash, password_set, setup_code_hash, setup_code_expires, can_admit, created_at, created_by)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
  `).run(v.username, v.name, v.role, v.title, v.employeeId, UNUSABLE_PASSWORD, setup.hash, setup.expires, v.canAdmit ? 1 : 0, Date.now(), createdBy);
  const id = Number(r.lastInsertRowid);
  for (const w of v.wardIds) db.prepare("INSERT INTO user_wards (user_id, ward_id) VALUES (?, ?)").run(id, w);
  return { id, username: v.username, name: v.name, role: v.role, setupCode: setup.code, expiresAt: setup.expires };
}

function bedLabel(n) {
  return String(n).padStart(2, "0");
}

function addBeds(db, wardId, count) {
  const existing = db.prepare("SELECT label FROM beds WHERE ward_id = ?").all(wardId).map(b => parseInt(b.label, 10)).filter(Number.isFinite);
  let next = existing.length ? Math.max(...existing) + 1 : 1;
  for (let i = 0; i < count; i++) db.prepare("INSERT INTO beds (ward_id, label) VALUES (?, ?)").run(wardId, bedLabel(next++));
}

function activeAdminCount(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get().n;
}

// ------------------------------------------------------------
// First-run setup (production installs start empty)
// ------------------------------------------------------------

export function setupNeeded(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND password_set = 1").get().n === 0;
}

export function setupCodeFile() {
  return path.join(path.dirname(serverConfig.dbPath), "FIRST-RUN-SETUP-CODE.txt");
}

/** Create (or reuse) the one-time code that unlocks the setup wizard. */
export function prepareSetup(db) {
  if (!setupNeeded(db)) return null;
  const code = generateSetupCode();
  setMeta(db, "setup_code_hash", hashSecret(code.replace(/\D/g, "")));
  const file = setupCodeFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `WardOS first-run setup code: ${code}\nOpen WardOS in a browser and enter this code to create the hospital administrator.\nThis file is deleted automatically when setup is finished.\n`);
  return code;
}

// ------------------------------------------------------------

export function registerAdminRoutes(router, { db, monitoring, hub }) {

  // ---------------- Setup wizard ----------------

  router.get("/api/setup/status", () => ({
    needed: setupNeeded(db),
    hasWards: db.prepare("SELECT COUNT(*) AS n FROM wards").get().n > 0,
    hospitalName: getMeta(db, "hospital_name", null)
  }), { public: true });

  router.post("/api/setup", async ({ req, res }) => {
    if (!setupNeeded(db)) throw new HttpError(409, "ALREADY_SET_UP", "WardOS is already set up. Please sign in.");
    const body = await readJson(req);
    const throttleKey = `${clientIp(req)}|setup`;
    if (isThrottled(throttleKey)) throw new HttpError(429, "THROTTLED", "Too many wrong attempts. Please wait 10 minutes.");

    const stored = getMeta(db, "setup_code_hash");
    const ok = stored ? verifySecret(normalizeSetupCode(body.setupCode), stored) : verifyDummy("x");
    if (!ok) {
      recordFailure(throttleKey);
      throw new HttpError(401, "INVALID_CODE", "That setup code is not right. It is shown in the server window and in the file FIRST-RUN-SETUP-CODE.txt next to the database.");
    }

    const hospitalName = str(body.hospitalName, 120);
    if (hospitalName.length < 2) throw new HttpError(400, "INVALID", "Enter the hospital's name");

    const admin = body.admin ?? {};
    const v = validateStaff(db, { name: admin.name, role: "admin", username: admin.username });
    if (v.error) throw new HttpError(400, "INVALID", v.error);
    const problem = passwordProblem(admin.password, { username: v.value.username, name: v.value.name });
    if (problem) throw new HttpError(400, "WEAK_PASSWORD", problem);

    const ward = body.ward;
    const hasWards = db.prepare("SELECT COUNT(*) AS n FROM wards").get().n > 0;
    if (!hasWards) {
      if (!ward) throw new HttpError(400, "INVALID", "Add the first ward");
      const wardId = str(ward.id, 10).toUpperCase();
      if (!/^[A-Z0-9-]{2,10}$/.test(wardId)) throw new HttpError(400, "INVALID", "Ward code: 2-10 letters or numbers, for example ICU or W3B");
      if (str(ward.name, 80).length < 2) throw new HttpError(400, "INVALID", "Enter the ward's name");
      const beds = Number(ward.beds);
      if (!Number.isInteger(beds) || beds < 1 || beds > 200) throw new HttpError(400, "INVALID", "Number of beds: 1 to 200");
    }

    const userId = transaction(db, () => {
      setMeta(db, "hospital_name", hospitalName);
      if (!hasWards) {
        const wardId = str(ward.id, 10).toUpperCase();
        db.prepare("INSERT INTO wards (id, name, floor) VALUES (?, ?, ?)").run(wardId, str(ward.name, 80), str(ward.floor, 40) || null);
        addBeds(db, wardId, Number(ward.beds));
      }
      const r = db.prepare(`INSERT INTO users (username, display_name, role, title, password_hash, password_set, created_at)
        VALUES (?, ?, 'admin', ?, ?, 1, ?)`).run(v.value.username, v.value.name, "Hospital administrator", hashSecret(admin.password), Date.now());
      setMeta(db, "setup_code_hash", null);
      setMeta(db, "setup_completed_at", Date.now());
      return Number(r.lastInsertRowid);
    });

    try { fs.unlinkSync(setupCodeFile()); } catch { /* already gone */ }
    clearFailures(throttleKey);
    audit(db, { role: "admin", userId, name: v.value.name }, "setup.completed", { type: "hospital", id: hospitalName }, null, clientIp(req));
    const session = createSession(db, { role: "admin", userId, ip: clientIp(req), userAgent: req.headers["user-agent"] });
    sendJson(res, 200, { ok: true, username: v.value.username }, { "Set-Cookie": sessionCookie(session.token, session.expiresAt) });
  }, { public: true });

  // ---------------- Overview ----------------

  router.get("/api/admin/overview", ({ principal }) => {
    requireAdmin(principal);
    const users = db.prepare("SELECT * FROM users").all();
    const count = (role, status) => users.filter(u => (!role || u.role === role) && (!status || staffStatus(u) === status)).length;
    const beds = db.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN EXISTS (SELECT 1 FROM patients p WHERE p.bed_id = b.id AND p.discharged_at IS NULL) THEN 1 ELSE 0 END) AS used FROM beds b`).get();
    const bands = db.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN EXISTS (SELECT 1 FROM device_assignments a WHERE a.device_id = d.id AND a.unassigned_at IS NULL) THEN 1 ELSE 0 END) AS used FROM devices d WHERE active = 1`).get();
    const online = monitoring.stateStore.getAllStates().filter(s => s.deviceStatus === "online").length;
    return {
      hospitalName: getMeta(db, "hospital_name", "Hospital"),
      mode: serverConfig.demo ? "demo" : serverConfig.production ? "production" : "standard",
      staff: {
        nurses: count("nurse", "active"), doctors: count("doctor", "active"), admins: count("admin", "active"),
        waiting: users.filter(u => ["waiting", "code-expired"].includes(staffStatus(u))).length,
        off: count(null, "off")
      },
      wards: db.prepare("SELECT COUNT(*) AS n FROM wards").get().n,
      beds: { total: beds.total ?? 0, used: beds.used ?? 0 },
      bands: { total: bands.total ?? 0, used: bands.used ?? 0, online },
      unregisteredBands: monitoring.stateStore.getUnassignedDevices().filter(d => !db.prepare("SELECT 1 FROM devices WHERE id = ?").get(d.deviceId)).length,
      broker: monitoring.systemStatus().broker.status
    };
  });

  // ---------------- Staff ----------------

  router.get("/api/admin/staff", ({ principal }) => {
    requireAdmin(principal);
    return db.prepare("SELECT * FROM users ORDER BY active DESC, role, display_name").all().map(u => staffRow(db, u));
  });

  router.post("/api/admin/staff", async ({ req, principal }) => {
    requireAdmin(principal);
    const body = await readJson(req);
    const v = validateStaff(db, body);
    if (v.error) throw new HttpError(400, "INVALID", v.error);
    const created = transaction(db, () => insertStaff(db, v.value, principal.userId));
    audit(db, actor(principal), "staff.created", { type: "user", id: created.id }, { role: v.value.role, username: v.value.username, wards: v.value.wardIds }, clientIp(req));
    return { ok: true, ...created };
  });

  router.post("/api/admin/staff/import", async ({ req, principal }) => {
    requireAdmin(principal);
    const body = await readJson(req, 512 * 1024);
    const rows = Array.isArray(body.rows) ? body.rows.slice(0, 500) : [];
    if (!rows.length) throw new HttpError(400, "INVALID", "The file has no staff rows");

    const taken = new Set();
    const checked = rows.map((row, i) => {
      const v = validateStaff(db, row, { takenUsernames: taken });
      if (v.value) taken.add(v.value.username);
      return { line: i + 1, input: row, ...v };
    });

    if (body.dryRun) {
      return checked.map(c => ({ line: c.line, ok: !c.error, error: c.error ?? null, preview: c.value ?? null }));
    }
    const created = transaction(db, () => checked.filter(c => !c.error).map(c => insertStaff(db, c.value, principal.userId)));
    audit(db, actor(principal), "staff.imported", { type: "user", id: "bulk" }, { created: created.length, skipped: checked.length - created.length }, clientIp(req));
    return {
      created,
      skipped: checked.filter(c => c.error).map(c => ({ line: c.line, name: str(c.input?.name, 120), error: c.error }))
    };
  });

  router.post("/api/admin/staff/:id", async ({ req, principal, params }) => {
    requireAdmin(principal);
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(Number(params.id));
    if (!user) throw new HttpError(404, "NOT_FOUND", "Staff member not found");
    const body = await readJson(req);
    const v = validateStaff(db, { ...staffRow(db, user), ...body, username: user.username }, { existingId: user.id });
    if (v.error) throw new HttpError(400, "INVALID", v.error);
    if (user.id === principal.userId && v.value.role !== "admin") throw new HttpError(400, "INVALID", "You can't remove your own administrator role");
    if (user.role === "admin" && v.value.role !== "admin" && activeAdminCount(db) <= 1) {
      throw new HttpError(400, "INVALID", "WardOS needs at least one administrator");
    }
    transaction(db, () => {
      db.prepare("UPDATE users SET display_name = ?, role = ?, title = ?, employee_id = ?, can_admit = ? WHERE id = ?")
        .run(v.value.name, v.value.role, v.value.title, v.value.employeeId, v.value.canAdmit ? 1 : 0, user.id);
      db.prepare("DELETE FROM user_wards WHERE user_id = ?").run(user.id);
      for (const w of v.value.wardIds) db.prepare("INSERT INTO user_wards (user_id, ward_id) VALUES (?, ?)").run(user.id, w);
    });
    // Role or ward changes take effect on the next sign-in.
    if (user.role !== v.value.role) destroySessionsForUser(db, user.id);
    hub.closeWhere(p => p.userId === user.id);
    audit(db, actor(principal), "staff.updated", { type: "user", id: user.id }, { role: v.value.role, wards: v.value.wardIds, canAdmit: v.value.canAdmit }, clientIp(req));
    return { ok: true, staff: staffRow(db, db.prepare("SELECT * FROM users WHERE id = ?").get(user.id)) };
  });

  router.post("/api/admin/staff/:id/reset", async ({ req, principal, params }) => {
    requireAdmin(principal);
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(Number(params.id));
    if (!user) throw new HttpError(404, "NOT_FOUND", "Staff member not found");
    if (user.id === principal.userId) throw new HttpError(400, "INVALID", "To change your own password, use “My password” instead");
    const setup = newSetupCode();
    db.prepare("UPDATE users SET password_hash = ?, password_set = 0, setup_code_hash = ?, setup_code_expires = ? WHERE id = ?")
      .run(UNUSABLE_PASSWORD, setup.hash, setup.expires, user.id);
    destroySessionsForUser(db, user.id);
    hub.closeWhere(p => p.userId === user.id);
    audit(db, actor(principal), "staff.password_reset", { type: "user", id: user.id }, null, clientIp(req));
    return { ok: true, id: user.id, name: user.display_name, username: user.username, role: user.role, setupCode: setup.code, expiresAt: setup.expires };
  });

  router.post("/api/admin/staff/:id/deactivate", async ({ req, principal, params }) => {
    requireAdmin(principal);
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(Number(params.id));
    if (!user) throw new HttpError(404, "NOT_FOUND", "Staff member not found");
    if (user.id === principal.userId) throw new HttpError(400, "INVALID", "You can't switch off your own account");
    if (user.role === "admin" && activeAdminCount(db) <= 1) throw new HttpError(400, "INVALID", "WardOS needs at least one administrator");
    db.prepare("UPDATE users SET active = 0, deactivated_at = ? WHERE id = ?").run(Date.now(), user.id);
    destroySessionsForUser(db, user.id);
    hub.closeWhere(p => p.userId === user.id);
    audit(db, actor(principal), "staff.deactivated", { type: "user", id: user.id }, null, clientIp(req));
    return { ok: true };
  });

  router.post("/api/admin/staff/:id/reactivate", async ({ req, principal, params }) => {
    requireAdmin(principal);
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(Number(params.id));
    if (!user) throw new HttpError(404, "NOT_FOUND", "Staff member not found");
    db.prepare("UPDATE users SET active = 1, deactivated_at = NULL WHERE id = ?").run(user.id);
    audit(db, actor(principal), "staff.reactivated", { type: "user", id: user.id }, null, clientIp(req));
    return { ok: true };
  });

  // ---------------- Wards & beds ----------------

  router.get("/api/admin/wards", ({ principal }) => {
    requireAdmin(principal);
    return db.prepare("SELECT * FROM wards ORDER BY id").all().map(w => {
      const beds = db.prepare(`SELECT b.id, b.label,
          EXISTS (SELECT 1 FROM patients p WHERE p.bed_id = b.id AND p.discharged_at IS NULL) AS occupied,
          EXISTS (SELECT 1 FROM patients p WHERE p.bed_id = b.id) AS used
        FROM beds b WHERE b.ward_id = ? ORDER BY b.label`).all(w.id)
        .map(b => ({ id: b.id, label: b.label, occupied: !!b.occupied, everUsed: !!b.used }));
      const nurses = db.prepare("SELECT COUNT(*) AS n FROM user_wards uw JOIN users u ON u.id = uw.user_id WHERE uw.ward_id = ? AND u.active = 1").get(w.id).n;
      return { id: w.id, name: w.name, floor: w.floor, beds, nurses };
    });
  });

  router.post("/api/admin/wards", async ({ req, principal }) => {
    requireAdmin(principal);
    const body = await readJson(req);
    const id = str(body.id, 10).toUpperCase();
    const name = str(body.name, 80);
    const beds = Number(body.beds);
    if (!/^[A-Z0-9-]{2,10}$/.test(id)) throw new HttpError(400, "INVALID", "Ward code: 2-10 letters or numbers, for example ICU or W3B");
    if (name.length < 2) throw new HttpError(400, "INVALID", "Enter the ward's name");
    if (!Number.isInteger(beds) || beds < 1 || beds > 200) throw new HttpError(400, "INVALID", "Number of beds: 1 to 200");
    if (db.prepare("SELECT 1 FROM wards WHERE id = ?").get(id)) throw new HttpError(409, "EXISTS", `A ward with code ${id} already exists`);
    transaction(db, () => {
      db.prepare("INSERT INTO wards (id, name, floor) VALUES (?, ?, ?)").run(id, name, str(body.floor, 40) || null);
      addBeds(db, id, beds);
    });
    audit(db, actor(principal), "ward.created", { type: "ward", id }, { beds }, clientIp(req));
    return { ok: true };
  });

  router.post("/api/admin/wards/:id", async ({ req, principal, params }) => {
    requireAdmin(principal);
    const body = await readJson(req);
    const ward = db.prepare("SELECT * FROM wards WHERE id = ?").get(params.id);
    if (!ward) throw new HttpError(404, "NOT_FOUND", "Ward not found");
    const name = str(body.name, 80) || ward.name;
    db.prepare("UPDATE wards SET name = ?, floor = ? WHERE id = ?").run(name, str(body.floor, 40) || null, ward.id);
    const add = Number(body.addBeds ?? 0);
    if (add) {
      if (!Number.isInteger(add) || add < 1 || add > 100) throw new HttpError(400, "INVALID", "Add 1 to 100 beds at a time");
      addBeds(db, ward.id, add);
    }
    monitoring.reloadDirectory();
    audit(db, actor(principal), "ward.updated", { type: "ward", id: ward.id }, { name, addBeds: add || 0 }, clientIp(req));
    return { ok: true };
  });

  router.post("/api/admin/beds/:id/remove", async ({ req, principal, params }) => {
    requireAdmin(principal);
    const bed = db.prepare("SELECT * FROM beds WHERE id = ?").get(Number(params.id));
    if (!bed) throw new HttpError(404, "NOT_FOUND", "Bed not found");
    if (db.prepare("SELECT 1 FROM patients WHERE bed_id = ?").get(bed.id)) {
      throw new HttpError(409, "IN_USE", "This bed has patient history, so it can't be removed (records must stay linked to it)");
    }
    db.prepare("DELETE FROM beds WHERE id = ?").run(bed.id);
    audit(db, actor(principal), "bed.removed", { type: "bed", id: `${bed.ward_id}-${bed.label}` }, null, clientIp(req));
    return { ok: true };
  });

  // ---------------- Settings ----------------

  router.get("/api/admin/settings", ({ principal }) => {
    requireAdmin(principal);
    return { hospitalName: getMeta(db, "hospital_name", "") };
  });

  router.post("/api/admin/settings", async ({ req, principal }) => {
    requireAdmin(principal);
    const body = await readJson(req);
    const hospitalName = str(body.hospitalName, 120);
    if (hospitalName.length < 2) throw new HttpError(400, "INVALID", "Enter the hospital's name");
    setMeta(db, "hospital_name", hospitalName);
    audit(db, actor(principal), "settings.updated", { type: "hospital", id: "settings" }, { hospitalName }, clientIp(req));
    return { ok: true };
  });

  // ---------------- Audit log ----------------

  router.get("/api/admin/audit", ({ principal, query }) => {
    requireAdmin(principal);
    const limit = Math.min(Number(query.get("limit")) || 200, 1000);
    const q = `%${str(query.get("q"), 60).toLowerCase()}%`;
    return db.prepare(`
      SELECT ts, actor_role AS role, actor_name AS who, action, target_type AS targetType, target_id AS targetId, detail, ip
      FROM audit_log
      WHERE lower(coalesce(actor_name, '') || ' ' || action || ' ' || coalesce(target_id, '')) LIKE ?
      ORDER BY ts DESC LIMIT ?
    `).all(q, limit).map(r => {
      // Clinical entries keep who/when/what, never clinical content.
      const clinical = r.action.startsWith("clinical.") || r.targetType === "patient";
      let detail = null;
      if (!clinical && r.detail) {
        try { detail = JSON.parse(r.detail); } catch { detail = null; }
      }
      return { ...r, detail };
    });
  });
}
