// "Send summary to the patient's GP" panel — the same panel on the doctor's chart and in Admin (Patients tab and
// GP letters tab). Talks to /api/doctor/gp-letters/* or /api/admin/gp-letters/* (server/routes/gps.js).
//   GpLetter.mount(container, { role: 'doctor' | 'admin', bookingId, patientEmail, open, onSent })
(function () {
  const esc = (v) => String(v === null || v === undefined ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const dateIE = (d) => new Date(d).toLocaleDateString('en-IE', { day: 'numeric', month: 'short', year: 'numeric' });
  const dateTimeIE = (d) => new Date(d).toLocaleString('en-IE', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const isHealthmail = (e) => /@([a-z0-9-]+\.)*healthmail\.ie$/i.test(e);
  let uid = 0;

  if (!document.getElementById('gpl-style')) {
    const st = document.createElement('style');
    st.id = 'gpl-style';
    st.textContent = `
      .gpl h4{margin:0 0 4px}
      .gpl .gpl-status{color:var(--ink-500,#5d6b6b);font-size:.9rem;margin:0 0 10px}
      .gpl .gpl-gp{background:var(--bg-soft,#f6f9f9);border-radius:10px;padding:10px 12px;margin:8px 0 12px;font-size:.92rem}
      .gpl .gpl-warn{color:#8a5a00;font-size:.85rem;margin:4px 0 0}
      .gpl .gpl-ok{color:var(--teal-700,#0a4d4d)}
      .gpl .gpl-err{color:#c0392b}
      .gpl .gpl-hist{margin:12px 0 0;padding:0;list-style:none;font-size:.88rem}
      .gpl .gpl-hist li{padding:6px 0;border-top:1px solid var(--line,#e3ebea)}
      .gpl .gpl-row{display:flex;gap:10px;flex-wrap:wrap;margin-top:10px}
      .gpl .gpl-scope label{display:inline-flex;gap:8px;align-items:center;margin:0 18px 6px 0;font-weight:500;white-space:nowrap}
      .gpl .gpl-scope input[type=radio]{width:18px;height:18px;min-width:18px;padding:0;margin:0;flex:none;box-shadow:none}`;
    document.head.appendChild(st);
  }

  async function mount(el, opts) {
    const base = opts.role === 'admin' ? '/api/admin/gp-letters' : '/api/doctor/gp-letters';
    const n = ++uid;
    const id = (k) => `gpl${n}_${k}`;
    const $ = (k) => document.getElementById(id(k));
    const q = opts.bookingId ? `bookingId=${encodeURIComponent(opts.bookingId)}` : `patientEmail=${encodeURIComponent(opts.patientEmail || '')}`;
    el.classList.add('gpl');
    el.innerHTML = '<p class="gpl-status">Loading…</p>';
    let ctx;
    try {
      const r = await fetch(`${base}/context?${q}`);
      ctx = await r.json();
      if (!r.ok) throw new Error(ctx.error || 'Could not load');
    } catch (e) { el.innerHTML = `<h4>Summary to patient's GP</h4><p class="gpl-err">${esc(e.message)}</p>`; return; }

    const sentOk = ctx.letters.filter((l) => l.status === 'sent' || l.status === 'resent');
    const thisVisitSent = ctx.booking ? sentOk.filter((l) => l.booking_id === ctx.booking.id) : sentOk;
    const status = thisVisitSent.length
      ? `<span class="gpl-ok">✓ Sent to ${esc(thisVisitSent[0].to_name || thisVisitSent[0].to_email)} on ${esc(dateIE(thisVisitSent[0].sent_at))} by ${esc(thisVisitSent[0].sent_by_name)}</span>`
      : ctx.consent && ctx.consent.fromBooking ? '<strong style="color:#8a5a00;">The patient asked for a summary to be sent to their GP — not sent yet.</strong>'
      : 'Not sent to a GP.';
    const gp = ctx.gp;
    el.innerHTML = `
      <h4>Summary to patient's GP</h4>
      <p class="gpl-status">${status}</p>
      <button type="button" class="btn btn-secondary" id="${id('open')}">${thisVisitSent.length ? 'Send again / to another GP' : 'Prepare summary letter'}</button>
      <div id="${id('form')}" hidden>
        <div class="gpl-gp">${gp ? `<strong>Patient's GP:</strong> ${esc(gp.label)}${gp.doctors ? ` — ${esc(gp.doctors)}` : ''}${gp.address && gp.address !== gp.label.split(', ').slice(1).join(', ') ? `<br>${esc(gp.address)}` : ''}${gp.phone ? ` · ${esc(gp.phone)}` : ''}<br>${gp.email ? `Email: <strong>${esc(gp.email)}</strong>` : 'No email on file for this GP yet — enter it below (tick "save" to keep it).'}${gp.id && gp.verified === false ? '<br><small>Typed by the patient — check the details.</small>' : ''}` : 'The patient didn\'t name a GP. Search the GP directory below, or type the GP\'s details.'}</div>
        <div class="form-row"><label for="${id('search')}">${gp ? 'Different GP? Search the directory' : 'Find the GP'}</label><input id="${id('search')}" placeholder="Practice, GP name, town or email"><input type="hidden" id="${id('pid')}" value="${gp && gp.id ? esc(gp.id) : ''}"></div>
        <div class="form-grid">
          <div class="form-row"><label for="${id('name')}">GP / practice name</label><input id="${id('name')}" maxlength="255" value="${esc(gp ? gp.label : '')}"></div>
          <div class="form-row"><label for="${id('email')}">GP's email (Healthmail if possible) <span style="color:#c0392b;">*</span></label><input type="email" id="${id('email')}" maxlength="255" value="${esc(gp ? gp.email : '')}" placeholder="name@practice.healthmail.ie"></div>
        </div>
        <p class="gpl-warn" id="${id('mailwarn')}" hidden>This isn't a Healthmail address. Ordinary email is less secure — only use it if the practice has asked for it.</p>
        <label class="check-line" id="${id('saveline')}" style="font-size:.9rem;" hidden><input type="checkbox" id="${id('save')}" checked> Save this email in the GP directory</label>
        <div class="form-row gpl-scope" style="margin-top:10px;"><span style="display:block;font-weight:600;margin-bottom:4px;">What to send</span>
          ${ctx.booking ? `<label><input type="radio" name="${id('scope')}" value="visit" checked> This consultation (${esc(dateIE(ctx.booking.date))})</label>` : ''}
          <label><input type="radio" name="${id('scope')}" value="history"${ctx.booking ? '' : ' checked'}> All consultations with us</label>
        </div>
        <div class="form-row"><label for="${id('note')}">Note to the GP <span style="font-weight:400;color:var(--ink-500);">— optional</span></label><textarea id="${id('note')}" maxlength="3000" style="min-height:70px;" placeholder="e.g. Please review blood pressure in 2 weeks."></textarea></div>
        ${ctx.consent && ctx.consent.fromBooking
          ? `<p class="gpl-ok" style="font-size:.9rem;">✓ The patient agreed to this when booking (${esc(dateIE(ctx.consent.date))}).</p>`
          : `<label class="check-line" style="font-size:.9rem;"><input type="checkbox" id="${id('consent')}"> The patient has agreed to this summary being sent to their GP <span style="color:#c0392b;">*</span></label>`}
        <div class="gpl-row">
          <button type="button" class="btn btn-secondary" id="${id('preview')}">Preview letter (PDF)</button>
          <button type="button" class="btn btn-primary" id="${id('send')}">Send to GP</button>
          <button type="button" class="btn btn-secondary" id="${id('cancel')}">Cancel</button>
        </div>
        <p id="${id('msg')}" style="margin:8px 0 0;"></p>
      </div>
      ${ctx.letters.length ? `<ul class="gpl-hist">${ctx.letters.map((l) => `<li>${l.status === 'failed' ? '<span class="gpl-err">✗ Failed</span>' : l.status === 'resent' ? '✗ Failed (sent again later)' : '✓ Sent'} ${esc(dateTimeIE(l.sent_at))} — ${l.scope === 'visit' ? 'consultation' : 'full history'} to ${esc(l.to_name ? `${l.to_name} (${l.to_email})` : l.to_email)} · by ${esc(l.sent_by_name)}${l.sent_by_role === 'admin' ? ' (admin)' : ''}${l.status === 'failed' && l.error ? `<br><small class="gpl-err">${esc(l.error)}</small>` : ''}</li>`).join('')}</ul>` : ''}`;

    const originalEmail = gp ? (gp.email || '') : '';
    function refreshHints() {
      const e = $('email').value.trim();
      $('mailwarn').hidden = !e || isHealthmail(e);
      const pid = $('pid').value;
      const pickedEmail = $('email').dataset.picked || originalEmail;
      $('saveline').hidden = !e || (pid && e.toLowerCase() === pickedEmail.toLowerCase()) || (!pid && !$('name').value.trim());
    }
    const open = (on) => { $('form').hidden = !on; $('open').hidden = on; $('msg').textContent = ''; };
    $('open').onclick = () => open(true);
    $('cancel').onclick = () => open(false);
    ['email', 'name'].forEach((k) => $(k).addEventListener('input', refreshHints));
    if (window.PharmacySearch) {
      window.PharmacySearch.attach($('search'), null, {
        endpoint: `${base}/gp-search`,
        notFound: (s) => `No GP found for “${s}”. Type the GP's name and email in the boxes below instead.`,
        foot: 'Not listed? Fill in the name and email below — tick "save" to add it to the directory.',
        onPick: (p) => { $('pid').value = p.id; $('name').value = [p.name, p.town].filter(Boolean).join(', '); $('email').value = p.email || ''; $('email').dataset.picked = p.email || ''; refreshHints(); },
      });
    }
    refreshHints();

    function payload() {
      const scopeEl = el.querySelector(`input[name="${id('scope')}"]:checked`);
      return {
        bookingId: opts.bookingId || undefined, patientEmail: opts.bookingId ? undefined : opts.patientEmail,
        scope: scopeEl ? scopeEl.value : 'history', gpPracticeId: $('pid').value || undefined,
        toName: $('name').value.trim(), toEmail: $('email').value.trim(), note: $('note').value.trim(),
        consentConfirmed: $('consent') ? $('consent').checked : false,
        saveToDirectory: !$('saveline').hidden && $('save').checked,
      };
    }
    const msg = (t, cls) => { $('msg').className = cls || ''; $('msg').textContent = t; };

    $('preview').onclick = async () => {
      msg('Making the letter…');
      const w = window.open('', '_blank');
      try {
        const r = await fetch(`${base}/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload()) });
        if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || 'Could not make the preview.'); }
        const url = URL.createObjectURL(await r.blob());
        if (w) w.location.href = url; else window.location.href = url;
        msg('');
      } catch (e) { if (w) w.close(); msg(e.message, 'gpl-err'); }
    };
    $('send').onclick = async () => {
      const p = payload();
      if (!p.toEmail) { msg('Please enter the GP\'s email address.', 'gpl-err'); return; }
      if ($('consent') && !p.consentConfirmed) { msg('Please confirm the patient has agreed to this.', 'gpl-err'); return; }
      $('send').disabled = true; msg('Sending…');
      try {
        const r = await fetch(`${base}/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || 'Could not send.');
        if (opts.onSent) opts.onSent(d);
        await mount(el, opts);
        const s = el.querySelector('.gpl-status'); if (s) s.innerHTML = `<span class="gpl-ok">✓ Sent to ${esc(p.toEmail)} (letter ${esc(d.reference)}).</span>`;
      } catch (e) { msg(e.message, 'gpl-err'); $('send').disabled = false; }
    };
    if (opts.open) open(true);
  }

  window.GpLetter = { mount };
})();
