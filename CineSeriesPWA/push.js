'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const webpush = require('web-push');

const SUBSCRIPTIONS_FILE = path.join(__dirname, 'data', 'push-subscriptions.json');
const publicKey = process.env.VAPID_PUBLIC_KEY;
const privateKey = process.env.VAPID_PRIVATE_KEY;
const subject = process.env.VAPID_SUBJECT;

function option(name, fallback) {
  const prefix = `--${name}=`;
  const argument = process.argv.slice(2).find((value) => value.startsWith(prefix));
  return argument ? argument.slice(prefix.length) : fallback;
}

async function main() {
  if (!publicKey || !privateKey || !subject) {
    throw new Error('Configura VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY y VAPID_SUBJECT en .env.');
  }
  webpush.setVapidDetails(subject, publicKey, privateKey);

  const title = option('title', 'Plano tiene novedades');
  const body = option('body', 'Hay una actualización para ti.');
  const url = option('url', './#catalogo');
  if (!title.trim() || title.length > 80 || body.length > 240) {
    throw new Error('El título debe tener entre 1 y 80 caracteres y el mensaje hasta 240.');
  }
  if (!url.startsWith('/') && !url.startsWith('./#')) {
    throw new Error('La URL de la notificación debe ser una ruta interna de Plano.');
  }

  let subscriptions;
  try {
    subscriptions = JSON.parse(await fs.readFile(SUBSCRIPTIONS_FILE, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error('Aún no hay suscripciones. Activa primero las notificaciones push desde la PWA.');
    }
    throw error;
  }
  if (!Array.isArray(subscriptions)) throw new Error('El archivo de suscripciones no contiene una lista válida.');
  if (subscriptions.length === 0) {
    console.log('No hay usuarios suscritos para notificar.');
    return;
  }

  const payload = JSON.stringify({ title, body, url });
  let sent = 0;
  const expiredEndpoints = new Set();
  const outcomes = await Promise.allSettled(subscriptions.map(async (subscription) => {
    try {
      await webpush.sendNotification(subscription, payload, { TTL: 60, urgency: 'normal' });
      sent += 1;
    } catch (error) {
      const status = error.statusCode || (error.status && error.status.code);
      if (status === 404 || status === 410) {
        expiredEndpoints.add(subscription.endpoint);
        return;
      }
      throw error;
    }
  }));
  const failures = outcomes.filter((outcome) => outcome.status === 'rejected');
  const remaining = subscriptions.filter((subscription) => !expiredEndpoints.has(subscription.endpoint));
  if (remaining.length !== subscriptions.length) {
    await fs.writeFile(SUBSCRIPTIONS_FILE, JSON.stringify(remaining, null, 2), 'utf8');
  }
  console.log(`Mensajes enviados: ${sent}. Suscripciones caducadas eliminadas: ${expiredEndpoints.size}.`);
  if (failures.length) {
    console.error(`Fallaron ${failures.length} envíos; revisa las claves VAPID y los errores del servicio push.`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
