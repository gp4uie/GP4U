// Consultation summaries for a patient's own GP: what goes in them (one consultation, or the patient's whole history
// with the clinic), the email + PDF letter, and the log of every letter sent (gp_letters, see server/gps.js).
const db = require('./db');
const mailer = require('./mailer');
const signatures = require('./signatures');
const { getPractice, escapeHtml: esc, emailHeader, enrichBooking, fileSafe } = require('./practice');
const { DOCUMENT_TYPES, certLabelFor } = require('./documentTypes');
const { isRxService } = require('./rxServices');
const { generateGpSummaryPdf } = require('./pdf');
const GPS = require('./gps');

const dateIE = (d) => new Date(d).toLocaleDateString('en-IE', { timeZone: 'Europe/Dublin', day: 'numeric', month: 'long', year: 'numeric' });

async function serviceLabel(type) {
  if (type === 'walk_in') return 'Walk-in clinic visit';
  const row = await db.get('SELECT label FROM services WHERE `key` = ?', [type]);
  return row ? row.label : String(type || '').replace(/_/g, ' ');
}

function documentLine(d) {
  let f = {};
  try { f = typeof d.fields === 'string' ? JSON.parse(d.fields) : (d.fields || {}); } catch (e) { f = {}; }
  const label = certLabelFor(d);
  if (d.doc_type === 'sick_cert') {
    if (f.fitForWork === 'fit to return to work') return `${label}: fit to return to work from ${f.dateFrom ? dateIE(f.dateFrom) : '—'}${f.diagnosis ? ` (${f.diagnosis})` : ''}`;
    return `${label}: ${f.dateFrom ? dateIE(f.dateFrom) : '—'} to ${f.dateTo ? dateIE(f.dateTo) : '—'}${f.diagnosis ? ` (${f.diagnosis})` : ''}`;
  }
  const to = d.doc_type === 'referral_ae' ? f.hospitalName : [f.specialty, f.consultantOrDept].filter(Boolean).join(' — ');
  return `${(DOCUMENT_TYPES[d.doc_type] && DOCUMENT_TYPES[d.doc_type].label) || label}${to ? `: ${to}` : ''}${f.urgency ? ` (${f.urgency})` : ''}${f.reasonForReferral ? ` — ${f.reasonForReferral}` : ''}`;
}

// The patient's consultations to include: just this one ('visit'), or every paid/completed one ('history').
async function gather({ bookingId, patientEmail, scope }) {
  let anchor = null;
  if (bookingId) {
    anchor = await db.get('SELECT * FROM bookings WHERE id = ?', [String(bookingId)]);
    if (!anchor) throw Object.assign(new Error('Consultation not found.'), { status: 404 });
  }
  const email = String((anchor && anchor.patient_email) || patientEmail || '').toLowerCase().trim();
  let bookings;
  if (scope === 'visit') {
    if (!anchor) throw Object.assign(new Error('Choose a consultation to summarise.'), { status: 400 });
    bookings = [anchor];
  } else if (email) {
    bookings = await db.all("SELECT * FROM bookings WHERE patient_email = ? AND status IN ('paid', 'completed') ORDER BY slot_start DESC LIMIT 40", [email]);
  } else if (anchor) {
    bookings = await db.all("SELECT * FROM bookings WHERE LOWER(TRIM(patient_name)) = ? AND patient_dob = ? AND status IN ('paid', 'completed') ORDER BY slot_start DESC LIMIT 40",
      [String(anchor.patient_name || '').trim().toLowerCase(), anchor.patient_dob]);
  } else {
    throw Object.assign(new Error('Patient not found.'), { status: 404 });
  }
  if (anchor && !bookings.some((b) => b.id === anchor.id)) bookings.unshift(anchor);

  const latest = anchor || bookings[0] || null;
  const profile = email ? await db.get('SELECT * FROM patients WHERE email = ?', [email]) : null;
  if (!latest && !profile) throw Object.assign(new Error('Patient not found.'), { status: 404 });
  const enriched = latest ? await enrichBooking(latest) : {};
  const patient = {
    name: (latest && latest.patient_name) || (profile && profile.name) || '',
    dob: (latest && latest.patient_dob) || (profile && profile.dob) || '',
    address: enriched.patient_address || (profile && profile.address) || '',
    phone: (latest && latest.patient_phone) || (profile && profile.phone) || '',
    email,
    allergies: (profile && profile.allergies) || enriched.allergies || '',
    medications: (profile && profile.current_medications) || enriched.current_medications || '',
    conditions: (profile && profile.known_conditions) || '',
  };

  const visits = [];
  for (const b of bookings) {
    const notes = await db.all('SELECT note_text, doctor_name, created_at FROM clinical_notes WHERE booking_id = ? ORDER BY created_at ASC', [b.id]);
    const rx = await db.all('SELECT medication, dose, frequency, duration, quantity, instructions, doctor_name FROM prescriptions WHERE booking_id = ? ORDER BY issued_at ASC', [b.id]);
    const docs = await db.all('SELECT doc_type, fields, doctor_name FROM documents WHERE booking_id = ? ORDER BY created_at ASC', [b.id]);
    const doctors = [...new Set([...notes, ...rx, ...docs].map((x) => x.doctor_name).filter(Boolean))];
    visits.push({
      id: b.id,
      date: b.slot_start,
      service: await serviceLabel(b.service_type),
      reason: b.reason || '',
      duration: b.symptoms_duration || '',
      visitMeds: b.current_medications || '',
      visitAllergies: b.allergies || '',
      rxRequest: isRxService(b.service_type) ? (b.rx_status === 'declined' ? 'Prescription request — not issued (declined)' : b.rx_status === 'issued' ? 'Prescription request — issued' : 'Prescription request') : '',
      notes: notes.map((n) => n.note_text),
      prescriptions: rx.map((p) => [`${p.medication} ${p.dose}`.trim(), p.frequency, p.duration, p.quantity ? `qty ${p.quantity}` : '', p.instructions].filter((x) => String(x || '').trim()).join(', ')),
      documents: docs.map(documentLine),
      doctors,
    });
  }
  return { anchor, patient, visits };
}

function summaryHtml({ patient, visits }) {
  const line = (label, value) => (String(value || '').trim() ? `<p style="margin:4px 0;"><strong>${esc(label)}:</strong> ${esc(value)}</p>` : '');
  const list = (label, items) => (items.length ? `<p style="margin:8px 0 2px;"><strong>${esc(label)}:</strong></p><ul style="margin:0 0 6px 18px;padding:0;">${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : '');
  return `
    <p style="margin:4px 0;"><strong>Patient:</strong> ${esc(patient.name)}${patient.dob ? ` (DOB ${esc(patient.dob)})` : ''}</p>
    ${line('Address', patient.address)}${line('Known allergies', patient.allergies)}${line('Current medication (as reported)', patient.medications)}${line('Known conditions (as reported)', patient.conditions)}
    ${visits.map((v) => `
      <hr style="border:0;border-top:1px solid #dde5e4;margin:14px 0;">
      <p style="margin:0 0 4px;font-size:15px;"><strong>${esc(dateIE(v.date))} — ${esc(v.service)}</strong>${v.doctors.length ? ` <span style="color:#5d6b6b;">· ${esc(v.doctors.join(', '))}</span>` : ''}</p>
      ${line('Reason / presentation', v.reason)}${line('Duration', v.duration)}${line('Outcome', v.rxRequest)}
      ${list('Clinical notes', v.notes)}
      ${v.prescriptions.length ? list('Medication issued', v.prescriptions) : '<p style="margin:4px 0;"><strong>Medication issued:</strong> none</p>'}
      ${list('Certificates / referrals issued', v.documents)}
    `).join('') || '<p>No consultations on file.</p>'}`;
}

async function senderFor(req) {
  if (req.staffRole === 'doctor') {
    const d = await db.get('SELECT id, name, reg_number, signature_id FROM doctors WHERE id = ?', [req.session.doctorId]);
    return { role: 'doctor', name: d ? d.name : 'Doctor', reg: d ? d.reg_number : '', signature: d ? await signatures.buffer(d.signature_id) : null };
  }
  const a = await db.get('SELECT name FROM admins WHERE id = ?', [req.session.adminId]);
  return { role: 'admin', name: a ? a.name : 'Admin', reg: '', signature: null };
}

async function buildPdf({ data, toName, toAddress, note, sender, reference }) {
  return generateGpSummaryPdf({ practice: await getPractice(), reference, toName, toAddress, note, sender, patient: data.patient, visits: data.visits, scope: data.visits.length > 1 ? 'history' : 'visit' });
}

// Send (or re-send) a summary letter, logging it either way.
async function send({ req, bookingId, patientEmail, scope, toEmail, toName, gpPracticeId, note, consentBasis, resendOf }) {
  const email = String(toEmail || '').trim().toLowerCase();
  if (!GPS.EMAIL_RE.test(email)) throw Object.assign(new Error('Please enter the GP\'s email address (Healthmail if possible).'), { status: 400 });
  const data = await gather({ bookingId, patientEmail, scope });
  if (data.patient.email && email === data.patient.email) throw Object.assign(new Error('That is the patient\'s own email address — please enter their GP\'s address.'), { status: 400 });
  const practiceRow = gpPracticeId ? await GPS.get(gpPracticeId) : null;
  const sender = await senderFor(req);
  const name = String(toName || (practiceRow && GPS.label(practiceRow)) || '').trim().slice(0, 255);
  const cleanNote = String(note || '').trim().slice(0, 3000);
  const body = summaryHtml(data);
  const ins = await db.run(`INSERT INTO gp_letters (booking_id, patient_email, patient_name, gp_practice_id, to_name, to_email, scope, consent_basis, note, body, status, sent_by_role, sent_by_name)
    VALUES (?,?,?,?,?,?,?,?,?,?, 'sending', ?, ?)`,
  [data.anchor ? data.anchor.id : null, data.patient.email || null, data.patient.name, practiceRow ? practiceRow.id : null, name, email, scope === 'visit' ? 'visit' : 'history', consentBasis || '', db.encrypt(cleanNote), db.encrypt(body), sender.role, sender.name]);
  const id = ins.lastInsertRowid;
  const reference = `GPL-${String(id).padStart(5, '0')}`;
  try {
    const practice = await getPractice();
    const pdf = await buildPdf({ data, toName: name, toAddress: practiceRow ? GPS.fullAddress(practiceRow) : '', note: cleanNote, sender, reference });
    await mailer.sendMail({
      to: email,
      replyTo: practice.email || undefined,
      subject: `Consultation summary: ${data.patient.name}${data.patient.dob ? ` (DOB ${data.patient.dob})` : ''} — ${practice.name}`,
      html: `
        ${emailHeader(practice)}
        <p>Dear ${esc(/^dr\.?\s/i.test(name) ? name : 'Colleague')},</p>
        <p>Your patient ${esc(data.patient.name)} had ${data.visits.length > 1 ? 'consultations' : 'a consultation'} with ${esc(practice.name)} (online GP service). With the patient's agreement, a summary is below and attached as a PDF letter (${esc(reference)}) for your records.</p>
        ${cleanNote ? `<p style="background:#f3f8f7;border-left:3px solid #0a4d4d;padding:8px 12px;"><strong>Note from ${esc(sender.name)}:</strong><br>${esc(cleanNote).replace(/\n/g, '<br>')}</p>` : ''}
        ${body}
        <hr style="border:0;border-top:1px solid #dde5e4;margin:16px 0;">
        <p>Sent by ${esc(sender.name)}${sender.reg ? ` (IMC ${esc(sender.reg)})` : ''}, ${esc(practice.name)}.${practice.phone || practice.email ? ` Questions: ${esc([practice.phone, practice.email].filter(Boolean).join(' · '))}` : ''}</p>
        <p style="color:#5d6b6b;font-size:12px;">Confidential: this email contains patient health information for the named GP only. If you received it in error, please tell us and delete it.</p>`,
      attachments: [{ filename: `GP-summary-${fileSafe(data.patient.name)}-${reference}.pdf`, content: pdf, contentType: 'application/pdf' }],
    });
    await db.run("UPDATE gp_letters SET status = 'sent', error = NULL WHERE id = ?", [id]);
    // Earlier failed attempts for the same consultation (or patient) are now resolved.
    if (resendOf) await db.run("UPDATE gp_letters SET status = 'resent' WHERE id = ? AND status = 'failed'", [resendOf]);
    if (data.anchor) await db.run("UPDATE gp_letters SET status = 'resent' WHERE booking_id = ? AND status = 'failed' AND id < ?", [data.anchor.id, id]);
    else if (data.patient.email) await db.run("UPDATE gp_letters SET status = 'resent' WHERE patient_email = ? AND booking_id IS NULL AND status = 'failed' AND id < ?", [data.patient.email, id]);
    return { id, reference };
  } catch (err) {
    await db.run("UPDATE gp_letters SET status = 'failed', error = ? WHERE id = ?", [String(err.message || err).slice(0, 500), id]);
    throw Object.assign(new Error(err.code === 'MAILER_NOT_CONFIGURED' ? 'Email isn\'t set up on the server, so the letter could not be sent.' : `The letter could not be sent: ${err.message}`), { status: err.code === 'MAILER_NOT_CONFIGURED' ? 400 : 502 });
  }
}

module.exports = { gather, summaryHtml, senderFor, buildPdf, send };
