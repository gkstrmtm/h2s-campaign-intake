function uuid() {
  if (crypto && crypto.randomUUID) return crypto.randomUUID();
  // Fallback
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function normalizePhoneUS(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (String(raw || '').trim().startsWith('+') && digits.length >= 11) return `+${digits}`;
  return null;
}

function formatPhoneUS(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  const d = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  if (d.length !== 10) return raw;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

function getQueryParams() {
  const u = new URL(window.location.href);
  return u.searchParams;
}

function getUtmSnapshot() {
  const u = new URL(window.location.href);
  const sp = u.searchParams;
  return {
    utm_source: sp.get('utm_source'),
    utm_medium: sp.get('utm_medium'),
    utm_campaign: sp.get('utm_campaign'),
    utm_content: sp.get('utm_content'),
    utm_term: sp.get('utm_term'),
    landing_path: window.location.pathname,
    referrer: document.referrer || null
  };
}

function readJson(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}

function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
}

function getBasePath() {
  // Support being hosted at the domain root OR under a subpath like /guide.
  // If the marketing site proxies this app under /guide, we need API calls to hit /guide/api/*.
  const p = String(window.location.pathname || '/');
  if (p === '/guide' || p.startsWith('/guide/')) return '/guide';
  return '';
}

function withBase(path) {
  const base = getBasePath();
  if (!base) return path;
  if (!path.startsWith('/')) return base + '/' + path;
  return base + path;
}

async function reconcileLead(token) {
  const r = await fetch(withBase(`/api/leads?token=${encodeURIComponent(token)}`), { method: 'GET' });
  if (!r.ok) return null;
  const j = await r.json();
  return j?.lead || null;
}

function show(el, yes) {
  if (!el) return;
  el.classList.toggle('hidden', !yes);
}

function isNonEmpty(value) {
  return String(value || '').trim().length > 0;
}

function isValidEmail(value) {
  const v = String(value || '').trim();
  if (!v) return false;
  const at = v.indexOf('@');
  return at > 0 && at === v.lastIndexOf('@') && v.slice(at + 1).includes('.');
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function initHeroRotator() {
  const el = document.getElementById('heroRotate');
  if (!el) return;

  const phrases = [
    'clean TV setup',
    'better guest experience',
    'real security coverage',
    'kids\u2019 safety + peace',
    'video evidence when it matters'
  ];

  const prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let idx = 0;
  el.textContent = phrases[idx];

  // Clamp layout: reserve the max rendered width so text swaps don't shift.
  try {
    const probe = document.createElement('span');
    probe.className = el.className;
    probe.style.position = 'absolute';
    probe.style.visibility = 'hidden';
    probe.style.whiteSpace = 'nowrap';
    probe.style.pointerEvents = 'none';
    probe.style.left = '-9999px';
    probe.style.top = '0';
    document.body.appendChild(probe);

    let maxW = 0;
    for (const p of phrases) {
      probe.textContent = p;
      const w = probe.getBoundingClientRect().width;
      if (w > maxW) maxW = w;
    }

    probe.remove();
    if (maxW > 0) {
      el.style.setProperty('--heroRotateWidth', `${Math.ceil(maxW)}px`);
    }
  } catch {}

  // Keep it subtle: rotate slowly; no animation if reduced motion.
  window.setInterval(() => {
    idx = (idx + 1) % phrases.length;
    if (prefersReduced) {
      el.textContent = phrases[idx];
      return;
    }

    el.classList.add('isFading');
    window.setTimeout(() => {
      el.textContent = phrases[idx];
      el.classList.remove('isFading');
    }, 180);
  }, 2600);
}

function enhanceSelect(selectEl) {
  if (!selectEl) return null;
  if (selectEl.dataset.enhanced === '1') return null;

  const isMultiple = !!selectEl.multiple;

  const parent = selectEl.parentElement;
  if (!parent) return null;

  // Wrap for positioning
  let wrap = parent;
  if (!wrap.classList.contains('selectWrap')) {
    wrap = document.createElement('div');
    wrap.className = 'selectWrap';
    parent.insertBefore(wrap, selectEl);
    wrap.appendChild(selectEl);
  }
  wrap.classList.add('isEnhanced');

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'selectButton isPlaceholder';
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');

  const menu = document.createElement('div');
  menu.className = 'selectMenu hidden';
  menu.setAttribute('role', 'listbox');

  const menuId = `${selectEl.id || 'select'}_menu_${Math.random().toString(16).slice(2)}`;
  menu.id = menuId;
  button.setAttribute('aria-controls', menuId);

  function getDisplayText() {
    const selected = Array.from(selectEl.selectedOptions || []).filter(o => !!o.value);
    if (!selected.length) return isMultiple ? 'Select one or more' : 'Select one';
    if (!isMultiple) return selected[0].textContent || 'Select one';
    const labels = selected.map(o => (o.textContent || o.value).trim()).filter(Boolean);
    return labels.length ? labels.join(', ') : 'Select one or more';
  }

  function syncFromSelect() {
    const selectedValues = new Set(
      Array.from(selectEl.selectedOptions || []).map(o => String(o.value || '')).filter(Boolean)
    );
    const hasValue = selectedValues.size > 0;
    button.textContent = getDisplayText();
    button.classList.toggle('isPlaceholder', !hasValue);

    const options = menu.querySelectorAll('[role="option"]');
    options.forEach((el) => {
      const v = el.getAttribute('data-value') || '';
      el.setAttribute('aria-selected', selectedValues.has(v) ? 'true' : 'false');
    });
  }

  function closeMenu({ focusButton = true } = {}) {
    menu.classList.add('hidden');
    button.setAttribute('aria-expanded', 'false');
    if (focusButton) button.focus();
  }

  function openMenu() {
    menu.classList.remove('hidden');
    button.setAttribute('aria-expanded', 'true');
    // Focus selected option (or first real option)
    const selected = menu.querySelector('[aria-selected="true"]');
    const first = menu.querySelector('[role="option"]');
    (selected || first)?.focus();
  }

  function toggleMenu() {
    const isOpen = !menu.classList.contains('hidden');
    if (isOpen) closeMenu({ focusButton: true });
    else openMenu();
  }

  // Build menu options from native select
  const opts = Array.from(selectEl.options || []).filter(o => !o.disabled);
  opts.forEach((opt) => {
    // Skip placeholder option from the custom menu, but keep it in native select for validation.
    if (!opt.value) return;

    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'selectOption';
    item.setAttribute('role', 'option');
    item.setAttribute('tabindex', '-1');
    item.setAttribute('data-value', opt.value);
    item.textContent = opt.textContent || opt.value;

    item.addEventListener('click', () => {
      if (isMultiple) {
        // Toggle selection without closing the menu.
        opt.selected = !opt.selected;
        selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        syncFromSelect();
        item.focus();
      } else {
        selectEl.value = opt.value;
        selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        syncFromSelect();
        closeMenu({ focusButton: true });
      }
    });

    item.addEventListener('keydown', (e) => {
      const items = Array.from(menu.querySelectorAll('[role="option"]'));
      const idx = items.indexOf(item);
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMenu({ focusButton: true });
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const next = items[Math.min(items.length - 1, idx + 1)];
        next?.focus();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prev = items[Math.max(0, idx - 1)];
        prev?.focus();
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        item.click();
      }
    });

    menu.appendChild(item);
  });

  button.addEventListener('click', toggleMenu);
  button.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openMenu();
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      closeMenu({ focusButton: true });
    }
  });

  selectEl.addEventListener('change', syncFromSelect);

  // Click outside closes
  document.addEventListener('click', (e) => {
    if (menu.classList.contains('hidden')) return;
    const t = e.target;
    if (!(t instanceof Node)) return;
    if (wrap.contains(t)) return;
    closeMenu({ focusButton: false });
  });

  // Mount
  wrap.appendChild(button);
  wrap.appendChild(menu);
  selectEl.dataset.enhanced = '1';
  syncFromSelect();
  return { button, menu, wrap };
}

async function init() {
  initHeroRotator();

  const basePath = getBasePath();
  const guideViewPath = withBase('/view');

  const existing = readJson('h2s_lead');
  const savedToken = existing?.resume_token || null;

  const formWrap = document.getElementById('formWrap');
  const successWrap = document.getElementById('successWrap');
  const resumeLink = document.getElementById('resumeLink');

  // Persist UTMs once
  const utmKey = 'h2s_utms';
  const currentUtm = getUtmSnapshot();
  const prior = readJson(utmKey);
  if (!prior || (!prior.utm_source && currentUtm.utm_source)) writeJson(utmKey, currentUtm);

  if (savedToken) {
    try {
      const lead = await reconcileLead(savedToken);
      if (lead) {
        show(formWrap, false);
        show(successWrap, true);
        resumeLink.href = withBase(`/resume?token=${encodeURIComponent(savedToken)}`);
        return;
      }
    } catch {}
  }

  show(formWrap, true);
  show(successWrap, false);

  const form = document.getElementById('leadForm');
  const submitBtn = document.getElementById('submitBtn');
  const err = document.getElementById('error');
  const phoneInput = document.getElementById('phone');
  const firstNameInput = document.getElementById('first_name');
  const emailInput = document.getElementById('email');
  const intentSelect = document.getElementById('intent');
  const progressBar = document.getElementById('progressBar');
  const progressNote = document.getElementById('progressNote');

  // Replace native open-menu UI with a controlled listbox (fixes iOS dropdown contrast issues)
  enhanceSelect(intentSelect);

  // If opened via file:// (VS Code preview), styling works but API calls won't.
  if (window.location.protocol === 'file:') {
    err.textContent = 'Preview mode: this form needs a server running (API calls require http://).';
  } else {
    // Preflight API so a missing local server shows up immediately.
    try {
      const r = await fetch(withBase('/api/health'), { method: 'GET' });
      if (!r.ok) {
        err.textContent = `API not reachable from ${window.location.origin} (HTTP ${r.status}). Use the app dev server URL (usually http://127.0.0.1:3002/).`;
      }
    } catch {
      err.textContent = `API not reachable from ${window.location.origin}. Use the app dev server URL (usually http://127.0.0.1:3002/).`;
    }
  }

  if (phoneInput) {
    phoneInput.addEventListener('blur', () => {
      phoneInput.value = formatPhoneUS(phoneInput.value);
    });
  }

  function updateProgress() {
    const firstOk = isNonEmpty(firstNameInput?.value);
    const intentOk = (Array.from(intentSelect?.selectedOptions || []).filter(o => !!String(o.value || '').trim()).length > 0);
    const phoneOk = !!normalizePhoneUS(phoneInput?.value);
    const emailOk = isValidEmail(emailInput?.value);

    const done = [firstOk, intentOk, phoneOk, emailOk].filter(Boolean).length;
    const pct = clamp(Math.round((done / 4) * 100), 20, 100);

    if (progressBar) progressBar.style.width = `${pct}%`;

    if (progressNote) {
      if (done <= 1) progressNote.textContent = 'Quick check. This takes about 60 seconds.';
      else if (done === 2) progressNote.textContent = 'Nice. You’re halfway there.';
      else if (done === 3) progressNote.textContent = 'Almost done. Last field.';
      else progressNote.textContent = 'Ready. Tap “Get instant access”.';
    }
  }

  [firstNameInput, intentSelect, phoneInput, emailInput].forEach((el) => {
    if (!el) return;
    el.addEventListener('input', updateProgress);
    el.addEventListener('change', updateProgress);
  });
  updateProgress();

  // Gentle focus flow (no forced steps): reduce perceived effort.
  if (intentSelect && phoneInput) {
    intentSelect.addEventListener('change', () => {
      setTimeout(() => phoneInput.focus(), 50);
    });
  }

  if (phoneInput && emailInput) {
    phoneInput.addEventListener('input', () => {
      if (normalizePhoneUS(phoneInput.value)) {
        // Only advance if email is still empty (avoid annoying jumps)
        if (!isNonEmpty(emailInput.value)) {
          setTimeout(() => emailInput.focus(), 50);
        }
      }
    });
  }

  const clientIdKey = 'h2s_client_id';
  let clientId = localStorage.getItem(clientIdKey);
  if (!clientId) {
    clientId = uuid();
    localStorage.setItem(clientIdKey, clientId);
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';

    if (window.location.protocol === 'file:') {
      err.textContent = 'Run a local server to submit (API endpoints require http://).';
      return;
    }

    const fd = new FormData(form);
    const intents = fd.getAll('intent').map(v => String(v || '').trim()).filter(Boolean);
    if (!intents.length) {
      err.textContent = 'Select what you’re working on.';
      return;
    }

    const payload = {
      first_name: String(fd.get('first_name') || '').trim(),
      email: String(fd.get('email') || '').trim(),
      phone: normalizePhoneUS(fd.get('phone')),
      zip: String(fd.get('zip') || '').trim() || null,
      // Back-compat: keep a single primary intent for the backend.
      intent: intents[0],
      intents,
      marketing_opt_in: fd.get('marketing_opt_in') === 'on',

      // Operational trigger context (canonical)
      source: 'website',
      intake_form: 'lead-intake-v1',

      company: String(fd.get('company') || '').trim(),
      client_id: clientId,
      ...readJson(utmKey),
      funnel_state_json: {
        // When proxied under /guide on shop.home2smart.com, the canonical view becomes /guide/view.
        redirect_url: guideViewPath,
        intents
      }
    };

    if (!payload.phone) {
      err.textContent = 'Enter a valid US phone number.';
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Saving…';

    try {
      const r = await fetch(withBase('/api/leads'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      let j = null;
      let rawText = '';
      try {
        j = await r.json();
      } catch {
        try { rawText = await r.text(); } catch {}
      }

      if (!r.ok || !j?.ok) {
        const serverMsg = j?.error ? String(j.error) : '';
        // Avoid dumping full HTML into the UI; keep it short and useful.
        const is404 = r.status === 404;
        const fallback = is404
          ? 'API endpoint not found (HTTP 404). If you’re running locally, start `npm run dev` (or `vercel dev`) and refresh.'
          : `Request failed (HTTP ${r.status}). Please try again.`;
        err.textContent = serverMsg || fallback;
        if (!serverMsg && rawText) {
          console.warn('[leadForm] Non-JSON error response:', rawText.slice(0, 500));
        }
        return;
      }

      writeJson('h2s_lead', {
        lead_id: j.lead_id,
        resume_token: j.resume_token,
        first_name: payload.first_name,
        phone: payload.phone,
        email: payload.email,
        intent: payload.intent,
        saved_at: new Date().toISOString()
      });

      show(formWrap, false);
      show(successWrap, true);
      let resumeHref = j.resume_url || withBase(`/resume?token=${encodeURIComponent(j.resume_token)}`);
      // Local dev safety: our server is plain HTTP, so an https://localhost link will fail.
      if (
        typeof resumeHref === 'string' &&
        (resumeHref.startsWith('https://127.0.0.1:') || resumeHref.startsWith('https://localhost:'))
      ) {
        resumeHref = resumeHref.replace(/^https:\/\//, 'http://');
      }
      resumeLink.href = resumeHref;
    } catch (e2) {
      err.textContent = 'Network error. Please try again.';
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Get the guide';
    }
  });
}

init();
