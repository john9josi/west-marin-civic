import { describe, it, expect } from 'vitest';
import { SELF, env } from 'cloudflare:test';

describe('renaissance signup + download gate', () => {
  it('rejects invalid email', async () => {
    const res = await SELF.fetch('https://example.com/api/renaissance/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email' }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/valid email/i);
  });

  it('accepts signup, sets cookies, and unlocks downloads', async () => {
    const res = await SELF.fetch('https://example.com/api/renaissance/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'neighbor@example.com', name: 'Neighbor' }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    const setCookie = res.headers.get('Set-Cookie') || '';
    expect(setCookie).toContain('rwm_dl=');
    const cookieHeader = setCookie.split(';')[0].trim();
    expect(cookieHeader.startsWith('rwm_dl=')).toBe(true);

    const access = await SELF.fetch('https://example.com/api/renaissance/download-access', {
      headers: { Cookie: cookieHeader },
    });
    expect(access.status).toBe(200);
    expect(await access.json()).toEqual({ ok: true });

    // Without cookie, downloads redirect to the signup section
    const blocked = await SELF.fetch('https://example.com/renaissance/downloads/we-are-west-marin.docx', {
      redirect: 'manual',
    });
    expect(blocked.status).toBe(302);
    expect(blocked.headers.get('Location')).toContain('/renaissance/#download');

    const blockedEs = await SELF.fetch('https://example.com/renaissance/downloads/somos-west-marin.docx', {
      redirect: 'manual',
    });
    expect(blockedEs.status).toBe(302);
    expect(blockedEs.headers.get('Location')).toContain('/renaissance/#download');
  });

  it('download-access is 401 without cookie', async () => {
    const res = await SELF.fetch('https://example.com/api/renaissance/download-access');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false });
  });

  it('HTML report paths redirect to download signup', async () => {
    const res = await SELF.fetch('https://example.com/renaissance/report-1.html', {
      redirect: 'manual',
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toContain('/renaissance/#download');
  });

  it('stores signup in KV when bound', async () => {
    const res = await SELF.fetch('https://example.com/api/renaissance/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'kv-user@example.com' }),
    });
    expect(res.status).toBe(200);
    if (env.RWM_SIGNUPS) {
      const stored = await env.RWM_SIGNUPS.get('signup:kv-user@example.com');
      expect(stored).toBeTruthy();
      expect(JSON.parse(stored).email).toBe('kv-user@example.com');
    }
  });

  it('accepts HTML form POST signup without JavaScript', async () => {
    const body = new URLSearchParams({
      email: 'form-user@example.com',
      name: 'Form User',
      source: 'renaissance-download',
    });
    const res = await SELF.fetch('https://example.com/api/renaissance/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      redirect: 'manual',
    });
    expect(res.status).toBe(303);
    expect(res.headers.get('Location')).toContain('/renaissance/?signedup=1#download');
    expect(res.headers.get('Set-Cookie') || '').toContain('rwm_dl=');
  });
});
