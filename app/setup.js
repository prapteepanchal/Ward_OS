// ============================================================
// WardOS - first-run setup wizard (new hospital install)
// Step 1: setup code + hospital name
// Step 2: the hospital administrator account
// Step 3: the first ward (skipped if wards already exist)
// ============================================================

import { api } from "./api.js";
import { applyTextSize } from "./ui.js";
import { esc } from "./util.js";

applyTextSize();

const $ = id => document.getElementById(id);
const data = { setupCode: "", hospitalName: "", admin: { name: "", username: "", password: "", confirm: "" }, ward: { id: "", name: "", floor: "", beds: 10 } };
let step = 0;
let hasWards = false;

const STEPS = [
  {
    title: "Welcome to WardOS",
    html: () => `
      <div><h1>Welcome to WardOS</h1>
        <p class="muted" style="margin-top:6px">This runs once, when WardOS is installed in a new hospital. It creates the hospital administrator, the person who adds doctors, nurses, wards and bands.</p></div>
      <div class="field"><label for="code">Setup code<span class="req">*</span></label>
        <input class="input lg mono" id="code" value="${esc(data.setupCode)}" inputmode="numeric" placeholder="1234-5678" autocomplete="off" style="letter-spacing:.1em">
        <p class="help">Shown in the WardOS server window when it started, and saved in the file <span class="mono">FIRST-RUN-SETUP-CODE.txt</span> next to the database.</p></div>
      <div class="field"><label for="hosp">Hospital name<span class="req">*</span></label>
        <input class="input lg" id="hosp" value="${esc(data.hospitalName)}" placeholder="for example City General Hospital" autocomplete="organization">
        <p class="help">Shown on the sign-in page and printed on patient cards and reports.</p></div>`,
    read: () => {
      data.setupCode = $("code").value.trim();
      data.hospitalName = $("hosp").value.trim();
      if (data.setupCode.replace(/\D/g, "").length !== 8) return "The setup code has 8 digits";
      if (data.hospitalName.length < 2) return "Please enter the hospital's name";
      return null;
    }
  },
  {
    title: "Administrator",
    html: () => `
      <div><h1>Hospital administrator</h1>
        <p class="muted" style="margin-top:6px">This account manages staff and wards. It cannot see patients' readings, which keeps patient data private.</p></div>
      <div class="field"><label for="an">Full name<span class="req">*</span></label><input class="input lg" id="an" value="${esc(data.admin.name)}" autocomplete="name"></div>
      <div class="field"><label for="au">Staff ID for signing in<span class="req">*</span></label><input class="input lg" id="au" value="${esc(data.admin.username)}" autocapitalize="off" spellcheck="false" placeholder="for example admin.office">
        <p class="help">Letters, numbers and dots. You will type this to sign in.</p></div>
      <div class="field"><label for="ap">Password<span class="req">*</span></label><input class="input lg" id="ap" type="password" value="${esc(data.admin.password)}" autocomplete="new-password">
        <p class="help">At least 8 characters. A short sentence works well.</p></div>
      <div class="field"><label for="ap2">Type the password again<span class="req">*</span></label><input class="input lg" id="ap2" type="password" value="${esc(data.admin.confirm)}" autocomplete="new-password"></div>`,
    read: () => {
      Object.assign(data.admin, { name: $("an").value.trim(), username: $("au").value.trim().toLowerCase(), password: $("ap").value, confirm: $("ap2").value });
      if (data.admin.name.length < 2) return "Please enter the administrator's name";
      if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(data.admin.username)) return "Staff ID: at least 3 letters or numbers (dots and dashes allowed)";
      if (data.admin.password.length < 8) return "The password needs at least 8 characters";
      if (data.admin.password !== data.admin.confirm) return "The two passwords don't match";
      return null;
    }
  },
  {
    title: "First ward",
    html: () => `
      <div><h1>Add the first ward</h1>
        <p class="muted" style="margin-top:6px">You can add more wards later from the admin screen.</p></div>
      <div class="grid cols-2">
        <div class="field"><label for="wid">Short code<span class="req">*</span></label><input class="input lg mono" id="wid" value="${esc(data.ward.id)}" placeholder="ICU" maxlength="10" style="text-transform:uppercase">
          <p class="help">2-10 letters or numbers.</p></div>
        <div class="field"><label for="wbeds">Number of beds<span class="req">*</span></label><input class="input lg" id="wbeds" type="number" min="1" max="200" value="${esc(data.ward.beds)}"></div>
      </div>
      <div class="field"><label for="wname">Ward name<span class="req">*</span></label><input class="input lg" id="wname" value="${esc(data.ward.name)}" placeholder="Intensive Care Unit"></div>
      <div class="field"><label for="wfloor">Floor or building (optional)</label><input class="input lg" id="wfloor" value="${esc(data.ward.floor)}" placeholder="Level 2"></div>`,
    read: () => {
      Object.assign(data.ward, { id: $("wid").value.trim().toUpperCase(), name: $("wname").value.trim(), floor: $("wfloor").value.trim(), beds: Number($("wbeds").value) });
      if (!/^[A-Z0-9-]{2,10}$/.test(data.ward.id)) return "Short code: 2-10 letters or numbers, for example ICU";
      if (data.ward.name.length < 2) return "Please enter the ward's name";
      if (!Number.isInteger(data.ward.beds) || data.ward.beds < 1 || data.ward.beds > 200) return "Number of beds: 1 to 200";
      return null;
    }
  }
];

function steps() {
  return hasWards ? STEPS.slice(0, 2) : STEPS;
}

function render() {
  const list = steps();
  $("step").innerHTML = `<p class="step-label">Step ${step + 1} of ${list.length} · ${esc(list[step].title)}</p>${list[step].html()}`;
  $("step").style.display = "flex";
  $("step").style.flexDirection = "column";
  $("step").style.gap = "16px";
  document.querySelectorAll(".steps span").forEach((s, i) => {
    s.style.display = i < list.length ? "" : "none";
    s.className = i < step ? "done" : i === step ? "now" : "";
  });
  $("back").style.visibility = step === 0 ? "hidden" : "visible";
  $("next").textContent = step === list.length - 1 ? "Finish setup" : "Next";
  $("err").classList.add("hidden");
  $("step").querySelector("input")?.focus();
}

function error(message) {
  $("err").textContent = message;
  $("err").classList.remove("hidden");
}

$("back").addEventListener("click", () => {
  steps()[step].read();
  step = Math.max(0, step - 1);
  render();
});

$("setup").addEventListener("submit", async e => {
  e.preventDefault();
  const problem = steps()[step].read();
  if (problem) return error(problem);
  if (step < steps().length - 1) {
    step += 1;
    return render();
  }
  const btn = $("next");
  btn.classList.add("loading");
  try {
    await api("/api/setup", {
      method: "POST",
      body: {
        setupCode: data.setupCode,
        hospitalName: data.hospitalName,
        admin: { name: data.admin.name, username: data.admin.username, password: data.admin.password },
        ward: hasWards ? undefined : data.ward
      }
    });
    sessionStorage.setItem("wardos-welcome", "1");
    window.location.replace("/admin/admin_dashboard.html");
  } catch (err) {
    // Send the user back to the step that holds the problem.
    if (err.code === "INVALID_CODE") step = 0;
    else if (err.code === "WEAK_PASSWORD" || /staff id|administrator/i.test(err.message)) step = 1;
    render();
    error(err.message);
  } finally {
    btn.classList.remove("loading");
  }
});

(async () => {
  try {
    const status = await api("/api/setup/status");
    if (!status.needed) return window.location.replace("/index.html");
    hasWards = status.hasWards;
    if (status.hospitalName) data.hospitalName = status.hospitalName;
  } catch {
    return error("Can't reach the WardOS server. Make sure it is running, then reload this page.");
  }
  render();
})();
