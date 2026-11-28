/*
 * Irish pharmacy directory for the booking form's pharmacy search, from the Pharmaceutical Society of Ireland's public
 * Register of Retail Pharmacy Businesses (re-used under the PSI's terms: source acknowledged, copied faithfully).
 * Admins can upload each month's register (Admin → Pharmacies) and add each pharmacy's Healthmail address — Healthmail
 * addresses are not public, so they are only ever shown to admins and doctors, never to patients.
 */
const path = require('path');
const db = require('./db');
const { readTable } = require('./xlsx');

const SEED = path.join(__dirname, 'data', 'pharmacies-psi.json');
const HEALTHMAIL_RE = /^[^\s@<>"'`(),;:]+@([a-z0-9-]+\.)*healthmail\.ie$/i;
const EMAIL_RE = /^[^\s@<>"'`(),;:]+@[^\s@<>"'`(),;:]+\.[a-z]{2,}$/i;
const tidy = (v, max) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);

async function ensureSchema() {
  await db.pool.query(`
    CREATE TABLE IF NOT EXISTS pharmacies (
      id VARCHAR(20) PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      street VARCHAR(400) NOT NULL DEFAULT '',
      town VARCHAR(120) NOT NULL DEFAULT '',
      eircode VARCHAR(10) NOT NULL DEFAULT '',
      county VARCHAR(60) NOT NULL DEFAULT '',
      owner VARCHAR(255) NOT NULL DEFAULT '',
      healthmail VARCHAR(255) NULL,
      on_register TINYINT(1) NOT NULL DEFAULT 1,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      KEY idx_pharm_town (town),
      KEY idx_pharm_name (name)
    )
  `);
  const n = await db.get('SELECT COUNT(*) AS n FROM pharmacies');
  if (!n || !n.n) {
    const seed = require(SEED);
    await importRegisterRows(seed.pharmacies, seed.asOf);
  }
}

async function setMeta(key, value) {
  await db.run('INSERT INTO site_config (name, data, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE data = VALUES(data), updated_at = CURRENT_TIMESTAMP', ['pharmacy_' + key, JSON.stringify(value), 'system']);
}
async function getMeta(key) {
  const row = await db.get('SELECT data FROM site_config WHERE name = ?', ['pharmacy_' + key]);
  try { return row ? JSON.parse(row.data) : null; } catch (e) { return null; }
}

// Insert/update every pharmacy on the register; pharmacies no longer on it are kept (old bookings point at them) but
// hidden from the search. Healthmail addresses are never overwritten by a register import.
async function importRegisterRows(items, asOf) {
  const seen = [];
  const rows = [];
  for (const p of items) {
    const id = tidy(p.id, 20); const name = tidy(p.name, 255);
    if (!id || !name || seen.includes(id)) continue;
    seen.push(id);
    rows.push([id, name, tidy(p.street, 400), tidy(p.town, 120), tidy(p.eircode, 10).toUpperCase(), tidy(p.county, 60), tidy(p.owner, 255)]);
  }
  for (let i = 0; i < rows.length; i += 250) {
    const chunk = rows.slice(i, i + 250);
    await db.run(`INSERT INTO pharmacies (id, name, street, town, eircode, county, owner, on_register) VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, 1)').join(', ')}
      ON DUPLICATE KEY UPDATE name = VALUES(name), street = VALUES(street), town = VALUES(town), eircode = VALUES(eircode), county = VALUES(county), owner = VALUES(owner), on_register = 1`, chunk.flat());
  }
  if (seen.length) {
    await db.run(`UPDATE pharmacies SET on_register = 0 WHERE id NOT IN (${seen.map(() => '?').join(',')})`, seen);
  }
  await setMeta('register', { asOf: asOf || null, count: seen.length, importedAt: new Date().toISOString() });
  return seen.length;
}

// An upload of the PSI's "Extract of Pharmacies" spreadsheet.
async function importRegisterFile(buf) {
  const rows = readTable(buf);
  let asOf = null;
  for (const r of rows.slice(0, 5)) { const m = String(r[0] || '').match(/(\d{2})\.(\d{2})\.(\d{4})/); if (m) asOf = `${m[3]}-${m[2]}-${m[1]}`; }
  const h = rows.findIndex((r) => /registration number/i.test(r[0] || '') && /trading name/i.test(r[1] || ''));
  if (h < 0) throw new Error('This doesn\'t look like the PSI register file (no "Registration Number / Trading Name" columns). Download "Extract of Pharmacies" from psi.ie and upload it unchanged.');
  const head = rows[h].map((c) => String(c).toLowerCase());
  const col = (re) => head.findIndex((c) => re.test(c));
  const ci = { id: col(/registration number/), name: col(/trading name/), s1: col(/street 1/), s2: col(/street 2/), s3: col(/street 3/), town: col(/^town/), eircode: col(/eircode/), county: col(/county/), owner: col(/owner/) };
  const items = rows.slice(h + 1).map((r) => ({
    id: r[ci.id], name: r[ci.name], street: [r[ci.s1], r[ci.s2], r[ci.s3]].filter((x) => x && String(x).trim()).join(', '),
    town: r[ci.town], eircode: r[ci.eircode], county: r[ci.county], owner: r[ci.owner],
  })).filter((p) => p.id && p.name);
  if (items.length < 500) throw new Error(`Only ${items.length} pharmacies found in that file — expected around 2,000. Nothing was changed.`);
  const count = await importRegisterRows(items, asOf);
  return { count, asOf };
}

// Patients' search box: name, town, street or Eircode. Never returns Healthmail addresses.
async function search(q, limit = 12) {
  const words = String(q || '').toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter((w) => w.length >= 2).slice(0, 5);
  if (!words.length) return [];
  const where = words.map(() => "LOWER(CONCAT_WS(' ', name, street, town, county, eircode)) LIKE ?").join(' AND ');
  const rows = await db.all(`SELECT id, name, street, town, county, eircode FROM pharmacies WHERE on_register = 1 AND ${where} ORDER BY (LOWER(name) LIKE ?) DESC, (LOWER(town) LIKE ?) DESC, name LIMIT ${Math.min(30, Math.max(1, limit))}`,
    [...words.map((w) => `%${w}%`), `${words[0]}%`, `${words[0]}%`]);
  return rows;
}

const get = (id) => db.get('SELECT * FROM pharmacies WHERE id = ?', [String(id || '')]);
const label = (p) => [p.name, p.town].filter(Boolean).join(', ');
const fullAddress = (p) => [p.street, p.town, p.county, p.eircode].filter(Boolean).join(', ');

async function setHealthmail(id, address) {
  const a = String(address || '').trim().toLowerCase();
  if (a && !EMAIL_RE.test(a)) throw new Error('That is not a valid email address.');
  const r = await db.run('UPDATE pharmacies SET healthmail = ? WHERE id = ?', [a || null, String(id)]);
  return r.changes > 0;
}

// Upload of a Healthmail address list (e.g. exported from the PCRS GP Application Suite, or typed into a spreadsheet).
// Columns are found automatically: the email column, and either the PSI registration number or the pharmacy name +
// town/address. A pharmacy is only matched when there is exactly one clear match; everything else is listed back.
const norm = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/'s\b/g, 's').replace(/[^a-z0-9 ]+/g, ' ')
  .replace(/\b(the|ltd|limited|pharmacy|pharmacies|chemist|chemists|medical hall|t a)\b/g, ' ').replace(/\s+/g, ' ').trim();
async function importHealthmailFile(buf) {
  const rows = readTable(buf).filter((r) => r.some((c) => String(c).trim()));
  if (rows.length < 2) throw new Error('The file is empty.');
  const width = Math.max(...rows.map((r) => r.length));
  const share = (test) => Array.from({ length: width }, (_, i) => rows.filter((r) => test(String(r[i] || '').trim())).length);
  const emailCounts = share((v) => EMAIL_RE.test(v));
  const emailCol = emailCounts.indexOf(Math.max(...emailCounts));
  if (emailCounts[emailCol] === 0) throw new Error('No email addresses found in that file.');
  const headIdx = rows.findIndex((r) => !EMAIL_RE.test(String(r[emailCol] || '').trim()) && r.filter((c) => /[a-z]/i.test(c)).length >= 2);
  const head = headIdx >= 0 ? rows[headIdx].map((c) => String(c).toLowerCase()) : [];
  const find = (re) => head.findIndex((c) => re.test(c));
  let regCol = find(/psi|registration|reg\.? ?no|rpb/);
  if (regCol < 0) { const regCounts = share((v) => /^\d{4,8}$/.test(v)); const best = regCounts.indexOf(Math.max(...regCounts)); if (regCounts[best] > rows.length / 2) regCol = best; }
  let nameCol = find(/name|pharmacy|premises|organi[sz]ation/);
  if (nameCol === emailCol) nameCol = -1;
  const placeCols = head.map((c, i) => (/town|address|location|area|city|county|eircode|street/.test(c) && i !== emailCol && i !== nameCol ? i : -1)).filter((i) => i >= 0);

  const all = await db.all('SELECT id, name, street, town, county, eircode FROM pharmacies');
  const byId = new Map(all.map((p) => [p.id, p]));
  const byName = new Map();
  for (const p of all) { const k = norm(p.name); if (!byName.has(k)) byName.set(k, []); byName.get(k).push(p); }

  let matched = 0; const unmatched = [];
  for (const [i, r] of rows.entries()) {
    if (i === headIdx) continue;
    const email = String(r[emailCol] || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) continue;
    let p = null;
    if (regCol >= 0 && byId.has(String(r[regCol] || '').trim())) p = byId.get(String(r[regCol]).trim());
    if (!p && nameCol >= 0) {
      const cands = byName.get(norm(r[nameCol])) || [];
      const place = norm(placeCols.map((c) => r[c]).join(' '));
      const narrowed = place ? cands.filter((c) => { const where = norm([c.street, c.town, c.county, c.eircode].join(' ')); return place.split(' ').some((w) => w.length > 3 && where.includes(w)); }) : cands;
      if (narrowed.length === 1) p = narrowed[0];
      else if (!place && cands.length === 1) p = cands[0];
    }
    if (p) { await db.run('UPDATE pharmacies SET healthmail = ? WHERE id = ?', [email, p.id]); matched += 1; }
    else unmatched.push({ email, name: nameCol >= 0 ? r[nameCol] : '', place: placeCols.map((c) => r[c]).filter(Boolean).join(', ') });
  }
  await setMeta('healthmail', { importedAt: new Date().toISOString(), matched, unmatched: unmatched.length });
  return { matched, unmatched: unmatched.slice(0, 200), unmatchedCount: unmatched.length, columns: { email: head[emailCol] || `column ${emailCol + 1}`, reg: regCol >= 0 ? (head[regCol] || `column ${regCol + 1}`) : null, name: nameCol >= 0 ? head[nameCol] : null } };
}

async function adminList(q, onlyMissing, page = 0) {
  const words = String(q || '').toLowerCase().replace(/[^a-z0-9@.' ]+/g, ' ').split(/\s+/).filter((w) => w.length >= 2).slice(0, 5);
  const where = ['1=1'];
  const args = [];
  for (const w of words) { where.push("LOWER(CONCAT_WS(' ', id, name, street, town, county, eircode, COALESCE(healthmail, ''))) LIKE ?"); args.push(`%${w}%`); }
  if (onlyMissing) where.push("(healthmail IS NULL OR healthmail = '') AND on_register = 1");
  const rows = await db.all(`SELECT id, name, street, town, county, eircode, healthmail, on_register FROM pharmacies WHERE ${where.join(' AND ')} ORDER BY on_register DESC, county, town, name LIMIT 50 OFFSET ${Math.max(0, Number(page) || 0) * 50}`, args);
  const total = await db.get(`SELECT COUNT(*) AS n FROM pharmacies WHERE ${where.join(' AND ')}`, args);
  return { rows, total: total.n };
}

async function stats() {
  const s = await db.get("SELECT SUM(on_register = 1) AS onRegister, SUM(on_register = 1 AND healthmail IS NOT NULL AND healthmail <> '') AS withHealthmail FROM pharmacies");
  return { onRegister: Number(s.onRegister || 0), withHealthmail: Number(s.withHealthmail || 0), register: await getMeta('register'), healthmail: await getMeta('healthmail') };
}

module.exports = { ensureSchema, search, get, label, fullAddress, setHealthmail, importRegisterFile, importHealthmailFile, adminList, stats, HEALTHMAIL_RE };
