// WardOS - sign-in page
// Staff sign in with their staff ID and password; the server knows
// whether they are a nurse, doctor or administrator and sends them
// to the right place. New staff use "First time here?" with the
// setup code from their administrator. Patients use the card they
// received at admission.
import { api } from "./api.js";
import { applyTextSize, setTextSize, currentTextSize } from "./ui.js";

const ROUTES = {
  nurse: "/nurse/nurse_dashboard.html",
  doctor: "/doctor/doctor_dashboard.html",
  patient: "/patient/patient.html",
  admin: "/admin/admin_dashboard.html"
};

applyTextSize();

const $ = id => document.getElementById(id);
const form = $("login-form");
const activateForm = $("activate-form");
const errorBox = $("login-error");
const submit = $("submit-btn");
const hint = $("server-hint");
const hintText = hint.querySelector(".t");
let who = localStorage.getItem("wardos-last-who") === "patient" ? "patient" : "staff";
let options = { patientNameOnlyLogin: false, demo: false };

function setWho(next) {
  who = next;
  document.querySelectorAll(".role").forEach(b => b.setAttribute("aria-checked", String(b.dataset.role === who)));
  $("staff-fields").classList.toggle("hidden", who !== "staff");
  $("staff-links").classList.toggle("hidden", who !== "staff");
  $("patient-fields").classList.toggle("hidden", who !== "patient");
  submit.textContent = who === "patient" ? "See my readings" : "Sign in";
  clearError();
  updateDemoNote();
}

function updateDemoNote() {
  const note = $("demo-note");
  const parts = [];
  if (options.demo) parts.push("Demo environment: sample accounts are listed in <span class='mono'>server/seed/demo_seed.json</span>.");
  if (who === "patient" && options.patientNameOnlyLogin) parts.push("In this demo you can sign in with just your name. Real hospitals require the access code.");
  note.innerHTML = parts.join(" ");
  note.classList.toggle("hidden", !parts.length);
  $("code-optional").textContent = options.patientNameOnlyLogin ? "(not needed in the demo)" : "";
}

function showError(box, message) {
  box.textContent = message;
  box.classList.remove("hidden");
  box.scrollIntoView({ block: "nearest", behavior: "smooth" });
}
function clearError() { errorBox.classList.add("hidden"); }

function showForm(name) {
  form.classList.toggle("hidden", name !== "login");
  activateForm.classList.toggle("hidden", name !== "activate");
  (name === "activate" ? $("a-user") : who === "patient" ? $("pname") : $("username")).focus();
}

// ---------------- Choices ----------------

document.querySelectorAll(".role").forEach(b => {
  b.addEventListener("click", () => { setWho(b.dataset.role); (who === "patient" ? $("pname") : $("username")).focus(); });
  b.addEventListener("keydown", e => {
    if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
    setWho(who === "staff" ? "patient" : "staff");
    document.querySelector(`.role[data-role="${who}"]`).focus();
  });
});

document.querySelectorAll(".text-size [data-text]").forEach(b => {
  b.setAttribute("aria-pressed", String(b.dataset.text === currentTextSize()));
  b.addEventListener("click", () => {
    setTextSize(b.dataset.text);
    document.querySelectorAll(".text-size [data-text]").forEach(x => x.setAttribute("aria-pressed", String(x === b)));
  });
});

$("to-activate").addEventListener("click", () => {
  $("a-user").value = $("username").value.trim();
  showForm("activate");
});
$("back-to-login").addEventListener("click", () => showForm("login"));
$("forgot").addEventListener("click", () => {
  showError(errorBox, "Please ask your hospital administrator for a new setup code. Then choose “First time here?” and set a new password.");
  errorBox.classList.replace("form-error", "notice");
});

// ---------------- Sign in ----------------

form.addEventListener("submit", async e => {
  e.preventDefault();
  errorBox.className = "form-error hidden";
  submit.classList.add("loading");
  try {
    let result;
    if (who === "patient") {
      const name = $("pname").value.trim();
      const accessCode = $("pcode").value.trim();
      if (!name) throw new Error("Please type your full name");
      if (!accessCode && !options.patientNameOnlyLogin) throw new Error("Please type the access code from your card");
      result = await api("/api/auth/patient-login", { method: "POST", body: { name, accessCode } });
    } else {
      const username = $("username").value.trim();
      const password = $("password").value;
      if (!username || !password) throw new Error("Please type your staff ID and password");
      result = await api("/api/auth/login", { method: "POST", body: { username, password } });
    }
    localStorage.setItem("wardos-last-who", who);
    window.location.replace(ROUTES[result.role] ?? "/index.html");
  } catch (error) {
    if (error.code === "NEEDS_SETUP") {
      $("a-user").value = $("username").value.trim();
      showForm("activate");
      showError($("activate-error"), "Your account isn't set up yet. Enter the setup code from your administrator and choose a password.");
      return;
    }
    showError(errorBox, error.message);
    $("password").value = "";
  } finally {
    submit.classList.remove("loading");
  }
});

// ---------------- First-time setup ----------------

activateForm.addEventListener("submit", async e => {
  e.preventDefault();
  const box = $("activate-error");
  box.classList.add("hidden");
  const btn = $("activate-btn");
  btn.classList.add("loading");
  try {
    const username = $("a-user").value.trim();
    const setupCode = $("a-code").value.trim();
    const password = $("a-pass").value;
    if (!username || !setupCode) throw new Error("Please type your staff ID and the setup code");
    if (password !== $("a-pass2").value) throw new Error("The two passwords don't match. Please type them again.");
    const result = await api("/api/auth/activate", { method: "POST", body: { username, setupCode, password } });
    localStorage.setItem("wardos-last-who", "staff");
    window.location.replace(ROUTES[result.role] ?? "/index.html");
  } catch (error) {
    showError(box, error.message);
  } finally {
    btn.classList.remove("loading");
  }
});

// ---------------- Start-up ----------------

(async () => {
  const params = new URLSearchParams(location.search);
  if (params.has("expired")) showError(errorBox, "You were signed out. Please sign in again.");
  if (params.has("ended")) showError(errorBox, "Your session was closed (signed out on another screen, or you were discharged).");
  try {
    const setup = await api("/api/setup/status");
    if (setup.needed) return window.location.replace("/setup.html");
    if (setup.hospitalName) {
      $("hospital-title").textContent = `Sign in to ${setup.hospitalName}`;
      document.title = `${setup.hospitalName} · WardOS`;
    }
    options = await api("/api/auth/options");
    hint.className = "server-state ok";
    hintText.textContent = "Connected to the WardOS server";
    try {
      const me = await api("/api/auth/me");
      if (me?.role && !params.has("expired")) return window.location.replace(ROUTES[me.role]);
    } catch { /* not signed in */ }
  } catch {
    hint.className = "server-state bad";
    hintText.textContent = "Can't reach the WardOS server. Please tell the IT team.";
  }
  if (params.get("role") === "patient") who = "patient";
  setWho(who);
})();

// 3D hero scene (wide screens only)
const sceneHost = $("scene");
if (sceneHost && window.matchMedia("(min-width: 1025px)").matches) {
  import("./login_scene.js").then(({ startLoginScene }) => startLoginScene(sceneHost)).catch(error => console.warn("[WardOS] Scene unavailable", error));
}
