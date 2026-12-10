// ============================================================
// WardOS - Nurse Command Centre
// Ward-level monitoring: every assigned patient at a glance,
// alerts, bands, admissions and reports.
// ============================================================

import { startApp } from "../app/shell.js";
import { monitorView, alertsView, devicesView, reportsView, openPatientDetail } from "../app/views.js";
import { admitPatient } from "../app/admission.js";
import { icon } from "../app/icons.js";

const ctx = await startApp({
  role: "nurse",
  title: "Nurse station",
  defaultView: "overview",
  nav: [
    { id: "overview", label: "My ward", icon: "grid", badge: s => ({ n: s.patientList.filter(p => p.status === "critical").length, cls: "crit" }) },
    { id: "alerts", label: "Alerts", icon: "bell", badge: s => ({ n: s.unacknowledged.length, cls: s.unacknowledged.some(a => a.severity === "CRITICAL") ? "crit" : "" }) },
    { id: "devices", label: "Bands", icon: "device" },
    { id: "reports", label: "Reports", icon: "report" }
  ],
  views: {
    overview: (el, c) => {
      const cleanup = monitorView(el, c, {
        title: "My ward",
        subtitle: `Live monitoring for ${c.me.wardIds.join(", ") || "your ward"} · ${c.me.name}`,
        extraActions: c.me.canAdmit ? `<button class="btn primary" id="admit-btn">${icon("plus")}Admit a patient</button>` : ""
      });
      el.querySelector("#admit-btn")?.addEventListener("click", () => admitPatient(c));
      return cleanup;
    },
    alerts: alertsView,
    devices: devicesView,
    reports: reportsView
  }
});

if (ctx) ctx.openPatient = id => openPatientDetail(ctx, id);
