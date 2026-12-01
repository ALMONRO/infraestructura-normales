// Service Worker mínimo para soporte PWA offline del cascarón de la aplicación
const CACHE_NAME = 'infraestructura-pwa-v10';
const CORE_ASSETS = [
  './',
  './index.html',
  './css/styles.css',
  './js/app.js',
  './js/storage.js',
  './js/catalogo_base.js',
  './js/naming.js',
  './js/spelling.js',
  './js/cedula_preview.js',
  './js/pdf_generator.js',
  './js/ocr_engine.js',
  './js/pdf_loader.js',
  './js/photo_editor.js',
  './js/editor_ui.js',
  './js/cloud_config.js',
  './js/supabase_client.js',
  './js/excel_exporter.js',
  './manifest.webmanifest',
  './assets/icon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request)
      .then((resp) => {
        const clone = resp.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        return resp;
      })
      .catch(() => caches.match(event.request))
  );
});
