const CACHE = 'medstudy-v18';
const SHELL = ['./', './index.html', './app.js', './questions.js', './bank.js', './style.css', './manifest.webmanifest'];
const CDN = [
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
];

self.addEventListener('install', (event) => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE);
        for (const url of SHELL) {
            try { cache.put(url, await fetch(new Request(url, { cache: 'reload' }))); } catch (e) {}
        }
        for (const url of CDN) await cache.add(url).catch(() => {});
        self.skipWaiting();
    })());
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)));
        await self.clients.claim();
    })());
});

self.addEventListener('message', (event) => {
    if (event.data === 'skip') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;
    const url = new URL(request.url);
    event.respondWith((async () => {
        const cache = await caches.open(CACHE);
        if (url.origin === location.origin) {
            // network-first: always try the newest files, fall back to cache offline
            try {
                const response = await fetch(new Request(request, { cache: 'no-store' }));
                if (response && response.ok) cache.put(request, response.clone());
                return response;
            } catch (error) {
                const cached = await cache.match(request, { ignoreSearch: true }) || (request.mode === 'navigate' ? await cache.match('./index.html') : null);
                return cached || new Response('أوفلاين', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
            }
        }
        const cached = await cache.match(request);
        if (cached) return cached;
        try {
            const response = await fetch(request);
            if (response && response.ok) cache.put(request, response.clone());
            return response;
        } catch (error) {
            return new Response('', { status: 503 });
        }
    })());
});
