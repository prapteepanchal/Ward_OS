// ============================================================
// WardOS - Admit a patient (2 simple steps) + access card
//
//  Step 1  Who is the patient? Search first, so a returning
//          patient is linked to their earlier stays. Otherwise
//          add them as a new patient.
//  Step 2  Bed, doctor in charge, reason.
//  Done    Show the access code and print the patient's card.
// ============================================================

import { api } from "./api.js";
import { modal, toast } from "./ui.js";
import { icon } from "./icons.js";
import { esc, fmtDate, debounce } from "./util.js";
import { printAccessCard } from "./print.js";

const SEX = { F: "Female", M: "Male", O: "Other" };

function personLine(p) {
  const bits = [];
  if (p.hospitalId) bits.push(`ID ${p.hospitalId}`);
  if (p.sex) bits.push(SEX[p.sex] ?? p.sex);
  if (p.currentlyAdmitted) bits.push(`already admitted · ${p.currentlyAdmitted.ward} bed ${p.currentlyAdmitted.bed}`);
  else if (p.previousStays) bits.push(`${p.previousStays} earlier stay${p.previousStays === 1 ? "" : "s"}${p.lastDischarged ? `, last left ${fmtDate(p.lastDischarged)}` : ""}`);
  else bits.push("no earlier stays");
  return bits.join(" · ");
}

async function stepWho() {
  return modal({
    title: "Admit a patient · Step 1 of 2",
    submitLabel: "Next",
    body: `
      <div class="steps" aria-hidden="true"><span class="now"></span><span></span></div>
      <p class="muted">First check if the patient has been here before, so their earlier stays stay linked.</p>
      <div class="field"><label for="ps-q">Search by hospital patient ID, ABHA number or name</label>
        <label class="search">${icon("search")}<input class="input lg" id="ps-q" placeholder="for example UHID-12345 or Priya Nair" autocomplete="off"></label></div>
      <div class="choice-list" id="ps-results" aria-live="polite"></div>
      <button type="button" class="choice" id="ps-new" aria-pressed="false">
        <span class="ic">${icon("plus")}</span><div><strong>New patient</strong><span>Not in WardOS before - type their details</span></div></button>
      <div id="ps-form" class="hidden" style="display:flex;flex-direction:column;gap:14px">
        <div class="field"><label for="np-name">Full name<span class="req">*</span></label><input class="input lg" id="np-name" name="name" autocomplete="off"></div>
        <div class="grid cols-2">
          <div class="field"><label for="np-id">Hospital patient ID (UHID)</label><input class="input mono" id="np-id" name="hospitalId" autocomplete="off">
            <p class="help">From the hospital's registration. Leave empty if there is none.</p></div>
          <div class="field"><label for="np-abha">ABHA number (optional)</label><input class="input mono" id="np-abha" name="abha" inputmode="numeric" placeholder="14 digits" autocomplete="off"></div>
        </div>
        <div class="grid cols-2">
          <div class="field"><label for="np-sex">Sex</label><select class="select" id="np-sex" name="sex"><option value="">-</option><option value="F">Female</option><option value="M">Male</option><option value="O">Other</option></select></div>
          <div class="field"><label for="np-phone">Phone (optional)</label><input class="input" id="np-phone" name="phone" inputmode="tel"></div>
        </div>
      </div>
      <input type="hidden" name="personId" id="ps-id">`,
    onOpen: form => {
      const results = form.querySelector("#ps-results");
      const newBtn = form.querySelector("#ps-new");
      const newForm = form.querySelector("#ps-form");
      const pick = (id, btn) => {
        form.querySelector("#ps-id").value = id ?? "";
        form.querySelectorAll(".choice").forEach(c => c.setAttribute("aria-pressed", String(c === btn)));
        newForm.classList.toggle("hidden", btn !== newBtn);
        if (btn === newBtn) {
          const q = form.querySelector("#ps-q").value.trim();
          const nameBox = form.querySelector("#np-name");
          if (q && !nameBox.value && /[a-z]/i.test(q) && !/\d/.test(q)) nameBox.value = q;
          nameBox.focus();
        }
      };
      newBtn.addEventListener("click", () => pick(null, newBtn));
      form.querySelector("#ps-q").addEventListener("input", debounce(async e => {
        const q = e.target.value.trim();
        if (q.length < 2) { results.innerHTML = ""; return; }
        try {
          const people = await api(`/api/persons/search?q=${encodeURIComponent(q)}`);
          results.innerHTML = people.length
            ? people.map(p => `<button type="button" class="choice" data-person="${p.id}" ${p.currentlyAdmitted ? "disabled" : ""} aria-pressed="false">
                <span class="ic">${icon("user")}</span><div><strong>${esc(p.name)}</strong><span>${esc(personLine(p))}</span></div></button>`).join("")
            : `<p class="help">No earlier patient matches “${esc(q)}”. If this is their first visit, choose <b>New patient</b>.</p>`;
          results.querySelectorAll("[data-person]").forEach(b => b.addEventListener("click", () => pick(b.dataset.person, b)));
        } catch (error) {
          results.innerHTML = `<p class="help">${esc(error.message)}</p>`;
        }
      }, 250));
    },
    onSubmit: (data, form) => {
      if (data.personId) {
        const chosen = form.querySelector(`[data-person="${data.personId}"]`);
        return { personId: Number(data.personId), name: chosen?.querySelector("strong")?.textContent ?? "" };
      }
      if (form.querySelector("#ps-form").classList.contains("hidden")) throw new Error("Choose a patient from the list, or choose “New patient”");
      if ((data.name ?? "").trim().length < 2) throw new Error("Type the patient's full name");
      const abha = (data.abha ?? "").replace(/\D/g, "");
      if (abha && abha.length !== 14) throw new Error("An ABHA number has 14 digits");
      return { person: { name: data.name.trim(), hospitalId: data.hospitalId, abha, sex: data.sex, phone: data.phone }, name: data.name.trim() };
    }
  });
}

async function loadChoices(ctx) {
  const [wards, doctors] = await Promise.all([api(`/api/wards${ctx.role === "doctor" ? "?for=admit" : ""}`), api("/api/doctors")]);
  const freeBeds = wards.flatMap(w => w.beds.filter(b => !b.occupied).map(b => ({ ...b, wardId: w.id, ward: w.name })));
  return { freeBeds, doctors };
}

async function stepBed(ctx, who, { freeBeds, doctors }) {
  const meDoctor = ctx.role === "doctor" ? ctx.me.userId : null;

  return modal({
    title: "Admit a patient · Step 2 of 2",
    submitLabel: "Admit patient",
    body: `
      <div class="steps" aria-hidden="true"><span class="done"></span><span class="now"></span></div>
      <p class="muted">Admitting <b>${esc(who.name)}</b>.</p>
      <div class="field"><label for="ad-bed">Bed<span class="req">*</span></label><select class="select lg" id="ad-bed" name="bed" required>
        ${freeBeds.map(b => `<option value="${esc(b.wardId)}:${b.id}">${esc(b.ward)} · bed ${esc(b.label)}</option>`).join("")}</select></div>
      <div class="field"><label for="ad-doc">Doctor in charge<span class="req">*</span></label><select class="select lg" id="ad-doc" name="doctorId" required>
        ${doctors.map(d => `<option value="${d.id}" ${d.id === meDoctor ? "selected" : ""}>${esc(d.name)}${d.title ? ` - ${esc(d.title)}` : ""}</option>`).join("")}</select>
        <p class="help">This doctor will see the patient on their screen.</p></div>
      <div class="grid cols-2">
        <div class="field"><label for="ad-age">Age</label><input class="input lg" id="ad-age" name="age" type="number" min="0" max="120"></div>
        <div class="field"><label for="ad-dx">Reason for admission</label><input class="input lg" id="ad-dx" name="diagnosis" maxlength="200"></div>
      </div>`,
    onSubmit: data => {
      const [wardId, bedId] = data.bed.split(":");
      return api("/api/patients", {
        method: "POST",
        body: { ...(who.personId ? { personId: who.personId } : { person: who.person }), wardId, bedId: Number(bedId), doctorId: Number(data.doctorId), age: data.age, diagnosis: data.diagnosis }
      });
    }
  });
}

/** Show a freshly issued access code with a big Print button. */
export async function showAccessCode(ctx, card, accessCode, heading = "Patient admitted") {
  const details = { hospitalName: ctx.me.hospitalName, accessCode, ...card };
  await modal({
    title: heading,
    hideSubmit: true,
    cancelLabel: "Done",
    body: `
      <div class="code-slip">
        <div class="who">${esc(card.name)} · ${esc(card.ward ?? "")} bed ${esc(card.bed ?? "")} · ID ${esc(card.patientId ?? "")}</div>
        <div class="code">${esc(accessCode)}</div>
        <div class="meta">Patient access code - shown only now</div>
      </div>
      <button type="button" class="btn primary lg" id="print-card">${icon("report")}Print access card</button>
      <div class="notice">${icon("info")}<span>Give the card to the patient or family. With it they can see the patient's own readings on their phone. Next: put a band on the patient from <b>Bands → Assign</b>.</span></div>`,
    onOpen: form => form.querySelector("#print-card").addEventListener("click", () => printAccessCard(details))
  });
}

export async function admitPatient(ctx) {
  if (!ctx.me.canAdmit) {
    toast("Not allowed", "Your administrator hasn't given you permission to admit patients.", "warn");
    return;
  }
  // Check for a free bed BEFORE asking for the patient's details.
  let choices;
  try {
    choices = await loadChoices(ctx);
  } catch (error) {
    toast("Can't admit right now", error.message, "crit");
    return;
  }
  if (!choices.freeBeds.length) {
    await modal({
      title: "No free beds",
      hideSubmit: true,
      cancelLabel: "OK",
      body: `<div class="notice warn">${icon("bed")}<span>Every bed in your ward is taken right now. Discharge a patient first, or ask your hospital administrator to add beds.</span></div>`
    });
    return;
  }
  const who = await stepWho();
  if (!who) return;
  const result = await stepBed(ctx, who, choices);
  if (!result) return;
  toast("Patient admitted", who.name, "ok");
  await showAccessCode(ctx, result.card, result.accessCode);
}
