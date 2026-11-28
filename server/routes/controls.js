// Admin → Website settings → Documents / Patient emails / Booking rules. Saves go through siteSettings.save, so every
// change is logged in Change history and can be undone there.
const express = require('express');
const db = require('../db');
const { requireAdmin } = require('./admin');
const S = require('../siteSettings');
const C = require('../controls');
const mailer = require('../mailer');
const { buildEmail } = require('../patientEmails');
const { getPractice, siteUrl } = require('../practice');
const { generateSickCertPdf, generateReferralPdf, generatePrescriptionPdf } = require('../pdf');

const router = express.Router();
const NAMES = ['documents', 'emails', 'rules'];

async function adminName(req) {
  const a = await db.get('SELECT name FROM admins WHERE id = ?', [req.session.adminId]);
  return a ? a.name : 'Admin';
}
const fail = (res, err) => {
  if (err instanceof C.BadInput) return res.status(400).json({ error: err.message });
  console.error('controls error:', err);
  return res.status(500).json({ error: 'Something went wrong saving that. Please try again.' });
};

router.get('/admin/controls', requireAdmin, async (req, res) => {
  const saved = await C.read('emails');
  const templates = {};
  for (const [key, def] of Object.entries(C.EMAILS)) {
    templates[key] = { label: def.label, when: def.when, vars: def.vars, hasButton: !!def.button, current: await C.emailTemplate(key), original: { subject: def.subject, body: def.body, button: def.button, after: def.after }, edited: !!(saved.templates && saved.templates[key]) };
  }
  const docFields = Object.fromEntries(Object.entries(C.DOC_FIELDS).map(([k, f]) => [k, { label: f.label, def: f.def, type: f.type || 'text', max: f.max, area: !!f.area, hint: f.hint || '', vars: f.vars || [] }]));
  const ruleFields = Object.fromEntries(Object.entries(C.RULE_FIELDS).map(([k, f]) => [k, { label: f.label, def: f.def(), min: f.min, max: f.max, hint: f.hint || '' }]));
  res.json({
    documents: { values: await C.documents(), fields: docFields },
    emails: { templates, footer: await C.emailFooterText(), footerDefault: C.EMAIL_FOOTER_DEFAULT },
    rules: { values: await C.rules(), fields: ruleFields },
  });
});

router.put('/admin/controls/documents', requireAdmin, async (req, res) => {
  try {
    const cleaned = C.cleanDocuments(req.body || {});
    await S.save('documents', { ...(await C.read('documents')), ...cleaned }, await adminName(req), `Changed: ${Object.keys(cleaned).join(', ')}`);
    C.invalidate();
    res.json({ ok: true });
  } catch (err) { fail(res, err); }
});

router.put('/admin/controls/emails', requireAdmin, async (req, res) => {
  try {
    const cleaned = C.cleanEmails(req.body || {});
    const prev = await C.read('emails');
    const templates = { ...(prev.templates || {}), ...cleaned.templates };
    // A template saved exactly as the original is stored as "not edited", so later improvements to the original apply.
    for (const [k, t] of Object.entries(templates)) {
      const d = C.EMAILS[k];
      if (d && t.subject === d.subject && t.body === d.body && (t.button || '') === (d.button || '') && (t.after || '') === (d.after || '')) delete templates[k];
    }
    await S.save('emails', { templates, footer: cleaned.footer }, await adminName(req), `Changed: ${Object.keys(cleaned.templates).map((k) => C.EMAILS[k].label).join(', ') || 'footer'}`);
    C.invalidate();
    res.json({ ok: true });
  } catch (err) { fail(res, err); }
});

router.put('/admin/controls/rules', requireAdmin, async (req, res) => {
  try {
    const cleaned = C.cleanRules(req.body || {});
    await S.save('rules', { ...(await C.read('rules')), ...cleaned }, await adminName(req), Object.entries(cleaned).map(([k, v]) => `${k}=${v}`).join(', '));
    C.invalidate();
    res.json({ ok: true });
  } catch (err) { fail(res, err); }
});

router.post('/admin/controls/reset/:name', requireAdmin, async (req, res) => {
  if (!NAMES.includes(req.params.name)) return res.status(404).json({ error: 'Unknown settings group' });
  await S.reset(req.params.name, await adminName(req));
  C.invalidate();
  res.json({ ok: true });
});

// One email back to its original wording.
router.post('/admin/controls/emails/:key/reset', requireAdmin, async (req, res) => {
  const def = C.EMAILS[req.params.key];
  if (!def) return res.status(404).json({ error: 'Unknown email' });
  const prev = await C.read('emails');
  const templates = { ...(prev.templates || {}) };
  delete templates[req.params.key];
  await S.save('emails', { ...prev, templates }, await adminName(req), `Put back to the original: ${def.label}`);
  C.invalidate();
  res.json({ ok: true });
});

// Example values for previews and test emails — clearly fake.
const SAMPLE_VARS = {
  patient: 'Mary Sample', service: 'Video consultation', when: 'Monday 1 December, 10:30', ref: 'GP4U-SAMPLE01', pharmacy: 'Sample Pharmacy, Newbridge',
  amount: '25.00', document: 'medical certificate', sentTo: 'pharmacy@example.ie', mode: 'video', device: 'with a camera and microphone',
};
router.post('/admin/controls/emails/:key/test', requireAdmin, async (req, res) => {
  if (!C.EMAILS[req.params.key]) return res.status(404).json({ error: 'Unknown email' });
  const me = await db.get('SELECT name, email FROM admins WHERE id = ?', [req.session.adminId]);
  try {
    const { subject, html } = await buildEmail(req.params.key, { patient: SAMPLE_VARS.patient, link: `${siteUrl()}/`, vars: SAMPLE_VARS });
    await mailer.sendMail({ to: me.email, subject: `[TEST] ${subject}`, html: `<p style="background:#fff4d6;padding:8px 12px;border-radius:6px;font-size:13px;">Test email with example details — this is how patients will see it.</p>${html}` });
    res.json({ ok: true, sentTo: me.email });
  } catch (err) {
    res.status(502).json({ error: 'The test email could not be sent: ' + String(err.message || err).slice(0, 200) });
  }
});

// A sample PDF using the saved document settings (example patient — nothing real).
router.get('/admin/controls/preview/:type', requireAdmin, async (req, res) => {
  const practice = await getPractice();
  const booking = { id: 'GP4U-SAMPLE01', patient_name: 'Mary Sample', patient_dob: '1985-04-12', patient_address: '1 Sample Street, Newbridge, Co. Kildare', patient_phone: '087 000 0000', service_type: 'video', slot_start: new Date(), allergies: 'None known', current_medications: 'None', pharmacy_name: 'Sample Pharmacy, Newbridge' };
  const doctor = { name: 'Dr Sample Doctor', reg_number: '000000', signature: null };
  let pdf;
  const t = req.params.type;
  if (t === 'rx') {
    pdf = await generatePrescriptionPdf({ rx: { id: 1, medication: 'SAMPLE ONLY — Amoxicillin', dose: '500mg', frequency: 'Three times a day', duration: '5 days', quantity: '15', instructions: 'Take with food', doctor_name: doctor.name, doctor_reg_number: doctor.reg_number, issued_at: new Date() }, booking, practice, signature: null });
  } else if (t === 'cert' || t === 'fit') {
    const today = new Date().toISOString().slice(0, 10);
    const later = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
    pdf = await generateSickCertPdf({ fields: { fitForWork: t === 'fit' ? 'fit to return to work' : 'unfit for work', dateFrom: today, dateTo: later, diagnosis: 'Sample illness' }, booking, doctor, practice, id: 1 });
  } else if (t === 'referral') {
    pdf = await generateReferralPdf({ fields: { specialty: 'Dermatology', consultantOrDept: 'Outpatients', urgency: 'Routine', clinicalSummary: 'Sample clinical summary.', reasonForReferral: 'Sample reason for referral.' }, booking, doctor, practice, isAE: false, id: 1 });
  } else return res.status(404).json({ error: 'Unknown document' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="Sample-${t}.pdf"`);
  res.send(pdf);
});


// ---------------------------------------------------------------- Admin → Pharmacies (server/pharmacies.js)
const multer = require('multer');
const PH = require('../pharmacies');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });
const takeFile = (req, res) => new Promise((resolve) => {
  upload.single('file')(req, res, (err) => {
    if (err) { res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'That file is over 8 MB.' : 'Upload failed. Please try again.' }); return resolve(null); }
    if (!req.file) { res.status(400).json({ error: 'Choose a file first.' }); return resolve(null); }
    resolve(req.file.buffer);
  });
});

router.get('/admin/pharmacies', requireAdmin, async (req, res) => {
  res.json({ ...(await PH.adminList(req.query.q, req.query.missing === '1', req.query.page)), stats: await PH.stats() });
});
router.put('/admin/pharmacies/:id/healthmail', requireAdmin, async (req, res) => {
  try {
    const changed = await PH.setHealthmail(req.params.id, req.body && req.body.healthmail);
    if (!changed) return res.status(404).json({ error: 'Pharmacy not found' });
    await S.logChange(await adminName(req), 'Pharmacy Healthmail', `${req.params.id}: ${(req.body && req.body.healthmail) || '(removed)'}`);
    res.json({ ok: true });
  } catch (err) { res.status(400).json({ error: err.message }); }
});
router.post('/admin/pharmacies/register', requireAdmin, async (req, res) => {
  const buf = await takeFile(req, res); if (!buf) return;
  try {
    const r = await PH.importRegisterFile(buf);
    await S.logChange(await adminName(req), 'Pharmacy register updated', `${r.count} pharmacies (PSI data at ${r.asOf || 'unknown date'})`);
    res.json({ ok: true, ...r });
  } catch (err) { res.status(400).json({ error: err.message.startsWith('This') || err.message.startsWith('Only') ? err.message : 'That file could not be read: ' + err.message }); }
});
router.post('/admin/pharmacies/healthmail', requireAdmin, async (req, res) => {
  const buf = await takeFile(req, res); if (!buf) return;
  try {
    const r = await PH.importHealthmailFile(buf);
    await S.logChange(await adminName(req), 'Pharmacy Healthmail list imported', `${r.matched} matched, ${r.unmatchedCount} not matched`);
    res.json({ ok: true, ...r });
  } catch (err) { res.status(400).json({ error: err.message }); }
});

module.exports = router;
