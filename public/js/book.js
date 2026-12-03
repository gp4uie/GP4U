let SERVICES = {};
let selectedService = null;
let selectedSlot = null;
let intakeData = {};
let selectedRxCategory = null;
let appliedVoucher = null; // { code, label, priceCents, discountCents, finalCents } as worked out by the server
let detailsDone = false; // the patient's details have been checked for the service now chosen
let pharmacyNoticeWanted = true; // the "how your prescription reaches your pharmacy" note (not for sick certs)

// Can't be born in the future — paired with the static min="1900-01-01" on the input itself.
// form.reportValidity() (see goToStep3FromForm) enforces both natively via the date input's own
// min/max, so no extra JS check is needed beyond setting this.
const dobInput = document.getElementById('patientDobInput');
if (dobInput) dobInput.max = new Date().toISOString().slice(0, 10);

// Travel and Weight Loss used to have one generic free-text field here — replaced by proper
// structured questions in questionnaires.js (see QUESTIONNAIRES.travel / .weight_loss), rendered
// via renderConditionQuestions() instead.
const extraFieldLabels = {
  repeat_rx: 'Name(s) of the medication you need repeated',
  sick_cert: "Employer name (if the cert is for work)",
};

function qs(name) {
  return new URLSearchParams(location.search).get(name);
}

const STEP_NAMES = ['Service', 'Your details', 'Date & time', 'Review & pay'];

// Order of the steps on screen. Patients pick their time BEFORE filling in their details (people are far more likely to
// finish once they have a time), so the panels run step1 → step3 → step2 → step4. Prescription requests have no time to
// pick, so theirs is step1 → step2 → step4. The panel ids stay as they were.
function stepOrder() {
  return selectedService && isRxRequest(selectedService) ? [1, 2, 4] : [1, 3, 2, 4];
}

// "What am I booking, and what will it cost?" — always visible once a service has been chosen.
function updateBookingSummary(n) {
  const box = document.getElementById('bookingSummary');
  const svc = selectedService && SERVICES[selectedService];
  if (!box) return;
  if (!svc || n < 2) { box.hidden = true; return; }
  document.getElementById('bsName').textContent = 'Online GP — ' + svc.label;
  const when = selectedSlot && n !== 3
    ? new Date(selectedSlot.start).toLocaleString('en-IE', { timeZone: 'Europe/Dublin', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' (Irish time) · '
    : '';
  document.getElementById('bsMeta').textContent = when + svc.durationMins + ' minute consultation · by video or phone';
  document.getElementById('bsPrice').textContent = '€' + (svc.priceCents / 100).toFixed(svc.priceCents % 100 ? 2 : 0);
  box.hidden = false;
}

// Every step opens at the very top of the page. Some phones (notably iPhone Safari) ignore a scroll that is asked for while the
// page is still coasting from the patient's own flick down to the Continue button, or while the layout is changing, so the
// request is repeated a few times over the next half second — unless the patient has already touched the screen again.
let stepChangedAt = 0;
let touchedSinceStep = false;
['touchstart', 'wheel', 'keydown', 'mousedown'].forEach((ev) => window.addEventListener(ev, () => { if (Date.now() - stepChangedAt > 120) touchedSinceStep = true; }, { passive: true }));
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
function scrollToPageTop() {
  const top = () => { window.scrollTo(0, 0); document.documentElement.scrollTop = 0; document.body.scrollTop = 0; };
  top();
  requestAnimationFrame(top);
  [60, 200, 500].forEach((ms) => setTimeout(() => { if (!touchedSinceStep) top(); }, ms));
}

function goToStep(n) {
  stepChangedAt = Date.now();
  touchedSinceStep = false;
  // The button that was pressed is about to be hidden; let go of it first so the browser has no reason to scroll to it.
  if (document.activeElement && document.activeElement !== document.body && typeof document.activeElement.blur === 'function') document.activeElement.blur();
  const order = stepOrder();
  const pos = order.indexOf(n); // 0-based place of this step on screen
  for (let i = 1; i <= 4; i++) {
    document.getElementById('step' + i).style.display = i === n ? 'block' : 'none';
    const tab = document.getElementById('tab' + i);
    const at = order.indexOf(i);
    tab.hidden = at === -1;
    tab.classList.toggle('active', i === n);
    tab.classList.toggle('done', at !== -1 && at < pos);
    if (i === n) tab.setAttribute('aria-current', 'step'); else tab.removeAttribute('aria-current');
  }
  const tabs = document.querySelector('.progress-steps');
  if (tabs) tabs.style.gridTemplateColumns = 'repeat(' + order.length + ', 1fr)';
  const now = document.getElementById('progressNow');
  if (now) now.textContent = 'Step ' + (pos + 1) + ' of ' + order.length + ' — ' + STEP_NAMES[n - 1];
  updateBookingSummary(n);
  const pharmacyNotice = document.getElementById('pharmacyNoticeText');
  if (pharmacyNotice) pharmacyNotice.style.display = n === 2 && pharmacyNoticeWanted ? 'block' : 'none';
  // After the first step, drop the intro text so the times / form are on the first screen without scrolling.
  const shell = document.getElementById('bookShell');
  if (shell) shell.classList.toggle('book-compact', pos >= 1);
  scrollToPageTop();
  if (n === 3) loadSlots();
  if (n === 4) renderReview();
}

const SERVICE_ICONS = {
  general: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M12 4v16M4 12h16" stroke="#0f6e6e" stroke-width="2.5" stroke-linecap="round"/></svg>',
  video: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><rect x="3" y="6" width="13" height="12" rx="3" stroke="#0f6e6e" stroke-width="2"/><path d="M16 10l5-3v10l-5-3z" fill="#0f6e6e"/></svg>',
  travel: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M21 3L3 10l7 3 3 7 8-17z" stroke="#0f6e6e" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  womens: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M12 20s-7-4.5-9.5-9C1 8 2.5 4 6.5 4c2 0 3.5 1.2 4.5 2.8C12 5.2 13.5 4 15.5 4c4 0 5.5 4 4 7-2.5 4.5-7.5 9-7.5 9z" stroke="#0f6e6e" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  mens: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><circle cx="9" cy="15" r="6" stroke="#0f6e6e" stroke-width="2"/><path d="M13.5 10.5L20 4M20 4h-5M20 4v5" stroke="#0f6e6e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  repeat_rx: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3" stroke="#0f6e6e" stroke-width="2" stroke-linecap="round"/><path d="M18 3v4h-4M6 21v-4h4" stroke="#0f6e6e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  sick_cert: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><rect x="5" y="3" width="14" height="18" rx="2" stroke="#0f6e6e" stroke-width="2"/><path d="M8.5 12.5l2.3 2.3L15.5 10" stroke="#0f6e6e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  weight_loss: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M4 6l7 7 3-3 6 6M14 16h6v-6" stroke="#0f6e6e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

// The 14 condition-specific prescription services (see questionnaires.js) are not shown as their
// own tiles here — they live behind the "Repeat Prescription" tile's category picker below, so
// this step doesn't turn into a wall of 22 flat tiles.
function isRxConditionKey(key) {
  return typeof PRESCRIPTION_SERVICE_KEYS !== 'undefined' && PRESCRIPTION_SERVICE_KEYS.includes(key);
}

// Cycled across tiles purely for visual variety — all four stay inside the existing brand
// palette (teal / blue / green), matching the same cycling done on the homepage (index.html).
const ICON_COLORS = [
  { stroke: '#0f6e6e', cls: 'icon-teal' },
];

function renderServiceChoices() {
  selectedRxCategory = null;
  document.getElementById('step1Nav').style.display = 'none';
  document.getElementById('step1Heading').style.display = 'none';
  document.getElementById('step1SubText').style.display = 'none';
  const grid = document.getElementById('serviceChoices');
  grid.innerHTML = Object.entries(SERVICES)
    .filter(([key]) => !isRxConditionKey(key))
    .map(([key, s], i) => {
      const isRepeatRx = key === 'repeat_rx';
      const color = ICON_COLORS[i % ICON_COLORS.length];
      const iconSvg = (SERVICE_ICONS[key] || SERVICE_ICONS.general).replace(/#0f6e6e/g, color.stroke);
      return `
    <div class="card service-card" style="cursor:pointer;" onclick="${isRepeatRx ? 'showRxCategories()' : `chooseService('${key}')`}">
      <div class="service-icon ${color.cls}">${iconSvg}</div>
      <h3>${s.label}</h3>
      <div class="service-price">€${(s.priceCents / 100).toFixed(2)}</div>
      <p style="color:var(--ink-500);font-size:0.85rem;">${s.durationMins} min appointment</p>
    </div>
  `;
    }).join('');
}

// Inline "Repeat Prescription" picker: category tiles, then condition tiles within a category —
// swapped into the same #serviceChoices grid so there's no page reload, matching the rest of the
// wizard. Falls through to the generic repeat_rx flow for anything not in the 14-condition list.
function showRxCategories() {
  selectedRxCategory = null;
  document.getElementById('step1Nav').style.display = 'block';
  const heading = document.getElementById('step1Heading');
  heading.style.display = 'block';
  heading.textContent = 'Repeat Prescription — choose a category';
  const sub = document.getElementById('step1SubText');
  sub.style.display = 'block';
  sub.textContent = "Pick the category that best matches what you're renewing.";
  const grid = document.getElementById('serviceChoices');
  grid.innerHTML = Object.keys(CATEGORIES).map((category) => `
    <div class="card service-card" style="cursor:pointer;" data-category="${category}">
      <h3>${category}</h3>
      <p style="color:var(--ink-500);font-size:0.85rem;">${CATEGORIES[category].filter((k) => SERVICES[k]).length} conditions</p>
    </div>
  `).join('');
  // data-category attributes (not inline onclick strings) so category names containing an
  // apostrophe (e.g. "Women's Health") can't break out of an inline onclick="...('...')" handler.
  grid.querySelectorAll('[data-category]').forEach((el) => {
    el.addEventListener('click', () => showRxConditions(el.dataset.category));
  });
}

function showRxConditions(category) {
  selectedRxCategory = category;
  document.getElementById('step1Heading').textContent = category;
  document.getElementById('step1SubText').textContent = 'Choose the condition your prescription is for.';
  const keys = (CATEGORIES[category] || []).filter((k) => SERVICES[k]);
  const grid = document.getElementById('serviceChoices');
  grid.innerHTML = keys.map((key) => {
    const s = SERVICES[key];
    return `
      <div class="card service-card" style="cursor:pointer;" onclick="chooseService('${key}')">
        <h3>${s.label}</h3>
        <div class="service-price">€${(s.priceCents / 100).toFixed(2)}</div>
        <p style="color:var(--ink-500);font-size:0.85rem;">${SERVICE_TAGLINES[key] || ''}</p>
      </div>
    `;
  }).join('') + `
    <div class="card service-card" style="cursor:pointer; display:flex; align-items:center; justify-content:center; text-align:center;" onclick="chooseService('repeat_rx')">
      <p style="color:var(--ink-500);font-size:0.9rem; margin:0;">Don't see your medication here?<br><strong>Request a general repeat prescription →</strong></p>
    </div>
  `;
}

function step1Back() {
  if (selectedRxCategory) {
    showRxCategories();
  } else {
    renderServiceChoices();
  }
}

// Answers collected so far for the safety questionnaire currently on screen, and which question
// is on screen — both reset whenever renderConditionQuestions() starts a fresh questionnaire
// (i.e. the patient picked a service).
let conditionAnswers = {};
let currentQuestionIndex = 0;

// Renders the condition-specific safety questions (see questionnaires.js) one at a time — only
// the current question is in the DOM, not a growing list the patient has to scroll through. An
// acceptable answer replaces it with the next question; a red-flag answer stops there and shows
// the video-consultation offer instead. A Back button steps to the previous question to review
// or change it, without losing any answers already given.
function renderConditionQuestions(key) {
  conditionAnswers = {};
  currentQuestionIndex = 0;
  renderConditionQuestionsStep(key);
}

function renderConditionQuestionsStep(key) {
  const container = document.getElementById('conditionQuestionsContainer');
  const config = typeof QUESTIONNAIRES !== 'undefined' ? QUESTIONNAIRES[key] : null;
  const hasInfoFields = !!(config && config.info && config.info.length);
  // A service can have info-gathering questions with no safety red flags at all (e.g. travel,
  // women's/men's health — already live consultations where the GP can explore anything
  // concerning on the call itself, so there's nothing to gate/divert on). Only bail out to an
  // empty container when there's truly nothing configured for this service.
  if (!config || (!config.redFlags.length && !hasInfoFields)) {
    container.innerHTML = '';
    return;
  }
  const redFlags = config.redFlags;

  // All safety questions answered with nothing triggered (or there were none to begin with) —
  // show any free-text info fields (no right/wrong answer, so no step-through needed) and
  // reveal the rest of the booking form.
  if (currentQuestionIndex >= redFlags.length) {
    container.innerHTML = `
      ${redFlags.length ? `
      <div class="notice">
        <strong>Thanks — safety questions complete</strong>
        Nothing here needs a closer look. Just a few more details below.
      </div>` : ''}
      ${(config.info || []).map((f) => `
        <div class="form-row">
          <label>${f.label} ${f.required ? '<span style="color:#c0392b;">*</span>' : ''}</label>
          <input ${f.required ? 'required' : ''} type="${f.type || 'text'}" ${f.type === 'number' ? 'step="0.1" min="0"' : ''} name="info_${f.id}" class="info-input">
        </div>
      `).join('')}
    `;
    document.getElementById('redFlagPanel').style.display = 'none';
    document.getElementById('patientDetailsFields').style.display = 'block';
    return;
  }

  document.getElementById('patientDetailsFields').style.display = 'none';

  const q = redFlags[currentQuestionIndex];
  const answeredValue = conditionAnswers[q.id] || '';

  container.innerHTML = `
    <div class="notice">
      <strong>A few quick safety questions — ${currentQuestionIndex + 1} of ${redFlags.length}</strong>
      These help make sure a written prescription request is safe for you. If any answer needs a
      closer look, we'll offer you a video consultation instead of turning you away.
    </div>
    <div class="form-row">
      <label>${q.question} <span style="color:#c0392b;">*</span></label>
      <select required name="cq_${q.id}" class="cq-input" data-qid="${q.id}">
        <option value="">Please choose…</option>
        <option value="no" ${answeredValue === 'no' ? 'selected' : ''}>No</option>
        <option value="yes" ${answeredValue === 'yes' ? 'selected' : ''}>Yes</option>
      </select>
    </div>
    <div style="display:flex; gap:10px;">
      ${currentQuestionIndex > 0 ? '<button type="button" class="btn btn-secondary" id="cqBackBtn">← Back</button>' : ''}
      <button type="button" class="btn btn-secondary" id="cqContinueBtn">Continue</button>
    </div>
  `;

  const select = container.querySelector('.cq-input');
  const evaluateAndAdvance = () => {
    if (!select.value) { select.reportValidity(); return; }
    conditionAnswers[q.id] = select.value;
    const isTriggered = (q.triggerOn === 'no') ? select.value === 'no' : select.value === 'yes';
    if (isTriggered) {
      showRedFlagPanel(evaluateRedFlags(key, conditionAnswers));
    } else {
      document.getElementById('redFlagPanel').style.display = 'none';
      currentQuestionIndex++;
      renderConditionQuestionsStep(key);
    }
  };
  select.addEventListener('change', evaluateAndAdvance);
  document.getElementById('cqContinueBtn').addEventListener('click', evaluateAndAdvance);

  const backBtn = document.getElementById('cqBackBtn');
  if (backBtn) {
    backBtn.addEventListener('click', () => {
      document.getElementById('redFlagPanel').style.display = 'none';
      currentQuestionIndex--;
      renderConditionQuestionsStep(key);
    });
  }
}

// Formats this service's safety-question and info-field answers into a readable block for the
// doctor (stored server-side in bookings.safety_answers, alongside the repeat_rx safety check).
function buildConditionAnswersSummary(key, formData) {
  const config = typeof QUESTIONNAIRES !== 'undefined' ? QUESTIONNAIRES[key] : null;
  if (!config) return '';
  const lines = [];
  (config.redFlags || []).forEach((q) => {
    const val = formData.get(`cq_${q.id}`);
    if (val) lines.push(`${q.question} — ${val === 'yes' ? 'Yes' : 'No'}`);
  });
  (config.info || []).forEach((f) => {
    const val = formData.get(`info_${f.id}`);
    if (val) lines.push(`${f.label} — ${val}`);
  });
  return lines.join('\n');
}

function chooseService(key) {
  selectedService = key;
  appliedVoucher = null;
  detailsDone = false;
  // a time picked for a different service may not suit this one (different length / diary)
  if (selectedSlot && selectedSlot.service !== key) selectedSlot = null;
  document.getElementById('redFlagPanel').style.display = 'none';
  // Patient details stay hidden until the safety questionnaire clears (see
  // renderConditionQuestionsStep) — services with no questionnaire at all (video, sick cert,
  // etc.) have nothing to gate on, so their details show immediately.
  const config = typeof QUESTIONNAIRES !== 'undefined' ? QUESTIONNAIRES[key] : null;
  const hasQuestionnaire = !!(config && config.redFlags && config.redFlags.length);
  document.getElementById('patientDetailsFields').style.display = hasQuestionnaire ? 'none' : 'block';
  renderConditionQuestions(key);
  const row = document.getElementById('extraDetailsRow');
  if (extraFieldLabels[key]) {
    row.style.display = 'block';
    document.getElementById('extraDetailsLabel').textContent = extraFieldLabels[key];
  } else {
    row.style.display = 'none';
  }

  const isRepeatRx = key === 'repeat_rx';
  const isRxService = isRepeatRx || isRxConditionKey(key);
  const isSickCert = key === 'sick_cert';
  const safetyRow = document.getElementById('repeatRxSafetyRow');
  const asPrescribedInput = document.getElementById('rxAsPrescribedInput');
  const healthChangesInput = document.getElementById('rxHealthChangesInput');
  safetyRow.style.display = isRepeatRx ? 'block' : 'none';
  asPrescribedInput.required = isRepeatRx;
  healthChangesInput.required = isRepeatRx;
  if (!isRepeatRx) {
    asPrescribedInput.value = '';
    healthChangesInput.value = '';
  }

  // Reason field: focused wording per category rather than one generic prompt for every
  // service — a sick cert request needs different information from a prescription renewal.
  const reasonLabel = document.getElementById('reasonLabelText');
  const reasonInput = document.getElementById('reasonInput');
  if (isRxService) {
    reasonLabel.textContent = 'What is the current medication you have been prescribed?';
    reasonInput.placeholder = 'e.g. Rigevidon 30/150mcg, one tablet daily — include the name, strength, and how you take it';
  } else if (isSickCert) {
    reasonLabel.textContent = 'What is the illness or injury, and how many days off do you need?';
    reasonInput.placeholder = 'e.g. Flu with fever since Monday — need 3 days off work';
  } else {
    reasonLabel.textContent = 'What would you like to discuss with the GP?';
    reasonInput.placeholder = 'Please describe your symptoms or the reason for this consultation';
  }

  // Home address: only guaranteed needed for a sick cert (which always needs one printed on it).
  // Left optional everywhere else — a referral letter can also need it, but that's decided by
  // the GP mid-consultation, not known at booking time, so it can't be enforced up front.
  const addressInput = document.getElementById('addressInput');
  const addressLabel = document.getElementById('addressLabel');
  addressInput.required = isSickCert;
  addressLabel.innerHTML = isSickCert
    ? 'Home address <span style="color:#c0392b;">*</span>'
    : 'Home address';

  // Pharmacy details: only guaranteed relevant when the booking is specifically for a
  // prescription. Required for those, optional (not hidden — a GP consultation can still end
  // in a prescription) for general consultations, and hidden entirely for a sick cert, which
  // never involves a pharmacy.
  const pharmacyRow = document.getElementById('pharmacyRow');
  const pharmacyInput = document.getElementById('pharmacyInput');
  const pharmacyNotice = document.getElementById('pharmacyNoticeText');
  const pharmacyLabel = document.getElementById('pharmacyLabel');
  if (isSickCert) {
    pharmacyRow.style.display = 'none';
    pharmacyInput.required = false;
    pharmacyNoticeWanted = false;
    pharmacyNotice.style.display = 'none';
  } else {
    pharmacyRow.style.display = 'block';
    pharmacyNoticeWanted = true;
    // Every online consultation needs the patient's pharmacy, chosen from the list (or typed, if not listed).
    pharmacyInput.required = true;
    pharmacyLabel.innerHTML = 'Your pharmacy <span style="color:#c0392b;">*</span> <span style="font-weight:400;color:var(--ink-500);">— search and pick it from the list</span>';
  }

  document.getElementById('symptomsDurationRow').style.display = isRxService ? 'none' : 'block';
  document.getElementById('symptomsDurationLabel').textContent = isSickCert
    ? 'When did this start?'
    : 'How long have you had these symptoms?';

  // Allergies/current medications aren't relevant to a sick cert request (no medication
  // involved) — keep the form focused rather than asking irrelevant questions.
  document.getElementById('allergiesRow').style.display = isSickCert ? 'none' : 'block';
  document.getElementById('currentMedicationsRow').style.display = isSickCert ? 'none' : 'block';

  document.getElementById('photoInputLabel').textContent = isRxService
    ? 'Attach previous prescriptions (recommended)'
    : isSickCert
    ? 'Attach supporting documentation (optional)'
    : 'Attach a photo (optional — e.g. a rash or a letter)';

  // Appointments: pick a time first. Prescription requests (no appointment): straight to the questions.
  goToStep(isRxRequest(key) ? 2 : 3);
}

document.getElementById('intakeForm').addEventListener('submit', (e) => e.preventDefault());

// Pulls this service's safety-question answers out of the submitted form data (cq_<id> ->
// answers[id]) so they can be checked against questionnaires.js's red-flag rules.
function collectConditionAnswers(formData) {
  const answers = {};
  for (const [name, value] of formData.entries()) {
    if (name.startsWith('cq_')) answers[name.slice(3)] = value;
  }
  return answers;
}

// Same rules the server applies to photos (see server/imageCheck.js), checked here first so a patient is told straight
// away instead of a photo silently going missing after the booking is made.
function checkPhotos() {
  const files = Array.from(document.getElementById('photoInput').files || []);
  if (files.length > 5) return 'Please choose up to 5 photos.';
  const okType = (f) => /^image\/(jpeg|png|webp|gif|heic|heif)$/i.test(f.type) || /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(f.name);
  const bad = files.find((f) => !okType(f));
  if (bad) return `"${bad.name}" isn't a photo we can accept. Please attach JPG, PNG, WebP, GIF or iPhone (HEIC) photos only.`;
  const big = files.find((f) => f.size > 8 * 1024 * 1024);
  if (big) return `"${big.name}" is larger than 8 MB. Please choose a smaller photo.`;
  return '';
}

// The pharmacy must be picked from the search list — or, if it isn't listed, typed with the "not in the list" box ticked.
function checkPharmacyChoice() {
  const input = document.getElementById('pharmacyInput');
  const row = document.getElementById('pharmacyRow');
  input.setCustomValidity('');
  if (!row || row.style.display === 'none') return;
  const picked = document.getElementById('pharmacyIdInput').value;
  const notListed = document.getElementById('pharmacyNotListed').checked;
  if (picked) return;
  if (!input.value.trim()) input.setCustomValidity('Please search for your pharmacy and pick it from the list.');
  else if (!notListed) input.setCustomValidity('Please pick your pharmacy from the list that appears as you type. If it isn\'t listed, tick "My pharmacy isn\'t in the list".');
  else if (input.value.trim().length < 5) input.setCustomValidity('Please type the pharmacy\'s name and town.');
}

function goToStep3FromForm() {
  const form = document.getElementById('intakeForm');
  checkPharmacyChoice();
  if (!form.reportValidity()) return;
  const photoProblem = checkPhotos();
  document.getElementById('photoError').textContent = photoProblem;
  if (photoProblem) { document.getElementById('photoInput').focus(); return; }
  const formData = new FormData(form);
  intakeData = Object.fromEntries(formData.entries());
  intakeData.conditionAnswers = buildConditionAnswersSummary(selectedService, formData);

  const result = evaluateRedFlags(selectedService, collectConditionAnswers(formData));
  if (result.triggered) {
    showRedFlagPanel(result);
    return;
  }
  detailsDone = true;
  // Prescription requests aren't appointments: no time to choose, straight to review.
  if (isRxRequest(selectedService)) { selectedSlot = null; goToStep(4); return; }
  // Normally the time is already chosen; if not (e.g. moved over to a video consultation), choose it now.
  goToStep(selectedSlot ? 4 : 3);
}
function isRxRequest(key) { return key === 'repeat_rx' || isRxConditionKey(key); }
function stepBackFromReview() { goToStep(2); }
function stepBackFromDetails() { goToStep(isRxRequest(selectedService) ? 1 : 3); }
function stepBackFromTime() { renderServiceChoices(); goToStep(1); }

function showRedFlagPanel(result) {
  document.getElementById('patientDetailsFields').style.display = 'none';
  const panel = document.getElementById('redFlagPanel');
  panel.style.display = 'block';
  if (result.urgent) {
    document.getElementById('redFlagTitle').textContent = 'This needs urgent attention';
    document.getElementById('redFlagText').innerHTML =
      'Based on your answers, this is not suitable for a routine online request. ' +
      '<strong>If you have sudden or severe symptoms, call 112/999 or go to your nearest Emergency Department now.</strong> ' +
      'If it is not an emergency but you still need to speak to a GP without delay, you can continue below with our soonest available video consultation.';
  } else {
    document.getElementById('redFlagTitle').textContent = 'This needs a video consultation instead';
    document.getElementById('redFlagText').textContent =
      "Based on your answers, a written prescription request isn't suitable here — your GP needs to " +
      "assess you over a live video call first. You won't need to re-enter your details below.";
  }
  document.getElementById('redFlagBulletList').innerHTML = result.triggeredBullets.map((b) => `<li>${b}</li>`).join('');
  panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// "Go back and review my answers" — just hides the panel. Patient details stay hidden, since
// the question that triggered it is still there to be changed (see renderConditionQuestionsStep
// for what reveals the details fields again).
function dismissRedFlagPanel() {
  document.getElementById('redFlagPanel').style.display = 'none';
}

// Carries the patient over to the Video Consultation service after a safety-question red flag,
// without making them re-enter anything — the generic fields (name/dob/reason/etc.) stay filled
// in on the same form; only the reason field gets a short note prepended so the doctor knows why
// this came in as a video call instead of a routine written request.
function switchToVideoConsultation() {
  const previousLabel = (SERVICES[selectedService] && SERVICES[selectedService].label) || selectedService;
  const form = document.getElementById('intakeForm');
  const formData = new FormData(form);
  const result = evaluateRedFlags(selectedService, collectConditionAnswers(formData));
  const reasonField = form.reason;
  const note = `[Routed to video consultation — originally requested: ${previousLabel}. Safety screening flagged: ${result.triggeredBullets.join('; ')}.]\n\n`;
  if (!reasonField.value.startsWith('[Routed to video consultation')) {
    reasonField.value = note + reasonField.value;
  }
  dismissRedFlagPanel();
  chooseService('video');
}

async function loadSlots() {
  const container = document.getElementById('slotContainer');
  container.innerHTML = '<p>Loading available times…</p>';
  const res = await fetch('/api/slots?service=' + selectedService);
  const slots = await res.json();
  // The list of times is long; once it has been drawn, make sure the patient is still looking at the top of it.
  if (!touchedSinceStep && Date.now() - stepChangedAt < 6000) setTimeout(scrollToPageTop, 0);
  if (!slots.length) {
    container.innerHTML = '<p>No slots available right now — please check back soon.</p>';
    return;
  }
  // Group by Irish calendar day (irish-time.js makes every date display Irish time, whatever the device is set to).
  const keyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin', year: 'numeric', month: '2-digit', day: '2-digit' });
  const days = [];
  slots.forEach((s) => {
    const d = new Date(s.start);
    const key = keyFmt.format(d);
    let day = days.find((x) => x.key === key);
    if (!day) { day = { key, first: d, slots: [] }; days.push(day); }
    day.slots.push(s);
  });
  slotDays = days;
  const keep = selectedSlot ? days.findIndex((x) => x.slots.some((s) => s.start === selectedSlot.start)) : -1;
  slotDayIndex = keep >= 0 ? keep : 0;
  renderSlotDay();
}

// One day at a time: arrows and a row of day buttons at the top, that day's times underneath (Morning / Afternoon / Evening).
let slotDays = [];
let slotDayIndex = 0;
function renderSlotDay() {
  const container = document.getElementById('slotContainer');
  const day = slotDays[slotDayIndex];
  if (!day) return;
  const hourOf = (d) => (window.irishHour ? window.irishHour(d) : new Date(d).getHours());
  const parts = [['Morning', (h) => h < 12], ['Afternoon', (h) => h >= 12 && h < 17], ['Evening', (h) => h >= 17]];
  const chip = (x, i) => {
    const d = x.first;
    return `<button type="button" class="day-chip${i === slotDayIndex ? ' active' : ''}" onclick="showSlotDay(${i})" aria-pressed="${i === slotDayIndex}">
      <span class="dc-wd">${d.toLocaleDateString('en-IE', { weekday: 'short' })}</span>
      <span class="dc-d">${d.toLocaleDateString('en-IE', { day: 'numeric' })}</span>
      <span class="dc-m">${d.toLocaleDateString('en-IE', { month: 'short' })}</span></button>`;
  };
  container.innerHTML = `
    <div class="day-picker">
      <button type="button" class="day-nav" onclick="showSlotDay(${slotDayIndex - 1})" ${slotDayIndex === 0 ? 'disabled' : ''} aria-label="Previous day">&#8249;</button>
      <div class="day-current" aria-live="polite"><strong>${day.first.toLocaleDateString('en-IE', { weekday: 'long', day: 'numeric', month: 'long' })}</strong>
        <span>${day.slots.length} time${day.slots.length === 1 ? '' : 's'} available</span></div>
      <button type="button" class="day-nav" onclick="showSlotDay(${slotDayIndex + 1})" ${slotDayIndex >= slotDays.length - 1 ? 'disabled' : ''} aria-label="Next day">&#8250;</button>
    </div>
    <div class="day-chips" role="group" aria-label="Choose a day">${slotDays.map(chip).join('')}</div>
    ${parts.map(([label, test]) => {
      const list = day.slots.filter((s) => test(hourOf(s.start)));
      if (!list.length) return '';
      return `<div class="slot-part"><div class="slot-part-label">${label}</div><div class="slot-grid compact">${list.map((s) => {
        const t = new Date(s.start).toLocaleTimeString('en-IE', { hour: '2-digit', minute: '2-digit' });
        const sel = selectedSlot && selectedSlot.start === s.start ? ' selected' : '';
        return `<button type="button" class="slot-btn${sel}" data-start="${s.start}" data-end="${s.end}" onclick="pickSlot(this)">${t}</button>`;
      }).join('')}</div></div>`;
    }).join('')}`;
  const active = container.querySelector('.day-chip.active');
  const row = container.querySelector('.day-chips');
  if (active && row) row.scrollLeft = active.offsetLeft - row.clientWidth / 2 + active.clientWidth / 2;
}
function showSlotDay(i) {
  if (i < 0 || i >= slotDays.length) return;
  slotDayIndex = i;
  renderSlotDay();
}

function pickSlot(el) {
  document.querySelectorAll('.slot-btn').forEach((b) => b.classList.remove('selected'));
  el.classList.add('selected');
  selectedSlot = { start: el.dataset.start, end: el.dataset.end, service: selectedService };
  // Details already filled in (e.g. came back to change the time) → straight back to the review.
  goToStep(detailsDone ? 4 : 2);
}

const bookEsc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function renderReview() {
  const s = SERVICES[selectedService];
  const when = selectedSlot
    ? `<p><strong>When:</strong> ${new Date(selectedSlot.start).toLocaleString('en-IE', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })} (Irish time)</p>`
    : `<p><strong>How it works:</strong> a GP reviews your request. If approved, the prescription is sent directly to your pharmacy${intakeData.pharmacyName ? ` (${bookEsc(intakeData.pharmacyName)})` : ''} — no call needed.</p>`;
  document.getElementById('reviewCard').innerHTML = `
    <h3>${s.label}</h3>
    ${when}
    <p><strong>Patient:</strong> ${bookEsc(intakeData.patientName)}</p>
    <p><strong>Reason:</strong> ${bookEsc(intakeData.reason)}</p>
    <div id="reviewTotal"></div>
  `;
  renderTotal();
}

const euro = (c) => '€' + (c / 100).toFixed(2);
// The price lines under the review, and the wording of the main button (no "payment" when a voucher makes it free).
function renderTotal() {
  const s = SERVICES[selectedService];
  const v = appliedVoucher;
  const total = v ? v.finalCents : s.priceCents;
  document.getElementById('reviewTotal').innerHTML = v
    ? `<p class="price-line"><span>Consultation</span><span>${euro(s.priceCents)}</span></p>
       <p class="price-line discount"><span>Voucher ${bookEsc(v.code)} (${bookEsc(v.label)})</span><span>−${euro(v.discountCents)}</span></p>
       <p class="price-line total"><span>Total to pay</span><span>${total ? euro(total) : '€0.00 — free'}</span></p>`
    : `<p class="price-line total"><span>Total</span><span>${euro(total)}</span></p>`;
  const payBtn = document.getElementById('payBtn');
  if (!payBtn.disabled) payBtn.textContent = total ? 'Continue to Payment' : 'Confirm my booking';
  const input = document.getElementById('voucherInput');
  const btn = document.getElementById('voucherApplyBtn');
  if (v) { input.value = v.code; input.readOnly = true; btn.textContent = 'Remove'; } else { input.readOnly = false; btn.textContent = 'Apply'; }
}

async function applyVoucher() {
  const input = document.getElementById('voucherInput');
  const status = document.getElementById('voucherStatus');
  const btn = document.getElementById('voucherApplyBtn');
  status.className = 'voucher-status';
  if (appliedVoucher) { appliedVoucher = null; input.value = ''; status.textContent = ''; renderTotal(); input.focus(); return; }
  const code = input.value.trim();
  if (!code) { status.classList.add('bad'); status.textContent = 'Please enter your voucher code.'; return; }
  btn.disabled = true;
  try {
    const res = await fetch('/api/vouchers/check', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, serviceType: selectedService }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "That voucher code couldn't be checked. Please try again.");
    appliedVoucher = data;
    status.classList.add('good');
    status.textContent = data.finalCents ? `Voucher applied — you save ${euro(data.discountCents)}.` : 'Voucher applied — this consultation is free. No payment needed.';
    renderTotal();
  } catch (err) {
    status.classList.add('bad');
    status.textContent = err instanceof TypeError ? "We couldn't check the code. Please check your internet connection." : err.message;
  } finally { btn.disabled = false; }
}
document.getElementById('voucherInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); applyVoucher(); } });

async function submitBooking() {
  const payBtn = document.getElementById('payBtn');
  const errorEl = document.getElementById('bookingError');
  errorEl.textContent = '';
  payBtn.disabled = true;
  payBtn.textContent = 'Please wait…';
  try {
    const res = await fetch('/api/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serviceType: selectedService,
        ...intakeData,
        slotStart: selectedSlot ? selectedSlot.start : '',
        slotEnd: selectedSlot ? selectedSlot.end : '',
        voucherCode: appliedVoucher ? appliedVoucher.code : '',
        campaign: bookingCampaignTags(),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 409 && selectedSlot) {
      // Someone else took that time while the details were being filled in: back to the times (details are kept).
      selectedSlot = null;
      payBtn.disabled = false;
      goToStep(3);
      const c = document.getElementById('slotContainer');
      const note = document.createElement('div');
      note.className = 'notice';
      note.setAttribute('role', 'alert');
      note.innerHTML = '<strong>Sorry — that time was just taken.</strong>Please choose another time. Your details are saved.';
      c.parentNode.insertBefore(note, c);
      setTimeout(() => note.remove(), 15000);
      return;
    }
    if (!res.ok) {
      // e.g. the voucher was switched off or used up since it was applied — show the price without it.
      if (appliedVoucher && /voucher/i.test(data.error || '')) { appliedVoucher = null; renderTotal(); }
      throw new Error(data.error || 'Something went wrong on our side. Please try again in a moment.');
    }

    const photoInput = document.getElementById('photoInput');
    if (photoInput.files.length) {
      const formData = new FormData();
      Array.from(photoInput.files).forEach((f) => formData.append('photos', f));
      // The booking already exists at this point, so a photo problem must not stop the patient reaching payment;
      // they can still send the photo to their GP from the booking page's messages.
      try {
        await fetch(`/api/bookings/${data.bookingId}/attachments?token=${data.patientToken}`, {
          method: 'POST',
          body: formData,
        });
      } catch (photoErr) { /* carry on to payment */ }
    }

    if (typeof window.gp4uTrack === 'function') window.gp4uTrack('online_booking_checkout'); // no service or price sent
    window.location.href = data.checkoutUrl;
  } catch (err) {
    // Server messages are already patient-friendly; anything else (offline, timeout) gets a plain one.
    errorEl.textContent = err instanceof TypeError
      ? "We couldn't reach our booking system. Please check your internet connection and try again."
      : err.message;
    payBtn.disabled = false;
    renderTotal();
  }
}

if (qs('cancelled')) document.getElementById('cancelledNotice').style.display = 'block';

// If the patient is already logged in, the header should reflect that (not "Patient Login" as
// if they'd been logged out) and their known details should be pre-filled so they don't have to
// retype everything for a repeat booking.
fetch('/api/patient/me').then((r) => r.json()).then((me) => {
  if (!me.loggedIn) return;
  // (The header's "Patient login" / "My account" link swap is handled by the shared nav-toggle.js.)
  const form = document.getElementById('intakeForm');
  if (me.name) form.patientName.value = me.name;
  if (me.dob) form.patientDob.value = me.dob;
  if (me.phone) form.patientPhone.value = me.phone;
  if (me.email) form.patientEmail.value = me.email;
  if (me.address) form.patientAddress.value = me.address;
});

fetch('/api/services').then((r) => { if (!r.ok) throw new Error('services'); return r.json(); }).then((services) => {
  SERVICES = services;
  const grid = document.getElementById('serviceChoices');
  if (grid) grid.removeAttribute('aria-busy');
  renderServiceChoices();
  const preselect = qs('service');
  if (preselect && SERVICES[preselect]) chooseService(preselect);
}).catch(() => {
  const grid = document.getElementById('serviceChoices');
  if (grid) {
    grid.removeAttribute('aria-busy');
    grid.innerHTML = '<div class="notice" style="grid-column:1/-1;"><strong>We couldn\'t load our services just now.</strong>Please refresh the page, or <a href="/contact/">contact us</a> and we\'ll help you book.</div>';
  }
});

// Pharmacy search (Irish pharmacies from the PSI register) on the pharmacy box.
if (window.PharmacySearch) window.PharmacySearch.attach(document.getElementById('pharmacyInput'), document.getElementById('pharmacyIdInput'));
// The patient's regular GP (optional), from the GP directory; the "send a summary to my GP" tick shows once one is named.
(function () {
  const gpInput = document.getElementById('gpInput');
  if (!gpInput) return;
  const showConsent = () => { document.getElementById('gpConsentLine').hidden = gpInput.value.trim().length < 3; };
  if (window.PharmacySearch) {
    window.PharmacySearch.attach(gpInput, document.getElementById('gpIdInput'), {
      endpoint: '/api/gps/search',
      notFound: (q) => `“${q}” isn't in our list yet — just type your GP's name or practice and town.`,
      foot: 'Not listed? Keep typing the practice name and town.',
      onPick: showConsent,
    });
  }
  gpInput.addEventListener('input', showConsent);
  gpInput.addEventListener('change', showConsent);
})();
// Clear the pharmacy message as soon as the patient picks one, types again or ticks "not in the list".
['pharmacyInput', 'pharmacyNotListed'].forEach((id) => { const el = document.getElementById(id); if (el) ['input', 'change'].forEach((ev) => el.addEventListener(ev, () => document.getElementById('pharmacyInput').setCustomValidity(''))); });

// The advert or post this visit came from (utm_* tags in the booking page's address), counted in Admin → Analytics.
function bookingCampaignTags() {
  const q = new URLSearchParams(location.search);
  const out = {};
  ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'].forEach((k) => {
    const v = (q.get(k) || '').toLowerCase().slice(0, 60);
    if (/^[a-z0-9_.-]+$/.test(v)) out[k.slice(4)] = v;
  });
  return out;
}

// Visitors who came from an advert or a social post are here for online care: don't point them away to the walk-in clinic.
(function () {
  const q = new URLSearchParams(location.search);
  const fromAd = ['utm_source', 'gclid', 'fbclid'].some((k) => q.get(k));
  const offer = document.getElementById('walkInOffer');
  if (fromAd && offer) offer.hidden = true;
})();
