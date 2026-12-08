'use strict';

const http = require('node:http');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const webpush = require('web-push');

const APP_ROOT = __dirname;
const DATA_DIRECTORY = path.join(APP_ROOT, 'data');
const SUBSCRIPTIONS_FILE = path.join(DATA_DIRECTORY, 'push-subscriptions.json');
const MAX_BODY_BYTES = 16 * 1024;
const MAX_SUBSCRIPTIONS = 1000;
const PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || '';
const PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || '';
const SUBJECT = process.env.VAPID_SUBJECT || '';
let vapidConfigured = false;
let subscriptionsPromise;
let subscriptionWrites = Promise.resolve();

if (Boolean(PUBLIC_KEY) !== Boolean(PRIVATE_KEY)) {
  throw new Error('Configura VAPID_PUBLIC_KEY y VAPID_PRIVATE_KEY juntas en .env.');
}
if (PUBLIC_KEY && PRIVATE_KEY) {
  if (!SUBJECT) throw new Error('Configura VAPID_SUBJECT en .env (por ejemplo, mailto:correo@example.com).');
  webpush.setVapidDetails(SUBJECT, PUBLIC_KEY, PRIVATE_KEY);
  vapidConfigured = true;
}

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

function sendJson(response, status, value) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(JSON.stringify(value));
}

function checkSameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return;
  let originUrl;
  try {
    originUrl = new URL(origin);
  } catch {
    throw Object.assign(new Error('El encabezado Origin no es válido.'), { status: 403 });
  }
  if (!request.headers.host || originUrl.host !== request.headers.host) {
    throw Object.assign(new Error('La solicitud debe provenir del mismo sitio.'), { status: 403 });
  }
}

async function readJson(request) {
  const contentType = request.headers['content-type'] || '';
  if (!contentType.toLowerCase().startsWith('application/json')) {
    throw Object.assign(new Error('El contenido debe ser JSON.'), { status: 415 });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw Object.assign(new Error('La solicitud excede el tamaño permitido.'), { status: 413 });
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('El JSON de la solicitud no es válido.'), { status: 400 });
  }
}

function getSubscriptions() {
  if (!subscriptionsPromise) {
    subscriptionsPromise = fs.readFile(SUBSCRIPTIONS_FILE, 'utf8')
      .then((data) => {
        const parsed = JSON.parse(data);
        if (!Array.isArray(parsed)) throw new Error('El archivo de suscripciones debe contener una lista.');
        return parsed;
      })
      .catch((error) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
  }
  return subscriptionsPromise;
}

function saveSubscriptions(entries) {
  const contents = JSON.stringify(entries, null, 2);
  const write = subscriptionWrites.catch(() => {}).then(async () => {
    await fs.mkdir(DATA_DIRECTORY, { recursive: true });
    const temporaryFile = `${SUBSCRIPTIONS_FILE}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporaryFile, contents, 'utf8');
      await fs.rename(temporaryFile, SUBSCRIPTIONS_FILE);
    } catch (error) {
      await fs.rm(temporaryFile, { force: true });
      throw error;
    }
  });
  subscriptionWrites = write;
  return write;
}

function validSubscription(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (typeof value.endpoint !== 'string' || value.endpoint.length > 2048) return false;
  let endpoint;
  try {
    endpoint = new URL(value.endpoint);
  } catch {
    return false;
  }
  const allowedPushHost = endpoint.protocol === 'https:' && (
    endpoint.hostname === 'fcm.googleapis.com'
    || endpoint.hostname === 'push.services.mozilla.com'
    || endpoint.hostname.endsWith('.push.services.mozilla.com')
    || endpoint.hostname === 'web.push.apple.com'
    || endpoint.hostname === 'notify.windows.com'
    || endpoint.hostname.endsWith('.notify.windows.com')
  );
  if (!allowedPushHost || (endpoint.port && endpoint.port !== '443') || endpoint.username || endpoint.password) return false;
  return Boolean(
    value.keys
    && typeof value.keys.p256dh === 'string'
    && /^[A-Za-z0-9_-]+$/.test(value.keys.p256dh)
    && Buffer.from(value.keys.p256dh, 'base64url').length === 65
    && typeof value.keys.auth === 'string'
    && /^[A-Za-z0-9_-]+$/.test(value.keys.auth)
    && Buffer.from(value.keys.auth, 'base64url').length === 16
  );
}

async function handleApi(request, response, pathname) {
  checkSameOrigin(request);
  if (request.method === 'GET' && pathname === '/api/push/config') {
    if (!vapidConfigured) {
      return sendJson(response, 503, { error: 'El servidor aún no tiene claves VAPID configuradas.' });
    }
    return sendJson(response, 200, { publicKey: PUBLIC_KEY });
  }

  if (request.method === 'POST' && pathname === '/api/push/subscribe') {
    if (!vapidConfigured) {
      return sendJson(response, 503, { error: 'El servidor aún no tiene claves VAPID configuradas.' });
    }
    const body = await readJson(request);
    if (!validSubscription(body)) {
      return sendJson(response, 400, { error: 'La suscripción push no tiene un formato válido.' });
    }
    const entries = await getSubscriptions();
    const existingIndex = entries.findIndex((entry) => entry.endpoint === body.endpoint);
    if (existingIndex === -1 && entries.length >= MAX_SUBSCRIPTIONS) {
      return sendJson(response, 503, { error: 'El servidor alcanzó el límite de suscripciones.' });
    }
    if (existingIndex === -1) entries.push(body);
    else entries[existingIndex] = body;
    await saveSubscriptions(entries);
    return sendJson(response, 201, { saved: true });
  }

  if (request.method === 'POST' && pathname === '/api/push/unsubscribe') {
    const body = await readJson(request);
    if (!body || typeof body.endpoint !== 'string' || body.endpoint.length > 2048) {
      return sendJson(response, 400, { error: 'La dirección de suscripción no es válida.' });
    }
    const entries = await getSubscriptions();
    const remaining = entries.filter((entry) => entry.endpoint !== body.endpoint);
    if (remaining.length !== entries.length) {
      entries.splice(0, entries.length, ...remaining);
      await saveSubscriptions(entries);
    }
    return sendJson(response, 200, { removed: true });
  }

  return sendJson(response, 404, { error: 'Ruta no encontrada.' });
}

async function serveStatic(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' });
    return response.end();
  }
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    response.writeHead(400);
    return response.end('Ruta no válida.');
  }
  const relativePath = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  const filePath = path.resolve(APP_ROOT, relativePath);
  const relativeToRoot = path.relative(APP_ROOT, filePath);
  const hiddenOrPrivate = relativeToRoot.split(path.sep).some((part) => (
    part.startsWith('.') || part === 'data' || part === 'node_modules'
  ));
  const privateFiles = new Set(['package.json', 'package-lock.json', 'server.js', 'push.js']);
  if (relativeToRoot.startsWith('..') || path.isAbsolute(relativeToRoot) || hiddenOrPrivate || privateFiles.has(relativeToRoot)) {
    response.writeHead(404);
    return response.end('No encontrado.');
  }

  try {
    const file = await fs.readFile(filePath);
    const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()];
    if (!contentType) {
      response.writeHead(404);
      return response.end('No encontrado.');
    }
    response.writeHead(200, {
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': path.basename(filePath) === 'service-worker.js' ? 'no-cache' : 'public, max-age=300'
    });
    response.end(request.method === 'HEAD' ? undefined : file);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'EISDIR') throw error;
    response.writeHead(404);
    response.end('No encontrado.');
  }
}

const server = http.createServer(async (request, response) => {
  try {
    const requestUrl = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
    if (requestUrl.pathname.startsWith('/api/')) {
      await handleApi(request, response, requestUrl.pathname);
      return;
    }
    await serveStatic(request, response, requestUrl.pathname);
  } catch (error) {
    console.error('Error al procesar la solicitud:', error);
    if (!response.headersSent) {
      sendJson(response, error.status || 500, {
        error: error.status ? error.message : 'Error interno del servidor.'
      });
    } else {
      response.destroy(error);
    }
  }
});

const port = Number(process.env.PORT || 8765);
const host = process.env.HOST || '127.0.0.1';
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT debe ser un puerto válido.');
server.listen(port, host, () => {
  console.log(`Plano está disponible en http://${host}:${port}`);
  if (!vapidConfigured) console.warn('Push desactivado: configura VAPID_PUBLIC_KEY y VAPID_PRIVATE_KEY en .env.');
});

server.on('error', (error) => {
  console.error('No se pudo iniciar el servidor de Plano:', error);
  process.exitCode = 1;
});
