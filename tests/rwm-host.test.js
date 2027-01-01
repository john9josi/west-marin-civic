import { describe, it, expect } from 'vitest';
import { SELF } from 'cloudflare:test';

describe('renaissancewestmarin.com host routing', () => {
  it('maps / on RWM host to renaissance assets path logic via download redirect home', async () => {
    const res = await SELF.fetch('https://renaissancewestmarin.com/report-1.html', {
      redirect: 'manual',
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('https://renaissancewestmarin.com/#download');
  });

  it('gates /downloads on RWM host', async () => {
    const res = await SELF.fetch(
      'https://renaissancewestmarin.com/downloads/we-are-west-marin.docx',
      { redirect: 'manual' }
    );
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('https://renaissancewestmarin.com/#download');

    const spanish = await SELF.fetch(
      'https://renaissancewestmarin.com/downloads/contribuyendo-vitalidad-y-resiliencia.docx',
      { redirect: 'manual' }
    );
    expect(spanish.status).toBe(302);
    expect(spanish.headers.get('Location')).toBe('https://renaissancewestmarin.com/#download');
  });

  it('form signup redirect stays on RWM host root', async () => {
    const body = new URLSearchParams({
      email: 'rwm-host@example.com',
      source: 'renaissance-download',
    });
    const res = await SELF.fetch('https://renaissancewestmarin.com/api/renaissance/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      redirect: 'manual',
    });
    expect(res.status).toBe(303);
    expect(res.headers.get('Location')).toBe(
      'https://renaissancewestmarin.com/?signedup=1#download'
    );
    expect(res.headers.get('Set-Cookie') || '').toContain('Domain=.renaissancewestmarin.com');
  });

  it('www redirects to apex', async () => {
    const res = await SELF.fetch('https://www.renaissancewestmarin.com/', {
      redirect: 'manual',
    });
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('https://renaissancewestmarin.com/');
  });

  it('does not expose civic /status on RWM host', async () => {
    const res = await SELF.fetch('https://renaissancewestmarin.com/status');
    expect(res.status).toBe(404);
  });

  it('does not expose civic /api/511 on RWM host', async () => {
    const res = await SELF.fetch('https://renaissancewestmarin.com/api/511');
    expect(res.status).toBe(404);
  });
});
