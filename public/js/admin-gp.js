// Admin → GP Letters (letters waiting + sent log) and Admin → GP Directory (patients' regular GPs, with email /
// Healthmail addresses for staff). Talks to /api/admin/gp-letters* and /api/admin/gps* (server/routes/gps.js).
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v === null || v === undefined ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const dateIE = (d) => (d ? new Date(d).toLocaleDateString('en-IE', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
  const dateTimeIE = (d) => (d ? new Date(d).toLocaleString('en-IE', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
  const svc = (t) => (typeof svcLabel === 'function' ? svcLabel(t) : String(t || '').replace(/_/g, ' '));
  async function getJson(url, opts) {
    const r = await fetch(url, opts);
    if (r.status === 401) { window.location.href = '/admin-login.html'; throw new Error('Signed out'); }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Something went wrong.');
    return d;
  }

  // ---------------------------------------------------------------- GP Letters
  let letters = [];
  async function loadLetters() {
    let data;
    try { data = await getJson('/api/admin/gp-letters'); } catch (e) { $('gplStats').textContent = e.message; return; }
    letters = data.sent;
    const s = data.stats;
    $('gplStats').innerHTML = `${s.waiting} waiting · ${s.last30} sent in the last 30 days · ${s.sent} sent in total${s.failed ? ` · <span style="color:#c0392b;">${s.failed} failed</span>` : ''}`;
    $('gplWaitingBody').innerHTML = data.waiting.length ? data.waiting.map((b) => `
      <tr>
        <td>${esc(dateIE(b.slot_start))}<br><small>${esc(svc(b.service_type))} · ${esc(b.id)}</small></td>
        <td>${esc(b.patient_name)}<br><small>${esc(b.patient_email || '')}</small></td>
        <td>${esc(b.practice_name ? [b.practice_name, b.town].filter(Boolean).join(', ') : (b.gp_name || '—'))}<br><small>${b.gp_email ? esc(b.gp_email) : '<span style="color:#8a5a00;">no email on file</span>'}</small></td>
        <td>${b.status === 'completed' ? 'Consultation completed' : 'Not completed yet'}</td>
        <td><button class="btn btn-primary" style="padding:6px 14px;" data-send="${esc(b.id)}">Send</button></td>
      </tr>`).join('') : '<tr><td colspan="5" style="color:var(--ink-500);">Nothing waiting.</td></tr>';
    $('gplSentBody').innerHTML = letters.length ? letters.map((l) => `
      <tr>
        <td>${esc(dateTimeIE(l.sent_at))}</td>
        <td>${esc(l.patient_name)}${l.booking_id ? `<br><small>${esc(l.booking_id)}</small>` : ''}</td>
        <td>${esc(l.to_name || '')}<br><small>${esc(l.to_email)}</small></td>
        <td>${l.scope === 'visit' ? 'One consultation' : 'Full history'}<br><small>${l.consent_basis === 'booking' ? 'patient asked when booking' : 'consent confirmed by sender'}</small></td>
        <td>${esc(l.sent_by_name)}<br><small>${l.sent_by_role === 'admin' ? 'Admin' : 'Doctor'}</small></td>
        <td>${l.status === 'failed' ? `<span style="color:#c0392b;font-weight:700;">Failed</span><br><small>${esc(l.error || '')}</small>` : l.status === 'resent' ? 'Failed — sent again later ✓' : l.status === 'sending' ? 'Sending…' : '<span style="color:var(--teal-700);font-weight:700;">Sent ✓</span>'}</td>
        <td style="white-space:nowrap;"><button class="btn btn-secondary" style="padding:6px 12px;" data-view="${l.id}">View</button>${l.status === 'failed' ? ` <button class="btn btn-primary" style="padding:6px 12px;" data-resend="${l.id}">Try again</button>` : ''}</td>
      </tr>`).join('') : '<tr><td colspan="7" style="color:var(--ink-500);">No letters sent yet.</td></tr>';
  }

  function initLetters() {
    if ($('gplWaitingBody').dataset.ready) { loadLetters(); return; }
    $('gplWaitingBody').dataset.ready = '1';
    $('gplWaitingBody').addEventListener('click', (e) => {
      const b = e.target.closest('[data-send]'); if (!b) return;
      const box = $('gplSendBox');
      box.hidden = false;
      window.GpLetter.mount(box, { role: 'admin', bookingId: b.dataset.send, open: true, onSent: () => setTimeout(loadLetters, 300) });
      box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    $('gplSentBody').addEventListener('click', async (e) => {
      const v = e.target.closest('[data-view]');
      const r = e.target.closest('[data-resend]');
      if (v) {
        const box = $('gplViewBox');
        try {
          const l = await getJson('/api/admin/gp-letters/' + v.dataset.view);
          box.hidden = false;
          box.innerHTML = `<div style="display:flex;justify-content:space-between;gap:10px;align-items:start;"><h3 style="margin:0;">Letter GPL-${String(l.id).padStart(5, '0')} — exactly what was sent</h3><button class="btn btn-secondary" style="padding:6px 12px;" id="gplViewClose">Close</button></div>
            <p style="color:var(--ink-500);">To ${esc(l.to_name || '')} &lt;${esc(l.to_email)}&gt; · ${esc(dateTimeIE(l.sent_at))} · by ${esc(l.sent_by_name)}</p>
            ${l.note ? `<p><strong>Note:</strong> ${esc(l.note).replace(/\n/g, '<br>')}</p>` : ''}
            <div style="border:1px solid var(--line,#e3ebea);border-radius:10px;padding:12px 14px;">${l.body || ''}</div>`;
          $('gplViewClose').onclick = () => { box.hidden = true; };
          box.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } catch (err) { alert(err.message); }
      }
      if (r) {
        r.disabled = true; r.textContent = 'Sending…';
        try { await getJson(`/api/admin/gp-letters/${r.dataset.resend}/resend`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); } catch (err) { alert(err.message); }
        loadLetters();
      }
    });
    loadLetters();
  }

  // ---------------------------------------------------------------- GP Directory
  let page = 0; let timer = null; let rows = [];
  const msg = (t, isErr) => { $('gpsMsg').textContent = t || ''; $('gpsMsg').style.color = isErr ? '#c0392b' : 'var(--teal-700, #0a4d4d)'; };

  async function loadDirectory() {
    let data;
    try { data = await getJson(`/api/admin/gps?q=${encodeURIComponent($('gpsSearch').value.trim())}&filter=${encodeURIComponent($('gpsFilter').value)}&page=${page}`); } catch (e) { msg(e.message, true); return; }
    rows = data.rows;
    const s = data.stats;
    $('gpsStats').innerHTML = `${s.total} GP practices · ${s.withEmail} with an email address${s.toCheck ? ` · <span style="color:#8a5a00;">${s.toCheck} added by patients to check</span>` : ''}`;
    $('gpsBody').innerHTML = rows.length ? rows.map((p) => `
      <tr>
        <td><strong>${esc(p.practice_name)}</strong>${p.verified ? '' : ' <span class="badge">to check</span>'}${p.doctors ? `<br><small>${esc(p.doctors)}</small>` : ''}<br><small style="color:var(--ink-500);">${p.source === 'patient' ? 'Typed by a patient' : p.source === 'upload' ? 'From upload' : 'Added by staff'}</small></td>
        <td>${esc([p.address, p.town, p.county].filter(Boolean).join(', '))}${p.eircode ? `<br><small>${esc(p.eircode)}</small>` : ''}${p.phone ? `<br><small>${esc(p.phone)}</small>` : ''}</td>
        <td>${p.email ? esc(p.email) : '<span style="color:#8a5a00;">none yet</span>'}</td>
        <td>${Number(p.patients) || 0}</td>
        <td style="white-space:nowrap;"><button class="btn btn-secondary" style="padding:6px 12px;" data-edit="${p.id}">Edit</button></td>
      </tr>`).join('') : '<tr><td colspan="5" style="color:var(--ink-500);">No GP practices match. Add one, or upload a list.</td></tr>';
    const pages = Math.ceil(data.total / 50);
    $('gpsPager').innerHTML = pages > 1 ? `${page > 0 ? '<button class="btn btn-secondary" data-page="-1">← Previous</button>' : ''} <span style="margin:0 10px;">Page ${page + 1} of ${pages}</span> ${page < pages - 1 ? '<button class="btn btn-secondary" data-page="1">Next →</button>' : ''}` : '';
  }

  function editForm(p) {
    const box = $('gpsEditBox');
    const v = (k) => esc(p ? p[k] || '' : '');
    box.hidden = false;
    box.innerHTML = `
      <h3 style="margin-top:0;">${p ? 'Edit GP practice' : 'Add a GP practice'}</h3>
      <div class="form-grid">
        <div class="form-row"><label>Practice name <span style="color:#c0392b;">*</span></label><input data-f="practice_name" value="${v('practice_name')}" maxlength="255"></div>
        <div class="form-row"><label>GP(s)</label><input data-f="doctors" value="${v('doctors')}" maxlength="500" placeholder="e.g. Dr Mary Murphy, Dr John Kelly"></div>
        <div class="form-row"><label>Address</label><input data-f="address" value="${v('address')}" maxlength="400"></div>
        <div class="form-row"><label>Town</label><input data-f="town" value="${v('town')}" maxlength="120"></div>
        <div class="form-row"><label>County</label><input data-f="county" value="${v('county')}" maxlength="60"></div>
        <div class="form-row"><label>Eircode</label><input data-f="eircode" value="${v('eircode')}" maxlength="10"></div>
        <div class="form-row"><label>Phone</label><input data-f="phone" value="${v('phone')}" maxlength="40"></div>
        <div class="form-row"><label>Email / Healthmail</label><input type="email" data-f="email" value="${v('email')}" maxlength="255" placeholder="name@practice.healthmail.ie"></div>
      </div>
      <label class="check-line"><input type="checkbox" data-f="verified" ${!p || p.verified ? 'checked' : ''}> Checked — show this practice to patients in the booking form search</label>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:12px;">
        <button class="btn btn-primary" id="gpsSave">Save</button>
        <button class="btn btn-secondary" id="gpsCancel">Cancel</button>
        ${p ? `<button class="btn btn-secondary" id="gpsDelete" style="margin-left:auto;color:#c0392b;">Delete</button>` : ''}
      </div>
      <p id="gpsEditMsg" style="color:#c0392b;margin:8px 0 0;"></p>`;
    $('gpsCancel').onclick = () => { box.hidden = true; };
    $('gpsSave').onclick = async () => {
      const body = {};
      box.querySelectorAll('[data-f]').forEach((i) => { body[i.dataset.f] = i.type === 'checkbox' ? i.checked : i.value; });
      try {
        await getJson(p ? `/api/admin/gps/${p.id}` : '/api/admin/gps', { method: p ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        box.hidden = true; msg('Saved.'); loadDirectory();
      } catch (e) { $('gpsEditMsg').textContent = e.message; }
    };
    if (p) {
      $('gpsDelete').onclick = async () => {
        if (!window.confirm(`Delete "${p.practice_name}" from the GP directory? Bookings that named it keep the GP's name.`)) return;
        try { await getJson(`/api/admin/gps/${p.id}`, { method: 'DELETE' }); box.hidden = true; msg('Deleted.'); loadDirectory(); } catch (e) { $('gpsEditMsg').textContent = e.message; }
      };
    }
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function initDirectory() {
    if ($('gpsSearch').dataset.ready) { loadDirectory(); return; }
    $('gpsSearch').dataset.ready = '1';
    $('gpsSearch').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { page = 0; loadDirectory(); }, 250); });
    $('gpsFilter').addEventListener('change', () => { page = 0; loadDirectory(); });
    $('gpsPager').addEventListener('click', (e) => { const b = e.target.closest('[data-page]'); if (!b) return; page += Number(b.dataset.page); loadDirectory(); });
    $('gpsBody').addEventListener('click', (e) => { const b = e.target.closest('[data-edit]'); if (b) editForm(rows.find((r) => String(r.id) === b.dataset.edit)); });
    $('gpsAddBtn').addEventListener('click', () => editForm(null));
    $('gpsFile').addEventListener('change', async (e) => {
      const file = e.target.files[0]; if (!file) return;
      msg('Uploading…');
      const fd = new FormData(); fd.append('file', file);
      try {
        const d = await getJson('/api/admin/gps/upload', { method: 'POST', body: fd });
        msg(`Done: ${d.added} added, ${d.updated} updated.${d.skippedCount ? ` ${d.skippedCount} rows skipped (${d.skipped.slice(0, 3).join('; ')}${d.skippedCount > 3 ? '…' : ''}).` : ''}`);
        page = 0; loadDirectory();
      } catch (err) { msg(err.message, true); }
      e.target.value = '';
    });
    loadDirectory();
  }

  window.loadGpLetters = initLetters;
  window.loadGpDirectory = initDirectory;
})();
