const CACHE = 'medstudy-v4';
const SHELL = [
    './',
    './index.html',
    './app.js',
    './style.css',
    './manifest.webmanifest',
];

self.addEventListener('install', (event) => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE);
        await cache.addAll(SHELL).catch(() => {});
        await cache.add('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js').catch(() => {});
        await cache.add('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js').catch(() => {});
        self.skipWaiting();
    })());
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)));
        self.clients.claim();
    })());
});

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;
    event.respondWith((async () => {
        const cache = await caches.open(CACHE);
        const cached = await cache.match(request, { ignoreSearch: true });
        if (cached) {
            fetch(request).then((response) => {
                if (response && response.ok) cache.put(request, response.clone());
            }).catch(() => {});
            return cached;
        }
        try {
            const response = await fetch(request);
            if (response && response.ok && new URL(request.url).origin === location.origin) {
                cache.put(request, response.clone());
            }
            return response;
        } catch (error) {
            return new Response('أوفلاين', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
        }
    })());
});
