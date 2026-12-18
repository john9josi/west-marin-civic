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

  const initGallery = (root) => {
    const slides = Array.from(root.querySelectorAll('[data-gallery-slide]'));
    if (slides.length < 2) return;

    const dotsWrap = root.querySelector('[data-gallery-dots]');
    const prevBtn = root.querySelector('[data-gallery-prev]');
    const nextBtn = root.querySelector('[data-gallery-next]');
    const credit = root.querySelector('[data-gallery-credit]');
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const intervalMs = Number(root.dataset.interval || 5500);
    let index = Math.max(0, slides.findIndex((slide) => slide.classList.contains('is-active')));
    let timer = null;

    const dots = slides.map((_, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gallery-dot';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-label', `Show photo ${i + 1}`);
      btn.addEventListener('click', () => goTo(i, true));
      dotsWrap?.appendChild(btn);
      return btn;
    });

    const render = () => {
      slides.forEach((slide, i) => {
        const active = i === index;
        slide.classList.toggle('is-active', active);
        slide.setAttribute('aria-hidden', active ? 'false' : 'true');
      });
      dots.forEach((dot, i) => {
        dot.setAttribute('aria-selected', i === index ? 'true' : 'false');
      });
      if (credit) {
        const activeImg = slides[index]?.querySelector('img[data-credit]');
        if (activeImg?.dataset.credit) credit.textContent = activeImg.dataset.credit;
      }
    };

    const goTo = (next, userDriven = false) => {
      index = (next + slides.length) % slides.length;
      render();
      if (userDriven) restart();
    };

    const next = (userDriven = false) => goTo(index + 1, userDriven);
    const prev = (userDriven = false) => goTo(index - 1, userDriven);

    const stop = () => {
      if (timer) {
        window.clearInterval(timer);
        timer = null;
      }
    };

    const start = () => {
      if (reduceMotion || intervalMs <= 0) return;
      stop();
      timer = window.setInterval(() => next(false), intervalMs);
    };

    const restart = () => {
      stop();
      start();
    };

    prevBtn?.addEventListener('click', () => prev(true));
    nextBtn?.addEventListener('click', () => next(true));
    root.addEventListener('mouseenter', stop);
    root.addEventListener('mouseleave', start);
    root.addEventListener('focusin', stop);
    root.addEventListener('focusout', (event) => {
      if (!root.contains(event.relatedTarget)) start();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stop();
      else start();
    });

    render();
    start();
  };

  document.querySelectorAll('[data-gallery]').forEach(initGallery);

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
        submit.textContent = 'Get the downloads';
      }
    }
  });
})();
