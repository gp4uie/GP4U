/*
 * Patients' regular GPs, and consultation summaries sent to them.
 *
 * - gp_practices: the GP directory. There is no public register of Irish GP practices with email/Healthmail addresses
 *   (the HSE's open "Family Practice (GP) Sites" file was withdrawn), so the directory is built up by the practice:
 *   admins add practices by hand or upload a spreadsheet, and when a patient types a GP that isn't listed it is added
 *   as "added by a patient — to check". Patients only ever see checked entries, and never see email addresses.
 * - gp_letters: every summary sent to a GP (by a doctor or an admin) — who sent it, to whom, what was sent, and whether
 *   it went. Admin → GP letters shows this log and the consultations still waiting for a letter.
 */
const db = require('./db');
const { readTable } = require('./xlsx');

const EMAIL_RE = /^[^\s@<>"'`(),;:]+@[^\s@<>"'`(),;:]+\.[a-z]{2,}$/i;
const tidy = (v, max) => String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

async function addColumn(table, column, definition) {
  const row = await db.get('SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?', [table, column]);
  if (!row || !Number(row.n)) await db.pool.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

async function ensureSchema() {
  await db.pool.query(`
    CREATE TABLE IF NOT EXISTS gp_practices (
      id INT AUTO_INCREMENT PRIMARY KEY,
      practice_name VARCHAR(255) NOT NULL,
      doctors VARCHAR(500) NOT NULL DEFAULT '',
      address VARCHAR(400) NOT NULL DEFAULT '',
      town VARCHAR(120) NOT NULL DEFAULT '',
      county VARCHAR(60) NOT NULL DEFAULT '',
      eircode VARCHAR(10) NOT NULL DEFAULT '',
      phone VARCHAR(40) NOT NULL DEFAULT '',
      email VARCHAR(255) NULL,
      source VARCHAR(12) NOT NULL DEFAULT 'staff',
      verified TINYINT(1) NOT NULL DEFAULT 0,
      added_by VARCHAR(255) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      KEY idx_gp_name (practice_name),
      KEY idx_gp_town (town)
    )
  `);
  await db.pool.query(`
    CREATE TABLE IF NOT EXISTS gp_letters (
      id INT AUTO_INCREMENT PRIMARY KEY,
      booking_id VARCHAR(40) NULL,
      patient_email VARCHAR(255) NULL,
      patient_name VARCHAR(255) NOT NULL DEFAULT '',
      gp_practice_id INT NULL,
      to_name VARCHAR(255) NOT NULL DEFAULT '',
      to_email VARCHAR(255) NOT NULL,
      scope VARCHAR(10) NOT NULL DEFAULT 'visit',
      consent_basis VARCHAR(20) NOT NULL DEFAULT '',
      note TEXT NULL,
      body MEDIUMTEXT NULL,
      status VARCHAR(10) NOT NULL DEFAULT 'sending',
      error VARCHAR(500) NULL,
      sent_by_role VARCHAR(10) NOT NULL DEFAULT '',
      sent_by_name VARCHAR(255) NOT NULL DEFAULT '',
      sent_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_gpl_booking (booking_id),
      KEY idx_gpl_patient (patient_email)
    )
  `);
  // The GP the patient named when booking, and whether they asked for a summary to be sent to them.
  await addColumn('bookings', 'gp_practice_id', 'INT NULL');
  await addColumn('bookings', 'gp_name', 'VARCHAR(255) NULL');
  await addColumn('bookings', 'gp_consent', 'TINYINT(1) NULL');
}

const get = (id) => db.get('SELECT * FROM gp_practices WHERE id = ?', [Number(id) || 0]);
const label = (p) => [p.practice_name, p.town].filter(Boolean).join(', ');
const fullAddress = (p) => [p.address, p.town, p.county, p.eircode].filter(Boolean).join(', ');
const words = (q) => String(q || '').toLowerCase().replace(/[^a-z0-9@.' ]+/g, ' ').split(/\s+/).filter((w) => w.length >= 2).slice(0, 5);
const SEARCH_TEXT = "LOWER(CONCAT_WS(' ', practice_name, doctors, address, town, county, eircode))";

// Booking form: checked entries only, names and addresses only (no email or phone).
async function publicSearch(q) {
  const w = words(q);
  if (!w.length) return [];
  const rows = await db.all(`SELECT id, practice_name, doctors, address, town, county, eircode FROM gp_practices WHERE verified = 1 AND ${w.map(() => `${SEARCH_TEXT} LIKE ?`).join(' AND ')} ORDER BY (LOWER(practice_name) LIKE ?) DESC, practice_name LIMIT 12`,
    [...w.map((x) => `%${x}%`), `${w[0]}%`]);
  return rows;
}

// Doctors and admins: everything, with email addresses.
async function staffSearch(q) {
  const w = words(q);
  if (!w.length) return [];
  return db.all(`SELECT * FROM gp_practices WHERE ${w.map(() => `LOWER(CONCAT_WS(' ', practice_name, doctors, address, town, county, eircode, COALESCE(email, ''))) LIKE ?`).join(' AND ')} ORDER BY verified DESC, (email IS NOT NULL AND email <> '') DESC, practice_name LIMIT 15`,
    w.map((x) => `%${x}%`));
}

// A GP typed on the booking form that isn't in the directory: kept as "added by a patient", for staff to check.
async function addFromPatient(name) {
  const n = tidy(name, 255);
  if (n.length < 3) return null;
  const existing = await db.get('SELECT id FROM gp_practices WHERE LOWER(practice_name) = ? LIMIT 1', [n.toLowerCase()]);
  if (existing) return existing.id;
  const r = await db.run("INSERT INTO gp_practices (practice_name, source, verified, added_by) VALUES (?, 'patient', 0, 'Patient (booking form)')", [n]);
  return r.lastInsertRowid;
}

function cleanPractice(input) {
  const p = {
    practice_name: tidy(input.practice_name, 255),
    doctors: tidy(input.doctors, 500),
    address: tidy(input.address, 400),
    town: tidy(input.town, 120),
    county: tidy(input.county, 60).replace(/^co\.?\s+/i, ''),
    eircode: tidy(input.eircode, 10).toUpperCase(),
    phone: tidy(input.phone, 40),
    email: tidy(input.email, 255).toLowerCase() || null,
    verified: input.verified === undefined ? 1 : (input.verified ? 1 : 0),
  };
  if (!p.practice_name) throw new Error('Please enter the practice (or GP) name.');
  if (p.email && !EMAIL_RE.test(p.email)) throw new Error('That email address doesn\'t look right.');
  return p;
}

async function create(input, byWho, source = 'staff') {
  const p = cleanPractice(input);
  const r = await db.run('INSERT INTO gp_practices (practice_name, doctors, address, town, county, eircode, phone, email, source, verified, added_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    [p.practice_name, p.doctors, p.address, p.town, p.county, p.eircode, p.phone, p.email, source, p.verified, byWho || null]);
  return r.lastInsertRowid;
}

async function update(id, input) {
  const p = cleanPractice(input);
  const r = await db.run('UPDATE gp_practices SET practice_name = ?, doctors = ?, address = ?, town = ?, county = ?, eircode = ?, phone = ?, email = ?, verified = ? WHERE id = ?',
    [p.practice_name, p.doctors, p.address, p.town, p.county, p.eircode, p.phone, p.email, p.verified, Number(id) || 0]);
  return r.changes > 0;
}

async function setEmail(id, email) {
  const e = tidy(email, 255).toLowerCase();
  if (!EMAIL_RE.test(e)) throw new Error('That email address doesn\'t look right.');
  await db.run('UPDATE gp_practices SET email = ? WHERE id = ?', [e, Number(id) || 0]);
}

async function remove(id) {
  await db.run('UPDATE bookings SET gp_practice_id = NULL WHERE gp_practice_id = ?', [Number(id) || 0]);
  const r = await db.run('DELETE FROM gp_practices WHERE id = ?', [Number(id) || 0]);
  return r.changes > 0;
}

async function adminList(q, filter, page = 0) {
  const where = ['1=1'];
  const args = [];
  for (const w of words(q)) { where.push(`LOWER(CONCAT_WS(' ', practice_name, doctors, address, town, county, eircode, COALESCE(email, ''))) LIKE ?`); args.push(`%${w}%`); }
  if (filter === 'noemail') where.push("(email IS NULL OR email = '')");
  if (filter === 'tocheck') where.push('verified = 0');
  const rows = await db.all(`SELECT g.*, (SELECT COUNT(*) FROM bookings b WHERE b.gp_practice_id = g.id) AS patients FROM gp_practices g WHERE ${where.join(' AND ')} ORDER BY verified ASC, practice_name LIMIT 50 OFFSET ${Math.max(0, Number(page) || 0) * 50}`, args);
  const total = await db.get(`SELECT COUNT(*) AS n FROM gp_practices WHERE ${where.join(' AND ')}`, args);
  const s = await db.get("SELECT COUNT(*) AS total, SUM(email IS NOT NULL AND email <> '') AS withEmail, SUM(verified = 0) AS toCheck FROM gp_practices");
  return { rows, total: Number(total.n), stats: { total: Number(s.total || 0), withEmail: Number(s.withEmail || 0), toCheck: Number(s.toCheck || 0) } };
}

// Spreadsheet upload (Excel or CSV): columns are found by their headings — practice/name, GP/doctor(s), address,
// town, county, Eircode, phone, email/Healthmail. A row whose practice name + town (or email) is already listed
// updates that entry instead of adding a duplicate.
async function importFile(buf, byWho) {
  const rows = readTable(buf).filter((r) => r.some((c) => String(c).trim()));
  if (rows.length < 2) throw new Error('The file is empty.');
  const h = rows.findIndex((r) => r.some((c) => /practice|surgery|name|gp|doctor/i.test(String(c))));
  if (h < 0) throw new Error('No heading row found. The first row should have headings such as Practice, GP, Address, Town, County, Eircode, Phone, Email.');
  const head = rows[h].map((c) => String(c).toLowerCase().trim());
  const col = (re, not) => head.findIndex((c, i) => re.test(c) && !(not || []).includes(i));
  const ci = {};
  ci.email = col(/e-?mail|healthmail/);
  ci.practice = col(/practice|surgery|centre|center|clinic|organi[sz]ation/, [ci.email]);
  ci.doctors = col(/^gps?\b|doctor|gp name|gps|physician/, [ci.email, ci.practice]);
  if (ci.practice < 0) ci.practice = col(/name/, [ci.email, ci.doctors]);
  if (ci.practice < 0 && ci.doctors >= 0) { ci.practice = ci.doctors; ci.doctors = -1; }
  ci.address = col(/address|street|line ?1/, [ci.email]);
  ci.town = col(/town|city|area|locality/);
  ci.county = col(/county/);
  ci.eircode = col(/eircode|postcode|post code/);
  ci.phone = col(/phone|tel/);
  if (ci.practice < 0) throw new Error('Couldn\'t find a column for the practice or GP name.');
  const v = (r, k) => (ci[k] >= 0 ? r[ci[k]] : '');
  let added = 0; let updated = 0; const skipped = [];
  for (const r of rows.slice(h + 1)) {
    const input = { practice_name: v(r, 'practice'), doctors: v(r, 'doctors'), address: v(r, 'address'), town: v(r, 'town'), county: v(r, 'county'), eircode: v(r, 'eircode'), phone: v(r, 'phone'), email: v(r, 'email'), verified: 1 };
    let p;
    try { p = cleanPractice(input); } catch (e) { if (tidy(input.practice_name, 80)) skipped.push(`${tidy(input.practice_name, 80)}: ${e.message}`); continue; }
    const match = (p.email && await db.get('SELECT id FROM gp_practices WHERE email = ? LIMIT 1', [p.email]))
      || await db.get('SELECT id FROM gp_practices WHERE LOWER(practice_name) = ? AND LOWER(town) = ? LIMIT 1', [p.practice_name.toLowerCase(), p.town.toLowerCase()]);
    if (match) {
      const cur = await get(match.id);
      const keep = (k) => p[k] || cur[k] || '';
      await db.run('UPDATE gp_practices SET practice_name = ?, doctors = ?, address = ?, town = ?, county = ?, eircode = ?, phone = ?, email = ?, verified = 1 WHERE id = ?',
        [p.practice_name, keep('doctors'), keep('address'), keep('town'), keep('county'), keep('eircode'), keep('phone'), p.email || cur.email || null, match.id]);
      updated += 1;
    } else {
      await db.run("INSERT INTO gp_practices (practice_name, doctors, address, town, county, eircode, phone, email, source, verified, added_by) VALUES (?,?,?,?,?,?,?,?, 'upload', 1, ?)",
        [p.practice_name, p.doctors, p.address, p.town, p.county, p.eircode, p.phone, p.email, byWho || null]);
      added += 1;
    }
  }
  return { added, updated, skipped: skipped.slice(0, 50), skippedCount: skipped.length };
}

module.exports = { ensureSchema, get, label, fullAddress, publicSearch, staffSearch, addFromPatient, create, update, setEmail, remove, adminList, importFile, EMAIL_RE };
