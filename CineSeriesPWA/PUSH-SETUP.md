# Configurar notificaciones push en Plano

Las notificaciones locales solo funcionan mientras la aplicación está abierta. Web Push agrega un servidor que puede enviar avisos aunque la PWA esté cerrada. Para probarlo localmente se necesita Node.js 20.6 o posterior.

## Preparar el servidor

1. Detén el servidor estático anterior con `Ctrl+C`, abre la carpeta de Plano en la terminal y ejecuta `npm install`.
2. Ejecuta `npm run vapid` y copia la clave pública y la clave privada que imprime.
3. Copia `.env.example` a `.env` (en PowerShell: `Copy-Item .env.example .env`); pega ambas claves, configura `VAPID_SUBJECT` con un correo de contacto y deja `HOST=127.0.0.1` para la prueba local. No compartas ni publiques la clave privada ni el archivo `.env`.
4. Ejecuta `npm start` y abre `http://127.0.0.1:8765`.
5. Pulsa la campana y concede permiso. El navegador registra la suscripción y el servidor la guarda en `data/push-subscriptions.json`.

## Enviar un mensaje de prueba

Con el servidor detenido o en otra terminal, ejecuta:

```powershell
npm run push -- --title="Novedades de Plano" --body="Ya tienes una recomendación nueva."
```

El mensaje debe aparecer aunque cierres la pestaña de Plano. Al pulsarlo, volverá a abrir la aplicación. Las suscripciones que el servicio push marque como caducadas se eliminan automáticamente.

## Publicar la PWA

Para enviar mensajes a usuarios reales, publica el servidor y la PWA en el mismo origen HTTPS, conserva las mismas claves VAPID y usa almacenamiento persistente para `data/push-subscriptions.json`. No configures un servidor público de envío sin añadir autenticación para las personas autorizadas a ejecutarlo; el envío de esta implementación se hace desde la terminal y no expone una ruta HTTP para enviar a todos.

El navegador debe admitir Push API y notificaciones. `localhost` y `127.0.0.1` se consideran contextos seguros para desarrollo; otros dominios necesitan HTTPS.
