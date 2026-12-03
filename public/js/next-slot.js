/*
 * "Next available appointment: today at 4:15pm" on public pages. Any element with data-next-slot is filled in from the
 * real diary (/api/slots) and shown; if there's nothing to show or anything fails, it simply stays hidden.
 * data-next-slot="video" (default) or "general" picks which service's diary to read.
 *
 * Also carries the advert tags (utm_*, gclid, fbclid) from this page's address onto its booking links, so a booking
 * that started from an advert is still counted as such (Admin → Analytics) and the booking page knows to keep the
 * focus on online care. Only these known tags are copied — never anything else from the address.
 */
(function () {
  var TZ = 'Europe/Dublin';
  var dayKey = function (d) { return d.toLocaleDateString('en-IE', { timeZone: TZ }); };
  function describe(start) {
    var t = new Date(start), now = new Date();
    var when = dayKey(t) === dayKey(now) ? 'today'
      : dayKey(t) === dayKey(new Date(now.getTime() + 864e5)) ? 'tomorrow'
      : t.toLocaleDateString('en-IE', { timeZone: TZ, weekday: 'long' });
    var time = t.toLocaleTimeString('en-IE', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s/g, '').replace(/\./g, '').toLowerCase();
    return when + ' at ' + time;
  }

  var els = Array.prototype.slice.call(document.querySelectorAll('[data-next-slot]'));
  var cache = {};
  els.forEach(function (el) {
    var svc = el.getAttribute('data-next-slot') === 'general' ? 'general' : 'video';
    if (!cache[svc]) {
      cache[svc] = fetch('/api/slots?service=' + svc).then(function (r) { return r.ok ? r.json() : []; }).catch(function () { return []; });
    }
    cache[svc].then(function (list) {
      list = Array.isArray(list) ? list : [];
      var now = Date.now() + 60000;
      var first = null;
      for (var i = 0; i < list.length; i++) { if (list[i] && list[i].start && new Date(list[i].start).getTime() > now) { first = list[i]; break; } }
      if (!first) return;
      var label = el.querySelector('[data-next-slot-text]') || el;
      label.textContent = (el.getAttribute('data-next-slot-prefix') || 'Next available GP: ') + describe(first.start);
      el.hidden = false;
    });
  });

  // Advert tags → booking links on this page
  var q = new URLSearchParams(location.search);
  var keep = new URLSearchParams();
  ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'gclid', 'fbclid'].forEach(function (k) {
    var v = q.get(k);
    if (v && /^[\w.\-~]{1,200}$/.test(v)) keep.set(k, v);
  });
  if (!keep.toString()) return;
  document.querySelectorAll('a[href^="/book.html"]').forEach(function (a) {
    try {
      var u = new URL(a.getAttribute('href'), location.origin);
      keep.forEach(function (v, k) { if (!u.searchParams.has(k)) u.searchParams.set(k, v); });
      a.setAttribute('href', u.pathname + u.search + u.hash);
    } catch (e) { /* leave the link as it was */ }
  });
})();
