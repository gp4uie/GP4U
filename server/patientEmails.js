// Sends one of the patient emails whose wording an admin controls (Admin → Website settings → Patient emails; see
// server/controls.js). Best-effort: a missing or broken email setup never breaks what the patient or doctor was doing.
const mailer = require('./mailer');
const controls = require('./controls');
const { getPractice, emailHeader, emailFooter, emailButton, escapeHtml } = require('./practice');

async function buildEmail(key, { patient, link, vars = {} }) {
  const practice = await getPractice();
  const t = await controls.emailTemplate(key);
  const all = { clinic: practice.name, website: practice.website, patient: patient || '', ...vars };
  return {
    subject: controls.fill(t.subject, all),
    html: `
      ${emailHeader(practice)}
      <p>Hi ${escapeHtml(patient || '')},</p>
      ${controls.toHtml(t.body, all)}
      ${t.button && link ? emailButton(link, controls.fill(t.button, all)) : ''}
      ${controls.toHtml(t.after, all)}
      ${emailFooter(practice)}
    `,
  };
}

async function sendPatientEmail(key, { to, patient, link, vars }) {
  if (!to) return false;
  try {
    const { subject, html } = await buildEmail(key, { patient, link, vars });
    await mailer.sendMail({ to, subject, html });
    return true;
  } catch (err) {
    console.log(`Patient email "${key}" not sent:`, err.message);
    return false;
  }
}

module.exports = { sendPatientEmail, buildEmail };
