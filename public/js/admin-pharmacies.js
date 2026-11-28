// Admin → Pharmacies: the Irish pharmacy directory used by the booking form's pharmacy search, and each pharmacy's
// Healthmail address (staff only). Talks to /api/admin/pharmacies* (server/routes/controls.js, server/pharmacies.js).
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v === null || v === undefined ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  let page = 0; let timer = null;
  const dateIE = (iso) => (iso ? new Date(iso).toLocaleDateString('en-IE', { day: 'numeric', month: 'long', year: 'numeric' }) : '—');
  const msg = (t, isErr) => { const m = $('phMsg'); m.textContent = t || ''; m.style.color = isErr ? '#c0392b' : 'var(--teal-700, #0a4d4d)'; };

  async function load() {
    const q = $('phSearch').value.trim();
    const res = await fetch(`/api/admin/pharmacies?q=${encodeURIComponent(q)}&missing=${$('phMissing').checked ? 1 : 0}&page=${page}`);
    if (res.status === 401) { window.location.href = '/admin-login.html'; return; }
    const data = await res.json();
    const s = data.stats;
    $('phStats').innerHTML = `<strong>${s.onRegister.toLocaleString('en-IE')}</strong> pharmacies on the register (PSI data correct at ${esc(s.register && s.register.asOf ? dateIE(s.register.asOf) : 'unknown date')}) · <strong>${s.withHealthmail.toLocaleString('en-IE')}</strong> with a Healthmail address`;
    $('phBody').innerHTML = data.rows.length ? data.rows.map((p) => `
      <tr${p.on_register ? '' : ' style="opacity:.55;"'}>
        <td><strong>${esc(p.name)}</strong>${p.on_register ? '' : ' <span class="badge">no longer on register</span>'}<br><small style="color:var(--ink-500);">PSI ${esc(p.id)}</small></td>
        <td>${esc([p.street, p.town, p.county].filter(Boolean).join(', '))}${p.eircode ? `<br><small>${esc(p.eircode)}</small>` : ''}</td>
        <td style="min-width:260px;"><div style="display:flex;gap:6px;"><input type="email" data-hm="${esc(p.id)}" value="${esc(p.healthmail || '')}" placeholder="name@pharmacy.healthmail.ie" style="flex:1;min-width:0;"><button class="btn btn-secondary" style="padding:6px 12px;" data-save="${esc(p.id)}">Save</button></div></td>
      </tr>`).join('') : '<tr><td colspan="3" style="color:var(--ink-500);">No pharmacies match.</td></tr>';
    const pages = Math.ceil(data.total / 50);
    $('phPager').innerHTML = pages > 1 ? `${page > 0 ? '<button class="btn btn-secondary" data-page="-1">← Previous</button>' : ''} <span style="margin:0 10px;">Page ${page + 1} of ${pages} (${data.total.toLocaleString('en-IE')} pharmacies)</span> ${page < pages - 1 ? '<button class="btn btn-secondary" data-page="1">Next →</button>' : ''}` : `${data.total} pharmac${data.total === 1 ? 'y' : 'ies'}`;
  }

  async function upload(kind, input) {
    const file = input.files[0]; if (!file) return;
    msg('Uploading…');
    const fd = new FormData(); fd.append('file', file);
    try {
      const res = await fetch('/api/admin/pharmacies/' + kind, { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      if (kind === 'register') msg(`Updated: ${data.count.toLocaleString('en-IE')} pharmacies from the PSI register (data correct at ${dateIE(data.asOf)}). Healthmail addresses were kept.`);
      else {
        msg(`Healthmail addresses added for ${data.matched} pharmacies.${data.unmatchedCount ? ` ${data.unmatchedCount} could not be matched automatically — they are listed below; add those by hand.` : ''}`);
        $('phUnmatched').innerHTML = data.unmatchedCount ? `<h3>Not matched (${data.unmatchedCount})</h3><p class="ed-hint">Search for each one above and paste its address into the Healthmail box.</p><div class="table-scroll"><table class="bookings-table"><thead><tr><th>Healthmail</th><th>Name in the file</th><th>Place</th></tr></thead><tbody>${data.unmatched.map((u) => `<tr><td>${esc(u.email)}</td><td>${esc(u.name)}</td><td>${esc(u.place)}</td></tr>`).join('')}</tbody></table></div>` : '';
      }
      page = 0; load();
    } catch (e) { msg(e.message, true); }
    input.value = '';
  }

  function init() {
    if ($('phSearch').dataset.ready) { load(); return; }
    $('phSearch').dataset.ready = '1';
    $('phSearch').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { page = 0; load(); }, 250); });
    $('phMissing').addEventListener('change', () => { page = 0; load(); });
    $('phPager').addEventListener('click', (e) => { const b = e.target.closest('[data-page]'); if (!b) return; page += Number(b.dataset.page); load(); });
    $('phBody').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-save]'); if (!b) return;
      const input = $('phBody').querySelector(`[data-hm="${CSS.escape(b.dataset.save)}"]`);
      const res = await fetch('/api/admin/pharmacies/' + encodeURIComponent(b.dataset.save) + '/healthmail', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ healthmail: input.value.trim() }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { msg(data.error || 'Could not save.', true); return; }
      msg('Saved.'); b.textContent = 'Saved ✓'; setTimeout(() => { b.textContent = 'Save'; }, 1500);
    });
    $('phRegisterFile').addEventListener('change', (e) => upload('register', e.target));
    $('phHealthmailFile').addEventListener('change', (e) => upload('healthmail', e.target));
    load();
  }
  window.loadPharmacies = init;
})();
