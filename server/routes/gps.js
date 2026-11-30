// Patients' regular GPs and summary letters to them (server/gps.js, server/gpLetters.js).
//   /api/gps/search                      booking form: checked GP practices, names/addresses only
//   /api/doctor/gp-letters/*  (doctors)  and  /api/admin/gp-letters/* (admins): send a summary, preview it, GP search
//   /api/admin/gp-letters, /api/admin/gps*  (admins): the sent log, letters waiting, and the GP directory
const express = require('express');
const multer = require('multer');
const db = require('../db');
const GPS = require('../gps');
const L = require('../gpLetters');
const { fileSafe } = require('../practice');
const { requireAdmin } = require('./admin');
const { requireDoctor } = require('./doctor');
const formLimiter = require('../formLimiter');
const { decrypt } = require('../encryption');
// gp_letters.note / .body are encrypted at rest (db.encrypt) — read them back with this.
const readLetter = async (id) => { const l = await db.get('SELECT * FROM gp_letters WHERE id = ?', [Number(id) || 0]); if (l) { l.note = decrypt(l.note) || ''; l.body = decrypt(l.body) || ''; } return l; };

const router = express.Router();
const fail = (res, err) => {
  if (err && err.status) return res.status(err.status).json({ error: err.message });
  console.error('GP letters error:', err);
  return res.status(500).json({ error: 'Something went wrong. Please try again.' });
};
const asDoctor = (req, res, next) => { req.staffRole = 'doctor'; requireDoctor(req, res, next); };
const asAdmin = (req, res, next) => { req.staffRole = 'admin'; requireAdmin(req, res, next); };
// The same endpoint for doctors (/doctor/...) and admins (/admin/...).
function staff(method, path, handler) {
  router[method](`/doctor${path}`, asDoctor, handler);
  router[method](`/admin${path}`, asAdmin, handler);
}
const staffName = async (req) => (await L.senderFor(req)).name;

// ---- Booking form
router.get('/gps/search', formLimiter.limit('gp-search', 400), async (req, res) => {
  try {
    const rows = await GPS.publicSearch(String(req.query.q || '').slice(0, 80));
    res.json(rows.map((p) => ({ id: p.id, name: p.practice_name, town: p.town, eircode: p.eircode, address: [p.doctors, p.address, p.town, p.county].filter(Boolean).join(' · ') })));
  } catch (err) { res.json([]); }
});

// ---- Doctors and admins
staff('get', '/gp-letters/gp-search', async (req, res) => {
  try {
    const rows = await GPS.staffSearch(String(req.query.q || '').slice(0, 80));
    res.json(rows.map((p) => ({ id: p.id, name: p.practice_name, town: p.town, eircode: p.eircode, email: p.email || '', verified: !!p.verified,
      fullAddress: GPS.fullAddress(p), address: [p.doctors, GPS.fullAddress(p), p.email || 'no email on file'].filter(Boolean).join(' · ') })));
  } catch (err) { res.json([]); }
});

// What the send panel needs: the patient, their GP (from this booking, or their latest booking that named one),
// whether they asked for a summary when booking, and the letters already sent.
staff('get', '/gp-letters/context', async (req, res) => {
  try {
    const bookingId = String(req.query.bookingId || '');
    let booking = bookingId ? await db.get('SELECT id, patient_email, patient_name, patient_dob, slot_start, service_type, status, gp_practice_id, gp_name, gp_consent FROM bookings WHERE id = ?', [bookingId]) : null;
    if (bookingId && !booking) return res.status(404).json({ error: 'Not found' });
    const email = String((booking && booking.patient_email) || req.query.patientEmail || '').toLowerCase().trim();
    // The GP: this booking's, else the most recent booking by this patient that named one.
    let gpSource = booking && (booking.gp_practice_id || booking.gp_name) ? booking : null;
    if (!gpSource && email) gpSource = await db.get("SELECT gp_practice_id, gp_name, gp_consent, slot_start FROM bookings WHERE patient_email = ? AND (gp_practice_id IS NOT NULL OR (gp_name IS NOT NULL AND gp_name <> '')) ORDER BY slot_start DESC LIMIT 1", [email]);
    const practice = gpSource && gpSource.gp_practice_id ? await GPS.get(gpSource.gp_practice_id) : null;
    const consentRow = booking ? (booking.gp_consent ? booking : null)
      : (email ? await db.get('SELECT slot_start FROM bookings WHERE patient_email = ? AND gp_consent = 1 ORDER BY slot_start DESC LIMIT 1', [email]) : null);
    const letters = await db.all(`SELECT id, booking_id, to_name, to_email, scope, status, error, sent_by_role, sent_by_name, sent_at FROM gp_letters
      WHERE ${booking ? '(booking_id = ? OR (patient_email IS NOT NULL AND patient_email = ?))' : 'patient_email = ?'} ORDER BY sent_at DESC LIMIT 20`, booking ? [booking.id, email || '-'] : [email || '-']);
    let patientName = booking ? booking.patient_name : '';
    if (!patientName && email) { const p = await db.get('SELECT name FROM patients WHERE email = ?', [email]); patientName = p ? p.name : ''; }
    res.json({
      patient: { name: patientName, email },
      booking: booking ? { id: booking.id, date: booking.slot_start, status: booking.status } : null,
      gp: practice ? { id: practice.id, name: practice.practice_name, label: GPS.label(practice), doctors: practice.doctors, address: GPS.fullAddress(practice), phone: practice.phone, email: practice.email || '', verified: !!practice.verified }
        : (gpSource && gpSource.gp_name ? { id: null, name: gpSource.gp_name, label: gpSource.gp_name, email: '' } : null),
      consent: consentRow ? { fromBooking: true, date: consentRow.slot_start } : null,
      letters,
    });
  } catch (err) { fail(res, err); }
});

function consentBasis(req, ctxConsent) {
  if (req.body.consentConfirmed) return 'confirmed_by_sender';
  if (ctxConsent) return 'booking';
  return null;
}
async function bookingConsent(bookingId, patientEmail) {
  if (bookingId) { const b = await db.get('SELECT gp_consent FROM bookings WHERE id = ?', [String(bookingId)]); return !!(b && b.gp_consent); }
  if (patientEmail) return !!(await db.get('SELECT 1 AS x FROM bookings WHERE patient_email = ? AND gp_consent = 1 LIMIT 1', [String(patientEmail).toLowerCase().trim()]));
  return false;
}

staff('post', '/gp-letters/preview', async (req, res) => {
  try {
    const b = req.body || {};
    const data = await L.gather({ bookingId: b.bookingId, patientEmail: b.patientEmail, scope: b.scope === 'visit' ? 'visit' : 'history' });
    const practiceRow = b.gpPracticeId ? await GPS.get(b.gpPracticeId) : null;
    const pdf = await L.buildPdf({ data, toName: String(b.toName || (practiceRow && GPS.label(practiceRow)) || '').slice(0, 255), toAddress: practiceRow ? GPS.fullAddress(practiceRow) : '', note: String(b.note || '').slice(0, 3000), sender: await L.senderFor(req), reference: 'GPL-PREVIEW' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="GP-summary-${fileSafe(data.patient.name)}-preview.pdf"`);
    res.send(pdf);
  } catch (err) { fail(res, err); }
});

staff('post', '/gp-letters/send', async (req, res) => {
  try {
    const b = req.body || {};
    const scope = b.scope === 'visit' ? 'visit' : 'history';
    const basis = consentBasis(req, await bookingConsent(b.bookingId, b.patientEmail));
    if (!basis) return res.status(400).json({ error: 'Please confirm the patient has agreed to this summary being sent to their GP.' });
    let gpPracticeId = Number(b.gpPracticeId) || null;
    const toEmail = String(b.toEmail || '').trim().toLowerCase();
    // Keep the directory up to date: save the address on the chosen practice, or add a new practice.
    if (b.saveToDirectory && GPS.EMAIL_RE.test(toEmail)) {
      if (gpPracticeId) await GPS.setEmail(gpPracticeId, toEmail);
      else if (String(b.toName || '').trim()) gpPracticeId = await GPS.create({ practice_name: b.toName, email: toEmail, verified: 0 }, await staffName(req), 'staff');
    }
    // A GP picked here becomes this booking's GP if none was recorded.
    if (gpPracticeId && b.bookingId) await db.run('UPDATE bookings SET gp_practice_id = ? WHERE id = ? AND gp_practice_id IS NULL', [gpPracticeId, String(b.bookingId)]);
    const r = await L.send({ req, bookingId: b.bookingId, patientEmail: b.patientEmail, scope, toEmail, toName: b.toName, gpPracticeId, note: b.note, consentBasis: basis });
    res.json({ ok: true, ...r });
  } catch (err) { fail(res, err); }
});

// ---- Admin: monitoring
router.get('/admin/gp-letters', requireAdmin, async (req, res) => {
  try {
    const sent = await db.all('SELECT id, booking_id, patient_email, patient_name, to_name, to_email, scope, consent_basis, status, error, sent_by_role, sent_by_name, sent_at FROM gp_letters ORDER BY sent_at DESC LIMIT 200');
    // Consultations where the patient asked for a summary for their GP and none has been sent for that booking.
    const waiting = await db.all(`SELECT b.id, b.patient_name, b.patient_email, b.slot_start, b.service_type, b.status, b.gp_name, b.gp_practice_id, g.practice_name, g.town, g.email AS gp_email
      FROM bookings b LEFT JOIN gp_practices g ON g.id = b.gp_practice_id
      WHERE b.gp_consent = 1 AND b.status IN ('paid', 'completed')
        AND NOT EXISTS (SELECT 1 FROM gp_letters l WHERE l.booking_id = b.id AND l.status IN ('sent', 'resent'))
      ORDER BY b.slot_start DESC LIMIT 200`);
    const stats = await db.get("SELECT SUM(status IN ('sent','resent')) AS sent, SUM(status = 'failed') AS failed, SUM(status IN ('sent','resent') AND sent_at > DATE_SUB(NOW(), INTERVAL 30 DAY)) AS last30 FROM gp_letters");
    res.json({ sent, waiting, stats: { sent: Number(stats.sent || 0), failed: Number(stats.failed || 0), last30: Number(stats.last30 || 0), waiting: waiting.length } });
  } catch (err) { fail(res, err); }
});

router.get('/admin/gp-letters/:id', requireAdmin, async (req, res) => {
  const l = await readLetter(req.params.id);
  if (!l) return res.status(404).json({ error: 'Not found' });
  res.json(l);
});

router.post('/admin/gp-letters/:id/resend', requireAdmin, async (req, res) => {
  try {
    const l = await readLetter(req.params.id);
    if (!l) return res.status(404).json({ error: 'Not found' });
    req.staffRole = 'admin';
    const r = await L.send({ req, bookingId: l.booking_id, patientEmail: l.patient_email, scope: l.scope, toEmail: (req.body && req.body.toEmail) || l.to_email, toName: l.to_name, gpPracticeId: l.gp_practice_id, note: l.note, consentBasis: l.consent_basis, resendOf: l.id });
    res.json({ ok: true, ...r });
  } catch (err) { fail(res, err); }
});

// ---- Admin: GP directory
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });
router.get('/admin/gps', requireAdmin, async (req, res) => {
  res.json(await GPS.adminList(req.query.q, req.query.filter, req.query.page));
});
router.post('/admin/gps', requireAdmin, async (req, res) => {
  try { req.staffRole = 'admin'; res.json({ ok: true, id: await GPS.create(req.body || {}, await staffName(req), 'staff') }); } catch (err) { res.status(400).json({ error: err.message }); }
});
router.put('/admin/gps/:id', requireAdmin, async (req, res) => {
  try {
    if (!(await GPS.update(req.params.id, req.body || {}))) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true });
  } catch (err) { res.status(400).json({ error: err.message }); }
});
router.delete('/admin/gps/:id', requireAdmin, async (req, res) => {
  if (!(await GPS.remove(req.params.id))) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true });
});
router.post('/admin/gps/upload', requireAdmin, (req, res) => {
  upload.single('file')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'That file is over 8 MB.' : 'Upload failed. Please try again.' });
    if (!req.file) return res.status(400).json({ error: 'Choose a file first.' });
    try { req.staffRole = 'admin'; res.json({ ok: true, ...(await GPS.importFile(req.file.buffer, await staffName(req))) }); } catch (e) { res.status(400).json({ error: e.message }); }
  });
});

module.exports = router;
