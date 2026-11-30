// Pharmacy search box: type a pharmacy's name, town or Eircode and pick it from the PSI register (Irish pharmacies).
// Picking one fills the text box with "Name, Town" and a hidden pharmacyId; typing something not in the list still
// works (the typed text is kept). Used on the booking form and the doctor's prescription form.
(function () {
  const esc = (v) => String(v === null || v === undefined ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  if (!document.getElementById('phs-style')) {
    const st = document.createElement('style');
    st.id = 'phs-style';
    st.textContent = `
      .phs-wrap{position:relative}
      .phs-list{position:absolute;left:0;right:0;top:100%;z-index:50;background:#fff;border:1px solid #cfd8d6;border-radius:12px;box-shadow:0 10px 28px rgba(0,0,0,.12);margin-top:4px;max-height:320px;overflow:auto;padding:4px}
      .phs-item{display:block;width:100%;text-align:left;border:0;background:none;padding:9px 12px;border-radius:9px;cursor:pointer;font:inherit;color:inherit}
      .phs-item:hover,.phs-item.is-active{background:#e8f3f1}
      .phs-item strong{display:block;font-size:.95rem}
      .phs-item span{display:block;font-size:.82rem;color:#5d6b6b}
      .phs-foot{font-size:.75rem;color:#6b7777;padding:8px 12px 6px;border-top:1px solid #eef2f1;margin-top:2px}
      .phs-picked{font-size:.82rem;color:#0a4d4d;margin:6px 0 0}`;
    document.head.appendChild(st);
  }

  // opts (optional, for other directories, e.g. GP practices): endpoint, notFound(q), foot, onPick(p).
  function attach(input, hidden, opts) {
    opts = opts || {};
    const endpoint = opts.endpoint || '/api/pharmacies/search';
    if (!input || input.dataset.phs) return;
    input.dataset.phs = '1';
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    const wrap = document.createElement('div');
    wrap.className = 'phs-wrap';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    const list = document.createElement('div');
    list.className = 'phs-list'; list.hidden = true; list.setAttribute('role', 'listbox');
    wrap.appendChild(list);
    const picked = document.createElement('p');
    picked.className = 'phs-picked'; picked.hidden = true;
    wrap.parentNode.insertBefore(picked, wrap.nextSibling);
    let results = []; let active = -1; let timer = null; let lastQ = '';

    function close() { list.hidden = true; active = -1; input.setAttribute('aria-expanded', 'false'); }
    function choose(p) {
      input.value = [p.name, p.town].filter(Boolean).join(', ');
      if (hidden) hidden.value = p.id;
      picked.textContent = '✓ ' + p.address + (p.eircode ? ' · ' + p.eircode : '');
      if (opts.onPick) opts.onPick(p);
      picked.hidden = false;
      close();
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    function render() {
      const q = input.value.trim();
      list.innerHTML = (results.length
        ? results.map((p, i) => `<button type="button" class="phs-item${i === active ? ' is-active' : ''}" role="option" data-i="${i}"><strong>${esc(p.name)}</strong><span>${esc(p.address)}${p.eircode ? ' · ' + esc(p.eircode) : ''}</span></button>`).join('')
        : `<div class="phs-foot" style="border:0;">${opts.notFound ? opts.notFound(esc(q)) : `No pharmacy found for “${esc(q)}”. Try the town or Eircode — or just type the pharmacy's name and town.`}</div>`)
        + `<div class="phs-foot">${opts.foot || 'Not listed? Keep typing the name and town. · Pharmacy list © Pharmaceutical Society of Ireland'}</div>`;
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    }
    async function lookup() {
      const q = input.value.trim();
      if (q.length < 2) { results = []; close(); return; }
      if (q === lastQ && !list.hidden) return;
      lastQ = q;
      try {
        const r = await fetch(endpoint + (endpoint.includes('?') ? '&' : '?') + 'q=' + encodeURIComponent(q));
        const data = r.ok ? await r.json() : [];
        if (input.value.trim() !== q) return; // typed on meanwhile
        results = Array.isArray(data) ? data : []; active = -1;
        if (document.activeElement === input) render();
      } catch (e) { results = []; close(); }
    }
    input.addEventListener('input', () => {
      if (hidden) hidden.value = ''; // typed again: no longer the picked pharmacy
      if (opts.onType) opts.onType();
      picked.hidden = true;
      clearTimeout(timer); timer = setTimeout(lookup, 200);
    });
    input.addEventListener('focus', () => { if (input.value.trim().length >= 2 && !(hidden && hidden.value)) { lastQ = ''; lookup(); } });
    input.addEventListener('keydown', (e) => {
      if (list.hidden || !results.length) return;
      if (e.key === 'ArrowDown') { active = (active + 1) % results.length; render(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { active = (active - 1 + results.length) % results.length; render(); e.preventDefault(); }
      else if (e.key === 'Enter' && active >= 0) { choose(results[active]); e.preventDefault(); }
      else if (e.key === 'Escape') close();
    });
    list.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the box while clicking
    list.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) choose(results[Number(b.dataset.i)]); });
    input.addEventListener('blur', () => setTimeout(close, 150));
  }

  window.PharmacySearch = { attach };
})();
