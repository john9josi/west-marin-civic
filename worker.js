'use strict';

import { parse511Roads, fetchWithTimeout } from './src/lib.js';

const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

// CSP covering all external origins used by the app (GA, CF beacon, NWS, ArcGIS, PGE)
const CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://static.cloudflareinsights.com https://www.google-analytics.com",
  "connect-src 'self' https://api.weather.gov https://services3.arcgis.com https://ags.pge.esriemcs.com https://www.google-analytics.com https://analytics.google.com https://region1.google-analytics.com https://cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "img-src 'self' data:",
  "font-src 'self' https://fonts.gstatic.com data:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

const AUTH_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>WMC Dev — Password Required</title>
<style>
  body { font-family: -apple-system, sans-serif; background: #F4F2EE; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
  form { background: #fff; padding: 32px; border-radius: 12px; box-shadow: 0 2px 12px rgba(0,0,0,.08); width: 280px; }
  h1 { font-size: 16px; font-weight: 600; margin-bottom: 4px; }
  p { font-size: 13px; color: #666; margin-bottom: 20px; }
  input { width: 100%; padding: 10px 12px; border: 1px solid #ddd; border-radius: 8px; font-size: 15px; box-sizing: border-box; margin-bottom: 12px; }
  button { width: 100%; padding: 10px; background: #1a1a1a; color: #fff; border: none; border-radius: 8px; font-size: 15px; cursor: pointer; }
  .err { color: #B91C1C; font-size: 13px; margin-bottom: 12px; display: none; }
</style>
</head>
<body>
<form method="POST" action="/__auth">
  <h1>WMC Staging</h1>
  <p>Password required</p>
  <div class="err" id="err">Incorrect password</div>
  <input type="password" name="pwd" placeholder="Password" autofocus>
  <button type="submit">Enter</button>
</form>
</body>
</html>`;

function getCookie(request, name) {
  const cookie = request.headers.get('Cookie') || '';
  const match = cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'));
  return match ? match[1] : null;
}

function jsonResponse(body, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { ...init, headers });
}

function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

function toHex(buf) {
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

// Returns hex-encoded SHA-256 of 'wmc:<password>' so the raw password never appears in a cookie
async function tokenFor(password) {
  const data = new TextEncoder().encode('wmc:' + password);
  const buf = await crypto.subtle.digest('SHA-256', data);
  return toHex(buf);
}

async function signupSecret(env) {
  return env.RWM_SIGNUP_SECRET || env.NOTIFY_SECRET || env.KEY_511 || 'rwm-dev-signup';
}

async function downloadTokenFor(email, env) {
  const secret = await signupSecret(env);
  const data = new TextEncoder().encode(`rwm-dl:${email.toLowerCase()}:${secret}`);
  return toHex(await crypto.subtle.digest('SHA-256', data));
}

async function hasDownloadAccess(request, env) {
  const raw = getCookie(request, 'rwm_dl');
  if (!raw) return false;
  const sep = raw.indexOf('.');
  if (sep <= 0) return false;
  const token = raw.slice(0, sep);
  let email;
  try {
    email = decodeURIComponent(raw.slice(sep + 1));
  } catch {
    return false;
  }
  if (!isValidEmail(email)) return false;
  const expected = await downloadTokenFor(email, env);
  return token === expected;
}

const RWM_HOSTS = new Set([
  'renaissancewestmarin.com',
  'www.renaissancewestmarin.com',
]);

function isRenaissanceHost(hostname) {
  return RWM_HOSTS.has(hostname);
}

/** Public site root for Renaissance pages on this host. */
function renaissanceHome(hostname) {
  return isRenaissanceHost(hostname) ? '/' : '/renaissance/';
}

/**
 * Map a public URL path to the on-disk /renaissance/... asset path.
 * On renaissancewestmarin.com, "/" serves renaissance/index.html.
 */
function toRenaissanceAssetPath(hostname, pathname) {
  if (!isRenaissanceHost(hostname)) return pathname;
  if (pathname.startsWith('/api/')) return pathname;
  if (pathname === '/' || pathname === '') return '/renaissance/';
  if (pathname.startsWith('/renaissance/') || pathname === '/renaissance') return pathname;
  return '/renaissance' + pathname;
}

function slackSafe(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function recordSignup(env, record) {
  if (env.RWM_SIGNUPS) {
    const key = `signup:${record.email.toLowerCase()}`;
    await env.RWM_SIGNUPS.put(key, JSON.stringify(record));
    return 'kv';
  }

  // Fallback: private Slack channel notification (no public email log).
  if (env.SLACK_WEBHOOK) {
    const nameBit = record.name ? ` (${slackSafe(record.name)})` : '';
    const slackRes = await fetch(env.SLACK_WEBHOOK, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: `Renaissance West Marin signup: ${slackSafe(record.email)}${nameBit}`,
        username: 'RWM Signups',
        icon_emoji: ':envelope:',
      }),
    });
    if (!slackRes.ok) {
      throw new Error('Slack webhook failed: ' + slackRes.status);
    }
    return 'slack';
  }

  // In tests / local miniflare with KV bound, we never reach here.
  // Without KV or Slack there is nowhere durable to store the email.
  throw new Error('No signup store configured (RWM_SIGNUPS or SLACK_WEBHOOK)');
}

function setDownloadCookie(res, email, token, hostname) {
  const cookieVal = `${token}.${encodeURIComponent(email)}`;
  const domain =
    isRenaissanceHost(hostname) ? '; Domain=.renaissancewestmarin.com' : '';
  res.headers.set(
    'Set-Cookie',
    `rwm_dl=${cookieVal}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${domain}`
  );
}

async function handleRenaissanceSignup(request, env) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS });
  }
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, { status: 405, headers: CORS });
  }

  const reqUrl = new URL(request.url);
  const home = renaissanceHome(reqUrl.hostname);
  const downloadUrl = (query) => {
    const u = new URL(home, request.url);
    if (query) u.search = query;
    u.hash = 'download';
    return u.toString();
  };

  const contentType = request.headers.get('Content-Type') || '';
  let email = '';
  let name = '';
  let source = 'renaissance';
  const wantsHtml = contentType.includes('application/x-www-form-urlencoded')
    || contentType.includes('multipart/form-data');

  if (wantsHtml) {
    const form = await request.formData();
    email = String(form.get('email') || '').trim().toLowerCase();
    name = String(form.get('name') || '').trim().slice(0, 120);
    source = String(form.get('source') || 'renaissance-download').trim().slice(0, 80);
  } else {
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: 'Invalid JSON' }, { status: 400, headers: CORS });
    }
    email = String(body.email || '').trim().toLowerCase();
    name = String(body.name || '').trim().slice(0, 120);
    source = String(body.source || 'renaissance').trim().slice(0, 80);
  }

  if (!isValidEmail(email)) {
    if (wantsHtml) {
      return Response.redirect(downloadUrl('error=email'), 303);
    }
    return jsonResponse({ error: 'Please enter a valid email address.' }, { status: 400, headers: CORS });
  }

  const record = {
    email,
    name: name || null,
    source,
    ts: new Date().toISOString(),
  };

  try {
    await recordSignup(env, record);
  } catch {
    if (wantsHtml) {
      return Response.redirect(downloadUrl('error=save'), 303);
    }
    return jsonResponse({ error: 'Could not save signup.' }, { status: 502, headers: CORS });
  }

  const token = await downloadTokenFor(email, env);
  if (wantsHtml) {
    const res = new Response(null, {
      status: 303,
      headers: { Location: downloadUrl('signedup=1') },
    });
    setDownloadCookie(res, email, token, reqUrl.hostname);
    return res;
  }

  const res = jsonResponse({ ok: true }, { status: 200, headers: CORS });
  setDownloadCookie(res, email, token, reqUrl.hostname);
  return res;
}

function withCSP(response) {
  const r = new Response(response.body, response);
  r.headers.set('Content-Security-Policy', CSP);
  return r;
}

function htmlResponse(body, init) {
  const r = new Response(body, init);
  r.headers.set('Content-Security-Policy', CSP);
  return r;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const onRwmHost = isRenaissanceHost(url.hostname);
    const assetPath = toRenaissanceAssetPath(url.hostname, url.pathname);
    const rwmHome = renaissanceHome(url.hostname);

    // Canonical host for Renaissance: apex only (shares download cookie Domain)
    if (url.hostname === 'www.renaissancewestmarin.com') {
      const dest = new URL(request.url);
      dest.hostname = 'renaissancewestmarin.com';
      return Response.redirect(dest.toString(), 301);
    }

    // Civic-only endpoints — not exposed on the Renaissance domain.
    if (onRwmHost && (
      url.pathname === '/status' ||
      url.pathname === '/api/511' ||
      url.pathname === '/slack-reply' ||
      url.pathname === '/notify' ||
      url.pathname === '/map' ||
      url.pathname === '/map.html' ||
      url.pathname === '/this-sprint.html'
    )) {
      return new Response('Not found', { status: 404 });
    }

    // Slack Events API: POST /slack-reply (before auth gate)
    // Receives thread replies from #gh-wmc and posts them as comments on issue #60
    if (url.pathname === '/slack-reply') {
      if (request.method !== 'POST') {
        return new Response('Method not allowed', { status: 405 });
      }

      const signingSecret = env.SLACK_SIGNING_SECRET;
      if (!signingSecret) {
        return new Response('SLACK_SIGNING_SECRET not configured', { status: 500 });
      }

      const rawBody = await request.text();

      // Verify Slack signature
      const timestamp = request.headers.get('X-Slack-Request-Timestamp') || '';
      const slackSig  = request.headers.get('X-Slack-Signature') || '';

      // Reject requests older than 5 minutes (replay attack prevention)
      if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) {
        return new Response('Request too old', { status: 403 });
      }

      const sigBase = `v0:${timestamp}:${rawBody}`;
      const key = await crypto.subtle.importKey(
        'raw', new TextEncoder().encode(signingSecret),
        { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
      );
      const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(sigBase));
      const computed = 'v0=' + Array.from(new Uint8Array(mac)).map(b => b.toString(16).padStart(2, '0')).join('');

      if (computed !== slackSig) {
        return new Response('Invalid signature', { status: 403 });
      }

      let payload;
      try {
        payload = JSON.parse(rawBody);
      } catch {
        return new Response('Invalid JSON', { status: 400 });
      }

      // Slack URL verification challenge (one-time during app setup)
      if (payload.type === 'url_verification') {
        return new Response(JSON.stringify({ challenge: payload.challenge }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const event = payload.event || {};


      // Only handle human messages — ignore bot messages and subtypes (joins, leaves, etc.)
      if (
        event.type !== 'message' ||
        event.subtype ||
        event.bot_id
      ) {
        return new Response('ok', { status: 200 });
      }

      const githubToken = env.GITHUB_TOKEN;
      if (!githubToken) {
        return new Response('GITHUB_TOKEN not configured', { status: 500 });
      }

      const commentBody = `💬 **Slack reply:**\n\n${event.text}`;

      await fetch('https://api.github.com/repos/john9josi/west-marin-civic/issues/60/comments', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${githubToken}`,
          'Content-Type': 'application/json',
          'User-Agent': 'wmc-worker',
        },
        body: JSON.stringify({ body: commentBody }),
      });

      return new Response('ok', { status: 200 });
    }

    // Slack notification proxy: POST /notify (before auth gate — uses its own secret)
    if (url.pathname === '/notify') {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: CORS });
      }
      if (request.method !== 'POST') {
        return new Response('Method not allowed', { status: 405 });
      }

      const secret = env.NOTIFY_SECRET;
      if (!secret) {
        return new Response('NOTIFY_SECRET not configured', { status: 500 });
      }

      let body;
      try {
        body = await request.json();
      } catch {
        return new Response('Invalid JSON', { status: 400 });
      }

      if (body.secret !== secret) {
        return new Response('Unauthorized', { status: 401 });
      }

      const webhookUrl = env.SLACK_WEBHOOK;
      if (!webhookUrl) {
        return new Response('SLACK_WEBHOOK not configured', { status: 500 });
      }

      const slackPayload = {
        text: body.text,
        username: body.username || 'WMC Agent',
        icon_emoji: body.icon_emoji || ':robot_face:',
      };

      const slackRes = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(slackPayload),
      });

      if (!slackRes.ok) {
        return new Response('Slack error: ' + slackRes.status, { status: 502 });
      }

      return new Response('ok', { status: 200 });
    }

    // Shareable plain-text status: GET /status
    // Returns a one-liner suitable for pasting into Signal/WhatsApp group chats.
    if (url.pathname === '/status' && request.method === 'GET') {
      const timeStr = new Date().toLocaleTimeString('en-US', {
        hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles', timeZoneName: 'short',
      });

      try {
        const FIRE_ALERT_EVENTS = ['Red Flag Warning', 'Fire Warning', 'Extreme Fire Danger'];
        const FIRE_WATCH_EVENTS = ['Fire Weather Watch'];

        const [rNWS, r511, rWFIGS] = await Promise.allSettled([
          fetchWithTimeout('https://api.weather.gov/alerts/active?zone=CAZ505', {
            headers: { 'User-Agent': 'westmarincivic.org (john@equanimity.is)' },
          }).then(r => r.ok ? r.json() : null),

          env.KEY_511
            ? fetchWithTimeout(`https://api.511.org/traffic/events?api_key=${env.KEY_511}&format=json`, {
                headers: { 'Accept-Encoding': 'identity' },
              }).then(r => r.ok ? r.json() : null)
            : Promise.resolve(null),

          fetchWithTimeout(
            'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/' +
            'WFIGS_Interagency_Incident_Points_Current/FeatureServer/0/query' +
            '?where=1%3D1&outFields=IncidentName%2CAcres%2CPercentContained%2CModifiedOnDateTime_dt' +
            '&geometry=-123.1%2C37.75%2C-122.5%2C38.4&geometryType=esriGeometryEnvelope' +
            '&inSR=4326&spatialRel=esriSpatialRelIntersects&returnGeometry=false&f=json'
          ).then(r => r.ok ? r.json() : null),
        ]);

        // NWS: determine alert level
        let nwsLevel = 'calm';
        let nwsEvent = null;
        if (rNWS.status === 'fulfilled' && rNWS.value) {
          const features = rNWS.value.features || [];
          for (const f of features) {
            if (FIRE_ALERT_EVENTS.includes(f.properties?.event)) {
              nwsLevel = 'alert';
              nwsEvent = f.properties.event;
              break;
            }
          }
          if (nwsLevel === 'calm') {
            for (const f of features) {
              if (FIRE_WATCH_EVENTS.includes(f.properties?.event)) {
                nwsLevel = 'watch';
                nwsEvent = f.properties.event;
                break;
              }
            }
          }
        }

        // WFIGS: any active fire in West Marin bbox
        let fire = null;
        if (rWFIGS.status === 'fulfilled' && rWFIGS.value) {
          const features = (rWFIGS.value.features || []).filter(f => f.attributes);
          if (features.length) {
            features.sort((a, b) =>
              (b.attributes.ModifiedOnDateTime_dt || 0) - (a.attributes.ModifiedOnDateTime_dt || 0)
            );
            const a = features[0].attributes;
            fire = {
              name:  a.IncidentName || 'Active fire',
              acres: a.Acres != null ? Math.round(a.Acres) : '?',
            };
          }
        }

        // 511: summarise Hwy 1 and other road closures
        let roadStatus = 'Hwy 1 open';
        if (r511.status === 'fulfilled' && r511.value) {
          const roads = parse511Roads(r511.value);
          const hwy1Closed  = roads['hwy1n']?.cls === 'r' || roads['hwy1s']?.cls === 'r';
          const hwy1Caution = roads['hwy1n']?.cls === 'a' || roads['hwy1s']?.cls === 'a';
          const otherClosed = Object.entries(roads).some(
            ([id, r]) => id !== 'hwy1n' && id !== 'hwy1s' && r.cls === 'r'
          );
          if (hwy1Closed)        roadStatus = 'Hwy 1 closed';
          else if (hwy1Caution)  roadStatus = 'Hwy 1: caution';
          else if (otherClosed)  roadStatus = 'Road closure reported';
        }

        // Build response line
        const level  = fire ? 'alert' : nwsLevel;
        const emoji  = level === 'alert' ? '🔴' : level === 'watch' ? '🟡' : '🟢';
        const status = fire
          ? `Active fire — ${fire.name} · ${fire.acres} ac`
          : level === 'alert' ? (nwsEvent || 'Active alert')
          : level === 'watch' ? (nwsEvent || 'Fire Weather Watch')
          : 'All clear';

        const parts = [`${emoji} ${status}`, roadStatus];
        if (!fire) parts.push('No fires');
        parts.push(timeStr);

        return new Response(parts.join(' · ') + '\nwestmarincivic.org', {
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      } catch {
        return new Response(
          `🟠 Status unknown · call 911 for emergencies · ${timeStr}\nwestmarincivic.org`,
          { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } }
        );
      }
    }

    // Dev environment: gate all requests behind a password + cookie session
    // (includes Renaissance signup APIs so staging stays closed).
    if (env.DEV_PASSWORD) {
      const token  = await tokenFor(env.DEV_PASSWORD);
      const authed = getCookie(request, 'wmc_dev_auth') === token;

      // Handle login form POST
      if (request.method === 'POST' && url.pathname === '/__auth') {
        const body = await request.formData();
        if (body.get('pwd') === env.DEV_PASSWORD) {
          return new Response(null, {
            status: 302,
            headers: {
              'Location': '/',
              'Set-Cookie': `wmc_dev_auth=${token}; Path=/; HttpOnly; SameSite=Strict`,
            },
          });
        }
        const page = AUTH_PAGE.replace('display: none', 'display: block');
        return htmlResponse(page, { status: 401, headers: { 'Content-Type': 'text/html' } });
      }

      // Not authenticated — show password page for all requests
      if (!authed) {
        return htmlResponse(AUTH_PAGE, { status: 200, headers: { 'Content-Type': 'text/html' } });
      }
    }

    // Renaissance West Marin: email signup unlocks report downloads
    if (url.pathname === '/api/renaissance/signup') {
      return handleRenaissanceSignup(request, env);
    }

    if (url.pathname === '/api/renaissance/download-access' && request.method === 'GET') {
      const ok = await hasDownloadAccess(request, env);
      return jsonResponse({ ok }, { status: ok ? 200 : 401, headers: CORS });
    }

    // Block .git and .wrangler directory traversal
    if (url.pathname.startsWith('/.git') || url.pathname.startsWith('/.wrangler')) {
      return new Response('Not found', { status: 404 });
    }

    // Reports are download-only — no public HTML readers
    if (
      assetPath === '/renaissance/report-1' ||
      assetPath === '/renaissance/report-1.html' ||
      assetPath === '/renaissance/report-2' ||
      assetPath === '/renaissance/report-2.html' ||
      assetPath === '/renaissance/report-3' ||
      assetPath === '/renaissance/report-3.html'
    ) {
      return Response.redirect(new URL(rwmHome + '#download', url.origin).toString(), 302);
    }

    // Gate Word downloads behind Renaissance email signup cookie
    if (assetPath.startsWith('/renaissance/downloads/')) {
      const allowed = await hasDownloadAccess(request, env);
      if (!allowed) {
        return Response.redirect(new URL(rwmHome + '#download', url.origin).toString(), 302);
      }
    }

    // Proxy endpoint: /api/511 (civic only — not used on RWM host)
    if (url.pathname === '/api/511') {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: CORS });
      }

      const apiKey = env.KEY_511;
      if (!apiKey) {
        return new Response('Missing API key', { status: 500, headers: CORS });
      }

      const upstream = `https://api.511.org/traffic/events?api_key=${apiKey}&format=json`;

      try {
        const res = await fetch(upstream, {
          headers: { 'Accept-Encoding': 'identity' },
        });

        const body = await res.text();
        return new Response(body, {
          status:  res.status,
          headers: {
            ...CORS,
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'public, max-age=60',
          },
        });
      } catch (err) {
        return new Response('Upstream error: ' + err.message, { status: 502, headers: CORS });
      }
    }

    // All other requests: serve static assets, adding CSP to HTML responses.
    // Do not rewrite /map to /map.html. With the default html_handling
    // (auto-trailing-slash), assets serves /map as map.html with a 200, and
    // redirects /map.html to /map. Fetching /map.html from here returns that
    // redirect and the browser loops.
    // On renaissancewestmarin.com, map public paths onto /renaissance/... assets.
    let assetRequest = request;
    if (assetPath !== url.pathname) {
      const rewritten = new URL(request.url);
      rewritten.pathname = assetPath;
      assetRequest = new Request(rewritten.toString(), request);
    }
    const assetResponse = await env.ASSETS.fetch(assetRequest);
    const ct = assetResponse.headers.get('Content-Type') || '';
    if (assetPath.endsWith('.ics')) {
      const headers = new Headers(assetResponse.headers);
      headers.set('Content-Type', 'text/calendar; charset=utf-8');
      headers.set('Content-Disposition', 'inline; filename="we-are-west-marin-jan-16.ics"');
      return new Response(assetResponse.body, {
        status: assetResponse.status,
        statusText: assetResponse.statusText,
        headers,
      });
    }
    if (!ct.includes('text/html')) return assetResponse;
    return withCSP(assetResponse);
  },
};
