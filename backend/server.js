'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const host = process.env.HOST || '127.0.0.1';
const port = Number.parseInt(process.env.PORT || '3000', 10);
const publicDirectory = path.join(__dirname, '..', 'frontend');
const eventsDirectory = path.resolve(process.env.EVENTS_DIR || path.join(__dirname, '..', 'events'));
const uploadedEventsDirectory = path.resolve(process.env.UPLOADED_EVENTS_DIR || path.join(__dirname, '..', 'uploaded-events'));
const authUsername = process.env.AUTH_USERNAME || '';
const authPasswordHash = process.env.AUTH_PASSWORD_HASH || '';
const sessionHours = Number.parseInt(process.env.SESSION_HOURS || '12', 10);
const sessions = new Map();
const loginAttempts = new Map();
const execFileAsync = promisify(execFile);

if (!authUsername || !authPasswordHash) {
  console.error('AUTH_USERNAME and AUTH_PASSWORD_HASH are required. See README.md.');
  process.exit(1);
}

function parseCameras(value) {
  return (value || 'front-camera:Front Camera')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const separator = entry.indexOf(':');
      const pathName = (separator === -1 ? entry : entry.slice(0, separator)).trim();
      const label = (separator === -1 ? entry : entry.slice(separator + 1)).trim();

      if (!/^[A-Za-z0-9_-]+$/.test(pathName)) {
        throw new Error(`Invalid camera path: ${pathName}`);
      }

      return { path: pathName, label: label || pathName };
    });
}

const cameras = parseCameras(process.env.CAMERAS);
const mediaMtxWebRtcTarget = new URL(process.env.MEDIAMTX_WEBRTC_TARGET || 'http://127.0.0.1:8889');
const ptzServiceUrls = Object.fromEntries((process.env.ONVIF_PTZ_URLS || 'porch-camera-1:http://192.168.0.82:8080/onvif/ptz_service,porch-camera-2:http://192.168.0.82:8080/onvif/ptz_service,front-camera-1:http://192.168.0.80:8080/onvif/ptz_service,front-camera-2:http://192.168.0.80:8080/onvif/ptz_service,deck-camera-1:http://192.168.0.79:8080/onvif/ptz_service,deck-camera-2:http://192.168.0.79:8080/onvif/ptz_service').split(',').map((entry) => entry.split(/:(https?:\/\/.*)/, 2)).filter(([cameraPath, url]) => cameraPath && url));
const ptzProfileToken = process.env.ONVIF_PTZ_PROFILE_TOKEN || 'MainStreamProfileToken';
let ptzStopTimer;

const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.jpg': 'image/jpeg',
};

async function recentEvents(limit) {
  const metadataFiles = [];
  async function walk(directory, storage) {
    let entries;
    try {
      entries = await fs.promises.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    await Promise.all(entries.map(async (entry) => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(entryPath, storage);
      else if (entry.isFile() && entry.name.endsWith('.json') && !entry.name.startsWith('.')) {
        metadataFiles.push({ path: entryPath, storage });
      }
    }));
  }
  await Promise.all([
    walk(eventsDirectory, 'active'),
    walk(uploadedEventsDirectory, 'uploaded'),
  ]);
  const events = [];
  for (const metadataFile of metadataFiles) {
    try {
      const event = JSON.parse(await fs.promises.readFile(metadataFile.path, 'utf8'));
      const storage = `&storage=${metadataFile.storage}`;
      event.imageUrl = `/api/events/image?path=${encodeURIComponent(event.image)}${storage}`;
      if (event.clip) event.clipUrl = `/api/events/clip?path=${encodeURIComponent(event.clip)}${storage}`;
      delete event.image;
      delete event.clip;
      events.push(event);
    } catch {
      // A partially written or damaged event must not break the gallery.
    }
  }
  events.sort((left, right) => String(right.timestamp).localeCompare(String(left.timestamp)));
  return events.slice(0, limit);
}

function eventStorageDirectory(requestUrl) {
  return requestUrl.searchParams.get('storage') === 'uploaded'
    ? uploadedEventsDirectory
    : eventsDirectory;
}

function recordingPath(cameraPath) {
  return cameraPath.replace(/-2$/, '-1');
}

function recorderNames() {
  return [...new Set(cameras.map(({ path: cameraPath }) => recordingPath(cameraPath)))];
}

async function recordingStatus() {
  const recorders = recorderNames();
  const states = await Promise.all(recorders.map(async (recorder) => {
    try {
      await execFileAsync('systemctl', ['--user', 'is-active', '--quiet', `camera-recorder@${recorder}.service`]);
      return [recorder, true];
    } catch {
      return [recorder, false];
    }
  }));
  const active = Object.fromEntries(states);
  return { active, allActive: recorders.length > 0 && recorders.every((recorder) => active[recorder]) };
}

function send(response, status, contentType, body) {
  response.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; frame-src http: https:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  });
  response.end(body);
}

function redirect(response, location, cookie) {
  const headers = { Location: location, 'Cache-Control': 'no-store' };
  if (cookie) headers['Set-Cookie'] = cookie;
  response.writeHead(303, headers);
  response.end();
}

function cookies(request) {
  return Object.fromEntries((request.headers.cookie || '').split(';').map((item) => {
    const separator = item.indexOf('=');
    return separator === -1 ? ['', ''] : [item.slice(0, separator).trim(), item.slice(separator + 1)];
  }).filter(([name]) => name));
}

function currentSession(request) {
  const token = cookies(request).homesecu_session;
  const session = token && sessions.get(token);
  if (!session || session.expiresAt <= Date.now()) {
    if (token) sessions.delete(token);
    return null;
  }
  return session;
}

function sessionCookie(token, request) {
  const secure = process.env.COOKIE_SECURE === 'true' || request.socket.encrypted;
  return `homesecu_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionHours * 3600}${secure ? '; Secure' : ''}`;
}

function verifyPassword(password) {
  const parts = authPasswordHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const salt = Buffer.from(parts[1], 'hex');
    const expected = Buffer.from(parts[2], 'hex');
    const actual = crypto.scryptSync(password, salt, expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function readForm(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 4096) request.destroy();
    });
    request.on('end', () => resolve(new URLSearchParams(body)));
    request.on('error', reject);
  });
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 4096) request.destroy();
    });
    request.on('end', () => {
      try { resolve(JSON.parse(body || '{}')); } catch (error) { reject(error); }
    });
    request.on('error', reject);
  });
}

async function onvifPtz(action, cameraPath) {
  const serviceUrl = ptzServiceUrls[cameraPath];
  if (!serviceUrl) throw new Error('PTZ is not configured for this camera');
  const velocity = {
    left: '<tt:PanTilt x="-0.6" y="0"/>',
    right: '<tt:PanTilt x="0.6" y="0"/>',
    up: '<tt:PanTilt x="0" y="0.6"/>',
    down: '<tt:PanTilt x="0" y="-0.6"/>',
    zoomIn: '<tt:Zoom x="0.6"/>',
    zoomOut: '<tt:Zoom x="-0.6"/>',
  }[action];
  const body = action === 'stop'
    ? `<tptz:Stop><tptz:ProfileToken>${ptzProfileToken}</tptz:ProfileToken><tptz:PanTilt>true</tptz:PanTilt><tptz:Zoom>true</tptz:Zoom></tptz:Stop>`
    : `<tptz:ContinuousMove><tptz:ProfileToken>${ptzProfileToken}</tptz:ProfileToken><tptz:Velocity>${velocity}</tptz:Velocity><tptz:Timeout>PT1S</tptz:Timeout></tptz:ContinuousMove>`;
  const envelope = `<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><s:Body>${body}</s:Body></s:Envelope>`;
  const response = await fetch(serviceUrl, { method: 'POST', headers: { 'Content-Type': 'application/soap+xml; charset=utf-8' }, body: envelope, signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`Camera returned HTTP ${response.status}`);
  if (action !== 'stop') {
    clearTimeout(ptzStopTimer);
    ptzStopTimer = setTimeout(() => onvifPtz('stop', cameraPath).catch(() => {}), 900);
  }
}

function clientKey(request) {
  return request.socket.remoteAddress || 'unknown';
}

function mayAttemptLogin(request) {
  const key = clientKey(request);
  const record = loginAttempts.get(key);
  if (!record || record.resetAt <= Date.now()) {
    loginAttempts.set(key, { count: 0, resetAt: Date.now() + 15 * 60_000 });
    return true;
  }
  return record.count < 10;
}

function recordFailedLogin(request) {
  const key = clientKey(request);
  const record = loginAttempts.get(key) || { count: 0, resetAt: Date.now() + 15 * 60_000 };
  record.count += 1;
  loginAttempts.set(key, record);
}

function proxyMediaMtx(request, response, requestUrl) {
  const upstreamPath = requestUrl.pathname.slice('/media'.length) + requestUrl.search;
  const upstream = http.request({
    hostname: mediaMtxWebRtcTarget.hostname,
    port: mediaMtxWebRtcTarget.port || 8889,
    method: request.method,
    path: upstreamPath,
    headers: {
      ...request.headers,
      host: mediaMtxWebRtcTarget.host,
      origin: mediaMtxWebRtcTarget.origin,
    },
  }, (upstreamResponse) => {
    const headers = { ...upstreamResponse.headers, 'cache-control': 'no-store' };
    delete headers['access-control-allow-origin'];
    if (headers.location) {
      const location = new URL(headers.location, mediaMtxWebRtcTarget);
      if (location.origin === mediaMtxWebRtcTarget.origin) {
        headers.location = `/media${location.pathname}${location.search}`;
      }
    }
    response.writeHead(upstreamResponse.statusCode || 502, headers);
    upstreamResponse.pipe(response);
  });
  upstream.on('error', () => send(response, 502, 'text/plain; charset=utf-8', 'Camera media server unavailable'));
  request.pipe(upstream);
}

const server = http.createServer(async (request, response) => {
  const requestUrl = new URL(request.url, `http://${request.headers.host || 'localhost'}`);

  if (request.method === 'GET' && requestUrl.pathname === '/login') {
    if (currentSession(request)) return redirect(response, '/');
    const loginFile = requestUrl.searchParams.has('error') ? 'login-error.html' : 'login.html';
    const contents = await fs.promises.readFile(path.join(publicDirectory, loginFile));
    send(response, 200, contentTypes['.html'], contents);
    return;
  }

  if (request.method === 'POST' && requestUrl.pathname === '/login') {
    if (!mayAttemptLogin(request)) {
      send(response, 429, 'text/plain; charset=utf-8', 'Too many login attempts. Try again later.');
      return;
    }
    const form = await readForm(request);
    const usernameMatches = crypto.timingSafeEqual(
      crypto.createHash('sha256').update(form.get('username') || '').digest(),
      crypto.createHash('sha256').update(authUsername).digest(),
    );
    if (!usernameMatches || !verifyPassword(form.get('password') || '')) {
      recordFailedLogin(request);
      redirect(response, '/login?error=1');
      return;
    }
    loginAttempts.delete(clientKey(request));
    const token = crypto.randomBytes(32).toString('base64url');
    sessions.set(token, { expiresAt: Date.now() + sessionHours * 3600_000 });
    redirect(response, '/', sessionCookie(token, request));
    return;
  }

  if (request.method === 'POST' && requestUrl.pathname === '/logout') {
    const token = cookies(request).homesecu_session;
    if (token) sessions.delete(token);
    redirect(response, '/login', 'homesecu_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return;
  }

  if (requestUrl.pathname === '/login.css') {
    const contents = await fs.promises.readFile(path.join(publicDirectory, 'login.css'));
    send(response, 200, contentTypes['.css'], contents);
    return;
  }

  if (!currentSession(request)) {
    if (requestUrl.pathname.startsWith('/api/')) {
      send(response, 401, 'application/json; charset=utf-8', JSON.stringify({ error: 'Authentication required' }));
    } else {
      redirect(response, '/login');
    }
    return;
  }

  if (requestUrl.pathname.startsWith('/media/')) {
    proxyMediaMtx(request, response, requestUrl);
    return;
  }

  if (requestUrl.pathname === '/api/cameras') {
    const payload = JSON.stringify({ cameras });
    send(response, 200, 'application/json; charset=utf-8', payload);
    return;
  }

  if (request.method === 'GET' && requestUrl.pathname === '/api/recording/status') {
    try {
      send(response, 200, 'application/json; charset=utf-8', JSON.stringify(await recordingStatus()));
    } catch (error) {
      send(response, 502, 'application/json; charset=utf-8', JSON.stringify({ error: `Could not read recording status: ${error.message}` }));
    }
    return;
  }

  if (request.method === 'POST' && requestUrl.pathname === '/api/recording/stop') {
    try {
      const { camera } = await readJson(request);
      if (!cameras.some((configuredCamera) => configuredCamera.path === camera)) {
        send(response, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'Invalid camera' }));
        return;
      }
      const recorder = recordingPath(camera);
      await execFileAsync('systemctl', ['--user', 'stop', `camera-recorder@${recorder}.service`]);
      send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true, camera: recorder }));
    } catch (error) {
      send(response, 502, 'application/json; charset=utf-8', JSON.stringify({ error: `Could not stop recording: ${error.message}` }));
    }
    return;
  }

  if (request.method === 'POST' && requestUrl.pathname === '/api/recording/stop-all') {
    try {
      const recorders = recorderNames();
      await Promise.all([
        ...recorders.map((recorder) => execFileAsync('systemctl', ['--user', 'stop', `camera-recorder@${recorder}.service`])),
        execFileAsync('systemctl', ['--user', 'stop', 'homesecu-detector.service']),
      ]);
      send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true, cameras: recorders }));
    } catch (error) {
      send(response, 502, 'application/json; charset=utf-8', JSON.stringify({ error: `Could not stop all recordings: ${error.message}` }));
    }
    return;
  }

  if (request.method === 'POST' && requestUrl.pathname === '/api/recording/start-all') {
    try {
      const recorders = recorderNames();
      await Promise.all([
        ...recorders.map((recorder) => execFileAsync('systemctl', ['--user', 'start', `camera-recorder@${recorder}.service`])),
        execFileAsync('systemctl', ['--user', 'start', 'homesecu-detector.service']),
      ]);
      send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true, cameras: recorders }));
    } catch (error) {
      send(response, 502, 'application/json; charset=utf-8', JSON.stringify({ error: `Could not start all recordings: ${error.message}` }));
    }
    return;
  }

  if (request.method === 'POST' && requestUrl.pathname === '/api/ptz') {
    try {
      const { action, camera } = await readJson(request);
      if (!['left', 'right', 'up', 'down', 'zoomIn', 'zoomOut', 'stop'].includes(action)) {
        send(response, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'Invalid PTZ action' }));
        return;
      }
      if (!cameras.some((configuredCamera) => configuredCamera.path === camera)) {
        send(response, 400, 'application/json; charset=utf-8', JSON.stringify({ error: 'Invalid camera' }));
        return;
      }
      await onvifPtz(action, camera);
      send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true }));
    } catch (error) {
      send(response, 502, 'application/json; charset=utf-8', JSON.stringify({ error: `PTZ command failed: ${error.message}` }));
    }
    return;
  }

  if (request.method === 'GET' && requestUrl.pathname === '/api/events') {
    const requestedLimit = Number.parseInt(requestUrl.searchParams.get('limit') || '5', 10);
    const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 100) : 5;
    send(response, 200, 'application/json; charset=utf-8', JSON.stringify({ events: await recentEvents(limit) }));
    return;
  }

  if (request.method === 'GET' && requestUrl.pathname === '/api/events/image') {
    const relativePath = requestUrl.searchParams.get('path') || '';
    const storageDirectory = eventStorageDirectory(requestUrl);
    const imagePath = path.resolve(storageDirectory, relativePath);
    if (!imagePath.startsWith(`${storageDirectory}${path.sep}`) || path.extname(imagePath).toLowerCase() !== '.jpg') {
      send(response, 400, 'text/plain; charset=utf-8', 'Invalid event image path');
      return;
    }
    try {
      const contents = await fs.promises.readFile(imagePath);
      send(response, 200, contentTypes['.jpg'], contents);
    } catch {
      send(response, 404, 'text/plain; charset=utf-8', 'Event image not found');
    }
    return;
  }

  if (request.method === 'GET' && requestUrl.pathname === '/api/events/clip') {
    const relativePath = requestUrl.searchParams.get('path') || '';
    const storageDirectory = eventStorageDirectory(requestUrl);
    const clipPath = path.resolve(storageDirectory, relativePath);
    if (!clipPath.startsWith(`${storageDirectory}${path.sep}`) || path.extname(clipPath).toLowerCase() !== '.mp4') {
      send(response, 400, 'text/plain; charset=utf-8', 'Invalid event clip path');
      return;
    }
    try {
      const contents = await fs.promises.readFile(clipPath);
      send(response, 200, 'video/mp4', contents);
    } catch {
      send(response, 404, 'text/plain; charset=utf-8', 'Event clip not found');
    }
    return;
  }

  const requestedFile = requestUrl.pathname === '/' ? 'index.html' : requestUrl.pathname.slice(1);
  if (!['index.html', 'app.js', 'styles.css'].includes(requestedFile)) {
    send(response, 404, 'text/plain; charset=utf-8', 'Not found');
    return;
  }

  fs.readFile(path.join(publicDirectory, requestedFile), (error, contents) => {
    if (error) {
      send(response, 500, 'text/plain; charset=utf-8', 'Unable to load page');
      return;
    }
    send(response, 200, contentTypes[path.extname(requestedFile)], contents);
  });
});

server.listen(port, host, () => {
  console.log(`Camera viewer listening on http://${host}:${port}`);
});
