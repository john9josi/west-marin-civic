(() => {
  const tocLinks = Array.from(document.querySelectorAll('.toc-list a[href^="#"]'));
  if (tocLinks.length && 'IntersectionObserver' in window) {
    const sections = tocLinks
      .map((link) => document.getElementById(link.getAttribute('href').slice(1)))
      .filter(Boolean);

    const setCurrent = (id) => {
      tocLinks.forEach((link) => {
        const active = link.getAttribute('href') === `#${id}`;
        if (active) link.setAttribute('aria-current', 'true');
        else link.removeAttribute('aria-current');
      });
    };

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (visible[0]?.target?.id) setCurrent(visible[0].target.id);
      },
      { rootMargin: '-20% 0px -65% 0px', threshold: [0, 0.25, 0.5, 1] }
    );
    sections.forEach((section) => observer.observe(section));
  }

  const form = document.getElementById('signup-form');
  if (!form) return;

  const status = document.getElementById('signup-status');
  const panel = document.getElementById('download-panel');
  const esNote = document.getElementById('es-note');
  const submit = document.getElementById('signup-submit');

  const showDownloads = (message) => {
    if (status) status.textContent = message || '';
    if (panel) panel.hidden = false;
    if (esNote) esNote.hidden = true;
    form.hidden = true;
  };

  const params = new URLSearchParams(window.location.search);
  if (params.get('signedup') === '1') {
    showDownloads('Thanks — your downloads are ready.');
  } else if (params.get('error') === 'email') {
    if (status) status.textContent = 'Please enter a valid email address.';
  } else if (params.get('error') === 'save') {
    if (status) status.textContent = 'Could not save signup. Please try again.';
  }

  // If the download cookie already exists, the unlock endpoint confirms it.
  fetch('/api/renaissance/download-access', { credentials: 'same-origin' })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      if (data?.ok) showDownloads('Welcome back — your downloads are unlocked.');
    })
    .catch(() => {});

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = (document.getElementById('signup-email')?.value || '').trim();
    const name = (document.getElementById('signup-name')?.value || '').trim();
    if (!email || !email.includes('@')) {
      if (status) status.textContent = 'Please enter a valid email address.';
      return;
    }

    if (submit) {
      submit.disabled = true;
      submit.textContent = 'Sending…';
    }
    if (status) status.textContent = '';

    try {
      const res = await fetch('/api/renaissance/signup', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, name, source: 'renaissance-download' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Signup failed. Please try again.');
      }
      showDownloads('Thanks — your downloads are ready.');
      panel?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (err) {
      if (status) status.textContent = err.message || 'Something went wrong.';
      if (submit) {
        submit.disabled = false;
        submit.textContent = 'Receive the reports';
      }
    }
  });
})();
