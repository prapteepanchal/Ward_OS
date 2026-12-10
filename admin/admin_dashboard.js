// ============================================================
// WardOS - Hospital administration console
//
// For the hospital's administrator: add and manage staff
// accounts, wards and beds, wearable bands, settings, and see
// who did what (audit log). Deliberately shows no patient data.
// Written for non-technical users: plain words, one task per
// screen, explanations under every field.
// ============================================================

import { startApp } from "../app/shell.js";
import { devicesView } from "../app/views.js";
import { api } from "../app/api.js";
import { modal, toast, confirmDialog } from "../app/ui.js";
import { icon } from "../app/icons.js";
import { esc, timeAgo, fmtTime, debounce, $, $$ } from "../app/util.js";
import { printStaffSlips } from "../app/print.js";

const ROLE_WORD = { nurse: "Nurse", doctor: "Doctor", admin: "Administrator" };
const STATUS_WORD = { active: "Active", waiting: "Waiting for first sign-in", "code-expired": "Setup code expired", off: "Switched off" };

let wardsCache = [];
async function loadWards() {
  wardsCache = await api("/api/admin/wards");
  return wardsCache;
}

// ------------------------------------------------------------
// HOME
// ------------------------------------------------------------

async function homeView(el, ctx) {
  el.innerHTML = `<div class="skeleton sk-census"></div>`;
  let o;
  try { o = await api("/api/admin/overview"); } catch (error) {
    el.innerHTML = `<div class="empty">${icon("wifiOff")}<strong>Can't load the overview</strong><span>${esc(error.message)}</span></div>`;
    return;
  }
  const welcome = sessionStorage.getItem("wardos-welcome") === "1";
  sessionStorage.removeItem("wardos-welcome");

  const steps = [
    { done: o.wards > 0, title: "Add your wards and beds", hint: "So nurses can admit patients to a bed.", go: "wards" },
    { done: o.staff.nurses + o.staff.doctors + o.staff.waiting > 0, title: "Add doctors and nurses", hint: "Each person gets a setup slip to create their own password.", go: "staff" },
    { done: o.bands.total > 0, title: "Register the wearable bands", hint: "Type each band's ID (printed on the band).", go: "bands" }
  ];
  const allDone = steps.every(s => s.done);

  el.innerHTML = `
    <div class="page-head"><div><h1>${esc(o.hospitalName)}</h1>
      <p>Hospital administration · ${o.mode === "demo" ? "demo system with sample data" : o.mode === "production" ? "live hospital system" : "WardOS"}</p></div></div>

    ${welcome ? `<div class="notice ok" style="margin-bottom:16px">${icon("check")}<span><strong>WardOS is set up.</strong> Follow the steps below to get your hospital ready. You can come back to this page at any time.</span></div>` : ""}

    ${allDone ? "" : `<div class="card" style="margin-bottom:18px"><div class="card-head"><h2>Getting started</h2><span class="sub">${steps.filter(s => s.done).length} of ${steps.length} done</span></div>
      <div class="card-body choice-list">
        ${steps.map((s, i) => `<button class="choice" data-go="${s.go}" aria-pressed="${s.done}">
          <span class="ic">${s.done ? icon("check") : `<b style="font-size:15px">${i + 1}</b>`}</span>
          <div><strong>${esc(s.title)}</strong><span>${s.done ? "Done" : esc(s.hint)}</span></div><span class="go">${icon("chevron")}</span></button>`).join("")}
      </div></div>`}

    <div class="big-actions">
      <button class="big-action" data-act="add-staff"><span class="ic">${icon("plus")}</span><div><strong>Add a staff member</strong><span>Doctor, nurse or administrator</span></div></button>
      <button class="big-action" data-act="import"><span class="ic">${icon("report")}</span><div><strong>Add many from a spreadsheet</strong><span>Import a CSV file of staff</span></div></button>
      <button class="big-action" data-go="wards"><span class="ic">${icon("bed")}</span><div><strong>Wards and beds</strong><span>Add a ward or more beds</span></div></button>
      <button class="big-action" data-go="bands"><span class="ic">${icon("device")}</span><div><strong>Wearable bands</strong><span>Register new bands</span></div></button>
    </div>

    <div class="metrics">
      <div class="metric"><div class="k">Doctors</div><div class="v">${o.staff.doctors}</div><div class="s">active accounts</div></div>
      <div class="metric"><div class="k">Nurses</div><div class="v">${o.staff.nurses}</div><div class="s">active accounts</div></div>
      <div class="metric ${o.staff.waiting ? "warn" : "mute"} clickable" data-go="staff"><div class="k">Not set up yet</div><div class="v">${o.staff.waiting}</div><div class="s">waiting for first sign-in</div></div>
      <div class="metric"><div class="k">Beds in use</div><div class="v">${o.beds.used}<small style="font-size:14px;color:var(--text-3)"> / ${o.beds.total}</small></div><div class="s">${o.wards} ward${o.wards === 1 ? "" : "s"}</div></div>
      <div class="metric"><div class="k">Bands</div><div class="v">${o.bands.online}<small style="font-size:14px;color:var(--text-3)"> / ${o.bands.total}</small></div><div class="s">sending data now</div></div>
      <div class="metric ${o.unregisteredBands ? "warn" : "mute"} clickable" data-go="bands"><div class="k">Unknown bands</div><div class="v">${o.unregisteredBands}</div><div class="s">sending data but not registered</div></div>
    </div>
    <p class="help">${icon("shield").replace("<svg", '<svg width="13" height="13" style="vertical-align:-2px"')} For patient privacy, the administrator account cannot see patients' names or readings.</p>`;

  $$("[data-go]", el).forEach(b => b.addEventListener("click", () => ctx.navigate(b.dataset.go)));
  $$('[data-act="add-staff"]', el).forEach(b => b.addEventListener("click", () => addStaff(ctx, () => homeView(el, ctx))));
  $$('[data-act="import"]', el).forEach(b => b.addEventListener("click", () => importStaff(ctx, () => homeView(el, ctx))));
}

// ------------------------------------------------------------
// STAFF
// ------------------------------------------------------------

function wardCheckboxes(selected = []) {
  if (!wardsCache.length) return `<div class="notice warn">${icon("alert")}<span>There are no wards yet. Add a ward first under <b>Wards and beds</b>.</span></div>`;
  return `<div class="check-grid">${wardsCache.map(w => `
    <label class="check-row"><input type="checkbox" name="ward" value="${esc(w.id)}" ${selected.includes(w.id) ? "checked" : ""}>
      <div><strong>${esc(w.name)}</strong><span>${esc(w.id)} · ${w.beds.length} beds</span></div></label>`).join("")}</div>`;
}

function staffForm(s = {}) {
  const role = s.role ?? "nurse";
  return `
    <div class="field"><label for="sf-name">Full name<span class="req">*</span></label>
      <input class="input lg" id="sf-name" name="name" value="${esc(s.name ?? "")}" placeholder="for example Dr. Kavya Mehta" autocomplete="off" required></div>

    <div class="field"><label>Job<span class="req">*</span></label>
      <div class="check-grid">
        ${["nurse", "doctor", "admin"].map(r => `<label class="check-row"><input type="radio" name="role" value="${r}" ${r === role ? "checked" : ""}>
          <div><strong>${ROLE_WORD[r]}</strong><span>${{ nurse: "Monitors patients in their wards", doctor: "Reviews their own patients", admin: "Manages staff and wards" }[r]}</span></div></label>`).join("")}
      </div></div>

    <div class="field" data-for="clinical"><label>Wards they work in</label>
      ${wardCheckboxes(s.wardIds ?? [])}
      <p class="help">Nurses see every patient in the wards ticked here. Doctors see the patients they are put in charge of.</p></div>

    <label class="check-row" data-for="clinical"><input type="checkbox" name="canAdmit" ${(s.canAdmit ?? role === "nurse") ? "checked" : ""}>
      <div><strong>Can admit and discharge patients</strong><span>Lets this person add new patients, print their access cards and discharge them.</span></div></label>

    <div class="grid cols-2">
      <div class="field"><label for="sf-title">Job title (optional)</label><input class="input" id="sf-title" name="title" value="${esc(s.title ?? "")}" placeholder="for example Staff Nurse"></div>
      <div class="field"><label for="sf-emp">Employee number (optional)</label><input class="input" id="sf-emp" name="employeeId" value="${esc(s.employeeId ?? "")}"></div>
    </div>
    ${s.id ? "" : `<div class="field"><label for="sf-user">Staff ID for signing in (optional)</label>
      <input class="input mono" id="sf-user" name="username" autocapitalize="off" spellcheck="false" placeholder="made from the name if left empty">
      <p class="help">Leave empty and WardOS will make one, for example <span class="mono">kavya.mehta</span>.</p></div>`}`;
}

function wireStaffForm(form) {
  const sync = () => {
    const role = form.querySelector('input[name="role"]:checked')?.value;
    form.querySelectorAll('[data-for="clinical"]').forEach(n => n.classList.toggle("hidden", role === "admin"));
  };
  form.querySelectorAll('input[name="role"]').forEach(r => r.addEventListener("change", sync));
  sync();
}

function readStaffForm(data, form) {
  const role = form.querySelector('input[name="role"]:checked')?.value;
  return {
    name: data.name,
    role,
    title: data.title,
    employeeId: data.employeeId,
    username: data.username,
    wardIds: [...form.querySelectorAll('input[name="ward"]:checked')].map(c => c.value),
    canAdmit: role === "admin" ? false : !!form.querySelector('input[name="canAdmit"]')?.checked
  };
}

async function showCodes(ctx, title, created, intro) {
  await modal({
    title,
    hideSubmit: true,
    cancelLabel: "Done",
    body: `<p class="muted">${esc(intro)}</p>
      ${created.map(c => `<div class="code-slip">
        <div class="who">${esc(c.name)} · ${esc(ROLE_WORD[c.role] ?? c.role)} · staff ID <b class="mono">${esc(c.username)}</b></div>
        <div class="code">${esc(c.setupCode)}</div>
        <div class="meta">One-time setup code · expires ${esc(new Date(c.expiresAt).toLocaleString())}</div></div>`).join("")}
      <button type="button" class="btn primary lg" id="print-slips">${icon("report")}Print ${created.length > 1 ? `${created.length} welcome slips` : "welcome slip"}</button>
      <p class="help">The code is shown only now. If it is lost, use “New setup code” on the staff list.</p>`,
    onOpen: form => form.querySelector("#print-slips").addEventListener("click", () => printStaffSlips(ctx.me.hospitalName, created))
  });
}

async function addStaff(ctx, after) {
  await loadWards();
  const created = await modal({
    title: "Add a staff member",
    submitLabel: "Create account",
    body: staffForm(),
    onOpen: wireStaffForm,
    onSubmit: (data, form) => api("/api/admin/staff", { method: "POST", body: readStaffForm(data, form) })
  });
  if (!created) return;
  toast("Account created", `${created.name} can now set up their password`, "ok");
  await showCodes(ctx, "Give this to the new staff member", [created],
    `Print the welcome slip, or read out the staff ID and code. ${created.name} uses them once to choose their own password.`);
  after?.();
}

async function editStaff(ctx, s, after) {
  await loadWards();
  const ok = await modal({
    title: `Edit ${s.name}`,
    submitLabel: "Save changes",
    body: staffForm(s) + `<p class="help">Changes to job or wards apply the next time ${esc(s.name)} signs in.</p>`,
    onOpen: wireStaffForm,
    onSubmit: (data, form) => api(`/api/admin/staff/${s.id}`, { method: "POST", body: readStaffForm(data, form) })
  });
  if (ok) { toast("Saved", s.name, "ok"); after?.(); }
}

async function newCode(ctx, s, after) {
  const ok = await confirmDialog(`New setup code for ${s.name}?`,
    `Use this when ${s.name} forgot their password or lost their slip. Their old password stops working, and they are signed out everywhere.`, "Make new code");
  if (!ok) return;
  try {
    const r = await api(`/api/admin/staff/${s.id}/reset`, { method: "POST", body: {} });
    await showCodes(ctx, "New setup code", [r], `${s.name} chooses “First time here?” on the sign-in page and uses this code to set a new password.`);
    after?.();
  } catch (error) { toast("Couldn't make a new code", error.message, "crit"); }
}

async function toggleActive(ctx, s, after) {
  const off = s.status !== "off";
  const ok = await confirmDialog(off ? `Switch off ${s.name}'s account?` : `Switch ${s.name}'s account back on?`,
    off ? `${s.name} won't be able to sign in. Their past notes and actions stay in the records. You can switch the account back on later.`
        : `${s.name} will be able to sign in again with their existing password.`,
    off ? "Switch off" : "Switch on", off ? "danger" : "primary");
  if (!ok) return;
  try {
    await api(`/api/admin/staff/${s.id}/${off ? "deactivate" : "reactivate"}`, { method: "POST", body: {} });
    toast(off ? "Account switched off" : "Account switched on", s.name, "ok");
    after?.();
  } catch (error) { toast("Not changed", error.message, "crit"); }
}

function staffView(el, ctx) {
  const st = { q: "", role: "all", status: "all" };
  el.innerHTML = `
    <div class="page-head"><div><h1>Staff accounts</h1><p>Everyone who can sign in to WardOS. New people get a one-time setup code to choose their own password.</p></div>
      <div class="actions"><button class="btn" id="imp">${icon("report")}Add from spreadsheet</button><button class="btn primary" id="add">${icon("plus")}Add a staff member</button></div></div>
    <div class="toolbar">
      <label class="search"><span class="sr-only">Search staff</span>${icon("search")}<input class="input" id="sq" placeholder="Search by name, staff ID or employee number"></label>
      <select class="select" id="sr" aria-label="Job"><option value="all">All jobs</option><option value="nurse">Nurses</option><option value="doctor">Doctors</option><option value="admin">Administrators</option></select>
      <select class="select" id="ss" aria-label="Status"><option value="all">Any status</option><option value="active">Active</option><option value="waiting">Not set up yet</option><option value="off">Switched off</option></select>
    </div>
    <div class="card table-wrap" id="staff-box"><div class="empty">Loading…</div></div>`;

  let staff = [];
  const box = $("#staff-box", el);

  function draw() {
    const list = staff.filter(s =>
      (st.role === "all" || s.role === st.role) &&
      (st.status === "all" || (st.status === "waiting" ? ["waiting", "code-expired"].includes(s.status) : s.status === st.status)) &&
      (!st.q || `${s.name} ${s.username} ${s.employeeId ?? ""}`.toLowerCase().includes(st.q)));
    if (!list.length) {
      box.innerHTML = `<div class="empty">${icon("users")}<strong>${staff.length ? "Nobody matches" : "No staff yet"}</strong><span>${staff.length ? "Clear the search to see everyone." : "Use “Add a staff member” to create the first account."}</span></div>`;
      return;
    }
    box.innerHTML = `<table class="table"><thead><tr><th>Name</th><th>Staff ID</th><th>Job</th><th>Wards</th><th>Can admit</th><th>Status</th><th>Last sign-in</th><th></th></tr></thead><tbody>
      ${list.map(s => `<tr>
        <td><strong style="font-weight:500">${esc(s.name)}</strong>${s.title ? `<div class="dim" style="font-size:12px">${esc(s.title)}</div>` : ""}</td>
        <td class="mono">${esc(s.username)}</td>
        <td>${esc(ROLE_WORD[s.role])}</td>
        <td>${s.role === "admin" ? '<span class="dim">-</span>' : esc(s.wardIds.join(", ") || "-")}</td>
        <td>${s.role === "admin" ? '<span class="dim">-</span>' : s.canAdmit ? "Yes" : "No"}</td>
        <td><span class="status-pill ${esc(s.status)}">${esc(STATUS_WORD[s.status])}</span></td>
        <td class="dim">${s.lastLoginAt ? `<span title="${esc(fmtTime(s.lastLoginAt, true))}">${timeAgo(s.lastLoginAt)}</span>` : "never"}</td>
        <td style="text-align:right;white-space:nowrap">
          <button class="btn sm ghost" data-edit="${s.id}">Edit</button>
          ${s.id === ctx.me.userId ? "" : `<button class="btn sm ghost" data-code="${s.id}">New setup code</button>
          <button class="btn sm ${s.status === "off" ? "" : "ghost"}" data-toggle="${s.id}">${s.status === "off" ? "Switch on" : "Switch off"}</button>`}
        </td></tr>`).join("")}</tbody></table>`;
    const find = id => staff.find(s => s.id === Number(id));
    $$("[data-edit]", box).forEach(b => b.addEventListener("click", () => editStaff(ctx, find(b.dataset.edit), load)));
    $$("[data-code]", box).forEach(b => b.addEventListener("click", () => newCode(ctx, find(b.dataset.code), load)));
    $$("[data-toggle]", box).forEach(b => b.addEventListener("click", () => toggleActive(ctx, find(b.dataset.toggle), load)));
  }

  async function load() {
    try { staff = await api("/api/admin/staff"); draw(); }
    catch (error) { box.innerHTML = `<div class="empty">${icon("wifiOff")}<strong>Can't load staff</strong><span>${esc(error.message)}</span></div>`; }
  }

  $("#sq", el).addEventListener("input", debounce(e => { st.q = e.target.value.trim().toLowerCase(); draw(); }, 120));
  $("#sr", el).addEventListener("change", e => { st.role = e.target.value; draw(); });
  $("#ss", el).addEventListener("change", e => { st.status = e.target.value; draw(); });
  $("#add", el).addEventListener("click", () => addStaff(ctx, load));
  $("#imp", el).addEventListener("click", () => importStaff(ctx, load));
  load();
}

// ------------------------------------------------------------
// CSV IMPORT
// ------------------------------------------------------------

const CSV_TEMPLATE = "name,role,wards,can_admit,staff_id,employee_id,title\n" +
  "Dr. Kavya Mehta,doctor,,yes,,EMP-1001,Consultant\n" +
  "Anita Kulkarni,nurse,ICU,yes,,EMP-2001,Staff Nurse\n" +
  "Rahul Deshmukh,nurse,ICU;W3B,no,,EMP-2002,Staff Nurse\n";

function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const clean = rows.filter(r => r.some(c => c.trim()));
  if (clean.length < 2) return [];
  const header = clean[0].map(h => h.trim().toLowerCase().replace(/\s+/g, "_"));
  const pick = (obj, ...keys) => keys.map(k => obj[k]).find(v => v !== undefined && v !== "") ?? "";
  return clean.slice(1).map(cells => {
    const o = Object.fromEntries(header.map((h, i) => [h, (cells[i] ?? "").trim()]));
    return {
      name: pick(o, "name", "full_name"),
      role: pick(o, "role", "job"),
      wards: pick(o, "wards", "ward"),
      canAdmit: pick(o, "can_admit", "admit"),
      username: pick(o, "staff_id", "username"),
      employeeId: pick(o, "employee_id", "employee_number"),
      title: pick(o, "title", "job_title")
    };
  });
}

async function importStaff(ctx, after) {
  await loadWards();
  const rows = await modal({
    title: "Add staff from a spreadsheet",
    submitLabel: "Check the list",
    body: `
      <p class="muted">Save your staff list from Excel as a <b>CSV file</b> with these columns. Only <b>name</b> and <b>role</b> are required.</p>
      <div class="code-slip" style="text-align:left;font:12px/1.6 var(--mono);white-space:pre;overflow:auto">${esc(CSV_TEMPLATE)}</div>
      <p class="help">role: nurse, doctor or admin · wards: ward codes separated by “;” (${esc(wardsCache.map(w => w.id).join(", ") || "add wards first")}) · can_admit: yes or no</p>
      <button type="button" class="btn sm" id="tpl">${icon("download")}Download this example</button>
      <div class="field"><label for="csvf">Choose the CSV file</label><input class="input" id="csvf" type="file" accept=".csv,text/csv" style="padding-top:6px"></div>
      <div class="field"><label for="csvt">…or paste the rows here</label><textarea class="textarea mono" id="csvt" name="csv" rows="6" placeholder="${esc(CSV_TEMPLATE.split("\n")[0])}"></textarea></div>`,
    onOpen: form => {
      form.querySelector("#tpl").addEventListener("click", () => {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([CSV_TEMPLATE], { type: "text/csv" }));
        a.download = "wardos-staff-template.csv";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      });
      form.querySelector("#csvf").addEventListener("change", async e => {
        const file = e.target.files[0];
        if (file) form.querySelector("#csvt").value = await file.text();
      });
    },
    onSubmit: data => {
      const parsed = parseCsv(data.csv ?? "");
      if (!parsed.length) throw new Error("No staff rows found. The first line must be the column names (name,role,...).");
      return parsed;
    }
  });
  if (!rows) return;

  let preview;
  try { preview = await api("/api/admin/staff/import", { method: "POST", body: { rows, dryRun: true } }); }
  catch (error) { return toast("Couldn't check the list", error.message, "crit"); }
  const good = preview.filter(p => p.ok).length;

  const confirmed = await modal({
    title: "Check before creating",
    submitLabel: good ? `Create ${good} account${good === 1 ? "" : "s"}` : "Nothing to create",
    body: `<p class="muted">${good} of ${preview.length} rows are ready.${good < preview.length ? " Rows with a problem will be skipped; fix them in the file and import them again." : ""}</p>
      <div class="table-wrap" style="max-height:320px;border:1px solid var(--line);border-radius:var(--r)"><table class="table"><thead><tr><th>#</th><th>Name</th><th>Job</th><th>Staff ID</th><th>Result</th></tr></thead><tbody>
      ${preview.map((p, i) => `<tr><td class="dim">${p.line}</td><td>${esc(p.preview?.name ?? rows[i].name ?? "")}</td><td>${esc(ROLE_WORD[p.preview?.role] ?? rows[i].role ?? "")}</td>
        <td class="mono">${esc(p.preview?.username ?? "")}</td><td>${p.ok ? '<span class="status-pill active">Ready</span>' : `<span class="crit" style="font-size:12.5px">${esc(p.error)}</span>`}</td></tr>`).join("")}
      </tbody></table></div>`,
    onSubmit: async () => {
      if (!good) throw new Error("Fix the problems in the file first");
      return api("/api/admin/staff/import", { method: "POST", body: { rows } });
    }
  });
  if (!confirmed) return;
  toast(`${confirmed.created.length} accounts created`, confirmed.skipped.length ? `${confirmed.skipped.length} rows skipped` : "", "ok");
  if (confirmed.created.length) {
    await showCodes(ctx, "Setup codes for the new staff", confirmed.created, "Print the welcome slips and hand one to each person. Each code works once.");
  }
  after?.();
}

// ------------------------------------------------------------
// WARDS & BEDS
// ------------------------------------------------------------

function wardsView(el, ctx) {
  el.innerHTML = `
    <div class="page-head"><div><h1>Wards and beds</h1><p>Nurses admit patients into these beds. A green bed has a patient in it now.</p></div>
      <div class="actions"><button class="btn primary" id="addw">${icon("plus")}Add a ward</button></div></div>
    <div class="grid" id="wards"><div class="empty">Loading…</div></div>`;
  const box = $("#wards", el);

  async function load() {
    let wards;
    try { wards = await loadWards(); } catch (error) {
      box.innerHTML = `<div class="empty">${icon("wifiOff")}<strong>Can't load wards</strong><span>${esc(error.message)}</span></div>`;
      return;
    }
    if (!wards.length) {
      box.innerHTML = `<div class="card empty">${icon("bed")}<strong>No wards yet</strong><span>Add your first ward to start admitting patients.</span></div>`;
      return;
    }
    box.innerHTML = wards.map(w => {
      const used = w.beds.filter(b => b.occupied).length;
      return `<div class="card">
        <div class="card-head"><div><h2>${esc(w.name)} <span class="dim mono" style="font-weight:400">${esc(w.id)}</span></h2>
          <span class="sub">${esc(w.floor ?? "")}${w.floor ? " · " : ""}${used} of ${w.beds.length} beds in use · ${w.nurses} staff assigned</span></div>
          <div style="display:flex;gap:6px"><button class="btn sm" data-beds="${esc(w.id)}">${icon("plus")}Add beds</button><button class="btn sm ghost" data-editw="${esc(w.id)}">Rename</button></div></div>
        <div class="card-body"><div class="bed-chips">${w.beds.map(b => `<span class="bed-chip ${b.occupied ? "occupied" : ""}" title="Bed ${esc(b.label)}${b.occupied ? " - in use" : " - free"}">${esc(b.label)}</span>`).join("")}</div>
          ${w.beds.some(b => !b.everUsed) ? `<button class="btn sm ghost" style="margin-top:12px" data-remove="${esc(w.id)}">Remove an unused bed…</button>` : ""}</div>
      </div>`;
    }).join("");

    const find = id => wards.find(w => w.id === id);
    $$("[data-beds]", box).forEach(b => b.addEventListener("click", async () => {
      const w = find(b.dataset.beds);
      const ok = await modal({
        title: `Add beds to ${w.name}`,
        submitLabel: "Add beds",
        body: `<div class="field"><label for="nb">How many beds to add?</label><input class="input lg" id="nb" name="n" type="number" min="1" max="100" value="1" required>
          <p class="help">New beds are numbered after the last one (currently ${esc(w.beds.at(-1)?.label ?? "none")}).</p></div>`,
        onSubmit: d => api(`/api/admin/wards/${encodeURIComponent(w.id)}`, { method: "POST", body: { name: w.name, floor: w.floor, addBeds: Number(d.n) } })
      });
      if (ok) { toast("Beds added", w.name, "ok"); load(); }
    }));
    $$("[data-editw]", box).forEach(b => b.addEventListener("click", async () => {
      const w = find(b.dataset.editw);
      const ok = await modal({
        title: `Rename ${w.id}`,
        submitLabel: "Save",
        body: `<div class="field"><label for="wn">Ward name</label><input class="input lg" id="wn" name="name" value="${esc(w.name)}" required></div>
          <div class="field"><label for="wf">Floor or building</label><input class="input lg" id="wf" name="floor" value="${esc(w.floor ?? "")}"></div>`,
        onSubmit: d => api(`/api/admin/wards/${encodeURIComponent(w.id)}`, { method: "POST", body: { name: d.name, floor: d.floor } })
      });
      if (ok) { toast("Saved", "", "ok"); load(); }
    }));
    $$("[data-remove]", box).forEach(b => b.addEventListener("click", async () => {
      const w = find(b.dataset.remove);
      const free = w.beds.filter(x => !x.everUsed);
      const ok = await modal({
        title: `Remove a bed from ${w.name}`,
        submitLabel: "Remove bed",
        submitClass: "danger",
        body: `<div class="field"><label for="rb">Which bed?</label><select class="select lg" id="rb" name="bed">${free.map(x => `<option value="${x.id}">Bed ${esc(x.label)}</option>`).join("")}</select>
          <p class="help">Only beds that have never had a patient can be removed, so records stay complete.</p></div>`,
        onSubmit: d => api(`/api/admin/beds/${Number(d.bed)}/remove`, { method: "POST", body: {} })
      });
      if (ok) { toast("Bed removed", "", "ok"); load(); }
    }));
  }

  $("#addw", el).addEventListener("click", async () => {
    const ok = await modal({
      title: "Add a ward",
      submitLabel: "Add ward",
      body: `<div class="grid cols-2">
          <div class="field"><label for="aw-id">Short code<span class="req">*</span></label><input class="input lg mono" id="aw-id" name="id" maxlength="10" placeholder="W4A" required style="text-transform:uppercase"><p class="help">2-10 letters or numbers.</p></div>
          <div class="field"><label for="aw-b">Number of beds<span class="req">*</span></label><input class="input lg" id="aw-b" name="beds" type="number" min="1" max="200" value="10" required></div></div>
        <div class="field"><label for="aw-n">Ward name<span class="req">*</span></label><input class="input lg" id="aw-n" name="name" placeholder="Ward 4A - Surgery" required></div>
        <div class="field"><label for="aw-f">Floor or building (optional)</label><input class="input lg" id="aw-f" name="floor"></div>`,
      onSubmit: d => api("/api/admin/wards", { method: "POST", body: { id: d.id, name: d.name, floor: d.floor, beds: Number(d.beds) } })
    });
    if (ok) { toast("Ward added", "Now give nurses access to it under Staff accounts", "ok"); load(); }
  });
  load();
}

// ------------------------------------------------------------
// AUDIT LOG
// ------------------------------------------------------------

const ACTION_WORDS = {
  "auth.login": "signed in", "auth.logout": "signed out", "auth.login_failed": "failed to sign in",
  "auth.account_activated": "set up their account", "auth.activate_failed": "used a wrong setup code",
  "auth.password_changed": "changed their password", "auth.patient_login_failed": "patient sign-in failed",
  "staff.created": "created a staff account", "staff.updated": "changed a staff account", "staff.imported": "imported staff from a spreadsheet",
  "staff.password_reset": "made a new setup code", "staff.deactivated": "switched off an account", "staff.reactivated": "switched on an account",
  "ward.created": "added a ward", "ward.updated": "changed a ward", "bed.removed": "removed a bed",
  "device.register": "registered a band", "device.assign": "put a band on a patient", "device.unassign": "took a band off a patient",
  "patient.admit": "admitted a patient", "patient.discharge": "discharged a patient", "patient.access_code_reset": "printed a new patient card",
  "alert.acknowledge": "acknowledged an alert", "alert.resolve": "resolved an alert",
  "clinical.note": "wrote a patient note", "clinical.doctor_request": "requested a doctor", "clinical.code_blue": "recorded a code blue",
  "report.patient": "downloaded a patient report", "report.ward": "downloaded a ward report",
  "settings.updated": "changed hospital settings", "setup.completed": "set up WardOS"
};

function auditView(el) {
  el.innerHTML = `
    <div class="page-head"><div><h1>Activity log</h1><p>Who did what, and when. Kept for safety and inspections. Patient details are not shown here.</p></div></div>
    <div class="toolbar"><label class="search"><span class="sr-only">Search</span>${icon("search")}<input class="input" id="aq" placeholder="Search by person or action"></label></div>
    <div class="card table-wrap" id="audit-box"><div class="empty">Loading…</div></div>`;
  const box = $("#audit-box", el);
  const load = async (q = "") => {
    try {
      const rows = await api(`/api/admin/audit?limit=300&q=${encodeURIComponent(q)}`);
      box.innerHTML = rows.length ? `<table class="table"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th></tr></thead><tbody>
        ${rows.map(r => `<tr><td class="mono dim" style="white-space:nowrap">${esc(fmtTime(r.ts, true))}</td>
          <td>${esc(r.who ?? "WardOS")} <span class="dim">${esc(r.role ? `(${r.role})` : "")}</span></td>
          <td>${esc(ACTION_WORDS[r.action] ?? r.action)}</td>
          <td class="dim" style="font-size:12.5px">${r.targetType && r.targetType !== "patient" && r.targetId ? esc(`${r.targetType} ${r.targetId}`) : ""}${r.detail?.role ? esc(` · ${r.detail.role}`) : ""}${r.detail?.username ? esc(` · ${r.detail.username}`) : ""}</td></tr>`).join("")}
        </tbody></table>` : `<div class="empty">${icon("search")}<strong>Nothing found</strong></div>`;
    } catch (error) {
      box.innerHTML = `<div class="empty">${icon("wifiOff")}<strong>Can't load the log</strong><span>${esc(error.message)}</span></div>`;
    }
  };
  $("#aq", el).addEventListener("input", debounce(e => load(e.target.value.trim()), 250));
  load();
}

// ------------------------------------------------------------
// SETTINGS
// ------------------------------------------------------------

async function settingsView(el, ctx) {
  const s = await api("/api/admin/settings").catch(() => ({ hospitalName: "" }));
  el.innerHTML = `
    <div class="page-head"><div><h1>Hospital settings</h1><p>Shown on the sign-in page, patient cards and reports.</p></div></div>
    <form class="card" id="sf" style="max-width:560px"><div class="card-body" style="display:flex;flex-direction:column;gap:14px">
      <div class="field"><label for="hn">Hospital name</label><input class="input lg" id="hn" value="${esc(s.hospitalName)}" required></div>
      <div><button class="btn primary lg" type="submit">Save</button></div>
    </div></form>`;
  $("#sf", el).addEventListener("submit", async e => {
    e.preventDefault();
    try {
      await api("/api/admin/settings", { method: "POST", body: { hospitalName: $("#hn", el).value } });
      ctx.me.hospitalName = $("#hn", el).value.trim();
      toast("Saved", "", "ok");
    } catch (error) { toast("Not saved", error.message, "crit"); }
  });
}

// ------------------------------------------------------------

const ctx = await startApp({
  role: "admin",
  title: "Administration",
  defaultView: "home",
  nav: [
    { id: "home", label: "Home", icon: "grid" },
    { id: "staff", label: "Staff accounts", icon: "users" },
    { id: "wards", label: "Wards and beds", icon: "bed" },
    { id: "bands", label: "Wearable bands", icon: "device" },
    { id: "audit", label: "Activity log", icon: "note" },
    { id: "settings", label: "Settings", icon: "info" }
  ],
  views: {
    home: homeView,
    staff: staffView,
    wards: wardsView,
    bands: devicesView,
    audit: auditView,
    settings: settingsView
  }
});

if (ctx) ctx.openPatient = () => toast("Not available", "The administrator account can't open patient records.", "warn");
