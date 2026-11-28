/*
 * Admin-controlled settings that change how the clinic's documents, emails and booking rules work — edited in
 * Admin → Website settings → "Documents", "Patient emails" and "Booking rules". Stored in site_config like the other
 * website settings (so every save is logged and can be undone in Change history). Anything not set by an admin falls
 * back to the built-in defaults below, so the site behaves exactly as before until someone changes something.
 */
const db = require('./db');

class BadInput extends Error {}
const bad = (msg) => { throw new BadInput(msg); };
const EMAIL_RE = /^[^\s@<>"`()\\,;:]+@[^\s@<>"'`()\\,;:]+\.[^\s@<>"'`()\\,;:]+$/;
const oneLine = (v, max) => (typeof v === 'string' ? v.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const multiLine = (v, max) => (typeof v === 'string' ? v.replace(/[<>]/g, '').replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').trim().slice(0, max) : '');

// ---------------------------------------------------------------- documents (PDFs and the printable pages)
const DOC_FIELDS = {
  accentColor: { label: 'Colour for headings and the line under the letterhead', def: '#0a4d4d', type: 'color' },
  showLogo: { label: 'Show the GP4U Clinic logo at the top (otherwise the clinic name is typed)', def: true, type: 'bool' },
  rxTitle: { label: 'Prescription — heading', def: 'Prescription', max: 60 },
  rxNote: { label: 'Prescription — extra note printed under the medicine (optional)', def: '', max: 400, area: true, hint: 'e.g. "Valid for 6 months from the date of issue."' },
  certTitle: { label: 'Medical certificate — heading', def: 'Medical Certificate', max: 60 },
  certBody: { label: 'Medical certificate — wording', def: 'This is to certify that {patient} was assessed by me and is {fitness} from {from} to {to} inclusive, due to: {reason}.', max: 800, area: true, vars: ['patient', 'fitness', 'from', 'to', 'reason', 'clinic'] },
  fitTitle: { label: 'Fit-to-work certificate — heading', def: 'Fit to Work Certificate', max: 60 },
  fitBody: { label: 'Fit-to-work certificate — wording', def: 'This is to certify that {patient} was assessed by me and is fit to return to work from {from}, due to: {reason}.', max: 800, area: true, vars: ['patient', 'from', 'reason', 'clinic'] },
  referralGreeting: { label: 'Referral letter — greeting', def: 'Dear Colleague,', max: 80 },
  referralClosing: { label: 'Referral letter — closing sentence', def: 'Thank you for seeing this patient. Please reply to {contact}.', max: 400, area: true, vars: ['contact', 'clinic'] },
  signOff: { label: 'Referral letter — sign-off', def: 'Yours sincerely,', max: 60 },
  signatureLine: { label: 'Line under every doctor\'s name', def: 'Issued electronically by {clinic}', max: 160, vars: ['clinic'] },
  footerNote: { label: 'Footer note on every page', def: 'Confidential: this document contains health information intended for the person named above or the recipient it is addressed to.', max: 220, area: true },
};

function cleanDocuments(input) {
  if (!input || typeof input !== 'object') bad('Nothing to save');
  const out = {};
  for (const [k, f] of Object.entries(DOC_FIELDS)) {
    if (!(k in input)) continue;
    if (f.type === 'bool') { out[k] = !!input[k]; continue; }
    if (f.type === 'color') {
      const c = String(input[k] || '').trim();
      if (c && !/^#[0-9a-f]{6}$/i.test(c)) bad('The colour must look like #0a4d4d');
      out[k] = c || f.def;
      continue;
    }
    const v = f.area ? multiLine(input[k], f.max) : oneLine(input[k], f.max);
    if (!v && k !== 'rxNote') bad(`"${f.label}" can't be empty — use "Put back to the original" to restore it.`);
    out[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------- patient emails
// Each email: subject, the text above the button, the button label, and the text below it.
// {placeholders} are filled in when the email is sent; **double stars** make text bold; a blank line starts a new paragraph.
const EMAILS = {
  bookingConfirmed: {
    label: 'Booking confirmed', when: 'Sent when an online consultation is booked and paid.',
    subject: 'Your {clinic} booking is confirmed',
    body: 'Your **{service}** booking is confirmed for **{when}** (Irish time).\nBooking reference: **{ref}**\n\nUse the link below any time to view your booking, message your GP, join your call when your GP starts it, and download anything they issue you:',
    button: 'View my booking',
    after: 'At your appointment time, open this link and keep the page open. We\'ll also email you when your GP starts the call.\n\nKeep this email safe — this link is your private access to your booking. Please don\'t forward it.',
    vars: ['patient', 'service', 'when', 'ref', 'clinic'],
  },
  callStarted: {
    label: 'GP is ready — join now', when: 'Sent when the GP starts the video or phone call.',
    subject: '{clinic}: your GP is ready — join your call now',
    body: 'Your GP has started your {mode} consultation and is waiting for you now.',
    button: 'Join my consultation',
    after: 'Open the link on a phone, tablet or computer {device}, and allow access when your browser asks.',
    vars: ['patient', 'mode', 'device', 'ref', 'clinic'],
  },
  gpMessage: {
    label: 'New message from the GP', when: 'Sent when a GP writes to the patient. The message itself is never put in the email (privacy).',
    subject: 'New message about your consultation — {clinic}',
    body: 'Your GP has sent you a message about your consultation. For your privacy it isn\'t included in this email. Read it and reply here:',
    button: 'Read my message', after: '',
    vars: ['patient', 'ref', 'clinic'],
  },
  rxReceived: {
    label: 'Prescription request received', when: 'Sent when a patient submits a prescription request.',
    subject: 'We\'ve received your prescription request — {clinic}',
    body: 'Thank you — your **{service}** request has been sent to our GPs.\nReference: **{ref}**\n\nA GP will review it. If it is approved, our team sends the prescription directly to your pharmacy ({pharmacy}) — you don\'t need to collect anything from us. If the GP needs more information, they will message you and we\'ll email you.',
    button: 'View my request',
    after: 'Keep this email safe — this link is your private access to your request. Please don\'t forward it.',
    vars: ['patient', 'service', 'pharmacy', 'ref', 'clinic'],
  },
  rxIssued: {
    label: 'Prescription request approved', when: 'Sent when a GP issues the prescription for a prescription request.',
    subject: 'Your prescription has been issued and sent to your pharmacy — {clinic}',
    body: 'Good news — your GP has approved your prescription request.\n\nOur team is sending the prescription directly to your pharmacy, **{pharmacy}**, through Healthlink. You don\'t need to collect anything from us — please contact your pharmacy before collecting your medication.',
    button: 'View my request', after: '',
    vars: ['patient', 'pharmacy', 'ref', 'clinic'],
  },
  rxIssuedConsult: {
    label: 'Prescription issued after a consultation', when: 'Sent when a GP issues a prescription during a video or phone consultation.',
    subject: 'Your prescription has been issued and sent to your pharmacy — {clinic}',
    body: 'Your GP has issued a prescription for you.\n\nOur team is sending the prescription directly to your pharmacy, **{pharmacy}**, through Healthlink. You don\'t need to collect anything from us — please contact your pharmacy before collecting your medication.',
    button: 'View my consultation', after: '',
    vars: ['patient', 'pharmacy', 'ref', 'clinic'],
  },
  rxSent: {
    label: 'Prescription emailed to a pharmacy', when: 'Sent when a doctor emails a prescription straight to a pharmacy.',
    subject: 'Your prescription has been sent to your pharmacy — {clinic}',
    body: 'Your GP has sent your prescription to **{sentTo}**. Please contact your pharmacy before collecting your medication.',
    button: 'View my consultation', after: '',
    vars: ['patient', 'sentTo', 'ref', 'clinic'],
  },
  rxDeclined: {
    label: 'Prescription request declined / GP has a question', when: 'Sent when a GP declines a prescription request and writes to the patient.',
    subject: 'About your prescription request — {clinic}',
    body: 'Your GP has reviewed your prescription request and has sent you a message — they could not issue it yet. For your privacy the message is not included in this email.\n\nPlease read it and reply on your request page:',
    button: 'Read the message', after: '',
    vars: ['patient', 'ref', 'clinic'],
  },
  refund: {
    label: 'Payment refunded', when: 'Sent when a doctor refunds a declined prescription request.',
    subject: 'Your payment has been refunded — {clinic}',
    body: 'We have refunded your payment of **€{amount}** for your prescription request. It usually reaches your card within 5–10 working days.',
    button: 'View my request', after: '',
    vars: ['patient', 'amount', 'ref', 'clinic'],
  },
  docReady: {
    label: 'Letter or certificate ready', when: 'Sent when a GP issues a sick certificate or referral letter.',
    subject: 'Your {document} is ready — {clinic}',
    body: 'Your GP has issued a **{document}** for you. For your privacy the details aren\'t in this email. You can view, download and print it here:',
    button: 'View my document', after: '',
    vars: ['patient', 'document', 'ref', 'clinic'],
  },
  docSent: {
    label: 'Letter or certificate emailed on', when: 'Sent when a GP emails a letter or certificate to someone else (e.g. an employer or hospital).',
    subject: 'Your {document} has been sent — {clinic}',
    body: 'Your GP has sent your **{document}** to **{sentTo}**.\n\nYou can see a copy here:',
    button: 'View my documents', after: '',
    vars: ['patient', 'document', 'sentTo', 'ref', 'clinic'],
  },
  registrationReceived: {
    label: 'Clinic registration received', when: 'Sent when someone registers as a patient of the clinic.',
    subject: 'We\'ve received your registration — {clinic}',
    body: 'Thank you for registering with {clinic}. We\'ve received your details and our team will review them and be in touch.\n\nYour reference is **{ref}**.',
    button: '', after: '',
    vars: ['patient', 'ref', 'clinic'],
  },
};
const EMAIL_FOOTER_DEFAULT = 'This is an automated message from {clinic} ({website}). In an emergency call 112 or 999.';

function cleanEmails(input) {
  if (!input || typeof input !== 'object') bad('Nothing to save');
  const out = {};
  for (const [key, t] of Object.entries(input.templates || {})) {
    const def = EMAILS[key];
    if (!def || !t || typeof t !== 'object') continue;
    const subject = oneLine(t.subject, 200);
    const body = multiLine(t.body, 3000);
    if (!subject) bad(`"${def.label}": the subject can't be empty.`);
    if (!body) bad(`"${def.label}": the main text can't be empty.`);
    out[key] = { subject, body, button: def.button ? (oneLine(t.button, 40) || def.button) : '', after: multiLine(t.after, 2000) };
  }
  const footer = oneLine(input.footer, 400);
  return { templates: out, footer: footer || EMAIL_FOOTER_DEFAULT };
}

// ---------------------------------------------------------------- booking rules
const RULE_FIELDS = {
  maxPerSlot: { label: 'Patients who can book the same 15-minute time', def: () => Math.max(1, parseInt(process.env.MAX_PATIENTS_PER_SLOT, 10) || 2), min: 1, max: 10, hint: 'Never more than the number of doctors working at that time. Set 1 while you use a single Doxy room.' },
  daysAhead: { label: 'How many days ahead patients can book', def: () => 10, min: 1, max: 60 },
  minNoticeMins: { label: 'Minimum notice before a booking (minutes)', def: () => 0, min: 0, max: 2880, hint: 'e.g. 60 = the earliest time offered is at least 1 hour from now. 0 = any time later today.' },
};
function cleanRules(input) {
  if (!input || typeof input !== 'object') bad('Nothing to save');
  const out = {};
  for (const [k, f] of Object.entries(RULE_FIELDS)) {
    if (!(k in input)) continue;
    const n = Number(input[k]);
    if (!Number.isInteger(n) || n < f.min || n > f.max) bad(`"${f.label}" must be a whole number from ${f.min} to ${f.max}.`);
    out[k] = n;
  }
  const list = (v, label) => {
    const items = String(v || '').split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
    items.forEach((e) => { if (!EMAIL_RE.test(e)) bad(`"${e}" in "${label}" is not a valid email address.`); });
    if (items.length > 10) bad(`"${label}": 10 addresses at most.`);
    return items.join(', ');
  };
  if ('rxCopyTo' in input) out.rxCopyTo = list(input.rxCopyTo, 'Who receives issued prescriptions');
  if ('messageFallback' in input) out.messageFallback = list(input.messageFallback, 'Who is told about patient messages when no doctor has the case');
  return out;
}

// ---------------------------------------------------------------- storage (cached briefly; cleared on save)
const cache = new Map();
async function read(name) {
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < 5000) return hit.value;
  let value = {};
  try {
    const row = await db.get('SELECT data FROM site_config WHERE name = ?', [name]);
    if (row) value = JSON.parse(row.data) || {};
  } catch (err) { value = {}; }
  cache.set(name, { at: Date.now(), value });
  return value;
}
const invalidate = () => cache.clear();

async function documents() {
  const saved = await read('documents');
  const out = {};
  for (const [k, f] of Object.entries(DOC_FIELDS)) out[k] = (k in saved) ? saved[k] : f.def;
  return out;
}
async function rules() {
  const saved = await read('rules');
  const out = {};
  for (const [k, f] of Object.entries(RULE_FIELDS)) out[k] = Number.isInteger(saved[k]) ? saved[k] : f.def();
  out.rxCopyTo = saved.rxCopyTo || '';
  out.messageFallback = saved.messageFallback || '';
  return out;
}
async function emailTemplate(key) {
  const saved = await read('emails');
  const def = EMAILS[key];
  const t = (saved.templates && saved.templates[key]) || {};
  return { subject: t.subject || def.subject, body: t.body || def.body, button: def.button ? (t.button || def.button) : '', after: ('after' in t) ? t.after : def.after };
}
async function emailFooterText() { return (await read('emails')).footer || EMAIL_FOOTER_DEFAULT; }

// Fill {placeholders}. Unknown ones are left as typed so a typo is visible rather than silently removed.
function fill(template, vars) {
  return String(template || '').replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) && vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m));
}
const escapeHtml = (v) => String(v === null || v === undefined ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
// Admin text → safe HTML paragraphs: everything escaped, values escaped, **bold**, blank line = new paragraph.
function toHtml(template, vars) {
  const safeVars = {};
  for (const [k, v] of Object.entries(vars)) safeVars[k] = escapeHtml(v);
  const html = fill(escapeHtml(template), safeVars).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  return html.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('\n');
}

module.exports = {
  BadInput, DOC_FIELDS, EMAILS, EMAIL_FOOTER_DEFAULT, RULE_FIELDS,
  cleanDocuments, cleanEmails, cleanRules, read, invalidate, documents, rules, emailTemplate, emailFooterText, fill, toHtml,
};
