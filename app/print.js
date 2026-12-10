// ============================================================
// WardOS - printable slips (works offline, no pop-ups)
//
//  printAccessCard()  patient card: name, ID, ward/bed, access
//                     code, and a QR code that opens the WardOS
//                     patient sign-in page. The QR holds only the
//                     address - never the name or the code.
//  printStaffSlips()  welcome slip(s) for new staff: staff ID,
//                     one-time setup code, simple instructions.
// ============================================================

import { qrcode } from "../lib/qrcode/qrcode.mjs";
import { esc, fmtDate } from "./util.js";

function qrDataUrl(text) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createDataURL(6, 2);
}

function signInAddress(patient = false) {
  return `${location.origin}/index.html${patient ? "?role=patient" : ""}`;
}

/** Print an HTML document through a hidden frame (no pop-up blockers). */
function printHtml(title, body) {
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  frame.setAttribute("aria-hidden", "true");
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  doc.open();
  doc.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    @page { size: A4; margin: 14mm; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "IBM Plex Sans", "Segoe UI", Arial, sans-serif; color: #111; }
    .slip { width: 100%; max-width: 170mm; margin: 0 auto 10mm; padding: 9mm 10mm; border: 1.5px dashed #888; border-radius: 4mm; page-break-inside: avoid; }
    .top { display: flex; justify-content: space-between; align-items: flex-start; gap: 8mm; }
    .hosp { font-size: 11pt; color: #444; }
    h1 { font-size: 17pt; margin: 2mm 0 1mm; }
    .sub { font-size: 10.5pt; color: #444; }
    .label { font-size: 9.5pt; color: #555; margin-top: 5mm; text-transform: uppercase; letter-spacing: .06em; }
    .code { font-family: "IBM Plex Mono", Consolas, monospace; font-size: 26pt; font-weight: 700; letter-spacing: .16em; margin-top: 1mm; }
    .id { font-family: "IBM Plex Mono", Consolas, monospace; font-size: 16pt; font-weight: 600; margin-top: 1mm; }
    ol { margin: 4mm 0 0; padding-left: 6mm; font-size: 11pt; line-height: 1.55; }
    .qr { text-align: center; font-size: 9pt; color: #444; }
    .qr img { width: 34mm; height: 34mm; image-rendering: pixelated; display: block; margin: 0 auto 1.5mm; }
    .foot { margin-top: 5mm; font-size: 9pt; color: #666; border-top: 1px solid #ddd; padding-top: 3mm; }
    .addr { font-family: "IBM Plex Mono", Consolas, monospace; font-size: 10pt; }
  </style></head><body>${body}</body></html>`);
  doc.close();
  const go = () => {
    frame.contentWindow.focus();
    frame.contentWindow.print();
    setTimeout(() => frame.remove(), 1500);
  };
  // Wait for the QR image to decode before printing.
  const img = doc.querySelector("img");
  if (img && !img.complete) img.onload = go; else setTimeout(go, 50);
}

export function printAccessCard({ hospitalName, name, patientId, ward, bed, admittedAt, accessCode }) {
  const address = signInAddress(true);
  printHtml(`Access card - ${name}`, `
    <div class="slip">
      <div class="top">
        <div>
          <div class="hosp">${esc(hospitalName ?? "")}</div>
          <h1>${esc(name)}</h1>
          <div class="sub">Patient ID ${esc(patientId ?? "")} · ${esc(ward ?? "")} · Bed ${esc(bed ?? "")}</div>
          <div class="sub">Admitted ${esc(fmtDate(admittedAt ?? Date.now()))}</div>
          <div class="label">Your access code</div>
          <div class="code">${esc(accessCode)}</div>
        </div>
        <div class="qr"><img src="${qrDataUrl(address)}" alt="QR code for the WardOS sign-in page">Scan to open WardOS</div>
      </div>
      <ol>
        <li>Scan the QR code with your phone, or open <span class="addr">${esc(address)}</span> on the hospital Wi-Fi.</li>
        <li>Choose <b>Patient</b>, type your full name and the access code above.</li>
        <li>You will see your own heart rate, oxygen level and temperature.</li>
      </ol>
      <div class="foot">Keep this card private - anyone with the code can see your readings. It stops working when you are discharged. Lost it? Ask your nurse for a new code.</div>
    </div>`);
}

/** slips: [{ name, role, username, setupCode, expiresAt }] */
export function printStaffSlips(hospitalName, slips) {
  const address = signInAddress(false);
  const roleWord = { nurse: "Nurse", doctor: "Doctor", admin: "Administrator" };
  printHtml("WardOS staff welcome slips", slips.map(s => `
    <div class="slip">
      <div class="hosp">${esc(hospitalName ?? "")} · WardOS</div>
      <h1>Welcome, ${esc(s.name)}</h1>
      <div class="sub">${esc(roleWord[s.role] ?? s.role)} account</div>
      <div class="top">
        <div>
          <div class="label">Your staff ID</div>
          <div class="id">${esc(s.username)}</div>
          <div class="label">One-time setup code</div>
          <div class="code">${esc(s.setupCode)}</div>
        </div>
        <div class="qr"><img src="${qrDataUrl(address)}" alt="QR code for the WardOS sign-in page">WardOS sign-in</div>
      </div>
      <ol>
        <li>Open <span class="addr">${esc(address)}</span> on a hospital computer.</li>
        <li>Choose <b>First time here? Set up my account</b>.</li>
        <li>Type your staff ID and the setup code, then choose your own password.</li>
      </ol>
      <div class="foot">The setup code works once and expires on ${esc(new Date(s.expiresAt).toLocaleString())}. Keep this slip private and destroy it after setting up your account.</div>
    </div>`).join(""));
}
